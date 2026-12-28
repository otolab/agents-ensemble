import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as yaml from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { configurePiWorkerRuntime, resolveBundledPiPermissionExtensionPath, resolveBuiltinPiAcpEntrypointPath, resolveBuiltinPiAcpWrapperPath } from '../../src/acp/pi-runtime.js';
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
import { permissionInputNamespace } from '../../src/permission/permission-input-frame.js';
import { getProjectTrust, setProjectTrust } from '../../src/project-trust.js';

const issue = { owner: 'org', repo: 'repo', number: 1038, url: 'https://github.com/org/repo/issues/1038' } as const;
type Message = { role: string; content?: unknown; tool_call_id?: string };
type ObservedRaw = { sessionId: string; toolCall: { title: string; rawInput: { title: string } };
  _meta: Record<string, { version: number; requestId: string; executionId: string; toolName: string; parent: unknown; input: { status: string; payload: string } }> };
const textOf = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content)
  ? content.map((item) => item && typeof item === 'object' && typeof item.text === 'string' ? item.text : '').join('\n')
  : JSON.stringify(content);
function resultYaml(content: unknown): Record<string, unknown> {
  const text = textOf(content);
  const match = /```yaml\n# get_permission_input\n([\s\S]*?)\n```/u.exec(text);
  if (!match) throw new Error(`missing get_permission_input tool result: ${text.slice(0, 400)}`);
  return yaml.load(match[1]!) as Record<string, unknown>;
}

