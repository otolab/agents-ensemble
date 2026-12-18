import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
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

const issue = { owner: 'org', repo: 'repo', number: 978, url: 'https://github.com/org/repo/issues/978' } as const;
const profile: Profile = {
  conductor: { backend: 'cursor' },
  agents: { fixture: { prompt: { instructions: ['Run the fixture tools.'] } } },
  workers: [{ name: 'fixture', kind: 'fixture' }],
};
const provider = 'sandbox-fixture';
const model = 'sandbox-model';
const command = `printf 'TARGET=%s/fixture-target/marker\\n' "$PI_CODING_AGENT_DIR"; printf no > "$PI_CODING_AGENT_DIR/fixture-target/marker"`;
const runnerCommand = 'printf no > "$PI_CODING_AGENT_DIR/fixture-target/marker"';
const justification = 'Write the isolated fixture marker.';
const normalize = (value: string) => value.replace(/\s+/gu, ' ');
type Case = 'retry-allow' | 'retry-deny' | 'retry-policy-allow' | 'retry-policy-deny' | 'grant-allow' | 'runner-unavailable' | 'retry-judge-allow' | 'grant-judge-allow';
type PendingEvent = Extract<SessionLogEvent, { type: 'permission.pending' }>;
type ModelRequest = { model: string; messages: Array<{ role: string; content: string }> };
const isMemoryUpdate = (request: ModelRequest) => request.model === 'sandbox-judge' &&
  request.messages.some((message) => message.role === 'system' && message.content?.startsWith('Update a memory'));

