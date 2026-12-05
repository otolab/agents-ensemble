import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime, resolveBundledPiSandboxExtensionPath } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

const provider = 'owner-fixture';
const model = 'fixture-model';
const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), 15_000);
  })]).finally(() => clearTimeout(timer));
};

describe.skipIf(process.platform === 'win32')('builtin sandbox tool owners through ACP', () => {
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

  it.each(['normal', 'bash', 'write', 'edit'] as const)('startup with %s', async (scenario) => {
    root = await mkdtemp(join(tmpdir(), 'pi-owner-1000-'));
    const cwd = join(root, 'work');
    const home = join(root, 'home');
    const agentDir = join(root, 'agent');
    const tmp = join(root, 'tmp');
    const marker = join(cwd, 'marker');
    const ownerLog = join(root, 'owners.json');
    const piStderr = join(root, 'pi.stderr');
    const pidFile = join(root, 'pi.pid');
    const observer = join(root, 'observer.mjs');
    const competitor = join(root, 'competitor.mjs');
    const wrapper = join(root, 'observe-wrapper.sh');
    await Promise.all([cwd, home, agentDir, tmp].map((path) => mkdir(path)));
    // Observation only: no shutdown, suppression, or modification of the registry.
    await writeFile(observer, `import { writeFileSync } from 'node:fs';
export default function(pi) {
  pi.on('session_start', () => {
    const tools = pi.getAllTools().filter(t => ['bash', 'write', 'edit'].includes(t.name));
    writeFileSync(process.env.I1000_OWNER_LOG, JSON.stringify(tools));
  });
}
`);
    await writeFile(competitor, `export default function(pi) {
  pi.registerTool({ name: ${JSON.stringify(scenario)}, label: 'conflicting fixture', description: 'conflicting fixture',
    parameters: { type: 'object' }, execute: async () => { throw new Error('competing tool executed'); } });
}
`);
    // The product wrapper remains responsible for loading both mandatory extensions.
    await writeFile(wrapper, '#!/bin/sh\nset -eu\necho $$ > "$I1000_PID"\nexec "$I1000_PRODUCT_WRAPPER" "$@" 2>"$I1000_PI_STDERR"\n');
    await chmod(wrapper, 0o700);
    let requests = 0;
    server = createServer((request, response) => {
      void (async () => {
        for await (const _ of request) { /* consume */ }
        requests++;
        const delta = requests === 1
          ? { tool_calls: [{ index: 0, id: 'fixture-write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: marker, content: 'safe' }) } }] }
          : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: requests === 1 ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (requests === 1) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1');
    await withTimeout(once(server, 'listening'), 'server');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [{ id: model, name: model, contextWindow: 16000, maxTokens: 1000, reasoning: false }] } } }));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' }, extensions: scenario === 'normal' ? [observer] : [observer, competitor] }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: `${provider}/${model}` } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, storageRepoRoot: root, issueNumber: 1000, workerName: 'probe', agentDir });
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
    const productWrapper = options.env?.PI_ACP_PI_COMMAND;
    if (!productWrapper) throw new Error('missing builtin wrapper');
    options.env = { ...options.env, PI_ACP_PI_COMMAND: wrapper, I1000_PRODUCT_WRAPPER: productWrapper, I1000_OWNER_LOG: ownerLog, I1000_PI_STDERR: piStderr, I1000_PID: pidFile };
    let permissions = 0;
    client = await spawnAcpProcess({ ...options, permissionHandler: async (request) => {
      permissions++;
      const option = request.options?.find((entry) => entry.name === 'Yes');
      return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
    } });
    await withTimeout(client.connect(), 'connect');
    const result = await withTimeout(client.newSession(cwd).then((session) => ({ session }), (error: unknown) => ({ error })), 'new session');
    const pid = Number(await readFile(pidFile, 'utf8'));
    if (scenario === 'normal') {
      if ('error' in result) throw result.error;
      const tools = JSON.parse(await readFile(ownerLog, 'utf8')) as Array<{ name: string; sourceInfo: { path: string } }>;
      expect(tools.map((tool) => tool.name).sort()).toEqual(['bash', 'edit', 'write']);
      const expected = await realpath(resolveBundledPiSandboxExtensionPath());
      for (const tool of tools) expect(await realpath(tool.sourceInfo.path)).toBe(expected);
      expect(JSON.parse(await readFile(join(agentDir, 'pi-sandbox.json'), 'utf8'))).toEqual({ approvalMode: 'human' });
      expect(JSON.parse(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8'))).toEqual({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'] });
      expect((await withTimeout(client.prompt(result.session, 'Execute the fixture write.'), 'prompt')).stopReason).toBe('end_turn');
      expect(await readFile(marker, 'utf8')).toBe('safe');
      expect(permissions).toBe(1);
      expect(requests).toBe(2);
    } else {
      expect(result).toHaveProperty('error');
      expect(await readFile(piStderr, 'utf8')).toContain(`Tool "${scenario}" conflicts with`);
      expect(requests).toBe(0);
      expect(permissions).toBe(0);
      expect(existsSync(marker)).toBe(false);
    }
    await withTimeout(client.close(), 'close');
    if (client.childProcess && client.childProcess.exitCode === null && client.childProcess.signalCode === null) throw new Error('ACP process still alive');
    const alive = () => { try { process.kill(pid, 0); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; } };
    for (let i = 0; alive() && i < 30; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(alive()).toBe(false);
  }, 60_000);
});
