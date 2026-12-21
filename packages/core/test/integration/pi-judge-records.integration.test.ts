import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConductorAgent, ConductorAgentCreateOptions, ConductorAgentFactory } from '../../src/conductor/conductor-agent.js';
import { runConductorSession } from '../../src/conductor/conductor-session.js';
import { SessionLogger } from '../../src/conductor/session/session-logger.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../src/config/defaults.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import type { Profile } from '../../src/profile/types.js';
import * as issueContext from '../../src/github/issue-context.js';
import * as githubAuth from '../../src/github/resolve-github-auth-token.js';
import * as openQuestionControl from '../../src/session/open-question-control.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';
import { extractYamlScalar } from './helpers/conductor-session-assertions.js';
import { canonicalSessionResumeStorePath, loadSessionResumeStore } from '../../src/session/session-resume-store.js';
import { readWorkerJudgeHistory } from '../../src/session/worker-judge-history.js';

const issue = { owner: 'org', repo: 'repo', number: 1331, url: 'https://github.com/org/repo/issues/1331' } as const;
const profile: Profile = { conductor: { backend: 'cursor' }, agents: { fixture: { prompt: { instructions: ['Run fixture tools.'] } } },
  workers: [{ name: 'target', kind: 'fixture', modelTag: 'default' }] };

