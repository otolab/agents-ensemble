import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import {
  resolveWorkerAcpSpawn,
  resolvedAcpSpawnToOptions,
} from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import { resolveEnsemblePaths } from '../../src/ensemble-paths.js';
import { resolvePiAcpSessionMapPaths } from '../../src/acp/pi-session-map.js';
import { attachWorker } from '../../src/dispatch/attach-worker.js';
import { getProjectTrust, setProjectTrust } from '../../src/project-trust.js';

const require = createRequire(import.meta.url);
const piByoAdapterManifest = require.resolve('pi-acp/package.json');
const piBuiltinAdapterManifest = require.resolve(
  'pi-acp-builtin/package.json',
);

describe('Pi ACP dependency selection', () => {
  it('pins both BYO and builtin aliases to the usage fork', () => {
    const byo = JSON.parse(
      readFileSync(piByoAdapterManifest, 'utf8'),
    ) as { name: string; version: string };
    const builtin = JSON.parse(
      readFileSync(piBuiltinAdapterManifest, 'utf8'),
    ) as { name: string; version: string };

    expect(byo).toMatchObject({ name: '@otolab/pi-acp', version: '0.0.35-otolab.4' });
    expect(builtin).toMatchObject({ name: '@otolab/pi-acp', version: '0.0.35-otolab.4' });
  });
});

function resolveOptionalAdapter(name: string): string | undefined {
  try {
    return require.resolve(name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') {
      return undefined;
    }
    throw error;
  }
}

const claudeAdapter = resolveOptionalAdapter(
  '@agentclientprotocol/claude-agent-acp/dist/index.js',
);
function resolveSpawn(
  preset: 'claude' | 'pi',
  model: string,
  piRuntime?: 'byo' | 'builtin',
): ReturnType<typeof resolveWorkerAcpSpawn> {
  return resolveWorkerAcpSpawn({
    modelTag: 'integration',
    defaultOptions: {
      defaultAcpCli: preset,
      env: {},
      config: {
        acp: {
          ...(piRuntime ? { pi: { runtime: piRuntime } } : {}),
          models: {
            selected: { model, reasoning: 'high' },
          },
          tags: { integration: 'selected' },
        },
      } as import('../../src/config/types.js').EnsembleConfig,
    },
  });
}

