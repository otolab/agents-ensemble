import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { decodePermissionInputFrame, type PermissionInputFrame } from '../../src/permission/permission-input-frame.js';
import { parsePermissionRequest } from '../../src/permission/permission-request.js';
import { createPermissionSystemV2Copy } from '../fixtures/permission-system-v2-copy.js';

// Real builtin Pi / pi-acp and sandbox; only the permission extension copy and
// the model's responses are fixtures. This isolates the worker boundary before
// coupling it to the conductor.
describe('isolated v2 sender through real builtin Pi worker', () => {
  it('carries parent and nested tool_call data through real permission gates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-v2-worker-'));
    let server: Server | undefined;
    let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
    let verify: (() => Promise<void>) | undefined;
    const pidFile = join(root, 'pids');
    const frames: PermissionInputFrame[] = [];
    const displays: string[] = [];
    const requests: string[] = [];
    try {
      const copyRoot = join(root, 'permission-copy');
      const cwd = join(root, 'work'); const agentDir = join(root, 'agent'); const home = join(root, 'home');
      const permissionDir = join(agentDir, 'extensions/pi-permission-system');
      await Promise.all([copyRoot, cwd, agentDir, home, permissionDir].map((p) => mkdir(p, { recursive: true })));
      const copy = await createPermissionSystemV2Copy(copyRoot); verify = copy.verifyOriginal;
      const longDir = join(root, 'outside', ...Array.from({ length: 9 }, (_, i) => `${i}-${'d'.repeat(52)}`));
      await mkdir(longDir, { recursive: true });
      const readA = join(longDir, 'read-a.txt'); const readB = join(longDir, 'read-b.txt');
      await writeFile(readA, 'A'); await writeFile(readB, 'B');
      await writeFile(join(permissionDir, 'config.json'), JSON.stringify({ permission: { '*': 'ask', path_read: 'ask', external_directory_read: 'ask' } }));
      const lifecycle = join(root, 'lifecycle.mjs');
      await writeFile(lifecycle, `import { appendFileSync } from 'node:fs';\nexport default function() { appendFileSync(${JSON.stringify(pidFile)}, String(process.pid) + '\\n'); }\n`);
      const provider = 'fixture'; const model = 'fixture-worker';
      const command = `printf 'bash-child-marker' # ${'x'.repeat(1200)} bash-terminal`;
      const code = `// ${'z'.repeat(1300)} parent-terminal\nconst results = await Promise.allSettled([tools.read({path: ${JSON.stringify(readA)}}), tools.read({path: ${JSON.stringify(readB)}}), tools.bash({command: ${JSON.stringify(command)}})]); for (const r of results) text(JSON.stringify(r.status === 'rejected' ? {status: r.status, reason: String(r.reason)} : r));`;
      let count = 0;
      server = createServer((req, res) => {
        void (async () => {
          let body = ''; for await (const chunk of req) body += String(chunk); requests.push(body);
          const first = count++ === 0;
          const delta = first ? { tool_calls: [{ index: 0, id: 'parent-call', type: 'function', function: { name: 'codemode', arguments: JSON.stringify({ code }) } }] }
            : { content: 'fixture completed' };
          const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: first ? null : 'stop' }] };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          if (first) res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
        })().catch((error) => res.writeHead(500).end(String(error)));
      });
      server.listen(0, '127.0.0.1'); await once(server, 'listening');
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
      await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: { api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [{ id: model, name: model, contextWindow: 16000, maxTokens: 1000, reasoning: false }] } } }));
      await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' }, defaultTools: ['+codemode'], extensions: [lifecycle] }));
      const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: `${provider}/${model}` } }, tags: { default: 'default' } } } as EnsembleConfig;
      const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }),
        { repoRoot: cwd, issueNumber: 1038, workerName: 'fixture', agentDir });
      resolved.env = { ...resolved.env, ENSEMBLE_PI_PERMISSION_EXTENSION: copy.entry };
      const spawn = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd,
        env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', NODE_DISABLE_COMPILE_CACHE: '1' } });
      client = await spawnAcpProcess({ ...spawn, permissionHandler: async (raw) => {
        const request = parsePermissionRequest(raw);
        frames.push(decodePermissionInputFrame(raw));
        const title = (raw as { toolCall?: { title?: string } }).toolCall?.title ?? '';
        displays.push(title);
        const yes = request.options?.find((option) => option.name === 'Yes');
        return yes ? { outcome: { outcome: 'selected', optionId: yes.optionId } } : { outcome: { outcome: 'cancelled' } };
      } });
      await client.connect(); const sessionId = await client.newSession(cwd);
      const result = await client.prompt(sessionId, 'Run the fixture.');
      const available = frames.filter((frame): frame is Extract<PermissionInputFrame, { status: 'available' }> => frame.status === 'available');
      console.log('worker boundary summary:', JSON.stringify({ stopReason: result.stopReason,
        frames: available.map(({ gateRequestId, executionId, toolName, parent }) => ({ gateRequestId, executionId, toolName, parent })),
        unavailable: frames.length - available.length, workerModelRequests: requests.length,
        sandboxFailure: requests.some((r) => /sandbox-exec|sandbox_apply|SANDBOX_UNAVAILABLE/u.test(r)) }));
      expect(result.stopReason).toBe('end_turn');
      expect(available.find((f) => f.toolName === 'codemode' && f.executionId === 'parent-call')).toMatchObject({ parent: { status: 'root' }, input: { code } });
      const children = available.filter((f) => f.parent?.status === 'known' && f.parent.executionId === 'parent-call');
      const read = children.filter((f) => f.toolName === 'read');
      const bash = children.filter((f) => f.toolName === 'bash');
      expect(new Set(read.map((f) => f.executionId)).size).toBeGreaterThanOrEqual(2);
      expect(read.length).toBeGreaterThan(new Set(read.map((f) => f.executionId)).size);
      expect(new Set(read.map((f) => f.input.path))).toEqual(new Set([readA, readB]));
      expect(bash.some((f) => f.input.command === command)).toBe(true);
      expect(new Set(available.map((f) => f.gateRequestId)).size).toBe(available.length);
      expect(displays.length).toBe(available.length);
    } finally {
      try {
        await client?.close();
      } finally {
        try {
          const pids = (await readFile(pidFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
          if (requests.length && !pids.length) throw new Error('worker model ran without a recorded Pi process');
          await vi.waitFor(() => { for (const pid of pids) {
            try { process.kill(pid, 0); throw new Error(`Pi child ${pid} still alive`); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
          } }, { timeout: 5000, interval: 20 });
        } finally {
          try {
            if (server?.listening) await new Promise<void>((resolve, reject) => server!.close((e) => e ? reject(e) : resolve()));
          } finally {
            try { await verify?.(); } finally { await rm(root, { recursive: true, force: true }); }
          }
        }
      }
    }
  }, 60_000);
});
