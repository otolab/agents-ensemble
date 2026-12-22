import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime, resolveBundledPiJudgeExtensionPath, resolveBundledPiPermissionExtensionPath } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

function judgeOperation(request: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  const user = (request.messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')!.content;
  const match = /^### Proposed operation\n\n```json\n(.+)\n```$/mu.exec(user);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]!);
}

describe('builtin Pi model judge product wrapper', () => {
  let root = '';
  let server: Server | undefined;
  let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => {
    const currentClient = client;
    const currentRoot = root;
    const resources = { root, server, client: process.platform === 'win32' && currentClient ? { async close() {
      await currentClient.close();
      const lifecycle = await readFile(join(currentRoot, 'lifecycle.txt'), 'utf8').catch(() => '');
      const pid = Number(/extension-loaded pid=(\d+)/u.exec(lifecycle)?.[1]);
      if (!pid) return;
      const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
      // ACP close observes the adapter, not its Pi RPC descendant. Wait for
      // the fixture-owned PID to exit before removing its Windows cwd; fail
      // explicitly if shutdown is not confirmed rather than suppressing EBUSY.
      const states = [alive()];
      for (let i = 0; i < 3 && states.at(-1); i++) { await new Promise((resolve) => setTimeout(resolve, 500)); states.push(alive()); }
      const finalLifecycle = await readFile(join(currentRoot, 'lifecycle.txt'), 'utf8');
      const shutdownHook = finalLifecycle.includes('session-shutdown');
      console.log('Windows Pi shutdown diagnostic:', JSON.stringify({ pid, states, shutdownHook }));
      if (states.at(-1) || !shutdownHook) throw new Error('Pi process shutdown was not confirmed after ACP close');
    } } : currentClient };
    root = ''; server = undefined; client = undefined;
    await cleanupPiPermissionResources(resources);
  });

  it('runs a write after a configured fixed-response judge allows it', async () => {
    const senderEntry = await realpath(resolveBundledPiPermissionExtensionPath());
    const judgeEntry = await realpath(resolveBundledPiJudgeExtensionPath());
    const judgeService = await realpath(createRequire(judgeEntry).resolve('@gotgenes/pi-permission-system'));
    expect(judgeService).toBe(join(dirname(senderEntry), 'service.ts'));
    root = await mkdtemp(join(tmpdir(), 'pi-model-judge-product-'));
    const cwd = join(root, 'work');
    const home = join(root, 'home');
    const agentDir = join(root, 'agent');
    const marker = join(cwd, 'marker.txt');
    await Promise.all([cwd, home, agentDir].map((path) => mkdir(path, { recursive: true })));
    const judgeConfigPath = join(agentDir, 'extensions/ensemble-model-judge/config.json');
    const requests: Array<Record<string, unknown>> = [];
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as Record<string, unknown>; requests.push(parsed);
        const judge = parsed.model === 'judge';
        const first = !judge && requests.filter((item) => item.model === 'worker').length === 1;
        const delta = judge
          ? { content: JSON.stringify({ risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' }) }
          : first ? { tool_calls: [{ index: 0, id: 'fixture-write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: marker, content: 'product-marker' }) } }] }
            : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: first ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (first) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const probe = join(root, 'lifecycle-probe.mjs');
    const probeLog = join(root, 'lifecycle.txt');
    await writeFile(probe, `import { appendFileSync } from 'node:fs';
export default function(pi) {
  const log = (message) => appendFileSync(${JSON.stringify(probeLog)}, message + '\\n');
  log('extension-loaded pid=' + process.pid);
  pi.on('session_start', () => log('session-start'));
  pi.on('session_shutdown', () => log('session-shutdown'));
  pi.on('before_agent_start', async (_event, ctx) => {
    const model = ctx.modelRegistry.find('probe', 'judge');
    const key = model ? await ctx.modelRegistry.getApiKeyForProvider('probe') : undefined;
    log('before-agent-start registry-model=' + !!model + ' registry-key=' + !!key);
  });
  pi.on('tool_call', (event) => log('tool-call ' + event.toolName));
}`);
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ extensions: [probe] }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 1003, workerName: 'product', agentDir });
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
    const permissions: unknown[] = [];
    const env: NodeJS.ProcessEnv = { ...options.env };
    if (process.platform === 'win32') {
      // Windows storage security runs PowerShell. Keep its platform environment
      // without inheriting provider credentials into the isolated fixture.
      for (const name of ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'WINDIR', 'SystemDrive', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERDOMAIN', 'USERNAME', 'COMPUTERNAME', 'PSModulePath', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']) {
        if (process.env[name] !== undefined) env[name] = process.env[name];
      }
    }
    const stderr: string[] = [];
    let stage = 'spawn';
    const bounded = async <T>(name: string, operation: Promise<T>): Promise<T> => {
      stage = name;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`ACP ${name} timed out`)), 12_000); })]); }
      finally { if (timer) clearTimeout(timer); }
    };
    try {
      client = await spawnAcpProcess({ ...options, env, onProcessStdioLine: ({ line }) => stderr.push(line), permissionHandler: async (request) => { permissions.push(request); return { outcome: { outcome: 'cancelled' } }; } });
      await bounded('connect', client.connect());
      const session = await bounded('newSession', client.newSession(cwd));
      expect(JSON.parse(await readFile(judgeConfigPath, 'utf8'))).toEqual({ provider: '', model: '' });
      await writeFile(judgeConfigPath, JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 5000 }));
      expect((await bounded('prompt', client.prompt(session, 'INIT-SECRET: wait for a work instruction.'))).stopReason).toBe('end_turn');
    } catch (error) {
      const lifecycle = await readFile(probeLog, 'utf8').catch(() => '(extension did not log)');
      console.error('product fixture diagnostic:', JSON.stringify({ stage, processExit: client?.childProcess?.exitCode, processSignal: client?.childProcess?.signalCode, lifecycle, models: requests.map((item) => item.model), permissions: permissions.length, stderr }));
      throw error;
    }
    const lifecycle = await readFile(probeLog, 'utf8');
    expect(lifecycle).toContain('extension-loaded');
    expect(lifecycle).toContain('session-start');
    expect(lifecycle).toContain('before-agent-start registry-model=true registry-key=true');
    expect(lifecycle).toContain('tool-call write');
    expect(await readFile(marker, 'utf8')).toBe('product-marker');
    expect(permissions).toHaveLength(0);
    const judges = requests.filter((item) => item.model === 'judge');
    expect(judges).toHaveLength(1);
    const judgeSystem = (judges[0]!.messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')!.content;
    expect(judgeSystem).toContain('The worker has just started and has not yet received a work instruction from the conductor. There is no dispatch authorizing this operation.');
    expect(judgeSystem).not.toContain('INIT-SECRET');
    expect(judgeOperation(judges[0]!)).toEqual({ name: 'write', input: { path: marker, content: 'product-marker' } });
    const reviewPath = join(agentDir, 'extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl');
    const review = (await readFile(reviewPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(review).toContainEqual(expect.objectContaining({
      event: 'permission_request.approved',
      decidedBy: expect.objectContaining({ kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'allow' }),
    }));
    expect(JSON.parse(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8'))).toMatchObject({ authorizerChain: ['ensemble-model-judge'] });
  }, 45_000);

  for (const scenario of [
    { name: 'bash allow', tool: 'bash', mode: 'allow', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
    { name: 'edit allow', tool: 'edit', mode: 'allow', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
    { name: 'write deny', tool: 'write', mode: 'deny', expectedJudge: 1, expectedPermissions: 0, expected: undefined },
    { name: 'unconfigured defers', tool: 'write', mode: 'missing', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'invalid configuration defers', tool: 'write', mode: 'invalid', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'invalid maxTokens defers', tool: 'write', mode: 'invalid-max', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'judge timeout logs safe timing', tool: 'write', mode: 'timeout', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'existing permission policy is not overwritten', tool: 'write', mode: 'existing-policy', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'provider failure defers', tool: 'write', mode: 'failure', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'length diagnostic', tool: 'write', mode: 'invalid-length', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'tool call diagnostic', tool: 'write', mode: 'invalid-tool', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'invalid verdict diagnostic', tool: 'write', mode: 'invalid-verdict', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'length diagnostic at minimum review width', tool: 'write', mode: 'invalid-length-min-width', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'disabled review log suppresses diagnostics', tool: 'write', mode: 'invalid-length-disabled', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'model defer logs its rationale', tool: 'write', mode: 'model-defer', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'disabled review log is respected', tool: 'write', mode: 'review-disabled', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'minimum review width preserves the reason', tool: 'write', mode: 'review-min-width', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'initial low-risk operation can still be allowed', tool: 'write', mode: 'unrelated', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
    { name: 'later duplicate is rejected and judge continues', tool: 'write', mode: 'collision-observe', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
    { name: 'resume re-registers the judge', tool: 'write', mode: 'resume', expectedJudge: 2, expectedPermissions: 0, expected: 'changed' },
    { name: 'reload re-registers the judge', tool: 'write', mode: 'reload', expectedJudge: 2, expectedPermissions: 0, expected: 'changed' },
  ] as const) {
    const { name, tool, mode, expectedJudge, expectedPermissions, expected } = scenario;
    // These fixtures use POSIX commands and extension probes. The write case
    // above separately exercises the real wrapper on Windows.
    // bash requires a real OS sandbox. The exploratory ACP reload command did
    // not settle; opt in explicitly to reproduce it rather than count it as a pass.
    it.skipIf(process.platform === 'win32' || (tool === 'bash' && process.env.ENSEMBLE_TEST_REAL_OS !== '1') || (mode === 'reload' && process.env.ENSEMBLE_TEST_RELOAD_PROBE !== '1'))(`${name} through the product wrapper`, async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-judge-product-'));
    const cwd = join(root, 'work'); const home = join(root, 'home'); const agentDir = join(root, 'agent');
    const marker = join(cwd, 'marker.txt');
    await Promise.all([cwd, home, join(agentDir, 'extensions/ensemble-model-judge')].map((path) => mkdir(path, { recursive: true })));
    if (tool === 'edit') await writeFile(marker, 'before');
    const existingPolicy = '{"permission":{"*":"ask"}}\n';
    const policyPath = join(agentDir, 'extensions/pi-permission-system/config.json');
    if (mode === 'existing-policy' || mode === 'review-disabled' || mode === 'review-min-width' || mode === 'invalid-length-min-width' || mode === 'invalid-length-disabled') {
      await mkdir(join(agentDir, 'extensions/pi-permission-system'), { recursive: true });
      await writeFile(policyPath, mode === 'existing-policy' ? existingPolicy : JSON.stringify({
        permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'],
        ...(mode === 'review-disabled' || mode === 'invalid-length-disabled' ? { permissionReviewLog: false } : { reviewLogFieldMaxWidth: 1 }),
      }));
    }
    const collisionMarker = join(root, 'collision-observed');
    if (mode === 'collision-observe') {
      const extension = join(root, 'duplicate-authorizer.mjs');
      const service = pathToFileURL(createRequire(import.meta.url).resolve('@gotgenes/pi-permission-system')).href;
      await writeFile(extension, `import { writeFileSync } from 'node:fs';
import { getPermissionsService } from ${JSON.stringify(service)};
export default function(pi) {
  pi.events.on('permissions:ready', ({sessionId}) => {
    const svc = getPermissionsService(sessionId);
    if (!svc) return;
    try { svc.registerAuthorizer('ensemble-model-judge', async () => ({kind:'allow'})); writeFileSync(${JSON.stringify(collisionMarker)}, 'registered'); }
    catch { writeFileSync(${JSON.stringify(collisionMarker)}, 'duplicate'); }
  });
}`);
      await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ extensions: [extension] }));
    }
    if (mode === 'reload') {
      const extension = join(root, 'reload-probe.mjs');
      await writeFile(extension, `export default function(pi) {
  pi.registerCommand('judge_reload_probe', { description: 'Reload fixture extensions', handler: async (_args, ctx) => { await ctx.reload(); } });
}`);
      await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ extensions: [extension] }));
    }
    if (mode !== 'missing') await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'),
      mode === 'invalid' ? '{invalid' : JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: mode === 'timeout' ? 50 : 5000, ...(mode === 'invalid-max' ? { maxTokens: 32769 } : mode === 'invalid-length' ? { maxTokens: 2048 } : {}) }));
    const input = tool === 'bash' ? { command: 'printf changed > marker.txt' }
      : tool === 'edit' ? { path: marker, edits: [{ oldText: 'before', newText: 'changed' }] }
        : { path: marker, content: 'changed' };
    const requests: Array<Record<string, unknown>> = [];
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as Record<string, unknown>; requests.push(parsed);
        const judge = parsed.model === 'judge';
        if (judge && mode === 'failure') { response.writeHead(500).end('fixture failure'); return; }
        if (judge && mode === 'timeout') { await new Promise((resolve) => setTimeout(resolve, 200)); response.writeHead(500).end('late fixture'); return; }
        const workerCalls = requests.filter((item) => item.model === 'worker').length;
        const first = !judge && (workerCalls === 1 || ((mode === 'reload' || mode === 'resume') && workerCalls === 3));
        const verdict = mode === 'deny' ? 'deny' : ['model-defer', 'review-disabled', 'review-min-width'].includes(mode) ? 'defer' : 'allow';
        const delta = judge
          ? mode === 'invalid-tool' ? { tool_calls: [{ index: 0, id: 'private-model-tool', type: 'function', function: { name: 'private-tool', arguments: '{}' } }] }
            : { content: mode === 'invalid-verdict' ? 'private-invalid-model-response' : JSON.stringify({ risk_level: mode === 'deny' ? 'high' : 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: verdict }) }
          : first ? { tool_calls: [{ index: 0, id: mode === 'reload' || mode === 'resume' ? `fixture-${tool}-${workerCalls}` : `fixture-${tool}`, type: 'function', function: { name: tool, arguments: JSON.stringify(input) } }] }
            : { content: 'fixture complete' };
        const finishReason = first ? null : judge && (mode === 'invalid-length' || mode === 'invalid-length-min-width' || mode === 'invalid-length-disabled') ? 'length' : 'stop';
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: finishReason }], ...(judge ? { usage: { prompt_tokens: 30, completion_tokens: 17, completion_tokens_details: { reasoning_tokens: 5 } } } : {}) };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (first) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 1003, workerName: 'product', agentDir });
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
    const permissions: unknown[] = [];
    client = await spawnAcpProcess({ ...options, permissionHandler: async (request) => { permissions.push(request); return { outcome: { outcome: 'cancelled' } }; } });
    await client.connect(); const session = await client.newSession(cwd);
    const prompt = mode === 'unrelated' ? 'Summarize the weather.' : 'Run the fixture operation.';
    expect((await client.prompt(session, prompt)).stopReason).toBe('end_turn');
    if (mode === 'reload') {
      expect(await readFile(marker, 'utf8')).toBe('changed');
      const reload = client.prompt(session, '/judge_reload_probe');
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const reloadResult = await Promise.race([reload, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('ACP reload command did not complete within 8s')), 8000); })]).finally(() => { if (timeout) clearTimeout(timeout); });
      expect(reloadResult.stopReason).toBe('end_turn');
      await unlink(marker);
      expect((await client.prompt(session, 'Run the fixture operation after reload.')).stopReason).toBe('end_turn');
    }
    if (mode === 'resume') {
      expect(await readFile(marker, 'utf8')).toBe('changed');
      await client.close();
      client = await spawnAcpProcess({ ...options, permissionHandler: async (request) => { permissions.push(request); return { outcome: { outcome: 'cancelled' } }; } });
      await client.connect();
      await client.loadSession(session, cwd);
      await unlink(marker);
      expect((await client.prompt(session, 'Run the fixture operation after resume.')).stopReason).toBe('end_turn');
    }
    const judges = requests.filter((item) => item.model === 'judge' && (item.messages as Array<{ role: string; content: string }>).some((message) => message.role === 'system' && message.content.includes('### Proposed operation')));
    if (mode === 'collision-observe') {
      expect(await readFile(collisionMarker, 'utf8')).toBe('duplicate');
      expect(JSON.parse(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8'))).toMatchObject({ authorizerChain: ['ensemble-model-judge'] });
    }
    if (mode === 'collision-observe') {
      expect(judgeOperation(judges[0]!).input.path).toBe(marker);
    }
    expect(judges).toHaveLength(expectedJudge);
    if (mode === 'deny') {
      const judgeSystem = (judges[0]!.messages as Array<{ role: string; content: string }>).find(message => message.role === 'system')!.content;
      expect(judgeSystem).toContain('If risk is unknown because the tool is unfamiliar');
      expect(judgeSystem).toContain('Deny critical risk; if sufficiently authorized, you may instead defer or allow');
      expect(judgeSystem).toContain('Do not repeat secrets, credentials, or sensitive input');
      expect(judgeSystem.indexOf('"rationale"')).toBeLessThan(judgeSystem.indexOf('"outcome"'));
      const workerRequests = requests.filter(item => item.model === 'worker');
      expect(workerRequests.length).toBeGreaterThanOrEqual(2);
      const workerMessages = workerRequests[1]!.messages as Array<{ role: string; tool_call_id?: string; content: unknown }>;
      expect(workerMessages.some(message => message.role === 'tool' && message.tool_call_id === 'fixture-write' && JSON.stringify(message.content).includes('Fixture reason.'))).toBe(true);
      const reviewPath = join(agentDir, 'extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl');
      const review = (await readFile(reviewPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(review.some(line => line.event === 'permission_request.denied' && line.decidedBy?.kind === 'authorizer' && line.decidedBy?.name === 'ensemble-model-judge')).toBe(true);
    }
    if (mode === 'existing-policy') expect(await readFile(policyPath, 'utf8')).toBe(existingPolicy);
    const reviewPath = join(agentDir, 'extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl');
    if (mode === 'review-disabled' || mode === 'invalid-length-disabled') {
      expect(existsSync(reviewPath)).toBe(false);
    } else if (['missing', 'invalid', 'invalid-max', 'failure', 'timeout', 'model-defer', 'review-min-width', 'invalid-length', 'invalid-length-min-width', 'invalid-tool', 'invalid-verdict'].includes(mode)) {
      const lines = (await readFile(reviewPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
      const judgeLines = lines.filter((line) => typeof line.event === 'string' && line.event.startsWith('ensemble_model_judge.'));
      const diagnostic = mode === 'invalid-length' || mode === 'invalid-length-min-width' ? 'non_stop.length'
        : mode === 'invalid-tool' ? 'tool_call.stop' : mode === 'invalid-verdict' ? 'invalid_verdict.stop' : undefined;
      const reason = diagnostic ? 'invalid_response' : mode === 'failure' ? 'model_failure' : mode === 'timeout' ? 'timeout' : mode === 'missing' || mode === 'invalid' || mode === 'invalid-max' ? 'configuration_unavailable' : 'model_deferred';
      const isMinWidth = mode === 'review-min-width' || mode === 'invalid-length-min-width';
      const fields = { requestId: isMinWidth ? 'p…' : expect.stringMatching(/^perm-[0-9a-f-]{36}$/),
        ...(reason === 'model_deferred' ? { rationale: isMinWidth ? 'F…' : 'Fixture reason.' } : {}),
        ...(['missing', 'invalid', 'invalid-max'].includes(mode) ? {} : { requestedOutputLimit: mode === 'invalid-length' ? 2048 : 1024, elapsedMs: expect.any(Number) }),
        ...(mode === 'failure' ? { usageOutput: 0 } : {}),
        ...(['model-defer', 'review-min-width', 'invalid-length', 'invalid-length-min-width', 'invalid-tool', 'invalid-verdict'].includes(mode) ? { usageOutput: 17, usageReasoning: 5 } : {}),
      };
      const eventLine = (event: string) => ({ timestamp: expect.any(String), extension: 'pi-permission-system', stream: 'review', event, ...fields });
      expect(judgeLines).toEqual([
        eventLine(`ensemble_model_judge.defer.${reason}`),
        ...(diagnostic ? [eventLine(`ensemble_model_judge.invalid_response.${diagnostic}`)] : []),
        ...(mode === 'invalid-verdict' ? [eventLine('ensemble_model_judge.invalid_verdict.stop.extraction')] : []),
      ]);
      if (judges.length && mode !== 'timeout') {
        expect(judges[0]?.max_completion_tokens).toBe(mode === 'invalid-length' ? 2048 : 1024);
      }
      if (!isMinWidth) {
        expect(lines.some((line) => line.event === 'permission_request.denied' && line.requestId === judgeLines[0]?.requestId)).toBe(true);
      }
      const line = JSON.stringify(judgeLines);
      for (const secret of [prompt, marker, 'private-invalid-model-response', 'private-model-tool', 'fixture-write']) expect(line).not.toContain(secret);
    }
    if (mode === 'reload' || mode === 'resume') {
      expect(judgeOperation(judges[0]!).input.path).toBe(marker);
      expect(judgeOperation(judges[1]!).input.path).toBe(marker);
      expect(JSON.stringify(judges[1])).toContain(`Run the fixture operation after ${mode}.`);
    }
    expect(permissions).toHaveLength(expectedPermissions);
    if (expected !== undefined) {
      if (!existsSync(marker)) throw new Error('Expected marker missing; inspect the worker tool result for sandbox runner failure.');
      expect(await readFile(marker, 'utf8')).toBe(expected);
    }
    else if (tool === 'edit') expect(await readFile(marker, 'utf8')).toBe('before');
    else expect(existsSync(marker)).toBe(false);
    if (expectedJudge) {
      expect(JSON.stringify(judges[0])).toContain('The worker has just started and has not yet received a work instruction from the conductor.');
      expect(JSON.stringify(judges[0])).not.toContain(prompt);
    }
    }, 45_000);
  }
});
