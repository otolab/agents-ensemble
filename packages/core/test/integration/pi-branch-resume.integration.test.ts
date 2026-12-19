import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { runConductorSession } from '../../src/conductor/conductor-session.js';
import { piConductorSessionDir } from '../../src/conductor/pi-conductor-session-dir.js';
import { readPiTranscriptPointer } from '../../src/conductor/pi-transcript-pointer.js';
import type { OperatorInputBindingApi } from '../../src/conductor/operator-input-binding.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../src/config/defaults.js';
import { resolveEnsemblePaths } from '../../src/ensemble-paths.js';
import { runGit } from '../../src/git/run-git.js';
import * as issueContext from '../../src/github/issue-context.js';
import * as githubAuth from '../../src/github/resolve-github-auth-token.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { loadSessionResumeStore, sessionResumeStorePath } from '../../src/session/session-resume-store.js';
import { listWorktrees } from '../../src/worktree/worktree.js';

const issue = { owner: 'org', repo: 'repo', number: 1289, url: 'https://github.com/org/repo/issues/1289' };
const provider = 'branch-resume-fixture';
const model = 'fixture-model';

describe.skipIf(process.platform === 'win32')('Pi branch resume with a loopback model', () => {
  let root = '';
  let server: Server | undefined;
  let pidFile = '';

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (pidFile && existsSync(pidFile)) {
      const pids = (await readFile(pidFile, 'utf8')).trim().split('\n').map(Number).filter((pid) => pid !== process.pid);
      await vi.waitFor(() => {
        for (const pid of pids) {
          try { process.kill(pid, 0); throw new Error(`Fixture Pi process ${pid} remains alive`); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
        }
      }, { timeout: 5000 });
    }
    pidFile = '';
    if (server?.listening) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    server = undefined;
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  it('continues conductor and builtin worker transcripts after a branch switch', async () => {
    // Pi records process.cwd() in the transcript; use one physical spelling
    // from the outset rather than creating a macOS /var vs /private/var mismatch.
    root = await realpath(await mkdtemp(join(tmpdir(), 'ensemble-pi-branch-resume-')));
    const repoRoot = join(root, 'repo');
    const home = join(root, 'home');
    const userRoot = join(root, 'ensemble');
    const agentDir = join(root, 'pi-agent');
    await Promise.all([mkdir(repoRoot), mkdir(home), mkdir(agentDir)]);
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.name', 'Fixture'], repoRoot);
    await runGit(['config', 'user.email', 'fixture@example.invalid'], repoRoot);
    await writeFile(join(repoRoot, 'tracked.txt'), 'original\n');
    await runGit(['add', 'tracked.txt'], repoRoot);
    await runGit(['commit', '-m', 'initial'], repoRoot);
    const requests: string[] = [];
    server = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += String(chunk);
        requests.push(body);
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model,
          choices: [{ index: 0, delta: { content: 'fixture completed' }, finish_reason: 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch((error) => response.destroy(error as Error));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
      api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', authHeader: true,
      models: [{ id: model, name: model, contextWindow: 16000, maxTokens: 1000, reasoning: false }],
    } } }));
    pidFile = join(root, 'pi-pids');
    const extension = join(root, 'pid-extension.mjs');
    await writeFile(extension, `import { appendFileSync } from 'node:fs';\nexport default function () { appendFileSync(${JSON.stringify(pidFile)}, String(process.pid) + '\\n'); }\n`);
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' }, extensions: [extension] }));
    await writeFile(join(agentDir, 'auth.json'), JSON.stringify({ [provider]: { type: 'api_key', key: 'fixture-not-a-credential' } }));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
    vi.stubEnv('PI_OFFLINE', '1');
    vi.stubEnv('PI_SKIP_VERSION_CHECK', '1');
    vi.stubEnv('ENSEMBLE_PI_RESUME_SESSION_ID', undefined);
    vi.stubEnv('ENSEMBLE_PI_RESUME_CWD', undefined);
    vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'Fixture', body: 'fixture', state: 'OPEN', labels: [], comments: [] });
    vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({});
    const config = { ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'pi' as const },
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'pi' as const, pi: { runtime: 'builtin' as const },
        models: { default: { model: `${provider}/${model}` } }, tags: { default: 'default' } },
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: false },
    };
    const loads: Array<{ id: string; cwd: string }> = [];
    const workerStderr: unknown[] = [];
    const workerRoots: unknown[] = [];
    const common = { issueUrl: issue.url, repoRoot, conductorCwd: repoRoot,
      profile: { conductor: { backend: 'pi' as const, builtinTools: false, piSkills: false },
        agents: { worker: { prompt: { instructions: ['fixture worker'] } } },
        workers: [{ name: 'worker', kind: 'worker', modelTag: 'default' }] },
      ensembleConfig: config, defaultAcp: { config, env: {} }, modelId: `${provider}/${model}`,
      apiKey: 'fixture-not-a-credential', permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true, registerProcessSignalHandlers: false, waitForOperatorExit: true,
      connectAcp: async ({ cwd, spawn, permissionHandler }: Parameters<NonNullable<Parameters<typeof runConductorSession>[0]['connectAcp']>>[0]) => {
        workerRoots.push({ cwd, agentDir: spawn?.env?.PI_CODING_AGENT_DIR, home: spawn?.env?.HOME });
        const bridge = await AcpBridge.connect({ cwd, permissionHandler, ...spawn,
          onProcessStdioLine: (line) => { workerStderr.push(line); spawn?.onProcessStdioLine?.(line); } });
        const load = bridge.loadSession.bind(bridge);
        vi.spyOn(bridge, 'loadSession').mockImplementation(async (id, sessionCwd, ...rest) => {
          loads.push({ id, cwd: sessionCwd });
          return load(id, sessionCwd, ...rest);
        });
        return bridge;
      },
    };
    let api: OperatorInputBindingApi | undefined;
    const first = await runConductorSession({ ...common, bindOperatorInput: (value) => { api = value; },
      onPostLoopWait: () => { api!.submit('/close'); } });
    const storePath = sessionResumeStorePath({ repoRoot, issueUrl: issue.url, conductorAgentId: first.agentId });
    const saved = (await loadSessionResumeStore(storePath))!;
    expect(first.workerFailures, JSON.stringify({ failures: first.workerFailures.map((failure) => ({ ...failure, error: failure.error.slice(0, 180) })), workerStderr, workerRoots })).toEqual([]);
    expect(saved.workers.worker, JSON.stringify(saved)).toBeDefined();
    const cwd = saved.workers.worker!.acpCwd!;
    const workerId = saved.workers.worker!.acpSessionId!;
    const paths = resolveEnsemblePaths({ repoRoot, piAgentDir: agentDir });
    const mapPath = paths.piWorkerSessionMapPath('worker', issue.number);
    const map = JSON.parse(await readFile(mapPath, 'utf8')) as { sessions: Record<string, { sessionFile: string; cwd: string }> };
    const workerTranscript = map.sessions[workerId]!.sessionFile;
    expect(map.sessions[workerId]!.cwd).toBe(cwd);
    const workerBefore = await readFile(workerTranscript, 'utf8');
    expect(JSON.parse(workerBefore.split('\n')[0]!)).toMatchObject({ type: 'session', id: workerId, cwd });
    const conductorDir = piConductorSessionDir({ cwd: repoRoot, issueUrl: issue.url });
    const conductorFile = (await readdir(conductorDir)).find((name) => name.includes(first.agentId))!;
    const conductorPath = join(conductorDir, conductorFile);
    const conductorBefore = await readFile(conductorPath, 'utf8');
    expect(workerBefore).toContain('fixture worker');
    expect(conductorBefore).toContain('fixture completed');
    await runGit(['switch', '-c', 'followup'], cwd);
    await writeFile(join(cwd, 'tracked.txt'), 'dirty\n');
    const before = await listWorktrees(repoRoot);
    const branches = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot);
    let previousWorker = workerBefore;
    let previousConductor = conductorBefore;
    for (let i = 0; i < 2; i++) {
      const requestCount = requests.length;
      const message = `continue after branch switch ${i}`;
      const resumed = await runConductorSession({ ...common, resumeAgentId: first.agentId,
        bindOperatorInput: (value) => { api = value; value.submit(message); },
        onPostLoopWait: () => {
          if (requests.slice(requestCount).some((body) => body.includes(message))) api!.submit('/close');
        } });
      expect(resumed.agentId).toBe(first.agentId);
      expect(resumed.workerFailures, JSON.stringify({ failures: resumed.workerFailures.map((failure) => ({ ...failure, error: failure.error.slice(0, 180) })), workerStderr, workerRoots })).toEqual([]);
      expect(loads.filter((item) => item.id === workerId && item.cwd === cwd)).toHaveLength(i + 1);
      const after = (await loadSessionResumeStore(storePath))!;
      expect(after.workers.worker).toMatchObject({ acpSessionId: workerId, acpCwd: cwd });
      expect(after.resumeNotices?.filter((notice) => notice.message.includes('branch followup'))).toHaveLength(i + 1);
      const mapAfter = JSON.parse(await readFile(mapPath, 'utf8')) as typeof map;
      expect(mapAfter.sessions[workerId]).toMatchObject({ cwd, sessionFile: workerTranscript });
      const workerAfter = await readFile(workerTranscript, 'utf8');
      expect(workerAfter.startsWith(previousWorker)).toBe(true);
      expect(workerAfter.length).toBeGreaterThan(previousWorker.length);
      previousWorker = workerAfter;
      const currentConductor = readPiTranscriptPointer({ sessionDir: conductorDir, conductorAgentId: first.agentId, cwds: [repoRoot] });
      expect(currentConductor).toBeDefined();
      const conductorAfter = await readFile(currentConductor!.sessionFile, 'utf8');
      expect(conductorAfter.startsWith(previousConductor)).toBe(true);
      expect(JSON.parse(conductorAfter.split('\n')[0]!)).toMatchObject({ type: 'session', id: first.agentId, cwd: repoRoot });
      const appended = conductorAfter.slice(previousConductor.length).split('\n').filter(Boolean)
        .map((line) => JSON.parse(line) as { type: string; message?: { role: string; content: unknown } });
      const firstUser = appended.find((entry) => entry.type === 'message' && entry.message?.role === 'user');
      expect(JSON.stringify(firstUser?.message?.content)).toContain('branch followup');
      expect(conductorAfter.includes(message)).toBe(true);
      previousConductor = conductorAfter;
      const operatorRequest = requests.slice(requestCount).find((body) => body.includes(message));
      expect(operatorRequest).toBeDefined();
      const parsed = JSON.parse(operatorRequest!) as { messages: unknown[] };
      expect(JSON.stringify(parsed.messages.at(-1))).toContain('branch followup');
      expect(await readFile(join(cwd, 'tracked.txt'), 'utf8')).toBe('dirty\n');
      expect(await listWorktrees(repoRoot)).toEqual(before);
      expect(await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot)).toEqual(branches);
    }
  }, 60_000);
});
