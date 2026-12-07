import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../src/config/defaults.js';
import { createPiConductorAgentFactory } from '../../src/conductor/pi-conductor-agent.js';
import type { ConductorAgentFactory } from '../../src/conductor/conductor-agent.js';
import { runConductorSession } from '../../src/conductor/conductor-session.js';
import { SessionLogger } from '../../src/conductor/session/session-logger.js';
import * as issueContext from '../../src/github/issue-context.js';
import * as githubAuth from '../../src/github/resolve-github-auth-token.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { createPermissionSystemV2Copy } from '../fixtures/permission-system-v2-copy.js';

const issue = { owner: 'org', repo: 'repo', number: 1038, url: 'https://github.com/org/repo/issues/1038' } as const;
type Message = { role: string; content?: unknown; tool_call_id?: string };
const textOf = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content)
  ? content.map((item) => item && typeof item === 'object' && typeof item.text === 'string' ? item.text : '').join('\n')
  : JSON.stringify(content);
function resultYaml(content: unknown): Record<string, unknown> {
  const text = textOf(content);
  const match = /```yaml\n# get_permission_input\n([\s\S]*?)\n```/u.exec(text);
  if (!match) throw new Error(`missing get_permission_input tool result: ${text.slice(0, 400)}`);
  return yaml.load(match[1]!) as Record<string, unknown>;
}

