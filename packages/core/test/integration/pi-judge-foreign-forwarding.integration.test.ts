import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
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
const profile: Profile = { conductor: { backend: 'cursor' }, agents: { fixture: { prompt: { instructions: ['Run fixture.'] } } }, workers: [{ name: 'target', kind: 'fixture' }] };
type Pending = Extract<SessionLogEvent, { type: 'permission.pending' }>;

describe.skipIf(process.platform === 'win32')('parent registration collision and forwarded child through ConductorSession', () => {
  let root = ''; let server: Server | undefined; let shutdown: AbortController | undefined; let unsubscribe: (() => void) | undefined;
  let child: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => {
    await child?.close(); child = undefined;
    shutdown?.abort(); shutdown = undefined; unsubscribe?.(); unsubscribe = undefined; vi.restoreAllMocks();
    for (const name of ['parent-pid', 'child-pid']) {
      const path = join(root, name);
      if (!existsSync(path)) continue;
      const pid = Number(await readFile(path, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid ${name}: ${pid}`);
      await vi.waitFor(() => { try { process.kill(pid, 0); throw new Error(`fixture process ${pid} remains alive`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } }, { timeout: 5000 });
    }
    const resources = { server, root }; server = undefined; root = '';
    await cleanupPiPermissionResources(resources);
  });

  it.each(['defer', 'allow'] as const)('records an unchanged foreign %s verdict for the forwarded operation', async (foreignVerdict) => {
    root = await mkdtemp(join(tmpdir(), 'pi-judge-foreign-forward-'));
    const repo = join(root, 'repo'); const cwd = join(root, 'linked'); const agentDir = join(root, 'agent'); const home = join(root, 'home'); const template = join(root, 'git-template');
    await Promise.all([repo, agentDir, home, template].map((path) => mkdir(path)));
    const gitEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { env: gitEnv, encoding: 'utf8' });
    git('init', `--template=${template}`, repo);
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
    git('-C', repo, 'worktree', 'add', '-b', 'fixture', cwd);
    const foreign = join(root, 'foreign.mjs'); const wrapper = join(root, 'wrapper.sh'); const registered = join(root, 'foreign-registered');
    const foreignCalls = join(root, 'foreign-calls'); const childRegistration = join(root, 'child-registration'); const childPidFile = join(root, 'child-pid'); const marker = join(cwd, 'child-marker');
    const service = pathToFileURL(createRequire(import.meta.url).resolve('@gotgenes/pi-permission-system')).href;
    await writeFile(foreign, `import { appendFileSync, writeFileSync } from 'node:fs'; import { getPermissionsService } from ${JSON.stringify(service)};
export default function(pi) { writeFileSync(${JSON.stringify(join(root, 'parent-pid'))}, String(process.pid)); let previous; pi.events.on('permissions:ready', ({sessionId}) => { const svc = getPermissionsService(sessionId); if (!svc || svc === previous) return; previous = svc; svc.registerAuthorizer('ensemble-model-judge', async details => { appendFileSync(${JSON.stringify(foreignCalls)}, JSON.stringify({forwarding: details.forwarding, verdict: ${JSON.stringify(foreignVerdict)}}) + '\\n'); return {kind: ${JSON.stringify(foreignVerdict)}}; }); writeFileSync(${JSON.stringify(registered)}, sessionId); }); }
`);
    const observer = join(root, 'child-observer.mjs');
    await writeFile(observer, `import { writeFileSync } from 'node:fs'; import { getPermissionsService } from ${JSON.stringify(service)};
export default function(pi) { if (process.env.TEST_ROLE !== 'child') return; writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid)); pi.events.on('permissions:ready', ({sessionId}) => { const svc = getPermissionsService(sessionId); if (!svc) return; try { svc.registerAuthorizer('ensemble-model-judge', async () => ({kind:'defer'})); writeFileSync(${JSON.stringify(childRegistration)}, 'observer incorrectly registered'); } catch { writeFileSync(${JSON.stringify(childRegistration)}, 'duplicate rejected'); } }); }
`);
    await writeFile(wrapper, `#!/bin/sh
set -eu
export HOME="$ENSEMBLE_PI_CLI_HOME" USERPROFILE="$ENSEMBLE_PI_CLI_HOME"
exec "$ENSEMBLE_PI_CLI_NODE" "$ENSEMBLE_PI_CLI_EXECUTABLE" -e "$ENSEMBLE_PI_SANDBOX_EXTENSION" -e "$TEST_FOREIGN" -e "$ENSEMBLE_PI_JUDGE_EXTENSION" -e "$ENSEMBLE_PI_PERMISSION_EXTENSION" "$@"
`); await chmod(wrapper, 0o700);
    await mkdir(join(agentDir, 'extensions/ensemble-model-judge'), { recursive: true });
    await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'probe', model: 'judge' }));
    await mkdir(join(agentDir, 'extensions/pi-permission-system'), { recursive: true });
    await writeFile(join(agentDir, 'extensions/pi-permission-system/config.json'), JSON.stringify({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'], permissionReviewLog: true }));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ extensions: [observer] }));
    let judgeRequests = 0; let childRequests = 0;
    let releaseParent!: () => void;
    const parentHeld = new Promise<void>((resolve) => { releaseParent = resolve; });
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as { model: string; messages: Array<{ role: string; content?: unknown }> };
        if (parsed.model === 'judge') judgeRequests++;
        const messages = parsed.messages ?? [];
        const userIndex = messages.findLastIndex((message) => message.role === 'user');
        const isChild = JSON.stringify(messages[userIndex]?.content ?? '').includes('CHILD FORWARDED TASK');
        const hasResult = messages.slice(userIndex + 1).some((message) => message.role === 'tool');
        if (isChild) childRequests++;
        else if (parsed.model === 'worker') await parentHeld;
        const tool = parsed.model === 'worker' && isChild && !hasResult;
        const delta = parsed.model === 'judge' ? { content: JSON.stringify({ risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' }) }
          : tool ? { tool_calls: [{ index: 0, id: 'child-write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: marker, content: 'child-marker' }) } }] }
            : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: tool ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (tool) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address(); if (!address || typeof address === 'string') throw new Error('bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } } } as EnsembleConfig;
    vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] }); vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
    const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: root }); const pending: Pending[] = [];
    unsubscribe = logger.subscribe((event) => { if (event.type === 'permission.pending') pending.push(event); });
    const pipeline = new PermissionPipeline(); let tools: ConductorAgentCreateOptions['customTools']; let parentSessionDir = ''; let childError: unknown; let childFinished = false; let childLocalRequests = 0; let childOutcome = ''; let noticeCount = 0; let forwardedCount = 0;
    const startChild = async (parentSession: string) => {
      const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, storageRepoRoot: join(root, 'child-storage'), issueNumber: 1003, workerName: 'child', agentDir });
      const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { ...gitEnv, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
      options.env = { ...options.env, TEST_ROLE: 'child', PI_CODING_AGENT_SESSION_DIR: parentSessionDir, PI_SUBAGENT_PARENT_SESSION: parentSession };
      child = await spawnAcpProcess({ ...options, permissionHandler: async () => { childLocalRequests++; return { outcome: { outcome: 'cancelled' } }; } });
      await child.connect(); const session = await child.newSession(cwd);
      const result = await child.prompt(session, 'CHILD FORWARDED TASK'); childOutcome = result.stopReason;
      await child.close(); child = undefined;
      const pid = Number(await readFile(childPidFile, 'utf8'));
      await vi.waitFor(() => { try { process.kill(pid, 0); throw new Error(`child ${pid} still alive`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } }, { timeout: 5000 });
      childFinished = true; releaseParent(); shutdown?.abort();
    };
    const fake: ConductorAgent = { agentId: 'fixture-conductor', async send(message) {
      if (message.includes('```yaml\n# permission.pending\n')) {
        const id = extractYamlScalar(message, 'id'); const event = pending.find((entry) => entry.permission.id === id); if (!event) throw new Error(`missing pending: ${message}`);
        const raw = event.permission.request.raw as { sessionId: string; toolCall: { rawInput: { title: string } } };
        if (raw.toolCall.rawInput.title.includes('Model judge connection failed')) {
          noticeCount++;
          expect(raw.sessionId).toBe(event.permission.request.sessionId);
          expect(raw.sessionId).toBeTruthy(); expect(event.permission.workerId).toBeTruthy();
          expect(raw.toolCall.rawInput.title).toContain(await readFile(registered, 'utf8'));
          expect(raw.toolCall.rawInput.title).toContain('authorizer ensemble-model-judge registration failed');
          expect(raw.toolCall.rawInput.title).toContain('does not establish the judge connection or authorize any operation');
          const option = event.permission.request.options?.find((item) => item.name === 'Acknowledge receipt'); if (!option) throw new Error('missing acknowledgement option');
          await tools!.resolve_permission!.execute({ requestId: id, decision: 'select', optionId: option.optionId });
          void startChild(raw.sessionId).catch((error) => { childError = error; releaseParent(); shutdown?.abort(); });
        } else {
          forwardedCount++;
          expect(raw.toolCall.rawInput.title).toContain('Permission Required (Subagent)');
          expect(existsSync(marker)).toBe(false);
          const option = event.permission.request.options?.find((item) => item.name === 'Yes'); if (!option) throw new Error('missing Yes');
          await tools!.resolve_permission!.execute({ requestId: id, decision: 'select', optionId: option.optionId });
        }
      }
      return { runId: 'fixture', status: 'finished', result: 'fixture response' };
    }, async reload() {}, async getUsage() { return {}; }, async setSystemPrompt() {}, async close() {} };
    const factory: ConductorAgentFactory = { async create(options) { tools = options.customTools; return fake; }, async resume(_id, options) { tools = options.customTools; return fake; } };
    shutdown = new AbortController(); const timer = setTimeout(() => shutdown?.abort(), 30000);
    let result;
    try { result = await runConductorSession({ issueUrl: issue.url, repoRoot: root, ensembleConfig: DEFAULT_ENSEMBLE_CONFIG, profile, defaultAcp: { defaultAcpCommand: process.execPath }, workerWorktree: { path: cwd, branch: 'fixture', issue, inRepo: true }, conductorAgentFactory: factory, permissionPipeline: pipeline,
      connectAcp: async ({ cwd: workerCwd, permissionHandler }) => { if (!permissionHandler) throw new Error('missing handler'); const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 1003, workerName: 'target', agentDir }); const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd: workerCwd, env: { ...gitEnv, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } }); parentSessionDir = options.env?.PI_CODING_AGENT_SESSION_DIR ?? ''; if (!parentSessionDir) throw new Error('missing parent session directory'); options.env = { ...options.env, PI_ACP_PI_COMMAND: wrapper, TEST_FOREIGN: foreign, TEST_ROLE: 'parent' }; return AcpBridge.connect({ ...options, cwd: workerCwd, permissionHandler }); },
      ownsWorkerAcpConnections: true, sessionLogger: logger, shutdownSignal: shutdown.signal, disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false, maxTurns: 12 }); } finally { clearTimeout(timer); releaseParent(); }
    if (childError) throw childError;
    expect(result.workerFailures).toEqual([]); expect(childFinished).toBe(true); expect(childOutcome).toBe('end_turn');
    expect(noticeCount).toBe(1); expect(childLocalRequests).toBe(0); expect(judgeRequests).toBe(0); expect(childRequests).toBe(2);
    expect(await readFile(childRegistration, 'utf8')).toBe('duplicate rejected');
    const calls = (await readFile(foreignCalls, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { forwarding?: unknown; verdict: string });
    expect(calls).toHaveLength(1); expect(calls[0]).toMatchObject({ forwarding: expect.any(Object), verdict: foreignVerdict });
    expect(forwardedCount).toBe(foreignVerdict === 'defer' ? 1 : 0);
    expect(await readFile(marker, 'utf8')).toBe('child-marker');
    expect(pipeline.pending.size).toBe(0);
  }, 40000);
});
