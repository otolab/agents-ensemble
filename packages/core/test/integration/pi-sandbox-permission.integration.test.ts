import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import {
  resolveWorkerAcpSpawn,
  resolvedAcpSpawnToOptions,
} from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { createResolvePermissionTool } from '../../src/permission/resolve-permission-tool.js';
import { ConductorInbox } from '../../src/runtime/conductor-inbox.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

const provider = 'sandbox-fixture';
const model = 'sandbox-model';
const require = createRequire(import.meta.url);
const sandboxEntry = join(
  dirname(require.resolve('@yuru7/pi-sandbox/package.json')),
  'index.ts',
);

describe.skipIf(process.platform === 'win32')(
  'real pi-sandbox approval through ACP',
  () => {
    let root = '';
    let server: Server | undefined;
    let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;

    afterEach(async () => {
      const resources = { client, server, root };
      client = undefined;
      server = undefined;
      root = '';
      await cleanupPiPermissionResources(resources);
    });

    it.each([
      { choice: 'Allow once', granted: true, decision: 'select' },
      { choice: 'Deny', granted: false, decision: 'select' },
      { choice: 'Allow once', granted: true, decision: 'allow' },
      { choice: 'Deny', granted: false, decision: 'deny' },
    ])('$decision resolves $choice in the real directory grant', async ({ choice, granted, decision }) => {
      root = await mkdtemp(join(process.cwd(), '.pi-sandbox-994-'));
      const cwd = join(root, 'work');
      const outside = join(root, 'outside');
      const marker = join(outside, 'marker.txt');
      const agentDir = join(root, 'agent');
      const home = join(root, 'home');
      const tmp = join(root, 'tmp');
      const permissionDir = join(agentDir, 'extensions', 'pi-permission-system');
      const reviewProbe = join(root, 'review-probe.mjs');
      const reviewCalls = join(root, 'review-calls.txt');
      await Promise.all([
        mkdir(cwd, { recursive: true }),
        mkdir(outside, { recursive: true }),
        mkdir(home, { recursive: true }),
        mkdir(tmp, { recursive: true }),
        mkdir(permissionDir, { recursive: true }),
      ]);
      await writeFile(
        join(agentDir, 'pi-sandbox.json'),
        JSON.stringify({
          mode: 'workspace-write',
          includeGitRoot: false,
          approvalMode: 'human',
        }),
      );

      let requestCount = 0;
      const modelRequests: string[] = [];
      const calls = [
        { name: 'write', input: { path: marker, content: 'fixture-marker' } },
        {
          name: 'sandbox_grant_write',
          input: { path: outside, justification: 'Write the fixture marker.' },
        },
        { name: 'write', input: { path: marker, content: 'fixture-marker' } },
      ];
      server = createServer((request, response) => {
        void (async () => {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          modelRequests.push(body);
          const call = calls[requestCount++];
          const delta = call
            ? {
                tool_calls: [{
                  index: 0,
                  id: `fixture-${requestCount}`,
                  type: 'function',
                  function: {
                    name: call.name,
                    arguments: JSON.stringify(call.input),
                  },
                }],
              }
            : { content: 'fixture complete' };
          const chunk = {
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model,
            choices: [{ index: 0, delta, finish_reason: call ? null : 'stop' }],
          };
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.write(`data: ${JSON.stringify(chunk)}\n\n`);
          if (call) {
            response.write(`data: ${JSON.stringify({
              ...chunk,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            })}\n\n`);
          }
          response.end('data: [DONE]\n\n');
        })().catch(() => response.writeHead(500).end());
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('loopback bind failed');
      }

      await writeFile(join(agentDir, 'models.json'), JSON.stringify({
        providers: {
          [provider]: {
            api: 'openai-completions',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [{
              id: model,
              name: model,
              contextWindow: 16000,
              maxTokens: 1000,
              reasoning: false,
            }],
          },
        },
      }));
      // ModelRegistry.complete is the sandbox review entry point; ordinary worker model
      // streaming uses a separate path. Record calls without suppressing or altering them.
      await writeFile(reviewProbe, `import { writeFileSync } from 'node:fs';
export default function(pi) {
  pi.on('session_start', (_event, ctx) => {
    let calls = 0;
    const registry = ctx.modelRegistry;
    const original = registry.complete.bind(registry);
    writeFileSync(process.env.I1000_REVIEW_CALLS, '0');
    registry.complete = (...args) => {
      writeFileSync(process.env.I1000_REVIEW_CALLS, String(++calls));
      return original(...args);
    };
  });
}`);
      await writeFile(join(agentDir, 'settings.json'), JSON.stringify({
        apiKeys: { [provider]: 'fixture-not-a-credential' },
        extensions: [sandboxEntry, reviewProbe],
      }));

      const config = {
        acp: {
          pi: { runtime: 'builtin' },
          env: { HOME: home, USERPROFILE: home, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: '1' },
          models: { default: { model: `${provider}/${model}` } },
          tags: { default: 'default' },
        },
      } as EnsembleConfig;
      const resolved = configurePiWorkerRuntime(
        resolveWorkerAcpSpawn({
          modelTag: 'default',
          defaultOptions: { defaultAcpCli: 'pi', env: {}, config },
        }),
        { repoRoot: cwd, issueNumber: 994, workerName: 'fixture', agentDir },
      );
      const spawnOptions = resolvedAcpSpawnToOptions(
        finalizeResolvedAcpSpawn(resolved),
        {
          cwd,
          env: {
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            HOME: home,
            USERPROFILE: home,
            TMPDIR: tmp,
            NODE_DISABLE_COMPILE_CACHE: '1',
            I1000_REVIEW_CALLS: reviewCalls,
          },
        },
      );
      const inbox = new ConductorInbox();
      const pipeline = new PermissionPipeline({
        policy: { allowReadOnlyTools: false },
      });
      const tools = createResolvePermissionTool({ pipeline, inbox });
      const observed: string[] = [];
      const stderr: string[] = [];
      inbox.subscribe(async (message) => {
        if (message.type !== 'permission.request') return;
        const outcome = pipeline.evaluate(message.id, message.workerId, message.request);
        if (outcome.status === 'resolved') {
          inbox.fulfillPermission(message.id, outcome.decision);
          return;
        }
        const sandbox = message.request.options?.some((item) => item.name === 'Allow once');
        const desired = sandbox ? choice : 'Yes';
        const option = message.request.options?.find((item) => item.name === desired);
        if (!option) throw new Error(`Missing expected option: ${desired}`);
        const raw = message.request.raw as { toolCall?: { rawInput?: { title?: string } } };
        const title = raw.toolCall?.rawInput?.title ?? '';
        if (sandbox) {
          expect(title).toContain('Sandbox directory grant:');
          expect(existsSync(marker)).toBe(false);
          observed.push(`sandbox:grant:${desired}`);
        } else {
          expect(title).toContain('Permission Required');
          const tool = /tool\s*:\s*(\w+)/u.exec(title)?.[1];
          const surface = /surface\s*:\s*(\w+)/u.exec(title)?.[1] ?? 'tool';
          if (!tool) throw new Error(`Permission tool missing: ${title}`);
          observed.push(`permission:${tool}:${surface}`);
        }
        await tools.resolve_permission.execute({
          requestId: message.id,
          decision: sandbox ? decision : 'select',
          ...(!sandbox || decision === 'select' ? { optionId: option.optionId } : {}),
        });
      });

      client = await spawnAcpProcess({
        ...spawnOptions,
        permissionHandler: inbox.createPermissionHandler('fixture'),
        onProcessStdioLine: ({ line }) => stderr.push(line),
      });
      try {
        await client.connect();
      } catch (error) {
        await client.close();
        throw new Error(`ACP connect failed; exit=${client.childProcess?.exitCode}, signal=${client.childProcess?.signalCode}; stderr=${stderr.join('\n')}`, { cause: error });
      }
      const session = await client.newSession(cwd);
      const result = await client.prompt(session, 'Run the fixture tools.');
      expect(result.stopReason).toBe('end_turn');
      expect(observed).toEqual([
        'permission:write:external_directory_write', 'permission:write:tool',
        'permission:sandbox_grant_write:external_directory', 'permission:sandbox_grant_write:tool',
        `sandbox:grant:${choice}`,
        'permission:write:external_directory_write', 'permission:write:tool',
      ]);
      expect(pipeline.pending.size).toBe(0);
      expect(requestCount).toBe(4);
      expect(await readFile(reviewCalls, 'utf8')).toBe('0');
      // Each model response is the scripted worker loop, not an extra review-model call.
      expect(modelRequests[0]).toContain('Run the fixture tools.');
      for (let i = 1; i < modelRequests.length; i++) expect(modelRequests[i]).toContain(`fixture-${i}`);
      expect(modelRequests[1]).toContain('[sandbox: file access denied under workspace-write mode]');
      expect(JSON.parse(await readFile(join(permissionDir, 'config.json'), 'utf8'))).toEqual({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'] });
      expect(modelRequests.join('\n')).toContain(
        granted ? 'Granted write access' : 'the user rejected the directory grant',
      );
      expect(existsSync(marker)).toBe(granted);
    }, 30000);
  },
);