describe('isolated sender through real Pi worker and Pi conductor', () => {
  // Legacy direct-title route is no longer an input source. Re-enable after
  // wiring this same fixture through the source-built pi-acp metadata adapter.
  it.skip('retrieves each exact pending in the conductor model tool-result history', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-v2-conductor-'));
    const shutdown = new AbortController();
    let server: Server | undefined;
    let verify: (() => Promise<void>) | undefined;
    const pidFile = join(root, 'pids');
    const errors: unknown[] = [];
    const modelResults: Array<Record<string, unknown>> = [];
    const cancelledResults: Array<Record<string, unknown>> = [];
    const loggerEvents: string[] = [];
    const encodedByPending = new Map<string, string>();
    const observedConductorNotifications: string[] = [];
    const workerBodies: string[] = [];
    const calls = new Map<string, { phase: 'get' | 'resolve' | 'after' | 'dispatch'; pendingId?: string; cancel?: boolean }>();
    let workerCount = 0; let conductorCount = 0; let nextCall = 0; let dispatched = false;
    let cancelledOne = false; const readGateCounts = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const copyRoot = join(root, 'permission-copy'); const cwd = join(root, 'work');
      const agentDir = join(root, 'worker-agent'); const conductorAgent = join(root, 'conductor-agent');
      const conductorProject = join(root, 'conductor-project'); const home = join(root, 'home');
      const permissionDir = join(agentDir, 'extensions/pi-permission-system');
      await Promise.all([copyRoot, cwd, agentDir, conductorAgent, conductorProject, home, permissionDir].map((p) => mkdir(p, { recursive: true })));
      const copy = await createPermissionSystemV2Copy(copyRoot); verify = copy.verifyOriginal;
      const longDir = join(root, 'outside', ...Array.from({ length: 9 }, (_, i) => `${i}-${'d'.repeat(52)}`));
      await mkdir(longDir, { recursive: true });
      const readA = join(longDir, 'read-a.txt'); const readB = join(longDir, 'read-b.txt');
      await writeFile(readA, 'A'); await writeFile(readB, 'B');
      const command = `printf 'bash-child-marker' # ${'x'.repeat(1200)} bash-terminal`;
      const code = `// ${'z'.repeat(1300)} parent-terminal\nconst results = await Promise.allSettled([tools.read({path: ${JSON.stringify(readA)}}), tools.read({path: ${JSON.stringify(readB)}}), tools.bash({command: ${JSON.stringify(command)}})]); for (const r of results) text(JSON.stringify(r.status === 'rejected' ? {status: r.status, reason: String(r.reason)} : r));`;
      await writeFile(join(permissionDir, 'config.json'), JSON.stringify({ permission: { '*': 'ask', path_read: 'ask', external_directory_read: 'ask' } }));
      const lifecycle = join(root, 'lifecycle.mjs');
      await writeFile(lifecycle, `import { appendFileSync } from 'node:fs';\nexport default function() { appendFileSync(${JSON.stringify(pidFile)}, String(process.pid) + '\\n'); }\n`);
      const provider = 'fixture'; const workerModel = 'fixture-worker'; const conductorModel = 'fixture-conductor';
      const send = (res: import('node:http').ServerResponse, model: string, tool?: { name: string; args: object; id: string }) => {
        const delta = tool ? { tool_calls: [{ index: 0, id: tool.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }
          : { content: 'fixture conductor response' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: tool ? null : 'stop' }] };
        res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (tool) res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      };
      const call = (phase: 'get' | 'resolve' | 'after' | 'dispatch', pendingId?: string, cancel = false) => {
        const id = `fixture-${++nextCall}`; calls.set(id, { phase, pendingId, cancel });
        if (phase === 'dispatch') return { id, name: 'prompt_worker', args: { worker: 'fixture', instruction: 'Run the fixture.' } };
        if (phase === 'resolve') return { id, name: 'resolve_permission', args: cancel
          ? { requestId: pendingId, decision: 'cancelled' }
          : { requestId: pendingId, decision: 'select', optionId: 'choice-0' } };
        return { id, name: 'get_permission_input', args: { pendingId } };
      };
      server = createServer((req, res) => {
        void (async () => {
          let body = ''; for await (const chunk of req) body += String(chunk);
          const parsed = JSON.parse(body) as { model: string; messages: Message[] };
          if (parsed.model === workerModel) {
            workerBodies.push(body);
            const n = workerCount++;
            if (n === 1) send(res, workerModel, { id: 'parent-call', name: 'codemode', args: { code } });
            else send(res, workerModel);
            return;
          }
          if (parsed.model !== conductorModel) throw new Error(`unexpected model ${parsed.model}`);
          conductorCount++;
          const last = parsed.messages[parsed.messages.length - 1]!;
          if (last.role === 'tool') {
            const previous = calls.get(last.tool_call_id ?? '');
            if (!previous) throw new Error(`unknown tool result ${JSON.stringify(last).slice(0, 300)}`);
            if (previous.phase === 'get') {
              const result = resultYaml(last.content); modelResults.push(result);
              if (result.pendingId !== previous.pendingId) throw new Error('tool result did not retain its pending ID');
              let cancel = false;
              if (result.toolName === 'read' && typeof result.executionId === 'string') {
                const count = (readGateCounts.get(result.executionId) ?? 0) + 1;
                readGateCounts.set(result.executionId, count);
                if (count === 3 && !cancelledOne) { cancel = true; cancelledOne = true; }
              }
              send(res, conductorModel, call('resolve', previous.pendingId, cancel)); return;
            }
            if (previous.phase === 'resolve') {
              const resolution = JSON.parse(textOf(last.content)) as { requestId?: string; decision?: string };
              if (resolution.requestId !== previous.pendingId || resolution.decision !== (previous.cancel ? 'cancelled' : 'select')) {
                throw new Error('permission resolution result did not match the requested pending and decision');
              }
              send(res, conductorModel, call('after', previous.pendingId)); return;
            }
            if (previous.phase === 'after') {
              const result = resultYaml(last.content); cancelledResults.push(result);
              if (result.pendingId !== previous.pendingId || result.reason !== 'pending_not_found') throw new Error('resolved pending was still retrievable');
            }
            send(res, conductorModel); return;
          }
          const text = textOf(last.content);
          if (text.includes('# permission.pending')) {
            observedConductorNotifications.push(text);
            const id = /^id: '?([^'\n]+)'?$/mu.exec(text)?.[1]?.trim();
            if (!id) throw new Error(`missing pending id in notification: ${text.slice(0, 500)}`);
            const encoded = encodedByPending.get(id);
            if (!encoded || text.includes(encoded)) throw new Error('notification did not redact same pending frame');
            send(res, conductorModel, call('get', id)); return;
          }
          if (!dispatched) { dispatched = true; send(res, conductorModel, call('dispatch')); return; }
          send(res, conductorModel);
        })().catch((error) => { errors.push(error); shutdown.abort(); res.destroy(error as Error); });
      });
      server.listen(0, '127.0.0.1'); await once(server, 'listening');
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
      const models = JSON.stringify({ providers: { [provider]: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`,
        models: [workerModel, conductorModel].map((id) => ({ id, name: id, contextWindow: 32000, maxTokens: 1000, reasoning: false })) } } });
      await writeFile(join(agentDir, 'models.json'), models); await writeFile(join(conductorProject, 'models.json'), models);
      await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' }, defaultTools: ['+codemode'], extensions: [lifecycle] }));
      const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: `${provider}/${workerModel}` } }, tags: { default: 'default' } } } as EnsembleConfig;
      const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }),
        { repoRoot: cwd, issueNumber: 1038, workerName: 'fixture', agentDir });
      resolved.env = { ...resolved.env, ENSEMBLE_PI_PERMISSION_EXTENSION: copy.entry };
      const spawn = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd,
        env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', NODE_DISABLE_COMPILE_CACHE: '1' } });
      vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] });
      vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
      const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
      const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: root });
      logger.subscribe((event) => {
        if (event.type !== 'permission.pending') return;
        const id = event.permission.id;
        const raw = pipeline.pending.get(id)?.request.raw as { toolCall?: { title?: string } } | undefined;
        const encoded = /\n@@ENS-DATA@@\n([A-Za-z0-9+/=]+)\n@@ENS-END v=2/u.exec(raw?.toolCall?.title ?? '')?.[1];
        if (encoded) encodedByPending.set(id, encoded);
        loggerEvents.push(JSON.stringify(event));
      });
      const pi = createPiConductorAgentFactory();
      const factory: ConductorAgentFactory = {
        create: (options) => pi.create({ ...options, cwd, sessionDir: join(root, 'conductor-sessions'),
          modelId: `${provider}/${conductorModel}`, apiKey: 'fixture-not-a-credential', pi: { agentDir: conductorAgent, projectDir: conductorProject },
          piExtensions: false, piSkills: false, piPromptResources: false, piInternalExtensions: false, builtinTools: false }),
        resume: (id, options) => pi.resume(id, options),
      };
      timer = setTimeout(() => shutdown.abort(), 50_000);
      const result = await runConductorSession({ issueUrl: issue.url, repoRoot: root, ensembleConfig: DEFAULT_ENSEMBLE_CONFIG,
        profile: { conductor: { backend: 'pi' }, agents: { fixture: { prompt: { instructions: ['Run fixture tools.'] } } }, workers: [{ name: 'fixture', kind: 'fixture' }] },
        defaultAcp: { defaultAcpCommand: process.execPath }, workerWorktree: { path: cwd, branch: 'fixture', issue, inRepo: true },
        conductorAgentFactory: factory, permissionPipeline: pipeline, sessionLogger: logger,
        connectAcp: async ({ cwd: workerCwd, permissionHandler }) => AcpBridge.connect({ ...spawn, cwd: workerCwd, permissionHandler }),
        ownsWorkerAcpConnections: true, shutdownSignal: shutdown.signal, disableGitHubMonitor: true,
        disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false, maxTurns: 40 });
      const workerToolText = workerBodies.flatMap((body) => (JSON.parse(body) as { messages: Message[] }).messages)
        .filter((message) => message.role === 'tool').map((message) => textOf(message.content)).join('\n');
      console.log('worker execution result:', workerToolText.slice(-1500));
      console.log('conductor boundary summary:', JSON.stringify({ stopReason: result.stopReason, failures: result.workerFailures.length,
        workerCount, conductorCount, pending: encodedByPending.size, received: modelResults.length, after: cancelledResults.length,
        resultIds: modelResults.map(({ pendingId, gateRequestId, executionId, toolName, parent }) => ({ pendingId, gateRequestId, executionId, toolName, parent })),
        sandboxFailure: /sandbox-exec|sandbox_apply|SANDBOX_UNAVAILABLE/u.test(workerToolText),
        bashOutputObserved: workerToolText.includes('bash-child-marker'), errors: errors.map(String) }));
      expect(errors).toEqual([]); expect(result.workerFailures).toEqual([]);
      expect(modelResults.length).toBe(encodedByPending.size); expect(modelResults.length).toBeGreaterThanOrEqual(4);
      expect(cancelledResults.length).toBe(modelResults.length);
      expect(cancelledOne).toBe(true);
      expect(loggerEvents.length).toBe(modelResults.length); expect(observedConductorNotifications.length).toBe(modelResults.length);
      for (const event of loggerEvents) for (const encoded of encodedByPending.values()) expect(event).not.toContain(encoded);
      const parent = modelResults.find((r) => r.executionId === 'parent-call' && r.toolName === 'codemode');
      expect(parent).toMatchObject({ status: 'available', parent: { status: 'root' }, input: { code } });
      const children = modelResults.filter((r) => (r.parent as { status?: string; executionId?: string })?.executionId === 'parent-call');
      const reads = children.filter((r) => r.toolName === 'read'); const bashes = children.filter((r) => r.toolName === 'bash');
      expect(new Set(reads.map((r) => r.executionId)).size).toBeGreaterThanOrEqual(2);
      expect(reads.length).toBeGreaterThan(new Set(reads.map((r) => r.executionId)).size);
      expect(new Set(reads.map((r) => (r.input as { path: string }).path))).toEqual(new Set([readA, readB]));
      expect(bashes.some((r) => (r.input as { command: string }).command === command)).toBe(true);
      expect(new Set(modelResults.map((r) => r.gateRequestId)).size).toBe(modelResults.length);
      expect(new Set(modelResults.map((r) => r.pendingId)).size).toBe(modelResults.length);
    } finally {
      if (timer) clearTimeout(timer);
      shutdown.abort(); vi.restoreAllMocks();
      try {
        const pids = (await readFile(pidFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
        if (workerCount && !pids.length) throw new Error('worker model ran without a recorded Pi process');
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
  }, 65_000);
});