function parseJsonLines(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe.skipIf(!claudeAdapter)(
  'claude-agent-acp 0.70.0 worker model reasoning integration',
  () => {
    let tempRoot = '';
    const clients = new Set<Awaited<ReturnType<typeof spawnAcpProcess>>>();

    afterEach(async () => {
      await Promise.all([...clients].map((client) => client.close()));
      clients.clear();
      vi.unstubAllEnvs();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
      tempRoot = '';
    });

    it(
      'applies model and effort through the pinned adapter on session/new and session/load without an LLM call',
      async () => {
        tempRoot = await mkdtemp(
          join(tmpdir(), 'ensemble-claude-acp-model-reasoning-'),
        );
        const repoRoot = join(tempRoot, 'repo');
        const claudeConfigDir = join(tempRoot, 'claude-config');
        const eventsPath = join(tempRoot, 'claude-events.jsonl');
        const loaderPath = join(tempRoot, 'loader.mjs');
        const sdkPath = join(tempRoot, 'fake-claude-agent-sdk.mjs');
        const stderrLines: string[] = [];
        await Promise.all([
          mkdir(repoRoot, { recursive: true }),
          mkdir(claudeConfigDir, { recursive: true }),
        ]);

        await writeFile(
          loaderPath,
          [
            "import { pathToFileURL } from 'node:url';",
            "const sdkUrl = pathToFileURL(process.env.CLAUDE_ADAPTER_TEST_SDK).href;",
            'export async function resolve(specifier, context, nextResolve) {',
            "  if (specifier === '@anthropic-ai/claude-agent-sdk') {",
            '    return { url: sdkUrl, shortCircuit: true };',
            '  }',
            '  return nextResolve(specifier, context, nextResolve);',
            '}',
            '',
          ].join('\n'),
        );
        await writeFile(
          sdkPath,
          [
            "import { appendFileSync } from 'node:fs';",
            "const eventsPath = process.env.CLAUDE_ADAPTER_TEST_EVENTS;",
            "const modelInfos = [",
            "  { value: 'claude-sonnet-test', displayName: 'Test Sonnet', description: '', resolvedModel: 'claude-sonnet-test', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },",
            "  { value: 'claude-opus-test', displayName: 'Test Opus', description: '', resolvedModel: 'claude-opus-test', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },",
            '];',
            'function record(event) {',
            "  appendFileSync(eventsPath, JSON.stringify(event) + '\\n');",
            '}',
            'export async function resolveSettings() {',
            "  return { effective: { env: {} }, effortLevel: 'low' };",
            '}',
            'export function filterEscalatingDefaultMode(settings) { return settings; }',
            'export function query({ options }) {',
            "  let model = 'claude-sonnet-test';",
            "  const sessionId = options.sessionId ?? options.resume ?? 'missing-session-id';",
            '  let isClosed = false;',
            '  let resolveNext;',
            '  record({ type: "query", sessionId, resume: options.resume ?? null, settingsModel: options.settings?.model ?? null });',
            '  return {',
            '    async initializationResult() {',
            '      return { models: modelInfos, account: {}, fast_mode_state: "off" };',
            '    },',
            '    async getContextUsage() {',
            '      return { model, rawMaxTokens: 200000 };',
            '    },',
            '    async setModel(modelId) {',
            '      model = modelId;',
            '      record({ type: "setModel", sessionId, modelId });',
            '    },',
            '    async applyFlagSettings(settings) {',
            '      record({ type: "applyFlagSettings", sessionId, settings });',
            '    },',
            '    async setPermissionMode() {},',
            '    async supportedCommands() { return []; },',
            '    async supportedAgents() { return []; },',
            '    [Symbol.asyncIterator]() {',
            '      return {',
            '        next() {',
            '          if (isClosed) return Promise.resolve({ done: true, value: undefined });',
            '          return new Promise((resolve) => { resolveNext = resolve; });',
            '        },',
            '        async return() {',
            '          isClosed = true;',
            '          resolveNext?.({ done: true, value: undefined });',
            '          return { done: true, value: undefined };',
            '        },',
            '      };',
            '    },',
            '    async close() {',
            '      isClosed = true;',
            '      resolveNext?.({ done: true, value: undefined });',
            '    },',
            '  };',
            '}',
            'export const USAGE_LIMIT_ERROR_PREFIXES = [];',
            'export function createSdkMcpServer(options) { return options; }',
            'export async function getSessionMessages() { return []; }',
            'export async function getSessionInfo() { return undefined; }',
            'export async function listSessions() { return []; }',
            'export async function deleteSession() {}',
            '',
          ].join('\n'),
        );

        const model = 'claude-opus-test';
        const resolved = resolveSpawn('claude', model);
        const spawnOptions = resolvedAcpSpawnToOptions(resolved);
        const isolatedEnv: NodeJS.ProcessEnv = {
          HOME: tempRoot,
          PATH: process.env.PATH,
          CLAUDE_CONFIG_DIR: claudeConfigDir,
          CLAUDE_CODE_EXECUTABLE: join(tempRoot, 'unused-claude-cli'),
          CLAUDE_ADAPTER_TEST_SDK: sdkPath,
          CLAUDE_ADAPTER_TEST_EVENTS: eventsPath,
          NODE_OPTIONS: `--experimental-loader=${loaderPath}`,
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
        };

        const startClient = async () => {
          const client = await spawnAcpProcess({
            ...spawnOptions,
            command: process.execPath,
            args: [claudeAdapter!],
            cwd: repoRoot,
            env: isolatedEnv,
            onProcessStdioLine: ({ line }) => stderrLines.push(line),
          });
          clients.add(client);
          try {
            await client.connect();
          } catch (error) {
            throw new Error(
              `claude-agent-acp stderr:\n${stderrLines.join('\n')}`,
              { cause: error },
            );
          }
          return client;
        };

        const createdClient = await startClient();
        const sessionId = await createdClient.newSession(repoRoot);
        await createdClient.close();
        clients.delete(createdClient);

        const loadedClient = await startClient();
        await loadedClient.loadSession(sessionId, repoRoot);
        await loadedClient.close();
        clients.delete(loadedClient);

        const events = parseJsonLines(await readFile(eventsPath, 'utf8'));
        const queries = events.filter((event) => event.type === 'query');
        expect(queries).toHaveLength(2);
        expect(queries.map((event) => event.resume)).toEqual([
          null,
          sessionId,
        ]);
        expect(
          queries.map((event) => event.settingsModel),
        ).toEqual([model, model]);
        expect(
          events.filter(
            (event) =>
              event.type === 'setModel' && event.modelId === model,
          ),
        ).toHaveLength(2);
        expect(
          events.filter(
            (event) =>
              event.type === 'applyFlagSettings' &&
              (event.settings as Record<string, unknown> | undefined)
                ?.effortLevel === 'high',
          ),
        ).toHaveLength(2);
      },
      30_000,
    );
  },
);

describe.skipIf(process.platform === 'win32')(
  'fork pi-acp builtin worker model reasoning integration',
  () => {
    let tempRoot = '';
    let modelServer: ReturnType<typeof createServer> | undefined;
    const clients = new Set<Awaited<ReturnType<typeof spawnAcpProcess>>>();

    afterEach(async () => {
      await Promise.all([...clients].map((client) => client.close()));
      clients.clear();
      if (modelServer?.listening) {
        await new Promise<void>((resolve, reject) => {
          modelServer!.close((error) => (error ? reject(error) : resolve()));
        });
      }
      modelServer = undefined;
      vi.unstubAllEnvs();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
      tempRoot = '';
    });

    it(
      'loads Pi CLI and adapter resources from their distinct roots and executes prompt RPCs',
      async () => {
        tempRoot = await mkdtemp(
          join(tmpdir(), 'ensemble-pi-acp-resource-roots-'),
        );
        const hostHome = join(tempRoot, 'host-home');
        const acpHome = join(tempRoot, 'acp-home');
        const userRoot = join(tempRoot, 'ensemble-user');
        const agentDir = join(tempRoot, 'pi-agent');
        const repoRoot = join(tempRoot, 'repo');
        const workerCwd = join(
          repoRoot,
          '.ensemble',
          'worktrees',
          'issue-921',
        );
        const probeBin = join(tempRoot, 'probe-bin');
        const extensionMarker = join(tempRoot, 'agent-extension-loaded');
        const projectExtensionMarker = join(
          tempRoot,
          'project-extension-loaded',
        );
        const adapterExtensionMarker = join(
          tempRoot,
          'adapter-extension-loaded',
        );
        const stderrLines: string[] = [];
        const modelRequestBodies: Array<Record<string, unknown>> = [];

        modelServer = createServer((request, response) => {
          if (
            request.method !== 'POST' ||
            request.url !== '/v1/chat/completions'
          ) {
            response.writeHead(404).end();
            return;
          }
          void (async () => {
            let body = '';
            for await (const chunk of request) body += chunk.toString();
            modelRequestBodies.push(JSON.parse(body) as Record<string, unknown>);
            response.writeHead(200, {
              'content-type': 'text/event-stream',
              'cache-control': 'no-cache',
            });
            response.end(
              `data: ${JSON.stringify({
                id: 'resource-fixture-response',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'resource-fixture-model',
                choices: [
                  {
                    index: 0,
                    delta: { content: 'resource fixture response' },
                    finish_reason: 'stop',
                  },
                ],
              })}\n\ndata: [DONE]\n\n`,
            );
          })().catch((error: unknown) => {
            response.writeHead(500).end(
              error instanceof Error ? error.message : String(error),
            );
          });
        });
        modelServer.listen(0, '127.0.0.1');
        await once(modelServer, 'listening');
        const modelAddress = modelServer.address();
        if (!modelAddress || typeof modelAddress === 'string') {
          throw new Error('Pi resource fixture did not bind a TCP port.');
        }

        vi.stubEnv('HOME', hostHome);
        vi.stubEnv('USERPROFILE', hostHome);
        vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
        await mkdir(repoRoot, { recursive: true });
        setProjectTrust(repoRoot, true, { userEnsembleRoot: userRoot });
        const resolvedRuntime = configurePiWorkerRuntime(
          {
            preset: 'pi',
            command: 'pi-acp',
            args: [],
            piRuntime: 'builtin',
            env: { HOME: acpHome },
          },
          {
            repoRoot,
            projectTrusted: getProjectTrust(repoRoot, { userEnsembleRoot: userRoot }).trusted,
            issueNumber: 921,
            workerName: 'implementer',
            agentDir,
          },
        );
        const runtimeEnv = resolvedRuntime.env!;
        const workerHome = runtimeEnv.HOME!;
        await Promise.all([
          mkdir(join(agentDir, 'prompts'), { recursive: true }),
          mkdir(join(agentDir, 'extensions'), { recursive: true }),
          mkdir(join(agentDir, 'skills', 'agent-dir-skill'), {
            recursive: true,
          }),
          mkdir(join(workerCwd, '.pi', 'prompts'), { recursive: true }),
          mkdir(join(workerCwd, '.pi', 'extensions'), { recursive: true }),
          mkdir(join(workerCwd, '.pi', 'skills', 'project-pi-skill'), {
            recursive: true,
          }),
          mkdir(
            join(acpHome, '.agents', 'skills', 'acp-home-skill'),
            { recursive: true },
          ),
          mkdir(
            join(hostHome, '.agents', 'skills', 'host-home-only-skill'),
            { recursive: true },
          ),
          mkdir(
            join(repoRoot, '.agents', 'skills', 'trusted-ancestor-skill'),
            { recursive: true },
          ),
          mkdir(probeBin, { recursive: true }),
          mkdir(workerCwd, { recursive: true }),
          mkdir(join(workerHome, '.pi', 'agent', 'prompts'), {
            recursive: true,
          }),
          mkdir(join(workerHome, '.pi', 'agent', 'extensions'), {
            recursive: true,
          }),
          mkdir(
            join(workerHome, '.agents', 'skills', 'adapter-home-only-skill'),
            { recursive: true },
          ),
          mkdir(join(repoRoot, '.git'), { recursive: true }),
        ]);
        await Promise.all([
          writeFile(
            join(agentDir, 'settings.json'),
            JSON.stringify({
              defaultProvider: 'resource-fixture',
              defaultModel: 'resource-fixture-model',
              defaultProjectTrust: 'always',
              enableSkillCommands: true,
              apiKeys: { 'resource-fixture': 'fixture-api-key' },
            }),
          ),
          writeFile(
            join(agentDir, 'models.json'),
            JSON.stringify({
              providers: {
                'resource-fixture': {
                  api: 'openai-completions',
                  baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`,
                  authHeader: true,
                  models: [
                    {
                      id: 'resource-fixture-model',
                      name: 'Pi resource fixture model',
                      contextWindow: 16_000,
                      maxTokens: 1_000,
                      reasoning: false,
                    },
                  ],
                },
              },
            }),
          ),
          writeFile(
            join(agentDir, 'prompts', 'agent-dir-prompt.md'),
            '---\ndescription: Pi CLI prompt from agentDir\n---\nagentDir RPC template: $1',
          ),
          writeFile(
            join(agentDir, 'prompts', 'shared-command.md'),
            '---\ndescription: Pi SDK user command\n---\nPi SDK agentDir command',
          ),
          writeFile(
            join(agentDir, 'extensions', 'agent-dir-probe.js'),
            [
              "import { writeFileSync } from 'node:fs';",
              'export default (pi) => {',
              "  pi.on('session_start', () => {",
              `    writeFileSync(${JSON.stringify(extensionMarker)}, 'loaded');`,
              '  });',
              '};',
              '',
            ].join('\n'),
          ),
          writeFile(
            join(agentDir, 'skills', 'agent-dir-skill', 'SKILL.md'),
            '---\nname: agent-dir-skill\ndescription: Pi user-root skill\n---\nAgent directory skill',
          ),
          writeFile(
            join(workerCwd, '.pi', 'prompts', 'project-pi-prompt.md'),
            '---\ndescription: trusted Pi project prompt\n---\nTrusted project prompt template: $1',
          ),
          writeFile(
            join(workerCwd, '.pi', 'prompts', 'shared-command.md'),
            '---\ndescription: trusted Pi project command\n---\nPi SDK project command; adapter cwd loses: $1',
          ),
          writeFile(
            join(workerCwd, '.pi', 'extensions', 'project-pi-probe.js'),
            [
              "import { writeFileSync } from 'node:fs';",
              'export default (pi) => {',
              "  pi.on('session_start', () => {",
              `    writeFileSync(${JSON.stringify(projectExtensionMarker)}, 'loaded');`,
              '  });',
              '};',
              '',
            ].join('\n'),
          ),
          writeFile(
            join(
              workerCwd,
              '.pi',
              'skills',
              'project-pi-skill',
              'SKILL.md',
            ),
            '---\nname: project-pi-skill\ndescription: trusted Pi project skill\n---\nProject Pi skill',
          ),
          writeFile(
            join(acpHome, '.agents', 'skills', 'acp-home-skill', 'SKILL.md'),
            '---\nname: acp-home-skill\ndescription: skill from acp.env.HOME\n---\nACP HOME skill',
          ),
          writeFile(
            join(
              hostHome,
              '.agents',
              'skills',
              'host-home-only-skill',
              'SKILL.md',
            ),
            '---\nname: host-home-only-skill\ndescription: decoy host skill\n---\nHost HOME skill',
          ),
          writeFile(
            join(
              repoRoot,
              '.agents',
              'skills',
              'trusted-ancestor-skill',
              'SKILL.md',
            ),
            '---\nname: trusted-ancestor-skill\ndescription: trusted ancestor skill\n---\nTrusted ancestor skill',
          ),
          writeFile(
            join(
              workerHome,
              '.pi',
              'agent',
              'prompts',
              'adapter-home-prompt.md',
            ),
            'Adapter HOME prompt fixture',
          ),
          writeFile(
            join(workerHome, '.pi', 'agent', 'prompts', 'shared-command.md'),
            '---\ndescription: adapter HOME command\n---\nAdapter HOME wins: $1',
          ),
          writeFile(
            join(workerCwd, '.pi', 'prompts', 'adapter-project-command.md'),
            '---\ndescription: adapter cwd command\n---\nAdapter cwd template: $1',
          ),
          writeFile(
            join(
              workerHome,
              '.pi',
              'agent',
              'extensions',
              'adapter-home-probe.js',
            ),
            [
              "import { writeFileSync } from 'node:fs';",
              'export default (pi) => {',
              "  pi.on('session_start', () => {",
              `    writeFileSync(${JSON.stringify(adapterExtensionMarker)}, 'loaded');`,
              '  });',
              '};',
              '',
            ].join('\n'),
          ),
          writeFile(
            join(
              workerHome,
              '.agents',
              'skills',
              'adapter-home-only-skill',
              'SKILL.md',
            ),
            '---\nname: adapter-home-only-skill\ndescription: adapter HOME decoy\n---\nAdapter HOME skill',
          ),
          writeFile(
            join(probeBin, 'pi'),
            '#!/bin/sh\nprintf "1.11.0\\n"\n',
          ),
          writeFile(
            join(probeBin, 'npm'),
            '#!/bin/sh\nprintf "1.11.0\\n"\n',
          ),
        ]);
        await Promise.all([
          chmod(join(probeBin, 'pi'), 0o755),
          chmod(join(probeBin, 'npm'), 0o755),
        ]);

        const spawnOptions = resolvedAcpSpawnToOptions(
          finalizeResolvedAcpSpawn(resolvedRuntime),
        );
        const path = [probeBin, process.env.PATH]
          .filter((entry): entry is string => Boolean(entry))
          .join(delimiter);
        const isolatedEnv: NodeJS.ProcessEnv = {
          ...runtimeEnv,
          PATH: path,
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
        };
        const client = await spawnAcpProcess({
          ...spawnOptions,
          cwd: workerCwd,
          env: isolatedEnv,
          onProcessStdioLine: ({ line }) => stderrLines.push(line),
        });
        clients.add(client);
        const commandUpdates: Array<{
          sessionId?: string;
          update?: {
            sessionUpdate?: string;
            availableCommands?: Array<{ name: string; description?: string }>;
          };
        }> = [];
        const handleNotification = client.handleNotification.bind(client);
        client.handleNotification = (notification) => {
          if (notification.method === 'session/update') {
            commandUpdates.push(
              notification.params as (typeof commandUpdates)[number],
            );
          }
          handleNotification(notification);
        };

        let sessionId: string;
        let startupInfo: string;
        try {
          await client.connect();
          const session = (await client.peer.request('session/new', {
            cwd: workerCwd,
            mcpServers: [],
          })) as {
            sessionId: string;
            _meta?: { piAcp?: { startupInfo?: string | null } };
          };
          sessionId = session.sessionId;
          startupInfo = session._meta?.piAcp?.startupInfo ?? '';
        } catch (error) {
          throw new Error(
            `builtin Pi resource fixture failed:\n${stderrLines.join('\n')}`,
            { cause: error },
          );
        }

        await vi.waitFor(() => {
          expect(
            commandUpdates.some(
              (notification) =>
                notification.sessionId === sessionId &&
                notification.update?.sessionUpdate ===
                  'available_commands_update',
            ),
          ).toBe(true);
        });
        const availableCommands =
          commandUpdates.find(
            (notification) =>
              notification.sessionId === sessionId &&
              notification.update?.sessionUpdate ===
                'available_commands_update',
          )?.update?.availableCommands ?? [];
        const commandNames = availableCommands.map((command) => command.name);
        expect(
          availableCommands.find((command) => command.name === 'shared-command')
            ?.description,
        ).toContain('trusted Pi project command');
        expect(commandNames).toEqual(
          expect.arrayContaining([
            'agent-dir-prompt',
            'project-pi-prompt',
            'skill:agent-dir-skill',
            'skill:project-pi-skill',
            'skill:acp-home-skill',
            'skill:trusted-ancestor-skill',
          ]),
        );
        expect(commandNames).not.toContain('skill:host-home-only-skill');
        expect(commandNames).not.toContain('skill:adapter-home-only-skill');
        expect(startupInfo).toContain('/adapter-home-prompt');
        expect(startupInfo).toContain('/shared-command');
        expect(startupInfo).toContain('adapter-home-probe.js');
        expect(startupInfo).toContain('adapter-home-only-skill/SKILL.md');
        expect(startupInfo).not.toContain('agent-dir-probe.js');
        await expect(readFile(extensionMarker, 'utf8')).resolves.toBe('loaded');
        await expect(readFile(projectExtensionMarker, 'utf8')).resolves.toBe(
          'loaded',
        );
        await expect(readFile(adapterExtensionMarker, 'utf8')).rejects.toMatchObject({
          code: 'ENOENT',
        });

        await client.peer.request('session/prompt', {
          sessionId,
          prompt: [
            { type: 'text', text: '/agent-dir-prompt rpc-argument' },
          ],
        });
        await vi.waitFor(() => expect(modelRequestBodies).toHaveLength(1));
        const agentDirRpcBody = JSON.stringify(modelRequestBodies[0]);
        expect(agentDirRpcBody).toContain(
          'agentDir RPC template: rpc-argument',
        );
        expect(agentDirRpcBody).not.toContain('/agent-dir-prompt');

        await client.peer.request('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: '/shared-command adapter-argument' }],
        });
        await vi.waitFor(() => expect(modelRequestBodies).toHaveLength(2));
        const adapterCommandBody = JSON.stringify(modelRequestBodies[1]);
        expect(adapterCommandBody).toContain(
          'Adapter HOME wins: adapter-argument',
        );
        expect(adapterCommandBody).not.toContain('adapter cwd loses');
        expect(adapterCommandBody).not.toContain('Pi SDK agentDir command');
        expect(adapterCommandBody).not.toContain('Pi SDK project command');

        await client.peer.request('session/prompt', {
          sessionId,
          prompt: [
            { type: 'text', text: '/adapter-project-command cwd-argument' },
          ],
        });
        await vi.waitFor(() => expect(modelRequestBodies).toHaveLength(3));
        expect(JSON.stringify(modelRequestBodies[2])).toContain(
          'Adapter cwd template: cwd-argument',
        );

        // The fixture names predate --approve: this cwd is now trusted by the builtin wrapper.
        const untrustedCwd = join(repoRoot, 'untrusted-worker');
        const untrustedProjectExtensionMarker = join(
          tempRoot,
          'untrusted-project-extension-loaded',
        );
        await Promise.all([
          mkdir(
            join(untrustedCwd, '.pi', 'extensions'),
            { recursive: true },
          ),
          mkdir(
            join(untrustedCwd, '.pi', 'skills', 'untrusted-project-skill'),
            { recursive: true },
          ),
          mkdir(join(untrustedCwd, '.pi', 'prompts'), { recursive: true }),
        ]);
        await Promise.all([
          writeFile(
            join(agentDir, 'settings.json'),
            JSON.stringify({
              defaultProvider: 'resource-fixture',
              defaultModel: 'resource-fixture-model',
              enableSkillCommands: true,
              apiKeys: { 'resource-fixture': 'fixture-api-key' },
            }),
          ),
          writeFile(
            join(
              untrustedCwd,
              '.pi',
              'extensions',
              'untrusted-project-probe.js',
            ),
            [
              "import { writeFileSync } from 'node:fs';",
              'export default (pi) => {',
              "  pi.on('session_start', () => {",
              `    writeFileSync(${JSON.stringify(untrustedProjectExtensionMarker)}, 'loaded');`,
              '  });',
              '};',
              '',
            ].join('\n'),
          ),
          writeFile(
            join(
              untrustedCwd,
              '.pi',
              'skills',
              'untrusted-project-skill',
              'SKILL.md',
            ),
            '---\nname: untrusted-project-skill\ndescription: project skill requiring trust\n---\nProject skill',
          ),
          writeFile(
            join(
              untrustedCwd,
              '.pi',
              'prompts',
              'untrusted-project-prompt.md',
            ),
            '---\ndescription: Pi SDK project prompt requiring trust\n---\nUntrusted SDK prompt',
          ),
          writeFile(
            join(untrustedCwd, '.pi', 'prompts', 'untrusted-adapter-command.md'),
            '---\ndescription: adapter command in untrusted cwd\n---\nUntrusted cwd adapter command',
          ),
        ]);
        const untrustedSession = (await client.peer.request('session/new', {
          cwd: untrustedCwd,
          mcpServers: [],
        })) as {
          sessionId: string;
          _meta?: { piAcp?: { startupInfo?: string | null } };
        };
        await vi.waitFor(() => {
          expect(
            commandUpdates.some(
              (notification) =>
                notification.sessionId === untrustedSession.sessionId &&
                notification.update?.sessionUpdate ===
                  'available_commands_update',
            ),
          ).toBe(true);
        });
        const untrustedCommandNames =
          commandUpdates.find(
            (notification) =>
              notification.sessionId === untrustedSession.sessionId &&
              notification.update?.sessionUpdate ===
                'available_commands_update',
          )?.update?.availableCommands?.map((command) => command.name) ?? [];
        expect(untrustedCommandNames).toContain('untrusted-project-prompt');
        expect(untrustedCommandNames).toContain(
          'skill:untrusted-project-skill',
        );
        expect(untrustedCommandNames).toContain(
          'skill:trusted-ancestor-skill',
        );
        await client.peer.request('session/prompt', {
          sessionId: untrustedSession.sessionId,
          prompt: [
            { type: 'text', text: '/untrusted-adapter-command direct-argument' },
          ],
        });
        await vi.waitFor(() => expect(modelRequestBodies).toHaveLength(4));
        expect(JSON.stringify(modelRequestBodies[3])).toContain(
          'Untrusted cwd adapter command',
        );
        await client.peer.request('session/prompt', {
          sessionId: untrustedSession.sessionId,
          prompt: [{ type: 'text', text: '/untrusted-project-prompt' }],
        });
        await vi.waitFor(() => expect(modelRequestBodies).toHaveLength(5));
        expect(JSON.stringify(modelRequestBodies[4])).toContain('Untrusted SDK prompt');
        await expect(
          readFile(untrustedProjectExtensionMarker, 'utf8'),
        ).resolves.toBe('loaded');
        expect(runtimeEnv.HOME).not.toBe(acpHome);
        expect(runtimeEnv.ENSEMBLE_PI_CLI_HOME).toBe(acpHome);
        expect(runtimeEnv.PI_CODING_AGENT_DIR).toBe(agentDir);
      },
      30_000,
    );

    it(
      'applies model and thought level through the pinned adapter on session/new and session/load without an LLM call',
      async () => {
        tempRoot = await mkdtemp(
          join(tmpdir(), 'ensemble-pi-acp-model-reasoning-'),
        );
        const repoRootPath = join(tempRoot, 'repo');
        const userRoot = join(tempRoot, 'ensemble-user');
        const userHome = join(tempRoot, 'operator-home');
        const customAgentDir = join(tempRoot, 'custom-pi-agent');
        const binDir = join(tempRoot, 'bin');
        const eventsPath = join(tempRoot, 'pi-events.jsonl');
        const fakePiPath = join(tempRoot, 'fake-pi');
        const fakePiSourcePath = join(tempRoot, 'fake-pi.mjs');
        const configuredSessionDir = join(tempRoot, 'configured-pi-sessions');
        const adapterStderrLines: string[] = [];
        vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
        vi.stubEnv('HOME', userHome);
        vi.stubEnv('USERPROFILE', userHome);
        await Promise.all([
          mkdir(repoRootPath, { recursive: true }),
          mkdir(join(userHome, '.ssh'), { recursive: true, mode: 0o700 }),
          mkdir(join(userHome, '.config', 'gh'), {
            recursive: true,
            mode: 0o700,
          }),
          mkdir(binDir, { recursive: true }),
          mkdir(customAgentDir, { recursive: true }),
          mkdir(configuredSessionDir, { recursive: true }),
        ]);
        const repoRoot = await realpath(repoRootPath);
        await writeFile(
          join(customAgentDir, 'settings.json'),
          JSON.stringify({
            defaultThinkingLevel: 'medium',
            enableSkillCommands: true,
            sessionDir: configuredSessionDir,
          }),
        );
        await Promise.all([
          writeFile(
            join(userHome, '.gitconfig'),
            '[user]\n  name = Fixture Developer\n  email = fixture@example.invalid\n',
            { mode: 0o600 },
          ),
          writeFile(
            join(userHome, '.ssh', 'config'),
            'Host ensemble-fixture\n  HostName git.example.invalid\n  User fixture-user\n  Port 2222\n',
            { mode: 0o600 },
          ),
          writeFile(
            join(userHome, '.config', 'gh', 'config.yml'),
            'version: 1\ngit_protocol: ssh\n',
            { mode: 0o600 },
          ),
        ]);
        await writeFile(
          join(customAgentDir, 'auth.json'),
          '{"fixture":"credential-path-probe"}\n',
        );
        const listedSessionId = 'shared-agent-session';
        await writeFile(
          join(configuredSessionDir, 'shared-session.jsonl'),
          [
            JSON.stringify({
              type: 'session',
              version: 3,
              id: listedSessionId,
              timestamp: new Date().toISOString(),
              cwd: repoRoot,
            }),
            JSON.stringify({
              type: 'message',
              id: 'shared-user',
              parentId: null,
              timestamp: new Date().toISOString(),
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'shared session title' }],
                timestamp: Date.now(),
              },
            }),
          ].join('\n') + '\n',
        );
        await symlink(process.execPath, join(binDir, 'node'));
        await writeFile(
          fakePiSourcePath,
          [
            "import { spawnSync } from 'node:child_process';",
            "import { appendFileSync, existsSync, writeFileSync } from 'node:fs';",
            "import { join } from 'node:path';",
            'const eventsPath = process.env.PI_ACP_ADAPTER_TEST_EVENTS;',
            'const sessionFlag = process.argv.indexOf("--session");',
            'const sessionFile = sessionFlag >= 0',
            '  ? process.argv[sessionFlag + 1]',
            '  : process.env.PI_ACP_ADAPTER_TEST_SESSION_FILE;',
            'const sessionId = process.env.PI_ACP_ADAPTER_TEST_SESSION_ID ?? "pi-acp-integration-session";',
            "let model = { provider: 'openai', id: 'baseline-model' };",
            "let thinkingLevel = 'medium';",
            'if (!existsSync(sessionFile)) writeFileSync(sessionFile, [',
            '  JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd: process.cwd() }),',
            '  JSON.stringify({ type: "message", id: "fixture-user", parentId: null, timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "builtin fixture user message" }], timestamp: Date.now() } }),',
            '  JSON.stringify({ type: "message", id: "fixture-assistant", parentId: "fixture-user", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: "builtin fixture assistant message" }], timestamp: Date.now() } }),',
            '].join("\\n") + "\\n");',
            'function record(event) {',
            "  appendFileSync(eventsPath, JSON.stringify({ argv: process.argv.slice(2), ...event }) + '\\n');",
            '}',
            'function runCommand(command, args) {',
            '  const result = spawnSync(command, args, { encoding: "utf8" });',
            '  if (result.error || result.status !== 0) {',
            '    throw new Error(`${command} failed: ${result.error?.message ?? result.stderr ?? result.status}`);',
            '  }',
            '  return result.stdout.trim();',
            '}',
            'function readShellConfig() {',
            '  const gitUser = runCommand("git", ["config", "--global", "user.name"]);',
            '  const sshConfigPath = join(process.env.HOME ?? "", ".ssh", "config");',
            '  const sshConfig = runCommand("ssh", ["-F", sshConfigPath, "-G", "ensemble-fixture"]);',
            '  const sshHost = sshConfig.split("\\n").find((line) => line.startsWith("hostname "))?.slice("hostname ".length);',
            '  const sshPort = sshConfig.split("\\n").find((line) => line.startsWith("port "))?.slice("port ".length);',
            '  const ghGitProtocol = runCommand("gh", ["config", "get", "git_protocol"]);',
            '  return { gitUser, sshHost, sshPort, ghGitProtocol };',
            '}',
            'record({ type: "shell-config", home: process.env.HOME ?? null, userprofile: process.env.USERPROFILE ?? null, ...readShellConfig() });',
            'function reply(request, data = {}) {',
            '  process.stdout.write(JSON.stringify({ type: "response", id: request.id, success: true, data }) + "\\n");',
            '}',
            'process.stdin.setEncoding("utf8");',
            'let pending = "";',
            'process.stdin.on("data", (chunk) => {',
            '  pending += chunk;',
            '  for (;;) {',
            '    const newline = pending.indexOf("\\n");',
            '    if (newline < 0) break;',
            '    const line = pending.slice(0, newline);',
            '    pending = pending.slice(newline + 1);',
            '    if (!line.trim()) continue;',
            '    const request = JSON.parse(line);',
            '    record({',
            '      type: request.type,',
            '      model,',
            '      thinkingLevel,',
            '      home: process.env.HOME ?? null,',
            '      userprofile: process.env.USERPROFILE ?? null,',
            '      piAgentDir: process.env.PI_CODING_AGENT_DIR ?? null,',
            '      permissionExtensionEnv: process.env.ENSEMBLE_PI_PERMISSION_EXTENSION ?? null,',
            '      sandboxExtensionEnv: process.env.ENSEMBLE_PI_SANDBOX_EXTENSION ?? null,',
            '      judgeExtensionEnv: process.env.ENSEMBLE_PI_JUDGE_EXTENSION ?? null,',
            '      piAuthExists: process.env.PI_CODING_AGENT_DIR ? existsSync(join(process.env.PI_CODING_AGENT_DIR, "auth.json")) : false,',
            '    });',
            '    switch (request.type) {',
            '      case "get_state":',
            '        reply(request, { sessionId, sessionFile, model, thinkingLevel });',
            '        break;',
            '      case "get_available_models":',
            '        reply(request, { models: [',
            '          { provider: "openai", id: "baseline-model", name: "Baseline" },',
            '          { provider: "openai", id: "target-model", name: "Target" },',
            '        ] });',
            '        break;',
            '      case "get_available_thinking_levels":',
            '        reply(request, { levels: ["low", "medium", "high"] });',
            '        break;',
            '      case "set_model":',
            '        model = { provider: request.provider, id: request.modelId };',
            '        record({ type: "set_model_applied", model });',
            '        reply(request, { model });',
            '        break;',
            '      case "set_thinking_level":',
            '        thinkingLevel = request.level;',
            '        record({ type: "set_thinking_level_applied", thinkingLevel });',
            '        reply(request, { thinkingLevel });',
            '        break;',
            '      case "get_messages":',
            '        reply(request, { messages: [] });',
            '        break;',
            '      case "get_commands":',
            '        reply(request, { commands: [] });',
            '        break;',
            '      default:',
            '        reply(request);',
            '    }',
            '  }',
            '});',
            '',
          ].join('\n'),
        );
        await writeFile(
          fakePiPath,
          `#!/usr/bin/env node\nimport(${JSON.stringify(fakePiSourcePath)});\n`,
        );
        await chmod(fakePiPath, 0o755);

        // Keep the runtime's user-scoped logs inside this test's temporary tree.
        vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
        const model = 'openai/target-model';
        const resolved = configurePiWorkerRuntime(
          resolveSpawn('pi', model, 'builtin'),
          {
            repoRoot,
            issueNumber: 1,
            workerName: 'integration',
            agentDir: customAgentDir,
          },
        );
        const paths = resolveEnsemblePaths({
          repoRoot,
          piAgentDir: customAgentDir,
        });
        const legacyPaths = resolveEnsemblePaths({ repoRoot });
        const workerStorageParent = join(customAgentDir, 'worker');
        await mkdir(workerStorageParent, {
          recursive: true,
          mode: 0o755,
        });
        await chmod(workerStorageParent, 0o755);
        const workerHome = paths.piWorkerDir('integration', 1);
        const legacyWorkerHome =
          legacyPaths.legacyPiWorkerDir('integration');
        const sessionMapPaths = resolvePiAcpSessionMapPaths(workerHome);
        const issueTwoResolved = configurePiWorkerRuntime(
          resolveSpawn('pi', model, 'builtin'),
          {
            repoRoot,
            issueNumber: 2,
            workerName: 'integration',
            agentDir: customAgentDir,
          },
        );
        const issueTwoWorkerHome = paths.piWorkerDir('integration', 2);
        const issueTwoSessionMapPaths =
          resolvePiAcpSessionMapPaths(issueTwoWorkerHome);
        const sessionFile = join(
          resolved.env!.PI_CODING_AGENT_SESSION_DIR!,
          'test-session.jsonl',
        );
        const issueTwoSessionFile = join(
          issueTwoResolved.env!.PI_CODING_AGENT_SESSION_DIR!,
          'test-session.jsonl',
        );
        const issueTwoCwdPath = join(tempRoot, 'issue-two-worktree');
        await Promise.all([
          mkdir(resolved.env!.PI_CODING_AGENT_SESSION_DIR!, {
            recursive: true,
          }),
          mkdir(issueTwoResolved.env!.PI_CODING_AGENT_SESSION_DIR!, {
            recursive: true,
          }),
          mkdir(issueTwoCwdPath, { recursive: true }),
        ]);
        const issueTwoCwd = await realpath(issueTwoCwdPath);
        const spawnOptions = resolvedAcpSpawnToOptions(
          finalizeResolvedAcpSpawn(resolved),
        );
        const issueTwoSpawnOptions = resolvedAcpSpawnToOptions(
          finalizeResolvedAcpSpawn(issueTwoResolved),
        );
        const legacyWorkerHomeForResume = legacyPaths.piWorkerDir(
          'integration',
          1,
        );
        const legacySessionMapPaths = resolvePiAcpSessionMapPaths(
          legacyWorkerHomeForResume,
          legacyWorkerHome,
        );
        const searchPath = [binDir, process.env.PATH]
          .filter((entry): entry is string => Boolean(entry))
          .join(delimiter);
        const isolatedEnv: NodeJS.ProcessEnv = {
          ENSEMBLE_PI_BUILTIN_RUNTIME:
            spawnOptions.env?.ENSEMBLE_PI_BUILTIN_RUNTIME,
          ENSEMBLE_PI_CLI_HOME: spawnOptions.env?.ENSEMBLE_PI_CLI_HOME,
          ENSEMBLE_PI_CLI_USERPROFILE:
            spawnOptions.env?.ENSEMBLE_PI_CLI_USERPROFILE,
          ENSEMBLE_PI_CLI_NODE: spawnOptions.env?.ENSEMBLE_PI_CLI_NODE,
          ENSEMBLE_PI_CLI_EXECUTABLE: fakePiPath,
          ENSEMBLE_PI_PERMISSION_EXTENSION:
            spawnOptions.env?.ENSEMBLE_PI_PERMISSION_EXTENSION,
          ENSEMBLE_PI_SANDBOX_EXTENSION:
            spawnOptions.env?.ENSEMBLE_PI_SANDBOX_EXTENSION,
          ENSEMBLE_PI_JUDGE_EXTENSION:
            spawnOptions.env?.ENSEMBLE_PI_JUDGE_EXTENSION,
          HOME: spawnOptions.env?.HOME,
          USERPROFILE: spawnOptions.env?.USERPROFILE,
          PATH: searchPath,
          PI_CODING_AGENT_DIR: spawnOptions.env?.PI_CODING_AGENT_DIR,
          PI_CODING_AGENT_SESSION_DIR:
            spawnOptions.env?.PI_CODING_AGENT_SESSION_DIR,
          ENSEMBLE_PI_LEGACY_WORKER_HOME:
            spawnOptions.env?.ENSEMBLE_PI_LEGACY_WORKER_HOME,
          PI_ACP_PI_COMMAND: spawnOptions.env?.PI_ACP_PI_COMMAND,
          ENSEMBLE_USER_ROOT: userRoot,
          // Force the normal HOME-based fallback for `gh`; this proves the
          // wrapper restores HOME instead of relying on a separately pinned
          // config directory.
          XDG_CONFIG_HOME: '',
          GH_CONFIG_DIR: '',
          PI_ACP_ADAPTER_TEST_EVENTS: eventsPath,
          PI_ACP_ADAPTER_TEST_SESSION_FILE: sessionFile,
          PI_ACP_ADAPTER_TEST_SESSION_ID:
            'pi-acp-integration-session-issue-1',
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
        };
        const issueTwoIsolatedEnv: NodeJS.ProcessEnv = {
          ...isolatedEnv,
          HOME: issueTwoSpawnOptions.env?.HOME,
          USERPROFILE: issueTwoSpawnOptions.env?.USERPROFILE,
          PI_CODING_AGENT_SESSION_DIR:
            issueTwoSpawnOptions.env?.PI_CODING_AGENT_SESSION_DIR,
          ENSEMBLE_PI_LEGACY_WORKER_HOME:
            issueTwoSpawnOptions.env?.ENSEMBLE_PI_LEGACY_WORKER_HOME,
          PI_ACP_ADAPTER_TEST_SESSION_FILE: issueTwoSessionFile,
          PI_ACP_ADAPTER_TEST_SESSION_ID:
            'pi-acp-integration-session-issue-2',
        };

        const createResumeClientConfig = (input: {
          issueNumber: number;
          sessionId: string;
          cwd: string;
          sessionFile: string;
          workerHome?: string;
        }) => {
          const resumeResolved = configurePiWorkerRuntime(
            resolveSpawn('pi', model, 'builtin'),
            {
              repoRoot,
              issueNumber: input.issueNumber,
              workerName: 'integration',
              agentDir: customAgentDir,
              ...(input.workerHome
                ? { workerHome: input.workerHome }
                : {}),
              resumeSessionId: input.sessionId,
              resumeCwd: input.cwd,
            },
          );
          const resumeSpawnOptions = resolvedAcpSpawnToOptions(
            finalizeResolvedAcpSpawn(resumeResolved),
          );
          return {
            spawnOptions: resumeSpawnOptions,
            env: {
              ...isolatedEnv,
              HOME: resumeSpawnOptions.env?.HOME,
              USERPROFILE: resumeSpawnOptions.env?.USERPROFILE,
              PI_CODING_AGENT_DIR:
                resumeSpawnOptions.env?.PI_CODING_AGENT_DIR,
              PI_CODING_AGENT_SESSION_DIR:
                resumeSpawnOptions.env?.PI_CODING_AGENT_SESSION_DIR,
              ENSEMBLE_PI_WORKER_STORAGE_ROOT:
                resumeSpawnOptions.env?.ENSEMBLE_PI_WORKER_STORAGE_ROOT,
              ENSEMBLE_PI_WORKER_STORAGE_PARENT:
                resumeSpawnOptions.env?.ENSEMBLE_PI_WORKER_STORAGE_PARENT,
              ENSEMBLE_PI_LEGACY_WORKER_HOME:
                resumeSpawnOptions.env?.ENSEMBLE_PI_LEGACY_WORKER_HOME,
              ENSEMBLE_PI_RESUME_SESSION_ID:
                resumeSpawnOptions.env?.ENSEMBLE_PI_RESUME_SESSION_ID,
              ENSEMBLE_PI_RESUME_CWD:
                resumeSpawnOptions.env?.ENSEMBLE_PI_RESUME_CWD,
              PI_ACP_ADAPTER_TEST_SESSION_FILE: input.sessionFile,
              PI_ACP_ADAPTER_TEST_SESSION_ID: input.sessionId,
            } satisfies NodeJS.ProcessEnv,
          };
        };

        const startClient = async (
          clientSpawnOptions = spawnOptions,
          clientEnv = isolatedEnv,
        ) => {
          const client = await spawnAcpProcess({
            ...clientSpawnOptions,
            cwd: repoRoot,
            env: clientEnv,
            onProcessStdioLine: ({ line }) => adapterStderrLines.push(line),
          });
          clients.add(client);
          await client.connect();
          return client;
        };

        // Different Issues can run same-named workers at the same time. Their
        // upstream adapters must not read-modify-write the same session map.
        const [createdClient, issueTwoClient] = await Promise.all([
          startClient(),
          startClient(issueTwoSpawnOptions, issueTwoIsolatedEnv),
        ]);
        const [sessionId, issueTwoSessionId] = await Promise.all([
          createdClient.newSession(repoRoot),
          issueTwoClient.newSession(issueTwoCwd),
        ]);
        const issueOneResume = createResumeClientConfig({
          issueNumber: 1,
          sessionId,
          cwd: repoRoot,
          sessionFile,
        });
        const issueTwoResume = createResumeClientConfig({
          issueNumber: 2,
          sessionId: issueTwoSessionId,
          cwd: issueTwoCwd,
          sessionFile: issueTwoSessionFile,
        });
        const legacyResume = createResumeClientConfig({
          issueNumber: 1,
          sessionId,
          cwd: repoRoot,
          sessionFile,
          workerHome: legacyWorkerHomeForResume,
        });
        let sessionList: {
          sessions: Array<{ sessionId: string; title?: string | null }>;
        };
        try {
          sessionList = (await createdClient.peer.request(
            'session/list',
            {},
          )) as typeof sessionList;
        } catch (error) {
          throw new Error(
            `builtin pi-acp session/list failed:\n${adapterStderrLines.join('\n')}`,
            { cause: error },
          );
        }
        expect(sessionList.sessions).toContainEqual(
          expect.objectContaining({
            sessionId: listedSessionId,
            title: 'shared session title',
          }),
        );
        expect(
          sessionList.sessions.map((session) => session.sessionId),
        ).not.toContain(sessionId);
        await Promise.all([
          createdClient.close(),
          issueTwoClient.close(),
        ]);
        clients.delete(createdClient);
        clients.delete(issueTwoClient);

        const createdMap = JSON.parse(
          await readFile(sessionMapPaths.upstreamPath, 'utf8'),
        ) as {
          sessions: Record<string, { sessionFile: string }>;
        };
        const issueTwoMap = JSON.parse(
          await readFile(issueTwoSessionMapPaths.upstreamPath, 'utf8'),
        ) as {
          sessions: Record<string, { sessionFile: string }>;
        };
        expect(createdMap.sessions[sessionId]?.sessionFile).toBe(sessionFile);
        expect(Object.keys(createdMap.sessions)).toEqual([sessionId]);
        expect(issueTwoMap.sessions[issueTwoSessionId]?.sessionFile).toBe(
          issueTwoSessionFile,
        );
        expect(Object.keys(issueTwoMap.sessions)).toEqual([issueTwoSessionId]);
        expect(issueTwoSessionMapPaths.upstreamPath).not.toBe(
          sessionMapPaths.upstreamPath,
        );
        expect(issueTwoSessionFile).not.toBe(sessionFile);
        expect(resolved.env?.HOME).toBe(workerHome);
        expect(resolved.env?.USERPROFILE).toBe(workerHome);
        expect(resolved.env?.PI_CODING_AGENT_DIR).toBe(customAgentDir);
        expect(resolved.env?.PI_CODING_AGENT_SESSION_DIR).toBe(
          paths.piWorkerSessionsDir('integration', 1),
        );
        expect(resolved.env?.ENSEMBLE_PI_CLI_HOME).toBe(userHome);
        expect(resolved.env?.PI_ACP_PI_COMMAND).not.toBe(fakePiPath);
        expect(resolved.env).not.toHaveProperty('PI_ACP_SESSION_MAP_PATH');

        for (const [path, expectedMode] of [
          [workerStorageParent, 0o700],
          [paths.piWorkerRoot, 0o700],
          [workerHome, 0o700],
          [dirname(workerHome), 0o700],
          [join(workerHome, 'sessions'), 0o700],
          [dirname(sessionMapPaths.upstreamPath), 0o700],
          [issueTwoWorkerHome, 0o700],
          [dirname(issueTwoWorkerHome), 0o700],
          [join(issueTwoWorkerHome, 'sessions'), 0o700],
          [dirname(issueTwoSessionMapPaths.upstreamPath), 0o700],
          [sessionFile, 0o600],
          [issueTwoSessionFile, 0o600],
          [sessionMapPaths.upstreamPath, 0o600],
          [issueTwoSessionMapPaths.upstreamPath, 0o600],
        ] as const) {
          expect((await stat(path)).mode & 0o777, path).toBe(expectedMode);
        }

        // The old builtin layout stored its map directly in the worker root.
        // Exercise wrapper migration before loading the just-created session.
        await rename(sessionMapPaths.upstreamPath, sessionMapPaths.legacyPath);
        const legacyMapContents = await readFile(
          sessionMapPaths.legacyPath,
          'utf8',
        );
        const loadedClient = await startClient(
          issueOneResume.spawnOptions,
          issueOneResume.env,
        );
        await loadedClient.loadSession(sessionId, repoRoot);
        await loadedClient.close();
        clients.delete(loadedClient);
        await expect(
          readFile(sessionMapPaths.legacyPath, 'utf8'),
        ).resolves.toBe(legacyMapContents);
        const migratedMap = JSON.parse(
          await readFile(sessionMapPaths.upstreamPath, 'utf8'),
        ) as {
          sessions: Record<
            string,
            { sessionId: string; cwd: string; sessionFile: string }
          >;
        };
        expect(migratedMap.sessions[sessionId]).toMatchObject({
          sessionId,
          cwd: repoRoot,
          sessionFile,
        });

        // Sessions created before Issue-scoped storage used one shared map
        // and transcript directory per repository/worker. Verify that the
        // wrapper copies that map and can still load its original transcript.
        const legacySharedMapPaths =
          resolvePiAcpSessionMapPaths(legacyWorkerHome);
        const legacyTranscriptPath = join(
          legacyWorkerHome,
          'sessions',
          'legacy-shared-session.jsonl',
        );
        await mkdir(dirname(legacyTranscriptPath), { recursive: true });
        await writeFile(
          legacyTranscriptPath,
          await readFile(sessionFile),
        );
        const legacySharedMapContents = JSON.stringify({
          version: 1,
          sessions: {
            [sessionId]: {
              sessionId,
              cwd: repoRoot,
              sessionFile: legacyTranscriptPath,
            },
          },
        });
        await mkdir(dirname(legacySharedMapPaths.upstreamPath), {
          recursive: true,
        });
        await writeFile(
          legacySharedMapPaths.upstreamPath,
          legacySharedMapContents,
        );
        await rm(sessionMapPaths.upstreamPath, { force: true });
        await rm(sessionMapPaths.legacyPath, { force: true });

        await rm(legacySessionMapPaths.upstreamPath, { force: true });
        await rm(legacySessionMapPaths.legacyPath, { force: true });
        const preIssueLoadedClient = await startClient(
          legacyResume.spawnOptions,
          legacyResume.env,
        );
        await preIssueLoadedClient.loadSession(sessionId, repoRoot);
        await preIssueLoadedClient.close();
        clients.delete(preIssueLoadedClient);
        await expect(
          readFile(legacySharedMapPaths.upstreamPath, 'utf8'),
        ).resolves.toBe(legacySharedMapContents);
        const preIssueMigratedMap = JSON.parse(
          await readFile(legacySessionMapPaths.upstreamPath, 'utf8'),
        ) as {
          sessions: Record<
            string,
            { sessionId: string; cwd: string; sessionFile: string }
          >;
        };
        expect(preIssueMigratedMap.sessions[sessionId]).toMatchObject({
          sessionId,
          cwd: repoRoot,
          sessionFile: legacyTranscriptPath,
        });

        const issueTwoLoadedClient = await startClient(
          issueTwoResume.spawnOptions,
          issueTwoResume.env,
        );
        await issueTwoLoadedClient.loadSession(issueTwoSessionId, issueTwoCwd);
        await issueTwoLoadedClient.close();
        clients.delete(issueTwoLoadedClient);

        const events = parseJsonLines(await readFile(eventsPath, 'utf8'));
        expect(
          events.filter(
            (event) =>
              event.type === 'set_model_applied' &&
              (event.model as Record<string, unknown> | undefined)?.id ===
                'target-model',
          ),
        ).toHaveLength(5);
        expect(
          events.filter(
            (event) =>
              event.type === 'set_thinking_level_applied' &&
              event.thinkingLevel === 'high',
          ),
        ).toHaveLength(5);
        const resumedPiProcesses = events.filter((event) => {
          const argv = event.argv as string[] | undefined;
          const sessionFlag = argv?.indexOf('--session') ?? -1;
          return (
            event.type === 'get_state' &&
            sessionFlag >= 0 &&
            argv?.[sessionFlag + 1] === sessionFile
          );
        });
        expect(resumedPiProcesses).not.toHaveLength(0);
        expect(
          new Set(resumedPiProcesses.map((event) => JSON.stringify(event.argv)))
            .size,
        ).toBe(1);
        expect(resolved.env?.PI_CODING_AGENT_DIR).toBe(
          customAgentDir,
        );
        expect(sessionFile).toBe(
          join(
            resolved.env!.PI_CODING_AGENT_SESSION_DIR!,
            'test-session.jsonl',
          ),
        );
        expect(
          JSON.parse(
            await readFile(join(customAgentDir, 'settings.json'), 'utf8'),
          ),
        ).toMatchObject({
          defaultThinkingLevel: 'medium',
          enableSkillCommands: true,
        });
        const piProcessEvents = parseJsonLines(await readFile(eventsPath, 'utf8'))
          .filter((event) => event.type === 'get_state');
        expect(piProcessEvents.length).toBeGreaterThan(0);
        for (const event of piProcessEvents) {
          expect((event.argv as string[]).slice(0, 6)).toEqual([
            '-e',
            resolved.env!.ENSEMBLE_PI_SANDBOX_EXTENSION,
            '-e',
            resolved.env!.ENSEMBLE_PI_JUDGE_EXTENSION,
            '-e',
            resolved.env!.ENSEMBLE_PI_PERMISSION_EXTENSION,
          ]);
          expect(event.sandboxExtensionEnv).toBeNull();
          expect(event.judgeExtensionEnv).toBeNull();
          expect(event.permissionExtensionEnv).toBeNull();
          expect(event.home).toBe(userHome);
          expect(event.userprofile).toBe(userHome);
          expect(event.piAgentDir).toBe(customAgentDir);
          expect(event.piAuthExists).toBe(true);
        }
        const shellConfigEvents = events.filter(
          (event) => event.type === 'shell-config',
        );
        expect(shellConfigEvents).toHaveLength(5);
        for (const event of shellConfigEvents) {
          expect(event.home).toBe(userHome);
          expect(event.userprofile).toBe(userHome);
          expect(event.gitUser).toBe('Fixture Developer');
          expect(event.sshHost).toBe('git.example.invalid');
          expect(event.sshPort).toBe('2222');
          expect(event.ghGitProtocol).toBe('ssh');
        }

        // Simulate a stopped worker whose session map was lost but transcript
        // remains. A builtin resume must fail visibly without creating a new
        // Pi session or changing the saved session identifier.
        await rm(legacySharedMapPaths.upstreamPath, { force: true });
        await rm(sessionMapPaths.upstreamPath, { force: true });
        await rm(sessionMapPaths.legacyPath, { force: true });
        await expect(readFile(sessionFile, 'utf8')).resolves.toContain(
          'builtin fixture user message',
        );

        const issueUrl = 'https://github.com/org/repo/issues/1';
        await expect(
          attachWorker({
            name: 'integration',
            issueUrl,
            kind: 'implementer',
            sessionState: {} as never,
            worktree: {
              path: repoRoot,
              branch: 'ensemble/issue-1',
              issue: {
                owner: 'org',
                repo: 'repo',
                number: 1,
                url: issueUrl,
              },
              inRepo: false,
            },
            resumeAcpSessionId: sessionId,
            currentAcpSpawn: {
              preset: 'pi',
              command: 'pi-acp',
              args: [],
              piRuntime: 'builtin',
            },
            spawn: {
              command: spawnOptions.command,
              args: spawnOptions.args,
              env: isolatedEnv,
            },
            connectAcp: async ({ cwd, spawn }) =>
              AcpBridge.connect({
                ...spawn,
                cwd,
                env: isolatedEnv,
              }),
          }),
        ).rejects.toThrow(
          /could not resume builtin Pi ACP session.*Refusing to start a new session without the saved context/u,
        );

        await expect(
          readFile(sessionMapPaths.upstreamPath, 'utf8'),
        ).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(
          readFile(sessionMapPaths.legacyPath, 'utf8'),
        ).rejects.toMatchObject({ code: 'ENOENT' });
      },
      30_000,
    );
  },
);

describe.skipIf(process.platform === 'win32')(
  'fork pi-acp BYO compatibility integration',
  () => {
    let tempRoot = '';
    const clients = new Set<Awaited<ReturnType<typeof spawnAcpProcess>>>();

    afterEach(async () => {
      await Promise.all([...clients].map((client) => client.close()));
      clients.clear();
      vi.unstubAllEnvs();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
      tempRoot = '';
    });

    it(
      'keeps Pi CLI PATH and HOME session-map storage for session/new and session/load',
      async () => {
        tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-pi-acp-byo-'));
        const homeRoot = join(tempRoot, 'home');
        const binDir = join(tempRoot, 'bin');
        const eventsPath = join(tempRoot, 'pi-events.jsonl');
        const fakePiPath = join(binDir, 'pi');
        const fakePiSourcePath = join(tempRoot, 'fake-pi.mjs');
        const sessionFile = join(
          homeRoot,
          '.pi',
          'agent',
          'sessions',
          'byo-session.jsonl',
        );
        await Promise.all([
          mkdir(homeRoot, { recursive: true }),
          mkdir(binDir, { recursive: true }),
        ]);
        await symlink(process.execPath, join(binDir, 'node'));
        await writeFile(
          fakePiSourcePath,
          [
            "import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';",
            "import { dirname } from 'node:path';",
            'const eventsPath = process.env.PI_ACP_ADAPTER_TEST_EVENTS;',
            'const sessionFile = process.env.PI_ACP_ADAPTER_TEST_SESSION_FILE;',
            "const sessionId = 'byo-session';",
            'mkdirSync(dirname(sessionFile), { recursive: true });',
            'if (!existsSync(sessionFile)) {',
            '  writeFileSync(sessionFile, JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd: process.cwd() }) + "\\n");',
            '}',
            'function reply(request, data = {}) {',
            '  process.stdout.write(JSON.stringify({ type: "response", id: request.id, success: true, data }) + "\\n");',
            '}',
            'process.stdin.setEncoding("utf8");',
            'let pending = "";',
            'process.stdin.on("data", (chunk) => {',
            '  pending += chunk;',
            '  for (;;) {',
            '    const newline = pending.indexOf("\\n");',
            '    if (newline < 0) break;',
            '    const line = pending.slice(0, newline);',
            '    pending = pending.slice(newline + 1);',
            '    if (!line.trim()) continue;',
            '    const request = JSON.parse(line);',
            '    appendFileSync(eventsPath, JSON.stringify({',
            '      type: request.type,',
            '      argv: process.argv.slice(2),',
            '      home: process.env.HOME ?? null,',
            '      piAgentDir: process.env.PI_CODING_AGENT_DIR ?? null,',
            '      piSessionDir: process.env.PI_CODING_AGENT_SESSION_DIR ?? null,',
            '    }) + "\\n");',
            '    switch (request.type) {',
            '      case "get_state":',
            '        reply(request, { sessionId, sessionFile, model: { provider: "openai", id: "fixture" }, thinkingLevel: "medium" });',
            '        break;',
            '      case "get_available_models":',
            '        reply(request, { models: [{ provider: "openai", id: "fixture", name: "Fixture" }] });',
            '        break;',
            '      case "get_available_thinking_levels":',
            '        reply(request, { levels: ["low", "medium", "high"] });',
            '        break;',
            '      case "get_commands":',
            '        reply(request, { commands: [] });',
            '        break;',
            '      case "get_messages":',
            '        reply(request, { messages: [] });',
            '        break;',
            '      default:',
            '        reply(request);',
            '    }',
            '  }',
            '});',
            '',
          ].join('\n'),
        );
        await writeFile(
          fakePiPath,
          `#!/usr/bin/env node\nimport(${JSON.stringify(fakePiSourcePath)});\n`,
        );
        await chmod(fakePiPath, 0o755);

        const searchPath = [binDir, process.env.PATH]
          .filter((entry): entry is string => Boolean(entry))
          .join(delimiter);
        vi.stubEnv('PATH', searchPath);
        const resolved = resolveWorkerAcpSpawn({
          defaultOptions: { defaultAcpCli: 'pi', env: {} },
        });
        expect(resolved.piRuntime).toBeUndefined();
        expect(resolved.env).toBeUndefined();
        const spawnOptions = resolvedAcpSpawnToOptions(
          finalizeResolvedAcpSpawn(resolved),
        );
        const isolatedEnv: NodeJS.ProcessEnv = {
          HOME: homeRoot,
          USERPROFILE: homeRoot,
          PATH: searchPath,
          PI_ACP_ADAPTER_TEST_EVENTS: eventsPath,
          PI_ACP_ADAPTER_TEST_SESSION_FILE: sessionFile,
        };

        const startClient = async () => {
          const client = await spawnAcpProcess({
            ...spawnOptions,
            cwd: tempRoot,
            env: isolatedEnv,
          });
          clients.add(client);
          await client.connect();
          return client;
        };

        const createdClient = await startClient();
        const sessionId = await createdClient.newSession(tempRoot);
        await createdClient.close();
        clients.delete(createdClient);
        const sessionMapPath = join(
          homeRoot,
          '.pi',
          'pi-acp',
          'session-map.json',
        );
        const sessionMap = JSON.parse(await readFile(sessionMapPath, 'utf8')) as {
          sessions: Record<string, { sessionFile: string }>;
        };
        expect(sessionMap.sessions[sessionId]?.sessionFile).toBe(sessionFile);

        const loadedClient = await startClient();
        await loadedClient.loadSession(sessionId, tempRoot);
        await loadedClient.close();
        clients.delete(loadedClient);

        const piEvents = parseJsonLines(await readFile(eventsPath, 'utf8'));
        const stateEvents = piEvents.filter((event) => event.type === 'get_state');
        expect(stateEvents.length).toBeGreaterThan(0);
        for (const event of stateEvents) {
          expect(event.home).toBe(homeRoot);
          expect(event.piAgentDir).toBeNull();
          expect(event.piSessionDir).toBeNull();
        }
        expect(
          stateEvents.some((event) =>
            (event.argv as string[] | undefined)?.includes('--session'),
          ),
        ).toBe(true);
      },
      30_000,
    );
  },
);
