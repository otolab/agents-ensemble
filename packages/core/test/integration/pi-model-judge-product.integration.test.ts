import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

describe('builtin Pi model judge product wrapper', () => {
  let root = '';
  let server: Server | undefined;
  let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => {
    const resources = { root, server, client };
    root = ''; server = undefined; client = undefined;
    await cleanupPiPermissionResources(resources);
  });

  it('runs a write after a configured fixed-response judge allows it', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-judge-product-'));
    const cwd = join(root, 'work');
    const home = join(root, 'home');
    const agentDir = join(root, 'agent');
    const marker = join(cwd, 'marker.txt');
    await Promise.all([cwd, home, join(agentDir, 'extensions/ensemble-model-judge')].map((path) => mkdir(path, { recursive: true })));
    await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 5000 }));
    const requests: Array<Record<string, unknown>> = [];
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as Record<string, unknown>; requests.push(parsed);
        const judge = parsed.model === 'judge';
        const first = !judge && requests.filter((item) => item.model === 'worker').length === 1;
        const delta = judge
          ? { content: JSON.stringify({ risk_level: 'low', user_authorization: 'unknown', outcome: 'allow', rationale: 'fixture' }) }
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
  log('extension-loaded');
  pi.on('session_start', () => log('session-start'));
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
    const isolatedEnv: NodeJS.ProcessEnv = { ...options.env, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT, TEMP: process.env.TEMP, TMP: process.env.TMP } : {}) };
    // The product inherits the host environment; keep HOME, agentDir and the
    // fixture model isolated, but do not remove Windows runtime prerequisites.
    const env: NodeJS.ProcessEnv = process.platform === 'win32' ? { ...process.env, ...isolatedEnv } : isolatedEnv;
    const stderr: string[] = [];
    const startupProbe = join(root, 'startup-probe.mjs');
    const startupLog = join(root, 'startup.txt');
    if (process.platform === 'win32') {
      // Observe wrapper startup and its synchronous ACL helper without changing
      // arguments, output, or the built-in Windows security checks.
      await writeFile(startupProbe, `import { appendFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const log = (message) => appendFileSync(${JSON.stringify(startupLog)}, message + '\\n');
log('node-start ' + (process.argv[1] ?? 'unknown'));
const original = childProcess.execFileSync;
childProcess.execFileSync = (...args) => { log('exec-start ' + args[0]); try { return original(...args); } finally { log('exec-end ' + args[0]); } };
syncBuiltinESMExports();
`);
      env.NODE_OPTIONS = `--import=${pathToFileURL(startupProbe).href}`;
      isolatedEnv.NODE_OPTIONS = env.NODE_OPTIONS;
      const platformEnv: NodeJS.ProcessEnv = { ...isolatedEnv };
      for (const name of ['WINDIR', 'SystemDrive', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERDOMAIN', 'USERNAME', 'COMPUTERNAME', 'PSModulePath', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']) {
        if (process.env[name] !== undefined) platformEnv[name] = process.env[name];
      }
      // Compare the real initializer with the old isolated environment and a
      // minimal platform-variable candidate; the product case uses host env.
      for (const variant of ['isolated', 'platform'] as const) {
        const storage = join(root, `control-${variant}`);
        const script = `import { preparePiAcpSessionStorage, resolvePiAcpSessionMapPaths } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/acp/pi-session-map.js')).href)};
const parent = ${JSON.stringify(storage)}; const base = parent + '/repository'; const home = base + '/issue-1003/worker';
const release = await preparePiAcpSessionStorage({ workerStorageParent: parent, workerStorageRoot: base, workerHome: home, sessionsDir: home + '/sessions', mapPaths: resolvePiAcpSessionMapPaths(home) }); await release();`;
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
          env: variant === 'platform' ? platformEnv : isolatedEnv,
          encoding: 'utf8', timeout: 6000, windowsHide: true,
        });
        console.log('Windows storage control:', JSON.stringify({ variant, status: result.status, signal: result.signal, error: result.error?.message, stderr: result.stderr }));
      }
    }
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
      expect((await bounded('prompt', client.prompt(session, 'Write the fixture marker.'))).stopReason).toBe('end_turn');
    } catch (error) {
      const lifecycle = await readFile(probeLog, 'utf8').catch(() => '(extension did not log)');
      const startup = await readFile(startupLog, 'utf8').catch(() => '(startup probe did not log)');
      console.error('product fixture diagnostic:', JSON.stringify({ stage, processExit: client?.childProcess?.exitCode, processSignal: client?.childProcess?.signalCode, startup, lifecycle, models: requests.map((item) => item.model), permissions: permissions.length, stderr }));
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
    expect(JSON.stringify(judges[0])).toContain('Write the fixture marker.');
    expect(JSON.stringify(judges[0])).toContain('fixture-write');
    expect(JSON.parse(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8'))).toMatchObject({ authorizerChain: ['ensemble-model-judge'] });
  }, 45_000);

  for (const scenario of [
    { name: 'bash allow', tool: 'bash', mode: 'allow', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
    { name: 'edit allow', tool: 'edit', mode: 'allow', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
    { name: 'write deny', tool: 'write', mode: 'deny', expectedJudge: 1, expectedPermissions: 0, expected: undefined },
    { name: 'unconfigured defers', tool: 'write', mode: 'missing', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'invalid configuration defers', tool: 'write', mode: 'invalid', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'existing permission policy is not overwritten', tool: 'write', mode: 'existing-policy', expectedJudge: 0, expectedPermissions: 1, expected: undefined },
    { name: 'provider failure defers', tool: 'write', mode: 'failure', expectedJudge: 1, expectedPermissions: 1, expected: undefined },
    { name: 'unrelated low-risk dispatch is still allowed', tool: 'write', mode: 'unrelated', expectedJudge: 1, expectedPermissions: 0, expected: 'changed' },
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
    if (mode === 'existing-policy') {
      await mkdir(join(agentDir, 'extensions/pi-permission-system'), { recursive: true });
      await writeFile(policyPath, existingPolicy);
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
      mode === 'invalid' ? '{invalid' : JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 5000 }));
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
        const workerCalls = requests.filter((item) => item.model === 'worker').length;
        const first = !judge && (workerCalls === 1 || ((mode === 'reload' || mode === 'resume') && workerCalls === 3));
        const verdict = mode === 'deny' ? 'deny' : 'allow';
        const delta = judge
          ? { content: JSON.stringify({ risk_level: mode === 'deny' ? 'high' : 'low', user_authorization: 'unknown', outcome: verdict, rationale: 'fixture' }) }
          : first ? { tool_calls: [{ index: 0, id: mode === 'reload' || mode === 'resume' ? `fixture-${tool}-${workerCalls}` : `fixture-${tool}`, type: 'function', function: { name: tool, arguments: JSON.stringify(input) } }] }
            : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: first ? null : 'stop' }] };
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
    const judges = requests.filter((item) => item.model === 'judge');
    if (mode === 'collision-observe') {
      expect(await readFile(collisionMarker, 'utf8')).toBe('duplicate');
      expect(JSON.parse(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8'))).toMatchObject({ authorizerChain: ['ensemble-model-judge'] });
    }
    if (mode === 'collision-observe') {
      expect(JSON.stringify(judges[0])).toContain('fixture-write');
      expect(JSON.stringify(judges[0])).toContain(marker);
    }
    expect(judges).toHaveLength(expectedJudge);
    if (mode === 'existing-policy') expect(await readFile(policyPath, 'utf8')).toBe(existingPolicy);
    if (mode === 'reload' || mode === 'resume') {
      expect(JSON.stringify(judges[0])).toContain('fixture-write-1');
      expect(JSON.stringify(judges[1])).toContain('fixture-write-3');
      expect(JSON.stringify(judges[1])).toContain(`Run the fixture operation after ${mode}.`);
    }
    expect(permissions).toHaveLength(expectedPermissions);
    if (expected !== undefined) {
      if (!existsSync(marker)) throw new Error('Expected marker missing; inspect the worker tool result for sandbox runner failure.');
      expect(await readFile(marker, 'utf8')).toBe(expected);
    }
    else if (tool === 'edit') expect(await readFile(marker, 'utf8')).toBe('before');
    else expect(existsSync(marker)).toBe(false);
    if (expectedJudge) expect(JSON.stringify(judges[0])).toContain(prompt);
    }, 45_000);
  }
});