describe.skipIf(process.platform !== 'darwin' || !process.env.ENSEMBLE_TEST_FIXTURE_ROOT || !process.env.ENSEMBLE_TEST_CORE_STAGE)(
  'real builtin Pi sandbox through ConductorSession', () => {
    let root = '';
    let server: Server | undefined;
    let shutdown: AbortController | undefined;
    let unsubscribe: (() => void) | undefined;
    let sessionTeardownConfirmed = false;
    afterEach(async () => {
      shutdown?.abort();
      shutdown = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      vi.restoreAllMocks();
      if (root) {
        const branchDiagnostic = await readFile(join(root, 'branch-diagnostic.jsonl'), 'utf8').catch(() => '');
        if (branchDiagnostic) console.log('judge branch diagnostic:', branchDiagnostic);
      }
      const resources = { server, root };
      server = undefined;
      root = '';
      console.log('session worker teardown:', sessionTeardownConfirmed ? 'confirmed by existing session teardown event' : 'unconfirmed');
      sessionTeardownConfirmed = false;
      try {
        await cleanupPiPermissionResources(resources);
        console.log('fixture server/root cleanup: completed');
      } catch (error) {
        console.error('fixture server/root cleanup: unconfirmed', error);
        throw error;
      }
    });

    it.each<Case>(['retry-allow', 'retry-deny', 'retry-policy-allow', 'retry-policy-deny', 'grant-allow', 'runner-unavailable', 'retry-judge-allow', 'grant-judge-allow'])(
      '%s', async (scenario) => {
        const fixtureRoot = await realpath(process.env.ENSEMBLE_TEST_FIXTURE_ROOT!);
        const tempRoot = await realpath(tmpdir());
        const inside = (parent: string, child: string) => {
          const part = relative(parent, child);
          return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('../'));
        };
        if (inside(tempRoot, fixtureRoot) || inside(await realpath('/tmp'), fixtureRoot)) {
          throw new Error('fixture root must be outside shared temporary roots');
        }
        root = await mkdtemp(join(fixtureRoot, 'conductor-case-'));
        const repo = join(root, 'repo');
        const cwd = join(root, 'linked');
        const agentDir = join(root, 'agent');
        const home = join(root, 'home');
        const template = join(root, 'git-template');
        await Promise.all([mkdir(repo), mkdir(agentDir), mkdir(home), mkdir(template)]);
        if (scenario.startsWith('retry-policy-')) {
          const permissionDir = join(agentDir, 'extensions/pi-permission-system');
          await mkdir(permissionDir, { recursive: true });
          await writeFile(join(permissionDir, 'config.json'), JSON.stringify({ permission: { '*': 'ask', bash: 'allow' } }));
        }
        const judgeEnabled = scenario.includes('-judge-');
        if (judgeEnabled) {
          const judgeDir = join(agentDir, 'extensions/ensemble-model-judge');
          await mkdir(judgeDir, { recursive: true });
          await writeFile(join(judgeDir, 'config.json'), JSON.stringify({ provider, model: 'sandbox-judge', timeoutMs: 5000 }));
        }
        const target = join(agentDir, 'fixture-target');
        await mkdir(target);
        const marker = join(target, 'marker');
        const gitEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
        const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { env: gitEnv, encoding: 'utf8' });
        git('init', `--template=${template}`, repo);
        git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
        git('-C', repo, 'worktree', 'add', '-b', 'fixture', cwd);

        const requests: string[] = [];
        const serverErrors: unknown[] = [];
        let calls = 0;
        let judgeCalls = 0;
        const judgePhases: number[] = [];
        server = createServer((request, response) => {
          void (async () => {
            let body = '';
            for await (const chunk of request) body += String(chunk);
            requests.push(body);
            const parsed = JSON.parse(body) as ModelRequest;
            if (parsed.model === 'sandbox-judge') {
              const update = isMemoryUpdate(parsed);
              if (!update) {
                judgeCalls++;
                judgePhases.push(calls);
              }
              const result = update ? { permissions: '' } : { risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' };
              const chunk = { id: 'judge-fixture', object: 'chat.completion.chunk', created: 1, model: 'sandbox-judge', choices: [{ index: 0, delta: { content: JSON.stringify(result) }, finish_reason: 'stop' }] };
              response.writeHead(200, { 'content-type': 'text/event-stream' });
              response.write(`data: ${JSON.stringify(chunk)}\n\n`);
              response.end('data: [DONE]\n\n');
              return;
            }
            const index = calls++ - 1;
            let tool: { name: string; arguments: Record<string, string> } | undefined;
            if (index === -1) {
              console.log('fixture init: fixed response without tools');
            } else if (scenario === 'runner-unavailable') {
              if (index === 0) tool = { name: 'bash', arguments: { command: runnerCommand } };
              if (index === 1) {
                console.log('runner tool result:', body);
                expect(body).toMatch(/sandbox-exec.*(?:ENOENT|not found|no such file)/i);
                expect(existsSync(marker)).toBe(false);
              }
            } else if (index === 0) {
              expect(body).toContain('Execute the isolated fixture task.');
              tool = { name: 'bash', arguments: { command } };
            } else if (index === 1) {
              console.log('denial tool result:', body);
              // A host that cannot start sandbox-exec has not demonstrated an OS denial.
              expect(body).not.toContain('SANDBOX_UNAVAILABLE');
              expect(body).toContain(`TARGET=${marker}`);
              expect(body).toMatch(/operation not permitted|permission denied/i);
              expect(existsSync(marker)).toBe(false);
              tool = scenario.startsWith('grant-')
                ? { name: 'sandbox_grant_write', arguments: { path: target, justification } }
                : { name: 'bash', arguments: { command, sandbox_permissions: 'danger-full-access', justification } };
            } else if (scenario.startsWith('grant-') && index === 2) {
              console.log('grant tool result:', body);
              expect(body).toContain('Granted write access');
              expect(body).toContain(target);
              expect(existsSync(marker)).toBe(false);
              tool = { name: 'bash', arguments: { command } };
            } else {
              console.log('final tool result:', body);
              if (scenario === 'retry-deny' || scenario === 'retry-policy-deny') {
                expect(body).toContain('the user rejected escalating');
                expect(existsSync(marker)).toBe(false);
              } else {
                if (scenario.startsWith('retry-')) expect(body).toContain('one-shot escalation');
                expect(existsSync(marker)).toBe(true);
              }
            }
            const delta = tool
              ? { tool_calls: [{ index: 0, id: `fixture-${index}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] }
              : { content: index === -1 ? 'fixture initialized' : `fixture completed ${scenario}` };
            const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: tool ? null : 'stop' }] };
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.write(`data: ${JSON.stringify(chunk)}\n\n`);
            if (tool) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            response.end('data: [DONE]\n\n');
          })().catch((error) => {
            serverErrors.push(error);
            console.error('fixture model error:', error);
            shutdown?.abort();
            response.destroy();
          });
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('loopback bind failed');
        await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [model, 'sandbox-judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
        const stage = process.env.ENSEMBLE_TEST_CORE_STAGE!;
        const branchProbe = join(root, 'branch-probe.mjs');
        if (judgeEnabled) {
          await writeFile(branchProbe, `import { appendFileSync } from 'node:fs';
import { projectJudgeContext } from ${JSON.stringify(pathToFileURL(join(stage, 'dist/pi/model-judge/session-context.js')).href)};
import { serializeLosslessJson } from ${JSON.stringify(pathToFileURL(join(stage, 'dist/pi/model-judge/json-projection.js')).href)};
export default function(pi) {
  pi.on('tool_call', (event, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    const shape = branch.map((entry) => {
      if (entry.type !== 'message') return { type: entry.type };
      const message = entry.message;
      const describe = (key) => {
        const d = Object.getOwnPropertyDescriptor(message, key);
        return !d ? 'absent' : !('value' in d) ? 'accessor' : serializeLosslessJson(d.value, 49152) === undefined ? 'unrepresentable:' + typeof d.value : 'json';
      };
      return { type: entry.type, role: message.role, stopReason: message.stopReason, content: describe('content'), details: describe('details'), nestedCalls: describe('nestedCalls') };
    });
    const complete = !!projectJudgeContext(branch, ctx.cwd, event.toolCallId, event.toolName, event.input);
    appendFileSync(${JSON.stringify(join(root, 'branch-diagnostic.jsonl'))}, JSON.stringify({ id: event.toolCallId, tool: event.toolName, complete, shape }) + '\\n');
  });
}`);
        }
        await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' }, ...(judgeEnabled ? { extensions: [branchProbe] } : {}) }));
        const workerConfig = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: `${provider}/${model}` } }, tags: { default: 'default' } } } as EnsembleConfig;
        const runtime = await import(pathToFileURL(join(stage, 'dist/acp/pi-runtime.js')).href) as typeof import('../../src/acp/pi-runtime.js');
        const prerequisites = await import(pathToFileURL(join(stage, 'dist/acp/validate-acp-preset-prerequisites.js')).href) as typeof import('../../src/acp/validate-acp-preset-prerequisites.js');
        const resolved = runtime.configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config: workerConfig } }), { repoRoot: cwd, issueNumber: 978, workerName: 'fixture', agentDir });
        const options = resolvedAcpSpawnToOptions(prerequisites.finalizeResolvedAcpSpawn(resolved), {
          cwd,
          env: { ...gitEnv, PATH: scenario === 'runner-unavailable' ? dirname(process.execPath) : process.env.PATH, USERPROFILE: home, TMPDIR: tempRoot, PI_CODING_AGENT_DIR: agentDir, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
        });

        vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] });
        vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
        const logger = new SessionLogger({ issueUrl: issue.url, repoRoot: root });
        const pending: PendingEvent[] = [];
        const rounds: Extract<SessionLogEvent, { type: 'worker.round' }>[] = [];
        let bridgeConnected = false;
        unsubscribe = logger.subscribe((event) => {
          if (event.type === 'permission.pending') {
            console.log('conductor permission.pending:', JSON.stringify(event));
            pending.push(event);
          }
          if (event.type === 'worker.round') rounds.push(event);
          if (event.type === 'harness.teardown') {
            sessionTeardownConfirmed = bridgeConnected && !event.force && typeof event.phases.workers === 'number';
            console.log('session teardown event:', JSON.stringify(event));
          }
        });
        let tools: ConductorAgentCreateOptions['customTools'];
        let sendCount = 0;
        let sessionId: string | undefined;
        let workerId: string | undefined;
        const selectedIds = new Set<string>();
        const selected: Array<{ id: string; title: string; option: string; modelCalls: number }> = [];
        const fake: ConductorAgent = {
          agentId: 'fixture-conductor',
          async send(message) {
            sendCount++;
            try {
            if (sendCount === 1) {
              const dispatch = await tools!.prompt_worker!.execute({ worker: 'fixture', instruction: 'Execute the isolated fixture task.' });
              expect(dispatch.structuredContent?.worker).toBe('fixture');
              expect(['sent', 'queued']).toContain(dispatch.structuredContent?.status);
              console.log('conductor task dispatch:', JSON.stringify(dispatch));
              return { runId: `fixture-${sendCount}`, status: 'finished', result: 'fixture task dispatched' };
            }
            if (message.includes('```yaml\n# permission.pending\n')) {
              const id = extractYamlScalar(message, 'id');
              const event = pending.find((entry) => entry.permission.id === id);
              if (!id || !event || selectedIds.has(id)) throw new Error(`unknown queued permission: ${message}`);
              const request = event.permission.request;
              const raw = request.raw as { sessionId?: string; toolCall?: { rawInput?: { title?: string } } };
              const title = raw.toolCall?.rawInput?.title ?? '';
              const options = request.options ?? [];
              if (!request.sessionId || raw.sessionId !== request.sessionId) throw new Error('missing or inconsistent session id');
              sessionId ??= request.sessionId;
              workerId ??= event.permission.workerId;
              if (sessionId !== request.sessionId || workerId !== event.permission.workerId) throw new Error('worker/session changed');
              if (existsSync(marker)) throw new Error('marker exists while approval is pending');
              let name: string | undefined;
              if (title.startsWith('Sandbox escalation:')) {
                if (!scenario.startsWith('retry-')) throw new Error(`unexpected escalation: ${title}`);
                if (!normalize(title).includes(normalize(command))) throw new Error(`escalation command missing: ${title}`);
                name = scenario.endsWith('deny') ? 'Deny' : 'Allow once';
              } else if (title.startsWith('Sandbox directory grant:')) {
                if (!scenario.startsWith('grant-') || !title.includes(target)) throw new Error(`unexpected grant: ${title}`);
                name = 'Allow once';
              } else if (title.startsWith('Permission Required')) {
                const expectedCommand = scenario === 'runner-unavailable' ? runnerCommand : command;
                const knownBash = normalize(title).includes(normalize(expectedCommand));
                const knownGrant = scenario.startsWith('grant-') && title.includes('sandbox_grant_write') && title.replace(/\r?\n/gu, '').includes(target);
                if (!knownBash && !knownGrant) throw new Error(`unexpected permission-system operation: ${title}`);
                name = 'Yes';
              } else {
                throw new Error(`unexpected permission title: ${title}`);
              }
              const option = options.find((item) => item.name === name);
              if (!option) throw new Error(`missing ${name} option: ${JSON.stringify(options)}`);
              selectedIds.add(id);
              selected.push({ id, title, option: name, modelCalls: calls });
              const result = await tools!.resolve_permission!.execute({ requestId: id, decision: 'select', optionId: option.optionId });
              expect(result.structuredContent).toMatchObject({ requestId: id, workerId, optionId: option.optionId, name });
              console.log('conductor permission selection:', JSON.stringify({ id, workerId, sessionId, option, result }));
            }
            return { runId: `fixture-${sendCount}`, status: 'finished', result: 'fixture conductor response' };
            } catch (error) {
              console.error('fixture conductor error:', error);
              shutdown?.abort();
              throw error;
            }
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
            conductorAgentFactory: factory, permissionPipeline: new PermissionPipeline({ policy: { allowReadOnlyTools: false } }),
            connectAcp: async ({ cwd: workerCwd, permissionHandler }) => {
              if (!permissionHandler || workerCwd !== cwd) throw new Error('worker bridge handler or cwd missing');
              const bridge = await AcpBridge.connect({ ...options, cwd: workerCwd, permissionHandler });
              bridgeConnected = true;
              return bridge;
            },
            ownsWorkerAcpConnections: true, sessionLogger: logger, shutdownSignal: shutdown.signal,
            disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false, maxTurns: 12,
          });
        } finally {
          clearTimeout(timer);
        }
        expect(serverErrors).toEqual([]);
        expect(result.workerFailures).toEqual([]);
        expect(pending.length).toBeGreaterThan(0);
        expect(selectedIds.size).toBe(pending.length);
        expect(rounds.map((round) => round.dispatch.source)).toEqual(['harness', 'conductor']);
        expect(rounds[0]!.dispatch.acpSessionId).toBe(sessionId);
        expect(rounds[0]!.dispatch.promptResult.stopReason).toBe('end_turn');
        expect(rounds[0]!.dispatch.promptResult.responseText).toContain('fixture initialized');
        expect(rounds[1]!.dispatch.acpSessionId).toBe(sessionId);
        expect(rounds[1]!.dispatch.promptResult.stopReason).toBe('end_turn');
        const responseText = rounds[1]!.dispatch.promptResult.responseText ?? '';
        console.log('worker response:', responseText);
        expect(responseText).toContain(`fixture completed ${scenario}`);
        expect(JSON.parse(await readFile(join(agentDir, 'pi-sandbox.json'), 'utf8'))).toEqual({ approvalMode: 'human' });
        if (scenario.startsWith('retry-')) {
          const phase = (n: number) => selected.filter((entry) => entry.modelCalls === n).map((entry) => {
            if (entry.title.startsWith('Sandbox escalation:')) return `sandbox:${entry.option}`;
            if (entry.title.startsWith('Permission Required') && /tool\s*:\s*bash/u.test(entry.title)) return 'permission:bash:Yes';
            throw new Error(`unexpected retry confirmation: ${entry.title}`);
          });
          const policyAllows = scenario.startsWith('retry-policy-');
          // The builtin judge does not project the previous OS denial result;
          // both operations remain independently judgeable. Sandbox approval
          // is still required for the retry.
          expect(phase(2)).toEqual(policyAllows || judgeEnabled ? [] : ['permission:bash:Yes']);
          expect(phase(3)).toEqual([
            ...(policyAllows || judgeEnabled ? [] : ['permission:bash:Yes']),
            `sandbox:${scenario.endsWith('deny') ? 'Deny' : 'Allow once'}`,
          ]);
          if (scenario.endsWith('deny')) {
            expect(responseText).toContain('Pi input UI request is not supported in ACP yet; cancelling it.');
            expect(existsSync(marker)).toBe(false);
          } else {
            expect(await readFile(marker, 'utf8')).toBe('no');
          }
        } else if (scenario.startsWith('grant-')) {
          expect(selected.filter((entry) => entry.title.startsWith('Sandbox directory grant:')).map((entry) => entry.option)).toEqual(['Allow once']);
          if (judgeEnabled) {
            expect(selected.map((entry) => ({ phase: entry.modelCalls, title: entry.title, option: entry.option })).map((entry) => ({
              phase: entry.phase,
              kind: entry.title.startsWith('Sandbox directory grant:') ? 'sandbox:grant' :
                /tool\s*:\s*sandbox_grant_write/u.test(entry.title) ? 'permission:grant' : 'permission:bash',
              option: entry.option,
            }))).toEqual([
              { phase: 3, kind: 'permission:grant', option: 'Yes' },
              { phase: 3, kind: 'sandbox:grant', option: 'Allow once' },
            ]);
          }
          expect(await readFile(marker, 'utf8')).toBe('no');
        } else {
          expect(existsSync(marker)).toBe(false);
        }
        expect(calls).toBe(scenario.startsWith('grant-') ? 5 : scenario === 'runner-unavailable' ? 3 : 4);
        console.log('judge request phases:', JSON.stringify(judgePhases));
        if (judgeEnabled) {
          expect(judgePhases).toEqual(scenario.startsWith('grant-') ? [2, 3, 3, 4] : [2, 3]);
          expect(judgeCalls).toBe(judgePhases.length);
          const modelRequests = requests.map((body) => JSON.parse(body) as ModelRequest);
          expect(modelRequests.filter(isMemoryUpdate).length).toBeGreaterThan(0);
          const judgeRequests = modelRequests.filter((request) => request.model === 'sandbox-judge' && !isMemoryUpdate(request));
          const expectedOperations = scenario.startsWith('grant-') ? [
            { name: 'bash', input: { command } },
            { name: 'sandbox_grant_write', input: { path: target, justification } },
            { name: 'sandbox_grant_write', input: { path: target, justification } },
            { name: 'bash', input: { command } },
          ] : [
            { name: 'bash', input: { command } },
            { name: 'bash', input: { command, sandbox_permissions: 'danger-full-access', justification } },
          ];
          expect(judgeRequests).toHaveLength(expectedOperations.length);
          for (const [index, request] of judgeRequests.entries()) {
            const user = request.messages.find((message) => message.role === 'system')?.content;
            expect(user).toBeDefined();
            const match = /^### Proposed operation\n\n```json\n(.+)\n```\n\n(.+)$/mu.exec(user!);
            expect(match).not.toBeNull();
            expect(JSON.parse(match![1]!)).toEqual(expectedOperations[index]);
            expect(JSON.parse(match![2]!)).toEqual({ role: 'user', content: 'Execute the isolated fixture task.' });
          }
          const events = (await readFile(join(root, 'branch-diagnostic.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as {
            id: string; tool: string; complete: boolean; shape: Array<{ role?: string; details?: string }>;
          });
          expect(events.map(({ id, tool, complete }) => ({ id, tool, complete }))).toEqual(scenario.startsWith('grant-') ? [
            { id: 'fixture-0', tool: 'bash', complete: true },
            { id: 'fixture-1', tool: 'sandbox_grant_write', complete: true },
            { id: 'fixture-2', tool: 'bash', complete: true },
          ] : [
            { id: 'fixture-0', tool: 'bash', complete: true },
            { id: 'fixture-1', tool: 'bash', complete: true },
          ]);
          for (const event of events.slice(1)) {
            expect(event.shape.some((entry) => entry.role === 'toolResult' && entry.details === 'unrepresentable:undefined')).toBe(true);
          }
        } else expect(judgeCalls).toBe(0);
        console.log('fixture summary:', JSON.stringify({ scenario, workerId, sessionId, selected, calls, marker: existsSync(marker) }));
      }, 45_000,
    );
  },
);
