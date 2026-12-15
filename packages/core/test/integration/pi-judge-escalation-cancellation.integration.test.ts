import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { ConductorAgent, ConductorAgentCreateOptions, ConductorAgentFactory } from '../../src/conductor/conductor-agent.js';
import { runConductorSession } from '../../src/conductor/conductor-session.js';
import { SessionLogger, type SessionLogEvent } from '../../src/conductor/session/session-logger.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../src/config/defaults.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import * as issueContext from '../../src/github/issue-context.js';
import * as githubAuth from '../../src/github/resolve-github-auth-token.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import type { Profile } from '../../src/profile/types.js';
import { extractYamlScalar } from './helpers/conductor-session-assertions.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

const issue = { owner: 'org', repo: 'repo', number: 1003, url: 'https://github.com/org/repo/issues/1003' } as const;
const profile: Profile = {
  conductor: { backend: 'cursor' },
  agents: { fixture: { prompt: { instructions: ['Run fixture tools.'] } } },
  workers: [{ name: 'target', kind: 'fixture' }, { name: 'other', kind: 'fixture' }],
};
type Pending = Extract<SessionLogEvent, { type: 'permission.pending' }>;
type Round = Extract<SessionLogEvent, { type: 'worker.round' }>;

describe.skipIf(process.platform === 'win32')('builtin judge registration failure cancellation through ConductorSession', () => {
  let root = '';
  let server: Server | undefined;
  let shutdown: AbortController | undefined;
  let releaseOther: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  afterEach(async () => {
    releaseOther?.(); releaseOther = undefined;
    shutdown?.abort(); shutdown = undefined;
    unsubscribe?.(); unsubscribe = undefined;
    vi.restoreAllMocks();
    const resources = { server, root }; server = undefined; root = '';
    await cleanupPiPermissionResources(resources);
  });

  it.each(['cancelled', 'receipt'] as const)('preempts startup and explicitly resolves %s without consuming another pending', async (decision) => {
    root = await mkdtemp(join(tmpdir(), 'pi-judge-conductor-'));
    const repo = join(root, 'repo'); const cwd = join(root, 'linked');
    const agentDir = join(root, 'agent'); const home = join(root, 'home'); const template = join(root, 'git-template');
    await Promise.all([repo, agentDir, home, template].map((path) => mkdir(path)));
    const gitEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { env: gitEnv, encoding: 'utf8' });
    git('init', `--template=${template}`, repo);
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
    git('-C', repo, 'worktree', 'add', '-b', 'fixture', cwd);
    const original = join(cwd, 'cancelled-marker'); const next = join(cwd, 'next-marker'); const other = join(cwd, 'other-marker');
    await mkdir(join(agentDir, 'extensions/ensemble-model-judge'), { recursive: true });
    await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 5000 }));
    const foreign = join(root, 'foreign.mjs'); const wrapper = join(root, 'wrapper.sh'); const foreignCalls = join(root, 'foreign-calls');
    const service = pathToFileURL(createRequire(import.meta.url).resolve('@gotgenes/pi-permission-system')).href;
    await writeFile(foreign, `import { appendFileSync } from 'node:fs'; import { getPermissionsService } from ${JSON.stringify(service)};
export default function(pi) { let previous; pi.events.on('permissions:ready', ({sessionId}) => { const svc = getPermissionsService(sessionId); if (!svc || svc === previous) return; previous = svc; svc.registerAuthorizer('ensemble-model-judge', async () => { appendFileSync(${JSON.stringify(foreignCalls)}, 'called\\n'); return {kind:'allow'}; }); }); }
`);
    await writeFile(wrapper, `#!/bin/sh
set -eu
export HOME="$ENSEMBLE_PI_CLI_HOME" USERPROFILE="$ENSEMBLE_PI_CLI_HOME"
exec "$ENSEMBLE_PI_CLI_NODE" "$ENSEMBLE_PI_CLI_EXECUTABLE" -e "$ENSEMBLE_PI_SANDBOX_EXTENSION" -e "$TEST_FOREIGN" -e "$ENSEMBLE_PI_JUDGE_EXTENSION" -e "$ENSEMBLE_PI_PERMISSION_EXTENSION" "$@"
`); await chmod(wrapper, 0o700);
    let tools: ConductorAgentCreateOptions['customTools'];
    let otherArrived!: () => void;
    const otherReady = new Promise<void>((resolve) => { otherArrived = resolve; releaseOther = resolve; });
    const serverErrors: unknown[] = [];
    let preempted = false;
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as { model: string; messages: Array<{ role: string; content?: unknown }> };
        if (parsed.model === 'judge' && body.includes(other)) { response.writeHead(500).end('fixture unavailable'); return; }
        const messages = parsed.messages ?? [];
        let userIndex = -1;
        for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'user') { userIndex = i; break; }
        const user = JSON.stringify(messages[userIndex]?.content ?? '');
        const finishedTool = messages.slice(userIndex + 1).some((message) => message.role === 'tool');
        const target = user.includes('ORIGINAL FIXTURE TASK') ? original : user.includes('NEXT FIXTURE TASK') ? next : user.includes('OTHER FIXTURE TASK') ? other : undefined;
        const call = parsed.model === 'worker' && target && !finishedTool;
        const delta = parsed.model === 'judge'
          ? { content: JSON.stringify({ risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' }) }
          : call ? { tool_calls: [{ index: 0, id: `call-${target === original ? 'original' : target === next ? 'next' : 'other'}`, type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: target, content: 'fixture-marker' }) } }] }
            : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: call ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (call) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch((error) => { serverErrors.push(error); shutdown?.abort(); response.destroy(); });
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const workerConfig = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } } } as EnsembleConfig;
    vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] });
    vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
    const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: root });
    const pending: Pending[] = []; const rounds: Round[] = [];
    const prompts: Array<{ worker: string; prompt: string; session: string; phase: 'start' | 'finish'; stopReason?: string }> = [];
    unsubscribe = logger.subscribe((event) => {
      if (event.type === 'permission.pending') {
        pending.push(event);
        if (JSON.stringify(event.permission.request.raw).includes('other-marker')) otherArrived();
      }
      if (event.type === 'worker.round') rounds.push(event);
    });
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let sendCount = 0; let originalId: string | undefined; let otherId: string | undefined;
    const fake: ConductorAgent = {
      agentId: 'fixture-conductor',
      async send(message) {
        sendCount++;
        if (sendCount === 1) {
          await tools!.prompt_worker!.execute({ worker: 'target', instruction: 'ORIGINAL FIXTURE TASK' });
          await tools!.prompt_worker!.execute({ worker: 'other', instruction: 'OTHER FIXTURE TASK' });
        } else if (message.includes('```yaml\n# permission.pending\n')) {
          const id = extractYamlScalar(message, 'id');
          const event = pending.find((item) => item.permission.id === id);
          if (!id || !event) throw new Error(`unknown pending: ${message}`);
          const raw = JSON.stringify(event.permission.request.raw);
          if (raw.includes('other-marker')) otherId = id;
          else if (raw.includes('Model judge connection failed')) {
            const option = event.permission.request.options?.find((item) => item.name === 'Acknowledge receipt');
            if (!option) throw new Error('missing acknowledgement option');
            expect(raw).toContain('does not establish the judge connection or authorize any operation');
            if (!originalId) {
              originalId = id;
              await otherReady;
              const otherEntry = pending.find((item) => JSON.stringify(item.permission.request.raw).includes('other-marker'));
              if (!otherEntry) throw new Error('other pending missing');
              otherId = otherEntry.permission.id;
              expect(pipeline.pending.get(otherId)).toBeDefined();
              const preempt = await tools!.prompt_worker!.execute({ worker: 'target', instruction: 'NEXT FIXTURE TASK', preempt: true });
              expect(preempt.structuredContent?.status).toBe('preempted');
              preempted = true;
              const resolution = decision === 'cancelled' ? { requestId: id, decision: 'cancelled' } : { requestId: id, decision: 'select', optionId: option.optionId };
              await tools!.resolve_permission!.execute(resolution);
              expect(pipeline.pending.get(id)).toBeUndefined();
              expect(pipeline.pending.get(otherId)).toBeDefined();
              await tools!.resolve_permission!.execute({ requestId: otherId, decision: 'cancelled' });
            } else {
              expect(decision).toBe('cancelled');
              await tools!.resolve_permission!.execute({ requestId: id, decision: 'select', optionId: option.optionId });
            }
          } else throw new Error(`unexpected pending: ${raw}`);
        }
        return { runId: `fixture-${sendCount}`, status: 'finished', result: 'fixture conductor response' };
      },
      async reload() {}, async getUsage() { return {}; }, async setSystemPrompt() {}, async close() {},
    };
    const factory: ConductorAgentFactory = {
      async create(options) { tools = options.customTools; return fake; },
      async resume(_id, options) { tools = options.customTools; return fake; },
    };
    shutdown = new AbortController();
    const timer = setTimeout(() => shutdown?.abort(), 40_000);
    let result;
    try {
      result = await runConductorSession({
        issueUrl: issue.url, repoRoot: root, ensembleConfig: DEFAULT_ENSEMBLE_CONFIG, profile,
        defaultAcp: { defaultAcpCommand: process.execPath },
        workerWorktree: { path: cwd, branch: 'fixture', issue, inRepo: true },
        conductorAgentFactory: factory, permissionPipeline: pipeline,
        connectAcp: async ({ cwd: workerCwd, permissionHandler, spawn }) => {
          if (!permissionHandler || !spawn?.workerName) throw new Error('worker bridge identity missing');
          const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config: workerConfig } }), { repoRoot: cwd, issueNumber: 1003, workerName: spawn.workerName, agentDir });
          const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd: workerCwd, env: { ...gitEnv, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
          if (spawn.workerName === 'target') options.env = { ...options.env, PI_ACP_PI_COMMAND: wrapper, TEST_FOREIGN: foreign };
          const bridge = await AcpBridge.connect({ ...options, cwd: workerCwd, permissionHandler });
          const run = bridge.promptSession.bind(bridge);
          const worker = spawn.workerName;
          vi.spyOn(bridge, 'promptSession').mockImplementation(async (session, prompt, promptOptions) => {
            prompts.push({ worker, prompt, session, phase: 'start' });
            const result = await run(session, prompt, promptOptions);
            prompts.push({ worker, prompt, session, phase: 'finish', stopReason: result.stopReason });
            return result;
          });
          return bridge;
        },
        ownsWorkerAcpConnections: true, sessionLogger: logger, shutdownSignal: shutdown.signal,
        disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false, maxTurns: 12,
      });
    } finally { clearTimeout(timer); }
    expect(serverErrors).toEqual([]);
    expect(result.workerFailures).toEqual([]);
    expect(preempted).toBe(true);
    expect(originalId).toBeDefined(); expect(otherId).toBeDefined(); expect(originalId).not.toBe(otherId);
    expect(pipeline.pending.size).toBe(0);
    expect(existsSync(original)).toBe(false);
    expect(existsSync(other)).toBe(false);
    expect(await readFile(next, 'utf8')).toBe('fixture-marker');
    expect(await readFile(foreignCalls, 'utf8')).toBe('called\n');
    expect(pending.filter((item) => JSON.stringify(item.permission.request.raw).includes('Model judge connection failed'))).toHaveLength(decision === 'cancelled' ? 2 : 1);
    // The registration failure occurs on the worker's initial attach prompt,
    // before the queued ORIGINAL task can be dispatched.
    const originalFinish = prompts.findIndex((entry) => entry.worker === 'target' && entry.prompt !== 'NEXT FIXTURE TASK' && entry.phase === 'finish');
    const nextStart = prompts.findIndex((entry) => entry.worker === 'target' && entry.prompt === 'NEXT FIXTURE TASK' && entry.phase === 'start');
    expect(originalFinish).toBeGreaterThanOrEqual(0);
    expect(prompts[originalFinish]?.stopReason).toBe('cancelled');
    expect(prompts.some((entry) => entry.worker === 'target' && entry.prompt === 'ORIGINAL FIXTURE TASK')).toBe(false);
    expect(nextStart).toBeGreaterThan(originalFinish);
    expect(prompts[nextStart]?.session).toBe(prompts[originalFinish]?.session);
    expect(rounds.some((round) => round.dispatch.name === 'target' && round.dispatch.prompt === 'NEXT FIXTURE TASK' && round.dispatch.promptResult.stopReason === 'end_turn')).toBe(true);
  }, 50_000);
});
