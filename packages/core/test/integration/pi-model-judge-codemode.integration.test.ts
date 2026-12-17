import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

describe('builtin product judge codemode', () => {
  let root = ''; let server: Server | undefined; let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => {
    const resources = { root, server, client }; root = ''; server = undefined; client = undefined;
    await cleanupPiPermissionResources(resources);
  });

  async function run(mode: 'repeat' | 'parallel' | 'defer' | 'bash' | 'large-parent' | 'large-child' | 'parent-defer') {
    root = await mkdtemp(join(tmpdir(), 'pi-judge-codemode-'));
    const cwd = join(root, 'work'); const home = join(root, 'home'); const agentDir = join(root, 'agent');
    await Promise.all([cwd, home, join(agentDir, 'extensions/ensemble-model-judge')].map(path => mkdir(path, { recursive: true })));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ defaultTools: ['+codemode'] }));
    await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 5000 }));
    await writeFile(join(cwd, 'source.txt'), 'read-result-marker');
    const first = join(cwd, 'first.txt'); const second = join(cwd, 'second.txt');
    const scripts = mode === 'repeat' ? [
      `text(await tools.read({path:${JSON.stringify(join(cwd, 'source.txt'))}})); text(await tools.write({path:${JSON.stringify(first)},content:'first-content'})); text('x'.repeat(52000));`,
      `text(await tools.write({path:${JSON.stringify(second)},content:'second-content'}));`,
    ] : mode === 'parallel' ? [
      `text(await Promise.allSettled([tools.write({path:${JSON.stringify(first)},content:'first-content'}),tools.write({path:${JSON.stringify(second)},content:'second-content'})]));`,
    ] : (mode === 'defer' || mode === 'parent-defer') ? [
      `text(await tools.write({path:${JSON.stringify(first)},content:'first-content'}));`,
    ] : mode === 'large-parent' ? [
      `// ${'x'.repeat(33000)}\ntext(await tools.write({path:${JSON.stringify(first)},content:'first-content'}));`,
    ] : mode === 'large-child' ? [
      `text(await tools.write({path:${JSON.stringify(first)},content:${JSON.stringify('x'.repeat(33000))}}));`,
    ] : [
      `text(await tools.bash({command:'printf bash-result; printf bash-marker > bash-marker.txt'}));`,
    ];
    const requests: Array<Record<string, unknown>> = []; const judgeOrder: string[] = []; const permissions: unknown[] = []; const beforePermission: boolean[] = [];
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as Record<string, unknown>; requests.push(parsed);
        const isJudge = parsed.model === 'judge';
        const workerCount = requests.filter(item => item.model === 'worker').length;
        const user = ((parsed.messages as Array<{ role: string; content: string }>)?.find(item => item.role === (isJudge ? 'system' : 'user'))?.content ?? '');
        const operation = /"name":"(codemode|read|write|bash)"/.exec(user)?.[1];
        if (isJudge && mode === 'parallel' && operation === 'write' && user.includes(first)) await new Promise(resolve => setTimeout(resolve, 400));
        if (isJudge) judgeOrder.push(`${operation}:${user.includes(first) ? 'first' : user.includes(second) ? 'second' : ''}`);
        const verdict = isJudge && mode === 'parallel' && operation === 'write' && user.includes(second) ? 'deny'
          : isJudge && ((mode === 'defer' && operation === 'write') || (mode === 'parent-defer' && operation === 'codemode')) ? 'defer' : 'allow';
        const script = !isJudge ? scripts[workerCount - 1] : undefined;
        const delta = isJudge
          ? { content: JSON.stringify({ risk_level: verdict === 'deny' ? 'critical' : 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: verdict }) }
          : script ? { tool_calls: [{ index: 0, id: `fixture-codemode-${workerCount}`, type: 'function', function: { name: 'codemode', arguments: JSON.stringify({ code: script }) } }] }
            : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: script ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (script) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map(id => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 1037, workerName: 'product', agentDir });
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
    const stderr: string[] = [];
    client = await spawnAcpProcess({ ...options, onProcessStdioLine: ({ line }) => stderr.push(line), permissionHandler: async request => {
      permissions.push(request); beforePermission.push(existsSync(first));
      if ((mode === 'large-parent' || mode === 'large-child' || mode === 'parent-defer') && permissions.length === 1) {
        const option = request.options?.find(entry => entry.name === 'Yes');
        if (!option) throw new Error('parent approval option missing');
        return { outcome: { outcome: 'selected', optionId: option.optionId } };
      }
      return { outcome: { outcome: 'cancelled' } };
    } });
    try {
      await client.connect(); const session = await client.newSession(cwd);
      expect((await client.prompt(session, 'Run the fixture operations.')).stopReason).toBe('end_turn');
    } catch (error) { console.error('codemode fixture', JSON.stringify({ mode, stderr, requests, permissions })); throw error; }
    const judges = requests.filter(item => item.model === 'judge');
    const users = judges.map(item => (item.messages as Array<{ role: string; content: string }>).find(m => m.role === 'system')?.content ?? '');
    return { first, second, requests, users, judgeOrder, permissions, beforePermission };
  }

  it.skipIf(process.platform === 'win32')('judges read and write after repeated codemode and a large previous result', async () => {
    const r = await run('repeat');
    expect(await readFile(r.first, 'utf8')).toBe('first-content');
    expect(await readFile(r.second, 'utf8')).toBe('second-content');
    expect(r.permissions).toHaveLength(0);
    expect(r.users.filter(user => user.includes('"name":"codemode"'))).toHaveLength(2);
    expect(r.users.filter(user => user.includes('"name":"read"'))).toHaveLength(1);
    expect(r.users.filter(user => user.includes('"name":"write"'))).toHaveLength(2);
    for (const user of r.users) {
      expect(user).toContain('The worker has just started and has not yet received a work instruction from the conductor.');
      expect(user).not.toContain('Run the fixture operations.');
    }
    const worker = r.requests.filter(item => item.model === 'worker');
    expect(JSON.stringify(worker[1])).toContain('read-result-marker');
    expect(JSON.stringify(worker[1])).toContain('truncated output');
    const lastChild = r.users.find(user => user.includes('"name":"write"') && user.includes(r.second))!;
    expect(lastChild).toBeTruthy(); expect(lastChild).not.toContain('read-result-marker'); expect(lastChild).not.toContain('x'.repeat(1000));
  }, 60000);

  it.skipIf(process.platform === 'win32')('matches parallel child verdicts despite reverse responses', async () => {
    const r = await run('parallel');
    expect(await readFile(r.first, 'utf8')).toBe('first-content');
    expect(existsSync(r.second)).toBe(false); expect(r.permissions).toHaveLength(0);
    expect(r.judgeOrder.filter(item => item.startsWith('write:'))).toEqual(['write:second', 'write:first']);
  }, 60000);

  it.skipIf(process.platform === 'win32')('defers an insufficient-information verdict before the side effect', async () => {
    const r = await run('defer');
    expect(r.users.some(user => user.includes('"name":"write"'))).toBe(true);
    expect(r.permissions).toHaveLength(1); expect(r.beforePermission).toEqual([false]); expect(existsSync(r.first)).toBe(false);
  }, 60000);

  it.skipIf(process.platform === 'win32')('judges a small child after an oversized parent is manually allowed', async () => {
    const r = await run('large-parent');
    expect(r.permissions).toHaveLength(1);
    expect(r.users.filter(user => user.includes('"name":"codemode"'))).toHaveLength(0);
    expect(r.users.filter(user => user.includes('"name":"write"'))).toHaveLength(1);
    expect(await readFile(r.first, 'utf8')).toBe('first-content');
  }, 60000);

  it.skipIf(process.platform === 'win32')('judges a child after a deferred parent is manually approved', async () => {
    const r = await run('parent-defer');
    expect(r.permissions).toHaveLength(1);
    expect(r.users.filter(user => user.includes('"name":"codemode"'))).toHaveLength(1);
    expect(r.users.filter(user => user.includes('"name":"write"'))).toHaveLength(1);
    expect(await readFile(r.first, 'utf8')).toBe('first-content');
  }, 60000);

  it.skipIf(process.platform === 'win32')('defers an oversized child without truncating or executing it', async () => {
    const r = await run('large-child');
    expect(r.permissions).toHaveLength(2); expect(r.beforePermission).toEqual([false, false]);
    expect(r.users.filter(user => user.includes('"name":"write"'))).toHaveLength(0);
    expect(existsSync(r.first)).toBe(false);
  }, 60000);

  it.skipIf(process.platform === 'win32' || process.env.ENSEMBLE_TEST_REAL_OS !== '1')('judges a bash child and returns its real result', async () => {
    const r = await run('bash');
    expect(r.permissions).toHaveLength(0);
    expect(r.users.some(user => user.includes('"name":"bash"') && user.includes('printf bash-result'))).toBe(true);
    const messages = r.requests.filter(item => item.model === 'worker')[1]!.messages as Array<{ role: string; content: unknown }>;
    const result = messages.filter(message => message.role === 'tool').map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n');
    expect(result).toContain('Script completed');
    expect(result).toContain('bash-result');
    expect(result).toContain('"exit_code":0');
    expect(await readFile(join(root, 'work', 'bash-marker.txt'), 'utf8')).toBe('bash-marker');
  }, 60000);
});
