import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { JsonRpcResponseError } from '../../src/acp/json-rpc-peer.js';
import { configurePiWorkerRuntime, resolveBundledPiCliPath } from '../../src/acp/pi-runtime.js';
import { resolveEnsemblePaths } from '../../src/ensemble-paths.js';
import {
  resolveWorkerAcpSpawn,
  resolvedAcpSpawnToOptions,
} from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import { createPiConductorAgentFactory } from '../../src/conductor/pi-conductor-agent.js';
import { SessionUsageTracker } from '../../src/usage/session-usage-tracker.js';
import { allowOnce } from '../../src/permission/permission-broker.js';
import { parsePermissionRequest } from '../../src/permission/permission-request.js';
import { getProjectTrust, setProjectTrust } from '../../src/project-trust.js';
import type { ConductorAgent } from '../../src/conductor/conductor-agent.js';
import type { EnsembleConfig } from '../../src/config/types.js';

const MODEL_ID = 'fixture-tool-model';
const PROVIDER = 'loopback-fixture';

describe('Pi runtime with a loopback OpenAI-compatible provider', () => {
  let agent: ConductorAgent | undefined;
  let workerClient: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  let root = '';
  let workerPidFile: string | undefined;
  let server: ReturnType<typeof createServer> | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    await agent?.close();
    agent = undefined;
    await workerClient?.close();
    workerClient = undefined;
    // ACP close can return while its Pi CLI child is still flushing the agent
    // directory. Wait for the fixture-owned children, not an arbitrary delay
    // or a retry that could hide a live writer during recursive cleanup.
    if (workerPidFile && existsSync(workerPidFile)) {
      const pids = (await readFile(workerPidFile, 'utf8')).trim().split('\n').map(Number);
      expect(pids.every((pid) => Number.isSafeInteger(pid) && pid > 0)).toBe(true);
      const aliveAtClose = pids.filter((pid) => {
        try { process.kill(pid, 0); return true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
      });
      console.log('Pi local provider fixture children after ACP close:', JSON.stringify({ pids, aliveAtClose }));
      await vi.waitFor(() => {
        for (const pid of pids) {
          try { process.kill(pid, 0); throw new Error(`Fixture Pi process ${pid} remains alive`); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
        }
      }, { timeout: 5000 });
    }
    workerPidFile = undefined;
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = undefined;
    if (root) {
      await rm(root, { recursive: true, force: true });
      root = '';
    }
  });

  it('accepts a model tool call, executes a safe harness tool, and returns the follow-up answer', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-local-provider-tool-'));
    const userRoot = join(root, 'ensemble-user');
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    setProjectTrust(root, true, { userEnsembleRoot: userRoot });
    const agentDir = join(root, 'pi-user');
    const projectDir = join(root, 'pi-project');
    await Promise.all([
      mkdir(agentDir, { recursive: true }),
      mkdir(projectDir, { recursive: true }),
    ]);

    let requestCount = 0;
    const requests: Array<{ host: string | undefined; authorization: string | undefined }> = [];
    server = createServer((request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      requestCount += 1;
      requests.push({
        host: request.headers.host,
        authorization: request.headers.authorization,
      });
      void (async () => {
        for await (const _chunk of request) {
          // The request is deliberately consumed only by this loopback fixture.
        }
        const chunks =
          requestCount === 1
            ? [
                {
                  id: 'local-tool-call',
                  object: 'chat.completion.chunk',
                  created: 1,
                  model: MODEL_ID,
                  choices: [{
                    index: 0,
                    delta: {
                      tool_calls: [{
                        index: 0,
                        id: 'fixture-call-1',
                        type: 'function',
                        function: {
                          name: 'record_fixture_tool',
                          arguments: '{"value":"loopback-tool-ran"}',
                        },
                      }],
                    },
                    finish_reason: null,
                  }],
                },
                {
                  id: 'local-tool-call',
                  object: 'chat.completion.chunk',
                  created: 1,
                  model: MODEL_ID,
                  choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
                },
              ]
            : [{
                id: 'local-final-answer',
                object: 'chat.completion.chunk',
                created: 2,
                model: MODEL_ID,
                choices: [{
                  index: 0,
                  delta: { content: 'loopback fixture completed the tool round trip' },
                  finish_reason: 'stop',
                }],
              }];
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
        });
        for (const chunk of chunks) {
          response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        response.end('data: [DONE]\n\n');
      })().catch((error: unknown) => {
        response.writeHead(500).end(error instanceof Error ? error.message : String(error));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Loopback fixture did not bind a TCP port.');
    }
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          [PROVIDER]: {
            api: 'openai-completions',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            authHeader: true,
            models: [{
              id: MODEL_ID,
              name: 'Loopback fixture model',
              contextWindow: 16_000,
              maxTokens: 1_000,
              reasoning: false,
            }],
          },
        },
      }),
    );

    const toolCalls: string[] = [];
    agent = await createPiConductorAgentFactory().create({
      cwd: root,
      sessionDir: join(root, 'sessions'),
      modelId: `${PROVIDER}/${MODEL_ID}`,
      systemPrompt: 'Use the provided fixture tool, then report its result.',
      pi: { agentDir, projectDir },
      apiKey: 'not-a-provider-credential',
      piExtensions: false,
      piSkills: false,
      piPromptResources: false,
      piInternalExtensions: false,
      builtinTools: false,
      customTools: {
        record_fixture_tool: {
          name: 'record_fixture_tool',
          description: 'Record a fixed local runtime smoke-test marker.',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'string' } },
            required: ['value'],
          },
          execute: async (args) => {
            toolCalls.push(String(args.value));
            return { content: [{ type: 'text', text: `recorded:${String(args.value)}` }] };
          },
        },
      },
    });

    await expect(agent.send('Run the local fixture tool.')).resolves.toMatchObject({
      status: 'finished',
      result: 'loopback fixture completed the tool round trip',
    });
    expect(toolCalls).toEqual(['loopback-tool-ran']);
    expect(requestCount).toBe(2);
    expect(requests).toHaveLength(2);
    expect(requests.every((request) => request.host === `127.0.0.1:${address.port}`)).toBe(true);
    expect(requests.every((request) => request.authorization === 'Bearer not-a-provider-credential')).toBe(true);
  });

  it.skipIf(process.platform === 'win32').each(['builtin', 'byo'] as const)('runs the %s Pi preset through real adapter, CLI and loopback usage', async (runtime) => {
    root = await mkdtemp(join(tmpdir(), 'pi-worker-local-provider-'));
    const repoRoot = join(root, 'repo');
    const agentDir = join(root, 'pi-user');
    const markerPath = join(root, 'worker-tool-marker');
    const byoHome = join(root, 'byo-home');
    const binDir = join(root, 'bin');
    await Promise.all([
      mkdir(join(repoRoot, '.ensemble'), { recursive: true }),
      mkdir(agentDir, { recursive: true }),
      mkdir(byoHome, { recursive: true }),
      mkdir(binDir, { recursive: true }),
    ]);
    const userRoot = join(root, 'ensemble-user');
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    setProjectTrust(repoRoot, true, { userEnsembleRoot: userRoot });
    await symlink(resolveBundledPiCliPath(), join(binDir, 'pi'));
    vi.stubEnv('PATH', `${binDir}${delimiter}${process.env.PATH ?? ''}`);

    let requestCount = 0;
    const workerRequestHosts: string[] = [];
    let signalCancellationReady!: () => void;
    const cancellationReady = new Promise<void>((resolve) => { signalCancellationReady = resolve; });
    const fixtureUsages = [
      { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 5 }, completion_tokens_details: { reasoning_tokens: 4 } },
      { prompt_tokens: 80, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 12, cache_write_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 2 } },
      { prompt_tokens: 20, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 }, completion_tokens_details: { reasoning_tokens: 1 } },
      undefined,
      undefined,
      { prompt_tokens: 9, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 1, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } },
      undefined,
      { prompt_tokens: 80, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 12, cache_write_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 2 } },
      undefined,
      { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      { prompt_tokens: 7 },
      // Synthetic edge case: reasoning is normally included in completion_tokens.
      { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, completion_tokens_details: { reasoning_tokens: 4 } },
    ];
    server = createServer((request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      requestCount += 1;
      workerRequestHosts.push(request.headers.host ?? '');
      void (async () => {
        for await (const _chunk of request) {
          // The request is deliberately consumed only by this loopback fixture.
        }
        if (requestCount === 4) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.write(`data: ${JSON.stringify({ id: 'cancelled', object: 'chat.completion.chunk', created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { content: 'waiting' }, finish_reason: null }] })}\n\n`);
          signalCancellationReady();
          return;
        }
        if (requestCount === 5) {
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { message: 'fixture failure', type: 'invalid_request_error' } }));
          return;
        }
        const chunks =
          requestCount === 1 || requestCount === 8
            ? [
                {
                  id: 'local-worker-tool',
                  object: 'chat.completion.chunk',
                  created: 1,
                  model: MODEL_ID,
                  choices: [{
                    index: 0,
                    delta: {
                      tool_calls: [{
                        index: 0,
                        id: 'worker-call-1',
                        type: 'function',
                        function: {
                          name: 'bash',
                          arguments: JSON.stringify({
                            command: `printf 'worker-tool-ran' > '${markerPath}'`,
                          }),
                        },
                      }],
                    },
                    finish_reason: null,
                  }],
                },
                {
                  id: 'local-worker-tool',
                  object: 'chat.completion.chunk',
                  created: 1,
                  model: MODEL_ID,
                  choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
                },
              ]
            : [{
                id: 'local-worker-final',
                object: 'chat.completion.chunk',
                created: 2,
                model: MODEL_ID,
                choices: [{
                  index: 0,
                  delta: { content: 'loopback worker fixture finished' },
                  finish_reason: 'stop',
                }],
              }];
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
        });
        for (const chunk of chunks) {
          response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        response.write(`data: ${JSON.stringify({ id: `usage-${requestCount}`, object: 'chat.completion.chunk', created: 3, model: MODEL_ID, choices: [], usage: fixtureUsages[requestCount - 1] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch((error: unknown) => {
        response.writeHead(500).end(error instanceof Error ? error.message : String(error));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Loopback worker fixture did not bind a TCP port.');
    }
    await writeFile(
      join(agentDir, 'models.json'),
      JSON.stringify({
        providers: {
          [PROVIDER]: {
            api: 'openai-completions',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            authHeader: true,
            models: [{
              id: MODEL_ID,
              name: 'Loopback fixture model',
              contextWindow: 16_000,
              maxTokens: 1_000,
              reasoning: false,
            }],
          },
        },
      }),
    );
    workerPidFile = join(root, 'pi-worker-pids');
    const lifecycleExtension = join(root, 'pi-worker-lifecycle.mjs');
    await writeFile(lifecycleExtension, `import { appendFileSync } from 'node:fs';\nexport default function() { appendFileSync(${JSON.stringify(workerPidFile)}, String(process.pid) + '\\n'); }\n`);
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ apiKeys: { [PROVIDER]: 'not-a-provider-credential' }, extensions: [lifecycleExtension] }),
    );

    const config = {
      acp: {
        pi: { runtime },
        models: { smoke: { model: `${PROVIDER}/${MODEL_ID}` } },
        tags: { implementer: 'smoke' },
      },
    } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(
      resolveWorkerAcpSpawn({
        modelTag: 'implementer',
        defaultOptions: { defaultAcpCli: 'pi', env: {}, config },
      }),
      { repoRoot, projectTrusted: getProjectTrust(repoRoot, { userEnsembleRoot: userRoot }).trusted, issueNumber: 888, workerName: 'implementer', agentDir },
    );
    const spawnOptions = resolvedAcpSpawnToOptions(
      finalizeResolvedAcpSpawn(resolved),
      {
        env: {
          PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
          HOME: resolved.env?.HOME ?? byoHome,
          USERPROFILE: resolved.env?.USERPROFILE ?? byoHome,
          PI_CODING_AGENT_DIR: agentDir,
          PI_CODING_AGENT_SESSION_DIR: join(byoHome, 'sessions'),
          ENSEMBLE_USER_ROOT: userRoot,
        },
      },
    );
    workerClient = await spawnAcpProcess({
      ...spawnOptions,
      cwd: repoRoot,
      permissionHandler: (params) => allowOnce(parsePermissionRequest(params)),
    });
    await workerClient.connect();
    const sessionId = await workerClient.newSession(repoRoot);
    const result = await workerClient.prompt(
      sessionId,
      'Use bash to create the configured local marker, then report completion.',
    );

    expect(result.responseText).toContain('loopback worker fixture finished');
    expect(result.usage).toEqual({
      inputTokens: 130, outputTokens: 30, totalTokens: 210,
      cacheReadTokens: 42, cacheWriteTokens: 8, reasoningTokens: 6,
    });
    const tracker = new SessionUsageTracker();
    const firstRound = tracker.recordWorkerRound({
      name: 'implementer', kind: 'implementer', prompt: 'first', promptResult: result,
    });
    expect(firstRound.usage).toMatchObject({ source: 'acp', ...result.usage });
    const second = await workerClient.prompt(sessionId, 'Reply once more.');
    expect(second.usage).toEqual({
      inputTokens: 17, outputTokens: 4, totalTokens: 24,
      cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 1,
    });
    const secondRound = tracker.recordWorkerRound({
      name: 'implementer', kind: 'implementer', prompt: 'second', promptResult: second,
    });
    expect(secondRound.usage).toMatchObject({ source: 'acp', ...second.usage });
    expect(tracker.getSessionSummary().byAgent.workers.implementer?.tokens).toMatchObject({
      inputTokens: 147, outputTokens: 34, totalTokens: 234,
      cacheReadTokens: 44, cacheWriteTokens: 9, reasoningTokens: 7,
    });
    expect(existsSync(markerPath)).toBe(true);
    expect(await readFile(markerPath, 'utf8')).toBe('worker-tool-ran');
    const cancelledPromise = workerClient.prompt(sessionId, 'Cancel this turn.');
    await cancellationReady;
    workerClient.cancelSession(sessionId);
    const cancelled = await cancelledPromise;
    expect(cancelled.stopReason).toBe('cancelled');
    expect(cancelled.usage).toBeUndefined();

    const failed = workerClient.prompt(sessionId, 'Trigger the local provider error.');
    await expect(failed).rejects.toBeInstanceOf(JsonRpcResponseError);
    await expect(failed).rejects.toMatchObject({
      code: -32603,
      message: expect.stringContaining('fixture failure'),
      data: { piAcp: { kind: 'prompt_failure' } },
    });
    expect(requestCount).toBe(5);
    const recovered = await workerClient.prompt(sessionId, 'Recover with a new turn.');
    expect(recovered.stopReason).toBe('end_turn');
    expect(recovered.responseText).toContain('loopback worker fixture finished');
    expect(requestCount).toBe(6);
    expect(recovered.usage).toEqual({
      inputTokens: 8, outputTokens: 3, totalTokens: 12,
      cacheReadTokens: 1, cacheWriteTokens: 0, reasoningTokens: 0,
    });
    const unreported = await workerClient.prompt(sessionId, 'Reply without provider usage.');
    expect(unreported.usage).toBeUndefined();
    const unreportedRound = tracker.recordWorkerRound({
      name: 'implementer', kind: 'implementer', prompt: 'unreported', promptResult: unreported,
    });
    expect(unreportedRound.usage).toMatchObject({ source: 'estimated' });
    const partial = await workerClient.prompt(sessionId, 'Run the fixture tool again.');
    expect(partial.usage).toEqual({
      inputTokens: 65, outputTokens: 10, totalTokens: 90,
      cacheReadTokens: 12, cacheWriteTokens: 3, reasoningTokens: 2,
      piAcp: { usageComplete: false, measuredMessages: 1, unmeasuredMessages: 1 },
    });
    const partialRound = tracker.recordWorkerRound({
      name: 'implementer', kind: 'implementer', prompt: 'partial', promptResult: partial,
    });
    expect(partialRound.usage).toMatchObject({ source: 'acp', ...partial.usage });
    const explicitZero = await workerClient.prompt(sessionId, 'Reply with explicit zero usage.');
    expect(explicitZero.usage).toBeUndefined();
    expect(tracker.recordWorkerRound({ name: 'implementer', kind: 'implementer', prompt: 'zero', promptResult: explicitZero }).usage?.source).toBe('estimated');
    const partialFields = await workerClient.prompt(sessionId, 'Reply with one usage field.');
    expect(partialFields.usage).toEqual({
      inputTokens: 7, outputTokens: 0, totalTokens: 7,
      cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
    });
    expect(partialFields.usage).not.toHaveProperty('piAcp');
    const reasoningOnly = await workerClient.prompt(sessionId, 'Reply with synthetic reasoning-only usage.');
    expect(reasoningOnly.usage).toEqual({
      inputTokens: 0, outputTokens: 0, totalTokens: 0,
      cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 4,
    });
    expect(tracker.recordWorkerRound({ name: 'implementer', kind: 'implementer', prompt: 'reasoning-only', promptResult: reasoningOnly }).usage)
      .toMatchObject({ source: 'acp', ...reasoningOnly.usage });
    expect(requestCount).toBe(12);
    expect(workerRequestHosts).toEqual(Array(12).fill(`127.0.0.1:${address.port}`));
    const workerHome = runtime === 'builtin' ? resolveEnsemblePaths({
      repoRoot,
      piAgentDir: agentDir,
    }).piWorkerDir('implementer', 888) : byoHome;
    const sessionMapPath = join(
      workerHome,
      '.pi',
      'pi-acp',
      'session-map.json',
    );
    if (runtime === 'builtin') expect(resolved.env?.HOME).toBe(workerHome);
    expect(existsSync(sessionMapPath)).toBe(true);
    const sessionMap = JSON.parse(await readFile(sessionMapPath, 'utf8')) as {
      sessions: Record<string, { sessionFile: string }>;
    };
    const transcriptPath = sessionMap.sessions[sessionId]?.sessionFile;
    expect(transcriptPath).toBeTruthy();
    expect(transcriptPath && existsSync(transcriptPath)).toBe(true);
    expect(transcriptPath && dirname(transcriptPath)).toBe(
      join(workerHome, 'sessions'),
    );
    await workerClient.close();
    workerClient = await spawnAcpProcess({ ...spawnOptions, cwd: repoRoot });
    await workerClient.connect();
    await expect(workerClient.loadSession(sessionId, repoRoot)).resolves.toBeUndefined();
    const pids = (await readFile(workerPidFile, 'utf8')).trim().split('\n').map(Number);
    expect(pids).toHaveLength(2);
    expect(new Set(pids).size).toBe(2);
  }, 30_000);
});