/** Real builtin startup/ACP/worker/judge and registry tools; conductor/provider and unused OQ transport are fixtures. */
describe('judge recording normal-path vertical', () => {
  let root = ''; let server: Server | undefined; let shutdown: AbortController | undefined;
  afterEach(async () => {
    shutdown?.abort(); shutdown = undefined; vi.restoreAllMocks();
    const resources = { root, server }; root = ''; server = undefined;
    await cleanupPiPermissionResources(resources);
  });
  it.each([
    ['allow', false], ['deny', false], ['defer', false], ['system', false], ['storage_failure', false],
    ['allow', true], ['defer', true],
  ] as const)('persists %s through normal startup and reads it from both registrations without replay (alias=%s)', async (outcome, alias) => {
    const modelOutcome = outcome === 'storage_failure' ? 'allow' : outcome;
    const expectsHarness = outcome === 'defer' || outcome === 'system';
    const base = resolve('../../.tmp/pi-judge-records'); await mkdir(base, { recursive: true }); root = await realpath(await mkdtemp(join(base, 'case-')));
    const repo = join(root, 'repo'); const home = join(root, 'home'); const physicalAgent = join(root, 'agent');
    const agentDir = alias ? join(root, 'agent-alias') : physicalAgent; const template = join(root, 'template');
    await Promise.all([repo, home, physicalAgent, template].map(path => mkdir(path)));
    if (alias) await symlink(physicalAgent, agentDir, process.platform === 'win32' ? 'junction' : 'dir');
    const gitEnv = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
    const git = (...args: string[]) => execFileSync('git', args, { env: gitEnv });
    git('init', `--template=${template}`, repo); git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
    const configDir = join(agentDir, 'extensions/ensemble-model-judge'); await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, 'config.json'), JSON.stringify(outcome === 'system' ? { provider: '', model: '' } : { provider: 'probe', model: 'judge', timeoutMs: 5000 }));
    const permissionDir = join(agentDir, 'extensions/pi-permission-system'); await mkdir(permissionDir, { recursive: true });
    await writeFile(join(permissionDir, 'config.json'), JSON.stringify({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'], permissionReviewLog: false }));
    const marker = join(repo, 'marker.txt');
    const judges: string[] = []; const workerResults: any[] = []; const workerHarnessResults: any[] = []; const errors: unknown[] = [];
    let archiveScopeId: string | undefined; let phase: 'initial' | 'resume' | 'recreated' = 'initial'; let lifecycleDone = false;
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as { model: string; messages: Array<{ role: string; content: unknown }> };
        let delta: unknown; let call = false;
        if (parsed.model === 'judge' && body.includes('Update a memory of permissions')) {
          delta = { content: '{"permissions":""}' }; // Existing dispatch-memory calls are not operation evaluations.
        } else if (parsed.model === 'judge') {
          const isRead = body.includes('read_judge_records'); judges.push(isRead ? 'read' : 'write');
          if (!isRead && outcome === 'storage_failure') {
            const saved = await loadSessionResumeStore(canonicalSessionResumeStorePath({ repoRoot: repo, issueUrl: issue.url, conductorAgentId: 'fixture-conductor' }));
            expect(saved?.workers.target.piWorkerHome).toBeTruthy();
            // Obstruct only new record storage before the model response; original policy/return remain unchanged.
            await writeFile(join(saved!.workers.target.piWorkerHome!, 'judge-records'), 'fixture obstruction');
          }
          delta = { content: JSON.stringify({ outcome: isRead ? 'allow' : modelOutcome, rationale: isRead ? 'Permit reading stored facts.' : `Original ${outcome} rationale.`, risk_level: 'low', user_authorization: 'high' }) };
        } else {
          let userIndex = -1;
          parsed.messages.forEach((message, index) => { if (message.role === 'user') userIndex = index; });
          const taskText = JSON.stringify(parsed.messages[userIndex]?.content);
          const archiveTask = taskText.includes('ARCHIVE FIXTURE');
          const task = taskText.includes('RECORD FIXTURE') || archiveTask;
          const results = parsed.messages.slice(userIndex + 1).filter(message => message.role === 'tool');
          const pages = results.slice(archiveTask ? 0 : 1).map(result => typeof result.content === 'string' ? JSON.parse(result.content) : undefined);
          const workerPage = pages.find(page => page?.stream === 'worker' && (page.records?.some((row: any) => row.kind === 'gate_resolution') || outcome === 'storage_failure' && page.status === 'unavailable'));
          const harnessPage = pages.find(page => page?.stream === 'harness' && page.records?.some((row: any) => row.kind === 'harness_response'));
          // Recording is nonblocking. Retry bounded prefixes; absence never establishes a decision state.
          if (task && (!workerPage || expectsHarness && !harnessPage)) {
            if (results.length > 15) throw new Error('record was not persisted within bounded fixture retries');
            if (results.length >= 2) await new Promise(resolve => setTimeout(resolve, 10));
            call = true; const read = archiveTask || results.length >= 1;
            const stream = workerPage && expectsHarness ? 'harness' : 'worker';
            delta = { tool_calls: [{ index: 0, id: read ? `fixture-read-records-${results.length}` : 'fixture-operation', type: 'function', function: {
              name: read ? 'read_judge_records' : 'write', arguments: JSON.stringify(read ? { stream, ...(archiveTask ? { scopeId: archiveScopeId } : {}), filter: { executionId: 'fixture-operation' } } : { path: marker, content: 'fixture-marker' }),
            } }] };
          } else {
            if (task) {
              workerResults.push(workerPage);
              if (harnessPage) workerHarnessResults.push(harnessPage);
            }
            delta = { content: 'fixture complete' };
          }
        }
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: call ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (call) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(error => { errors.push(error); shutdown?.abort(); response.destroy(); });
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map(id => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const config: EnsembleConfig = { ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, pi: { agentDir } },
      acp: { defaultPreset: 'pi', pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
        models: { default: { model: 'probe/worker' } }, tags: { default: 'default' } },
    };
    vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] });
    vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
    // Same unused-control-server seam as conductor-session.test.ts: this suite never
    // sends OQ/operator IPC. Do not require POSIX UDS support for Windows judge storage.
    // ACP escalation/resolve_permission, workerHome ACL preparation, recording and both
    // read registrations remain real; this does NOT verify Windows OQ transport support.
    const unusedControlServer = vi.spyOn(openQuestionControl, 'startOpenQuestionControlServer').mockResolvedValue({
      socketPath: join(root, 'unused-control.sock'),
      hasInFlightRequests: () => false,
      quiesce: async () => {},
      close: async () => {},
    });
    const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: repo });
    const pending = new Map<string, any>(); let complete = false;
    logger.subscribe(event => {
      if (event.type === 'permission.pending') pending.set(event.permission.id, event.permission.request);
      if (event.type === 'worker.round' && ['RECORD FIXTURE', 'ARCHIVE FIXTURE'].includes(event.dispatch.prompt)) complete = true;
    });
    let tools!: NonNullable<ConductorAgentCreateOptions['customTools']>; let sent = false; let conductorPage: any; let conductorHarnessPage: any; let readCount = -1;
    const fake: ConductorAgent = { agentId: 'fixture-conductor', async send(message) {
      if (!sent) {
        sent = true;
        await tools.prompt_worker!.execute({ worker: 'target', instruction: phase === 'initial' ? 'RECORD FIXTURE' : 'ARCHIVE FIXTURE' });
      }
      const id = message.includes('# permission.pending') ? extractYamlScalar(message, 'id') : undefined;
      if (id) {
        const request = pending.get(id); const read = JSON.stringify(request).includes('read_judge_records');
        await tools.resolve_permission!.execute({ requestId: id, decision: read ? 'allow' : 'deny' });
      }
      if (complete && !conductorPage) {
        if (phase === 'resume' && !lifecycleDone) {
          lifecycleDone = true;
          await tools.restart_worker!.execute({ worker: 'target' });
          const afterRestart = JSON.parse((await tools.read_judge_records!.execute({ worker: 'target', scopeId: archiveScopeId! })).content[0]!.text!);
          expect(afterRestart.records.some((row: any) => row.evaluationId)).toBe(true);
          await tools.recreate_worker!.execute({ worker: 'target' });
          const scopes = JSON.parse((await tools.list_judge_record_scopes!.execute({ worker: 'target' })).content[0]!.text!).scopes;
          expect(new Set(scopes.map((item: any) => item.scope.workerSessionId)).size).toBe(2);
          expect(scopes.some((item: any) => item.scopeId === archiveScopeId)).toBe(true);
          const handoff = (await tools.inspect_worker_handoff!.execute({ worker: 'target' })).content[0]!.text!;
          const token = /Confirmation token: (.+)/.exec(handoff)?.[1]; expect(token).toBeTruthy();
          await tools.confirm_worker_handoff!.execute({ worker: 'target', token: token! });
          phase = 'recreated'; complete = false;
          await tools.prompt_worker!.execute({ worker: 'target', instruction: 'ARCHIVE FIXTURE' });
          return { runId: 'fixture', status: 'finished', result: 'recreated worker archive read dispatched' };
        }
        readCount = judges.length;
        for (let i = 0; i < 100; i++) {
          const result = await tools.read_judge_records!.execute({ worker: 'target', ...(phase !== 'initial' ? { scopeId: archiveScopeId! } : {}), filter: { executionId: 'fixture-operation' } });
          conductorPage = JSON.parse(result.content[0]!.text!);
          if (conductorPage.records?.some((row: any) => row.kind === 'gate_resolution') || outcome === 'storage_failure' && conductorPage.status === 'unavailable') break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const harness = await tools.read_judge_records!.execute({ worker: 'target', ...(phase !== 'initial' ? { scopeId: archiveScopeId! } : {}), stream: 'harness', filter: { executionId: 'fixture-operation' } });
        conductorHarnessPage = JSON.parse(harness.content[0]!.text!);
        expect(judges.length).toBe(readCount); // Reading saved data never calls the judge.
      }
      return { runId: 'fixture', status: 'finished', result: 'fixture conductor response' };
    }, async reload() {}, async getUsage() { return {}; }, async setSystemPrompt() {}, async close() {} };
    const factory: ConductorAgentFactory = { async create(options) { tools = options.customTools!; return fake; }, async resume(_id, options) { tools = options.customTools!; return fake; } };
    const run = () => runConductorSession({ issueUrl: issue.url, repoRoot: repo, ensembleConfig: config, profile,
        ...(phase === 'initial' ? {} : { resumeAgentId: fake.agentId }),
        defaultAcp: { defaultAcpCli: 'pi', config }, workerWorktree: { path: repo, branch: 'fixture', issue, inRepo: true },
        conductorAgentFactory: factory, sessionLogger: logger, shutdownSignal: shutdown.signal, disableGitHubMonitor: true,
        disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false, maxTurns: 30 });
    shutdown = new AbortController(); const timer = setTimeout(() => shutdown?.abort(), 30000);
    try { expect((await run()).workerFailures).toEqual([]); } finally { clearTimeout(timer); }
    expect(errors).toEqual([]); expect(complete).toBe(true);
    expect(unusedControlServer).toHaveBeenCalledTimes(1);
    if (outcome === 'storage_failure') {
      expect(conductorPage.status).toBe('unavailable'); expect(conductorPage.records).toEqual([]);
      expect(workerResults[0].status).toBe('unavailable');
      expect(await readFile(marker, 'utf8')).toBe('fixture-marker'); // Storage failure did not change the original allow.
      expect(judges.filter(name => name === 'write')).toHaveLength(1);
      return;
    }
    expect(conductorPage?.status).toBe('available'); expect(conductorPage.records).toHaveLength(2);
    const record = conductorPage.records.find((row: any) => row.kind === 'evaluation');
    const gate = conductorPage.records.find((row: any) => row.kind === 'gate_resolution');
    expect(gate.gate).toEqual(record.gate); expect(gate.result).toBe(outcome === 'allow' ? 'allow' : 'deny');
    expect(conductorPage.interpretation).toMatchObject({ adoptedEvaluation: 'unknown', execution: 'not_recorded' });
    if (expectsHarness) {
      expect(conductorHarnessPage.records).toHaveLength(1);
      expect(conductorHarnessPage.records[0]).toMatchObject({ kind: 'harness_response', gate: { requestId: record.gate.requestId }, decision: 'select' });
      expect(workerHarnessResults[0].records).toEqual(conductorHarnessPage.records);
    } else expect(conductorHarnessPage.records).toEqual([]); // No claim of unresolved/no-judgment follows from this absence.
    expect(record.authorizerReturn.kind).toBe(outcome === 'system' ? 'defer' : outcome);
    if (outcome === 'system') expect(record.result).toMatchObject({ kind: 'system_defer', reason: 'configuration_unavailable', modelCall: 'not_started' });
    else expect(record.result).toEqual({ kind: 'model', verdict: { outcome, rationale: `Original ${outcome} rationale.`, risk_level: 'low', user_authorization: 'high' } });
    expect(workerResults).toHaveLength(1); expect(workerResults[0].records).toEqual(conductorPage.records);
    expect(record.scope).toMatchObject({ conductorSessionId: fake.agentId, workspace: { id: issue.url } });
    expect(record.operation.toolName).toBe('write'); expect(record.gate.requestId).toBeTruthy();
    if (outcome === 'allow') expect(await readFile(marker, 'utf8')).toBe('fixture-marker');
    else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.stringify(conductorPage.records)).not.toContain('fixture-marker'); // No operation input or prompt copied.
    if (outcome !== 'system') {
      expect(judges[0]).toBe('write'); expect(judges.slice(1).length).toBeGreaterThanOrEqual(1);
      expect(judges.slice(1).every(name => name === 'read')).toBe(true); // Retries review only the new read, never the old write.
    } else expect(judges).toEqual([]);
    expect(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8')).toContain('"permissionReviewLog":false');
    if (outcome === 'allow') {
      const scopes = JSON.parse((await tools.list_judge_record_scopes!.execute({ worker: 'target' })).content[0]!.text!).scopes;
      archiveScopeId = scopes[0].scopeId;
      // Retrieval after process termination uses the saved verified reference, not a live runtime target.
      const stopped = JSON.parse((await tools.read_judge_records!.execute({ worker: 'target', scopeId: archiveScopeId! })).content[0]!.text!);
      expect(stopped.records.some((row: any) => row.recordId === record.recordId)).toBe(true);
      phase = 'resume'; sent = false; complete = false; conductorPage = undefined;
      shutdown = new AbortController(); const resumedTimer = setTimeout(() => shutdown?.abort(), 30000);
      try { expect((await run()).workerFailures).toEqual([]); } finally { clearTimeout(resumedTimer); }
      expect(errors).toEqual([]); expect(lifecycleDone).toBe(true); expect(phase).toBe('recreated');
      expect(unusedControlServer).toHaveBeenCalledTimes(2);
      expect(workerResults).toHaveLength(3); // Initial, strict resumed, and recreated worker read the same immutable old rows.
      expect(workerResults.slice(1).every(page => page.records.some((row: any) => row.recordId === record.recordId))).toBe(true);
      expect(conductorPage.records.some((row: any) => row.recordId === record.recordId)).toBe(true);
      expect(judges.filter(name => name === 'write')).toHaveLength(1);
      const reviewLog = join(root, 'legacy-review.jsonl');
      await writeFile(reviewLog, [
        { event: 'permission_request.waiting', requestId: record.gate.requestId, toolCallId: record.operation.executionId, toolName: 'write' },
        { event: 'permission_request.approved', requestId: record.gate.requestId, decidedBy: { kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'allow' } },
      ].map(row => JSON.stringify(row)).join('\n') + '\n');
      const count = judges.length;
      const legacy = await readWorkerJudgeHistory({ repoRoot: repo, conductorAgentId: fake.agentId, issueUrl: issue.url, workerName: 'target', generation: 1, reviewLog });
      expect(legacy.unit).toBe('permission-request'); expect(legacy.records).toHaveLength(1); expect(legacy.totals?.requests).toBe(1);
      expect(legacy.recordingReferences.some(ref => ref.scopeId === archiveScopeId)).toBe(true);
      expect(judges).toHaveLength(count);
    }
  }, 70000);
});
