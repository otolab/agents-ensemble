import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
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
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';
import { extractYamlScalar } from './helpers/conductor-session-assertions.js';

const issue = { owner: 'org', repo: 'repo', number: 1331, url: 'https://github.com/org/repo/issues/1331' } as const;
const profile: Profile = { conductor: { backend: 'cursor' }, agents: { fixture: { prompt: { instructions: ['Run fixture tools.'] } } },
  workers: [{ name: 'target', kind: 'fixture', modelTag: 'default' }] };

/** Real builtin startup/ACP/worker/judge and registry tools; conductor and provider responses are deterministic fixtures. */
describe.skipIf(process.platform === 'win32')('judge recording first vertical', () => {
  let root = ''; let server: Server | undefined; let shutdown: AbortController | undefined;
  afterEach(async () => {
    shutdown?.abort(); shutdown = undefined; vi.restoreAllMocks();
    const resources = { root, server }; root = ''; server = undefined;
    await cleanupPiPermissionResources(resources);
  });
  it.each(['allow', 'deny', 'defer', 'system'] as const)('persists %s through normal startup and reads it from both registrations without replay', async outcome => {
    const base = resolve('../../.tmp/pi-judge-records'); await mkdir(base, { recursive: true }); root = await mkdtemp(join(base, 'case-'));
    const repo = join(root, 'repo'); const home = join(root, 'home'); const agentDir = join(root, 'agent'); const template = join(root, 'template');
    await Promise.all([repo, home, agentDir, template].map(path => mkdir(path)));
    const gitEnv = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { env: gitEnv });
    git('init', `--template=${template}`, repo); git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
    const configDir = join(agentDir, 'extensions/ensemble-model-judge'); await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, 'config.json'), JSON.stringify(outcome === 'system' ? { provider: '', model: '' } : { provider: 'probe', model: 'judge', timeoutMs: 5000 }));
    const permissionDir = join(agentDir, 'extensions/pi-permission-system'); await mkdir(permissionDir, { recursive: true });
    await writeFile(join(permissionDir, 'config.json'), JSON.stringify({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'], permissionReviewLog: false }));
    const marker = join(repo, 'marker.txt');
    const judges: string[] = []; const workerResults: any[] = []; const errors: unknown[] = [];
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as { model: string; messages: Array<{ role: string; content: unknown }> };
        let delta: unknown; let call = false;
        if (parsed.model === 'judge' && body.includes('Update a memory of permissions')) {
          delta = { content: '{"permissions":""}' }; // Existing dispatch-memory calls are not operation evaluations.
        } else if (parsed.model === 'judge') {
          const isRead = body.includes('read_judge_records'); judges.push(isRead ? 'read' : 'write');
          delta = { content: JSON.stringify({ outcome: isRead ? 'allow' : outcome, rationale: isRead ? 'Permit reading stored facts.' : `Original ${outcome} rationale.`, risk_level: 'low', user_authorization: 'high' }) };
        } else {
          let userIndex = -1;
          parsed.messages.forEach((message, index) => { if (message.role === 'user') userIndex = index; });
          const task = JSON.stringify(parsed.messages[userIndex]?.content).includes('RECORD FIXTURE');
          const results = parsed.messages.slice(userIndex + 1).filter(message => message.role === 'tool');
          const lastRead = results.length >= 2 && typeof results.at(-1)?.content === 'string' ? JSON.parse(results.at(-1)!.content as string) : undefined;
          // Recording is nonblocking. A prefix can be empty; retry rather than infer that no evaluation occurred.
          if (task && (results.length < 2 || !lastRead?.records?.length)) {
            if (results.length > 10) throw new Error('record was not persisted within bounded fixture retries');
            if (results.length >= 2) await new Promise(resolve => setTimeout(resolve, 10));
            call = true; const read = results.length >= 1;
            delta = { tool_calls: [{ index: 0, id: read ? `fixture-read-records-${results.length}` : 'fixture-operation', type: 'function', function: {
              name: read ? 'read_judge_records' : 'write', arguments: JSON.stringify(read ? { filter: { executionId: 'fixture-operation' } } : { path: marker, content: 'fixture-marker' }),
            } }] };
          } else {
            if (task) {
              const content = results.at(-1)?.content;
              if (typeof content === 'string') workerResults.push(JSON.parse(content));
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
    const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: repo });
    const pending = new Map<string, any>(); let complete = false;
    logger.subscribe(event => {
      if (event.type === 'permission.pending') pending.set(event.permission.id, event.permission.request);
      if (event.type === 'worker.round' && event.dispatch.prompt === 'RECORD FIXTURE') complete = true;
    });
    let tools!: NonNullable<ConductorAgentCreateOptions['customTools']>; let sent = false; let conductorPage: any; let readCount = -1;
    const fake: ConductorAgent = { agentId: 'fixture-conductor', async send(message) {
      if (!sent) { sent = true; await tools.prompt_worker!.execute({ worker: 'target', instruction: 'RECORD FIXTURE' }); }
      const id = message.includes('# permission.pending') ? extractYamlScalar(message, 'id') : undefined;
      if (id) {
        const request = pending.get(id); const read = JSON.stringify(request).includes('read_judge_records');
        await tools.resolve_permission!.execute({ requestId: id, decision: read ? 'allow' : 'deny' });
      }
      if (complete && !conductorPage) {
        readCount = judges.length;
        for (let i = 0; i < 100; i++) {
          const result = await tools.read_judge_records!.execute({ worker: 'target', filter: { executionId: 'fixture-operation' } });
          conductorPage = JSON.parse(result.content[0]!.text!);
          if (conductorPage.records?.length) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(judges.length).toBe(readCount); // Reading saved data never calls the judge.
      }
      return { runId: 'fixture', status: 'finished', result: 'fixture conductor response' };
    }, async reload() {}, async getUsage() { return {}; }, async setSystemPrompt() {}, async close() {} };
    const factory: ConductorAgentFactory = { async create(options) { tools = options.customTools!; return fake; }, async resume(_id, options) { tools = options.customTools!; return fake; } };
    shutdown = new AbortController(); const timer = setTimeout(() => shutdown?.abort(), 30000);
    try {
      const result = await runConductorSession({ issueUrl: issue.url, repoRoot: repo, ensembleConfig: config, profile,
        defaultAcp: { defaultAcpCli: 'pi', config }, workerWorktree: { path: repo, branch: 'fixture', issue, inRepo: true },
        conductorAgentFactory: factory, sessionLogger: logger, shutdownSignal: shutdown.signal, disableGitHubMonitor: true,
        disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false, maxTurns: 10 });
      expect(result.workerFailures).toEqual([]);
    } finally { clearTimeout(timer); }
    expect(errors).toEqual([]); expect(complete).toBe(true);
    expect(conductorPage?.status).toBe('available'); expect(conductorPage.records).toHaveLength(1);
    const record = conductorPage.records[0];
    expect(record.authorizerReturn.kind).toBe(outcome === 'system' ? 'defer' : outcome);
    if (outcome === 'system') expect(record.result).toMatchObject({ kind: 'system_defer', reason: 'configuration_unavailable', modelCall: 'not_started' });
    else expect(record.result).toEqual({ kind: 'model', verdict: { outcome, rationale: `Original ${outcome} rationale.`, risk_level: 'low', user_authorization: 'high' } });
    expect(workerResults).toHaveLength(1); expect(workerResults[0].records).toEqual(conductorPage.records);
    expect(record.scope).toMatchObject({ conductorSessionId: fake.agentId, workspace: { id: issue.url } });
    expect(record.operation.toolName).toBe('write'); expect(record.gate.requestId).toBeTruthy();
    expect(JSON.stringify(conductorPage.records)).not.toContain('fixture-marker'); // No operation input or prompt copied.
    if (outcome !== 'system') {
      expect(judges[0]).toBe('write'); expect(judges.slice(1).length).toBeGreaterThanOrEqual(1);
      expect(judges.slice(1).every(name => name === 'read')).toBe(true); // Retries review only the new read, never the old write.
    } else expect(judges).toEqual([]);
    expect(await readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8')).toContain('"permissionReviewLog":false');
  }, 40000);
});
