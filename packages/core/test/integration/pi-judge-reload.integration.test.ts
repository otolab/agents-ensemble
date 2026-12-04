import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureBuiltinPiConfig } from '../../src/acp/pi-builtin-config.js';
import { resolveBundledPiCliPath, resolveBundledPiJudgeExtensionPath, resolveBundledPiPermissionExtensionPath, resolveBundledPiSandboxExtensionPath } from '../../src/acp/pi-runtime.js';

describe('model judge registration across Pi RPC reload', () => {
  let root = ''; let child: ChildProcessWithoutNullStreams | undefined;
  afterEach(async () => {
    if (child) {
      const process = child; child = undefined;
      if (process.exitCode === null && process.signalCode === null) {
        const closed = new Promise<void>((resolve) => process.once('close', () => resolve()));
        process.stdin.end();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([closed, new Promise<void>((resolve) => { timer = setTimeout(() => { process.kill('SIGKILL'); resolve(); }, 3000); })]);
        if (timer) clearTimeout(timer);
      }
    }
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  it('registers the real judge once on a new service after reload', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-judge-reload-'));
    const agentDir = join(root, 'agent'); const log = join(root, 'events.jsonl'); const observer = join(root, 'observer.mjs');
    await mkdir(agentDir, { recursive: true });
    ensureBuiltinPiConfig({ agentDir });
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-not-a-credential', models: [{ id: 'worker', name: 'worker', contextWindow: 16000, maxTokens: 1000, reasoning: false }] } } }));
    const serviceModule = pathToFileURL(createRequire(import.meta.url).resolve('@gotgenes/pi-permission-system')).href;
    await writeFile(observer, `import { appendFileSync } from 'node:fs';
import { getPermissionsService } from ${JSON.stringify(serviceModule)};
const key = Symbol.for('ensemble-test-judge-reload-service');
export default function(pi) {
 pi.events.on('permissions:ready', ({sessionId}) => {
  const service = getPermissionsService(sessionId); if (!service) return;
  const previous = globalThis[key]; let result = 'duplicate';
  try { const dispose = service.registerAuthorizer('ensemble-model-judge', async () => ({kind:'allow'})); result = 'unexpected-registration'; dispose(); } catch {}
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ event:'ready', sessionId, sameService: previous ? previous === service : null, result }) + '\\n');
  globalThis[key] = service;
 });
 pi.registerCommand('judge_reload_probe', { description:'Reload fixture', handler: async (_args, ctx) => {
  await ctx.reload(); appendFileSync(${JSON.stringify(log)}, JSON.stringify({event:'done'}) + '\\n');
 }});
}`);
    child = spawn(process.execPath, [resolveBundledPiCliPath(), '-e', resolveBundledPiSandboxExtensionPath(), '-e', resolveBundledPiJudgeExtensionPath(), '-e', observer, '-e', resolveBundledPiPermissionExtensionPath(), '--mode', 'rpc', '--no-session', '--provider', 'probe', '--model', 'worker'], {
      cwd: root, env: { ...process.env, HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: agentDir, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
    child.stdin.on('error', () => {});
    const waitFor = async (predicate: () => Promise<boolean>, label: string) => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (await predicate()) return;
        if (child?.exitCode !== null) throw new Error(`Pi exited during ${label}: ${stderr}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timed out waiting for ${label}: ${stderr}`);
    };
    const rows = async () => {
      try { return (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    };
    await waitFor(async () => (await rows()).some((row) => row.event === 'ready'), 'initial ready');
    child.stdin.write(JSON.stringify({ id: 'reload', type: 'prompt', message: '/judge_reload_probe' }) + '\n');
    await waitFor(async () => (await rows()).some((row) => row.event === 'done'), 'reload completion');
    child.stdin.write(JSON.stringify({ id: 'commands', type: 'get_commands' }) + '\n');
    await waitFor(async () => stdout.split('\n').some((line) => { try { const msg = JSON.parse(line); return msg.id === 'commands' && msg.success; } catch { return false; } }), 'RPC after reload');
    const events = await rows(); const ready = events.filter((row) => row.event === 'ready');
    expect(ready.length).toBeGreaterThanOrEqual(2);
    expect(ready.every((row) => row.result === 'duplicate')).toBe(true);
    const newService = ready.find((row, index) => index > 0 && row.sameService === false);
    expect(newService).toBeDefined();
    expect(newService.sessionId).toBe(ready[0].sessionId);
  }, 45_000);
});
