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

describe('builtin worker permission memory', () => {
  let root = ''; let server: Server | undefined; let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => { const resources = { root, server, client }; root = ''; server = undefined; client = undefined; await cleanupPiPermissionResources(resources); });
  it('carries a session permission across separate ACP dispatches to a real judge call', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-memory-product-'));
    const cwd = join(root, 'work'); const home = join(root, 'home'); const agentDir = join(root, 'agent');
    await Promise.all([cwd, home, join(agentDir, 'extensions/ensemble-model-judge')].map((path) => mkdir(path, { recursive: true })));
    const marker = join(cwd, 'marker.txt');
    const requests: any[] = [];
    let workerCalls = 0;
    let thirdUpdateReceived!: () => void;
    const thirdUpdate = new Promise<void>((resolve) => { thirdUpdateReceived = resolve; });
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const data = JSON.parse(body); requests.push(data);
        const system = data.messages.find((message: any) => message.role === 'system')?.content ?? '';
        const updater = data.model === 'judge' && system.startsWith('Update a memory');
        const judge = data.model === 'judge' && !updater;
        let output: unknown; let tool = false;
        if (updater) {
          const input = JSON.parse(data.messages.find((message: any) => message.role === 'user').content);
          if (input.dispatch === 'write the marker') thirdUpdateReceived();
          output = { content: JSON.stringify({ permissions: input.dispatch.includes('SESSION-GRANT') ? 'Allow writing marker.txt during the session' : input.previous }) };
        } else if (judge) {
          output = { content: JSON.stringify({ risk_level: 'medium', user_authorization: 'high', rationale: 'Fixture only.', outcome: 'allow' }) };
        } else {
          workerCalls++;
          tool = workerCalls === 3;
          if (tool) { await thirdUpdate; await new Promise((resolve) => setTimeout(resolve, 100)); }
          output = tool ? { tool_calls: [{ index: 0, id: 'memory-write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: marker, content: 'ok' }) } }] } : { content: 'done' };
        }
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: data.model, choices: [{ index: 0, delta: output, finish_reason: tool ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (tool) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture', models: ['worker', 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 1276, workerName: 'memory', agentDir });
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
    client = await spawnAcpProcess({ ...options, permissionHandler: async () => ({ outcome: { outcome: 'cancelled' } }) });
    await client.connect(); const session = await client.newSession(cwd);
    await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 5000 }));
    await client.prompt(session, 'bootstrap');
    await client.prompt(session, 'SESSION-GRANT: allow writing marker.txt during this session');
    // The update runs in the background; wait for the fixture provider response to be consumed.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await client.prompt(session, 'write the marker');
    expect(await readFile(marker, 'utf8')).toBe('ok');
    const updaterRequests = requests.filter((r) => r.model === 'judge' && r.messages.some((m: any) => m.role === 'system' && m.content.startsWith('Update a memory')));
    expect(updaterRequests.length).toBeGreaterThanOrEqual(1);
    const judge = requests.find((r) => r.model === 'judge' && r.messages.some((m: any) => m.role === 'system' && m.content.includes('Proposed operation')));
    expect(judge).toBeDefined();
    const system = judge.messages.find((m: any) => m.role === 'system').content;
    // If the second update is still pending, best effort intentionally omits the memory.
    // The fixture must let that update complete before the operation is proposed.
    expect(system).toContain('Session permission memory');
    expect(system).toContain('Allow writing marker.txt during the session');
  }, 45_000);
});