describe('published sender through the adopted pi-acp, real Pi worker and Pi conductor', () => {
  it('retrieves each exact pending in the conductor model tool-result history', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-v2-conductor-'));
    const shutdown = new AbortController();
    let server: Server | undefined;
    const pidFile = join(root, 'pids');
    const adapterPidFile = join(root, 'adapter-pids');
    const errors: unknown[] = [];
    const modelResults: Array<Record<string, unknown>> = [];
    const cancelledResults: Array<Record<string, unknown>> = [];
    const loggerEvents: string[] = [];
    const rawByPending = new Map<string, ObservedRaw>();
    const observedConductorNotifications: string[] = [];
    const workerBodies: string[] = [];
    const calls = new Map<string, { phase: 'get' | 'resolve' | 'after' | 'dispatch'; pendingId?: string; cancel?: boolean }>();
    let workerCount = 0; let conductorCount = 0; let nextCall = 0; let dispatched = false;
    let cancelledOne = false; const readGateCounts = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const cwd = join(root, 'work');
      const agentDir = join(root, 'worker-agent'); const conductorAgent = join(root, 'conductor-agent');
      const conductorProject = join(root, 'conductor-project'); const home = join(root, 'home');
      const permissionDir = join(agentDir, 'extensions/pi-permission-system');
      await Promise.all([cwd, agentDir, conductorAgent, conductorProject, home, permissionDir].map((p) => mkdir(p, { recursive: true })));
      const userRoot = join(root, 'ensemble-user');
      vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
      setProjectTrust(root, true, { userEnsembleRoot: userRoot });
      const senderEntry = resolveBundledPiPermissionExtensionPath();
      const senderBytes = await readFile(senderEntry);
      console.log('published sender entrypoint:', senderEntry, 'sha256:', createHash('sha256').update(senderBytes).digest('hex'));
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
            const raw = rawByPending.get(id);
            if (!raw || text.includes(permissionInputNamespace) || text.includes(raw._meta[permissionInputNamespace].input.payload)) {
              throw new Error('notification leaked or lacked same pending metadata');
            }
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
        { repoRoot: cwd, projectTrusted: getProjectTrust(root, { userEnsembleRoot: userRoot }).trusted, issueNumber: 1038, workerName: 'fixture', agentDir });
      expect(resolved.env?.ENSEMBLE_PI_PERMISSION_EXTENSION).toBe(senderEntry);
      const spawn = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd,
        env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', NODE_DISABLE_COMPILE_CACHE: '1' } });
      // Copy the builtin wrapper only to record its PID and resolve its local
      // imports; retain its normal adapter resolver, config and storage setup.
      const wrapperPath = resolveBuiltinPiAcpWrapperPath();
      let wrapper = await readFile(wrapperPath, 'utf8');
      for (const name of ['pi-builtin-config.js', 'pi-session-map.js', 'pi-runtime.js']) {
        const before = `'./${name}'`;
        if (wrapper.split(before).length !== 2) throw new Error(`wrapper import changed: ${name}`);
        wrapper = wrapper.replace(before, JSON.stringify(pathToFileURL(join(dirname(wrapperPath), name)).href));
      }
      const target = 'pathToFileURL(resolveBuiltinPiAcpEntrypointPath()).href';
      if (wrapper.split(target).length !== 2) throw new Error('wrapper adapter import changed');
      const shebang = '#!/usr/bin/env node';
      if (!wrapper.startsWith(shebang)) throw new Error('wrapper shebang changed');
      wrapper = wrapper.replace(shebang, `${shebang}\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(adapterPidFile)}, String(process.pid) + '\\n');`);
      const isolatedWrapper = join(root, 'wrapper.mjs');
      await writeFile(isolatedWrapper, wrapper);
      const entrypoint = resolveBuiltinPiAcpEntrypointPath();
      const adapterBytes = await readFile(entrypoint);
      console.log('adopted pi-acp entrypoint:', entrypoint, 'sha256:', createHash('sha256').update(adapterBytes).digest('hex'));
      expect(spawn.command).toBe(process.execPath);
      expect(spawn.args?.[0]).toBe(wrapperPath);
      spawn.args = [isolatedWrapper, ...(spawn.args?.slice(1) ?? [])];
      vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] });
      vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
      const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
      const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: root });
      logger.subscribe((event) => {
        if (event.type !== 'permission.pending') return;
        const id = event.permission.id;
        const raw = pipeline.pending.get(id)?.request.raw as ObservedRaw | undefined;
        if (raw?._meta?.[permissionInputNamespace]) rawByPending.set(id, raw);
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
        workerCount, conductorCount, pending: rawByPending.size, received: modelResults.length, after: cancelledResults.length,
        resultIds: modelResults.map(({ pendingId, gateRequestId, executionId, toolName, parent }) => ({ pendingId, gateRequestId, executionId, toolName, parent })),
        sandboxFailure: /sandbox-exec|sandbox_apply|SANDBOX_UNAVAILABLE/u.test(workerToolText),
        bashOutputObserved: workerToolText.includes('bash-child-marker'), errors: errors.map(String) }));
      expect(errors).toEqual([]); expect(result.workerFailures).toEqual([]);
      expect(modelResults).toHaveLength(8); expect(rawByPending.size).toBe(8);
      expect(cancelledResults.length).toBe(modelResults.length);
      expect(cancelledOne).toBe(true);
      expect(loggerEvents.length).toBe(modelResults.length); expect(observedConductorNotifications.length).toBe(modelResults.length);
      for (const notification of observedConductorNotifications) {
        const match = /```yaml\n# permission.pending\n([\s\S]*?)\n```/u.exec(notification);
        expect(match).not.toBeNull();
        const shown = yaml.load(match![1]!) as { brief?: unknown; operatorSummary?: unknown; request?: { rawIsInputRedacted?: boolean }; inputRetrieval?: { statusAtNotification?: string } };
        expect(shown.brief).toBeDefined();
        expect(typeof shown.operatorSummary).toBe('string');
        expect(shown.request?.rawIsInputRedacted).toBe(true);
        expect(shown.inputRetrieval?.statusAtNotification).toBe('available');
      }
      expect(workerToolText).toContain('The user denied this \'read\' call');
      expect(workerToolText).toMatch(/"value":"[AB]"/u);
      if (/SANDBOX_UNAVAILABLE/u.test(workerToolText)) {
        expect(workerToolText).toMatch(/sandbox runner failed before the command ran/u);
        expect(workerToolText).not.toContain('bash-child-marker');
      } else {
        expect(workerToolText).toContain('bash-child-marker');
      }
      for (const [id, raw] of rawByPending) {
        const body = raw._meta[permissionInputNamespace];
        const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64');
        expect(raw.toolCall.title).toBe(raw.toolCall.rawInput.title);
        expect(raw.toolCall.title).not.toContain(encoded);
        expect(raw.toolCall.rawInput.title).not.toContain(encoded);
        expect(raw.toolCall.title).not.toMatch(/\n@@ENS-(?:DATA|END)/u);
        expect(raw.toolCall.rawInput.title).not.toMatch(/\n@@ENS-(?:DATA|END)/u);
        expect(body.version).toBe(2);
        expect(body.input.status).toBe('available');
        const found = modelResults.find((item) => item.pendingId === id);
        expect(found).toMatchObject({ status: 'available', sessionId: raw.sessionId, gateRequestId: body.requestId, executionId: body.executionId,
          toolName: body.toolName, parent: body.parent, input: JSON.parse(body.input.payload) });
        for (const event of [...loggerEvents, ...observedConductorNotifications]) {
          expect(event).not.toContain(encoded);
          expect(event).not.toContain(permissionInputNamespace);
          expect(event).not.toContain(body.input.payload);
          expect(event).not.toContain(JSON.stringify(body.input.payload));
        }
      }
      for (const event of loggerEvents) expect(JSON.parse(event)).toMatchObject({ rawIsInputRedacted: true,
        inputRetrieval: { statusAtNotification: 'available' } });
      expect(code.length).toBeGreaterThan(1000);
      expect(code).toContain('parent-terminal');
      expect(command.length).toBeGreaterThan(1000);
      expect(command).toContain('bash-terminal');
      const parent = modelResults.find((r) => r.executionId === 'parent-call' && r.toolName === 'codemode');
      expect(parent).toMatchObject({ status: 'available', parent: { status: 'root' }, input: { code } });
      const children = modelResults.filter((r) => (r.parent as { status?: string; executionId?: string })?.executionId === 'parent-call');
      const reads = children.filter((r) => r.toolName === 'read'); const bashes = children.filter((r) => r.toolName === 'bash');
      expect(reads).toHaveLength(6);
      expect(bashes).toHaveLength(1);
      expect(new Set(reads.map((r) => r.executionId)).size).toBe(2);
      expect([...readGateCounts.values()].sort()).toEqual([3, 3]);
      expect(new Set(reads.map((r) => (r.input as { path: string }).path))).toEqual(new Set([readA, readB]));
      expect(bashes.some((r) => (r.input as { command: string }).command === command)).toBe(true);
      expect(new Set(modelResults.map((r) => r.gateRequestId)).size).toBe(modelResults.length);
      expect(new Set(modelResults.map((r) => r.pendingId)).size).toBe(modelResults.length);
      expect(await readFile(entrypoint)).toEqual(adapterBytes);
      expect(await readFile(senderEntry)).toEqual(senderBytes);
    } finally {
      if (timer) clearTimeout(timer);
      shutdown.abort(); vi.restoreAllMocks(); vi.unstubAllEnvs();
      try {
        const pids = (await readFile(pidFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
        const adapterPids = (await readFile(adapterPidFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
        if (workerCount && (!pids.length || !adapterPids.length)) throw new Error('worker model ran without recorded Pi and adapter processes');
        pids.push(...adapterPids);
        await vi.waitFor(() => { for (const pid of pids) {
          try { process.kill(pid, 0); throw new Error(`Pi child ${pid} still alive`); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
        } }, { timeout: 5000, interval: 20 });
      } finally {
        try {
          if (server?.listening) await new Promise<void>((resolve, reject) => server!.close((e) => e ? reject(e) : resolve()));
        } finally {
          await rm(root, { recursive: true, force: true });
          console.log('cleanup: Pi/adapter pids exited; loopback closed; temporary test root removed');
        }
      }
    }
  }, 65_000);
});
