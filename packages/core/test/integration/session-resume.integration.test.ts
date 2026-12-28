import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fork } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SDKCustomTool } from '@cursor/sdk';
import * as yaml from 'js-yaml';
import { runConductorSession } from '../../src/conductor/conductor-session.js';
import * as conductorSessionDriver from '../../src/conductor/conductor-session-driver.js';
import { WorkerSession } from '../../src/runtime/worker-session.js';
import {
  SessionLogger,
  type SessionLogEvent,
} from '../../src/conductor/session/session-logger.js';
import type { OperatorInputBindingApi } from '../../src/conductor/operator-input-binding.js';
import {
  attachWorker,
  buildWorkerAttachPrompt,
  runAttachedWorkerPrompt,
} from '../../src/dispatch/attach-worker.js';
import { closeWorkerAcpSession } from '../../src/dispatch/worker-acp-session.js';
import * as issueContextModule from '../../src/github/issue-context.js';
import * as githubMonitorModule from '../../src/github/github-monitor.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import type { Profile } from '../../src/profile/types.js';
import { loadProfileFromFile } from '../../src/profile/load-profile.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import * as sessionResumeStoreModule from '../../src/session/session-resume-store.js';
import {
  loadSessionResumeStore,
  saveSessionResumeStore as saveOwnedSessionResumeStore,
  SESSION_RESUME_STORE_VERSION,
  findLatestSessionResumeStoreForWorkspace,
  listWorkspaceSlugEntries,
} from '../../src/session/session-resume-store.js';
import {
  loadOpenQuestionsStore,
  openQuestionsStorePath,
  saveOpenQuestionsStore as saveOwnedOpenQuestionsStore,
} from '../../src/session/open-questions-store.js';
import * as worktreeModule from '../../src/worktree/worktree.js';
import {
  createInProcessAcpBridge,
  STANDARD_PERMISSION_PARAMS,
  IN_PROCESS_DEFAULT_ACP,
  PING_SYSTEM_PROMPT,
  TEST_ISSUE,
  TEST_WORKTREE,
} from './helpers/in-process-acp-bridge.js';
import { createTestOperatorInputBinding } from '../../src/conductor/testing/test-operator-input-binding.js';
import type { OperatorInputBinding } from '../../src/conductor/operator-input-binding.js';
import {
  extractYamlScalar,
  isWorkerCompletedConductorMessage,
} from './helpers/conductor-session-assertions.js';
import { createMockConductorGetUsage } from '../../src/testing/mock-conductor-get-usage.js';
import { resolveEnsemblePaths } from '../../src/ensemble-paths.js';
import { toolCallSnapshotHistoryPath } from '../../src/session/tool-call-snapshot-history.js';
import { TOOL_CALL_SNAPSHOT_HISTORY_TTL_MS } from '../../src/runtime/tool-call-snapshot-registry.js';
import { permissionRequestFixtures } from '../fixtures/permission-request-fixtures.js';
import { readWorkspaceNote } from '../../src/notes/workspace-notes-store.js';
import { executeRunCommand } from '../../../cli/src/run-command.js';
import { renameWorkspaceSlug, writeWorkspaceAnchor } from '../../src/workspace-run/slug-key.js';
import { runGit } from '../../src/git/run-git.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../src/config/defaults.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { acpSpawnFingerprint, resolveWorkerAcpSpawn } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';

import { SessionOwnership } from '../../src/session/session-ownership.js';

async function saveSessionResumeStore(
  path: string,
  store: Parameters<typeof saveOwnedSessionResumeStore>[1],
): Promise<void> {
  const owner = await SessionOwnership.acquire(path);
  try {
    await owner.runWrite((lease) => saveOwnedSessionResumeStore(path, store, owner, lease));
  } finally {
    await owner.closeWritesAndDrain();
    owner.release();
  }
}

async function saveOpenQuestionsStore(
  path: string,
  snapshot: Parameters<typeof saveOwnedOpenQuestionsStore>[1],
): Promise<void> {
  const owner = await SessionOwnership.acquireProvider(`${path.slice(0, -'/open-questions.yaml'.length)}.json`);
  try {
    await owner.runWrite((lease) => saveOwnedOpenQuestionsStore(path, snapshot, owner, lease));
  } finally {
    await owner.closeWritesAndDrain();
    owner.release();
  }
}

const RESUME_AGENT_ID = 'agent-resume-test';

// These tests inject an in-process bridge, but runConductorSession still
// validates the resolved ACP spawn before attaching workers. Use a real,
// always-available executable so the test does not require Cursor Agent CLI.
const PING_PROFILE_BASE: Profile = {
  conductor: { backend: 'cursor' },
  agents: {
    ping: { prompt: { instructions: [PING_SYSTEM_PROMPT] } },
  },
  workers: [{ name: 'ping-1', kind: 'ping' }],
};

const { mockSend, mockClose, mockCreate, mockCreateCursorSdkConductorAgentFactory } = vi.hoisted(() => {
  const mockSend = vi.fn();
  const mockClose = vi.fn().mockResolvedValue(undefined);
  const mockCreate = vi.fn();
  const mockCreateCursorSdkConductorAgentFactory = vi.fn();
  return { mockSend, mockClose, mockCreate, mockCreateCursorSdkConductorAgentFactory };
});

let conductorTools: Record<string, SDKCustomTool> = {};

vi.mock('../../src/conductor/cursor-sdk-conductor-agent.js', () => ({
  createCursorSdkConductorAgentFactory: mockCreateCursorSdkConductorAgentFactory,
}));

describe('session resume integration', () => {
  let repoRoot = '';

  beforeEach(async () => {
    // ACP cwd and persisted workspace paths are absolute even if TMPDIR is relative.
    repoRoot = resolve(await mkdtemp(join(tmpdir(), 'ensemble-resume-')));
    vi.stubEnv('HOME', repoRoot);
    if (process.platform === 'win32') vi.stubEnv('USERPROFILE', repoRoot);

    vi.spyOn(issueContextModule, 'fetchIssueContext').mockResolvedValue({
      issue: TEST_ISSUE,
      title: 'Resume integration',
      body: 'body',
      state: 'OPEN',
      labels: [],
      comments: [],
    });
    vi.spyOn(worktreeModule, 'resolveWorkerWorkspace').mockResolvedValue({
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    });

    mockSend.mockReset();
    mockClose.mockClear();
    mockCreate.mockReset();
    mockCreateCursorSdkConductorAgentFactory.mockReset();
    mockCreateCursorSdkConductorAgentFactory.mockReturnValue({
      create: mockCreate,
      resume: mockCreate,
    });
    conductorTools = {};
    mockCreate.mockImplementation(async (options, resumeOptions) => {
      conductorTools = (resumeOptions ?? options).customTools ?? {};
      return {
        agentId: RESUME_AGENT_ID,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (repoRoot) await rm(repoRoot, { recursive: true, force: true });
    repoRoot = '';
  });

  it('loads reflection from a profile and starts a fresh count after real session resume', async () => {
    const profilePath = join(repoRoot, 'reflection-profile.yaml');
    await writeFile(profilePath, `conductor:\n  backend: cursor\n  reflection:\n    intervalTurns: 2\n    message: "振り返りテスト"\nagents:\n  ping:\n    prompt:\n      instructions: ["Ping"]\nworkers:\n  - name: ping-1\n    kind: ping\n`);
    const profile = await loadProfileFromFile(profilePath);
    const bridge = await createInProcessAcpBridge();
    const prompts = vi.spyOn(bridge, 'promptSession');
    let phase: 'initial' | 'resume' = 'initial';
    let resumedWorkerEvents = 0;
    mockSend.mockImplementation(async (message: string) => {
      if (phase === 'resume') {
        if (message.includes('start new work')) {
          await conductorTools.prompt_worker!.execute({ worker: 'ping-1', instruction: 'do work one' });
        } else if (isWorkerCompletedConductorMessage(message)) {
          resumedWorkerEvents += 1;
          if (resumedWorkerEvents === 2) {
            await conductorTools.prompt_worker!.execute({ worker: 'ping-1', instruction: 'do work two' });
          }
        }
      }
      // This fixture models completed prompts, including the two post-resume autonomous turns.
      return { runId: 'run', status: 'finished', promptCompleted: true, result: 'ok' };
    });
    const common = {
      issueUrl: TEST_ISSUE.url, repoRoot, profile, defaultAcp: IN_PROCESS_DEFAULT_ACP,
      maxTurns: 0, disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true,
      connectAcp: async () => bridge, ownsWorkerAcpConnections: false,
      workerWorktree: { ...TEST_WORKTREE, path: join(repoRoot, 'worktree') },
      waitForOperatorExit: true,
    };
    let firstApi: OperatorInputBindingApi | undefined;
    const firstWait = vi.fn();
    const first = runConductorSession({ ...common, bindOperatorInput: api => { firstApi = api; }, onPostLoopWait: firstWait });
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2)); // initial + worker = 2; reflection pending
    await vi.waitFor(() => expect(firstWait).toHaveBeenCalled());
    expect(mockSend.mock.calls.every(([message]) => !String(message).includes('振り返りテスト'))).toBe(true);
    firstApi!.submit('/close');
    await first;

    phase = 'resume';
    mockSend.mockClear();
    let resumeApi: OperatorInputBindingApi | undefined;
    const resumed = runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID, bindOperatorInput: api => { resumeApi = api; } });
    try {
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1)); // resumed worker = 1, not old pending
      expect(String(mockSend.mock.calls[0]![0])).not.toContain('振り返りテスト');
      resumeApi!.submit('start new work'); // resets to 0
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(4)); // operator + two worker turns
      expect(mockSend.mock.calls.every(([message]) => !String(message).includes('振り返りテスト'))).toBe(true);
      resumeApi!.submit('next input');
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(5));
      expect(String(mockSend.mock.calls[4]![0])).toContain('振り返りテスト');
      expect(prompts.mock.calls.every(([, prompt]) => !String(prompt).includes('振り返りテスト'))).toBe(true);
    } finally {
      resumeApi?.submit('/close');
      await resumed;
    }
  });

  it('retains resume observations when closed before an input and replays them on the next resume', async () => {
    const profile: Profile = { conductor: { backend: 'cursor' }, workers: [] };
    const path = resumeStorePathForIssue(repoRoot);
    const notice = { source: 'harness' as const, observedAt: 42, message: 'earlier branch observation' };
    await saveSessionResumeStore(path, {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: RESUME_AGENT_ID,
      issueUrl: TEST_ISSUE.url, repoRoot, profile, cursorBootstrapComplete: true,
      resumeNotices: [notice], openQuestions: [], sequence: 0,
      workers: { missing: { acpSessionId: 'old-worker' } }, updatedAt: Date.now(),
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', promptCompleted: true });
    const common = { issueUrl: TEST_ISSUE.url, repoRoot, profile, resumeAgentId: RESUME_AGENT_ID,
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      registerProcessSignalHandlers: false, waitForOperatorExit: true };
    let firstApi: OperatorInputBindingApi | undefined;
    const first = runConductorSession({ ...common, bindOperatorInput: (api) => { firstApi = api; },
      onPostLoopWait: () => { firstApi!.submit('/close'); } });
    await first;
    expect(mockSend).not.toHaveBeenCalled();
    const afterClose = (await loadSessionResumeStore(path))!;
    expect(afterClose.resumeNotices).toContainEqual(notice);
    const observedAfterActivation = afterClose.resumeNotices?.find((item) => item.message.includes('worker「missing」'));
    expect(observedAfterActivation).toMatchObject({ source: 'harness', observedAt: expect.any(Number) });

    let secondApi: OperatorInputBindingApi | undefined;
    const second = runConductorSession({ ...common,
      bindOperatorInput: (api) => { secondApi = api; api.submit('continue'); },
      onPostLoopWait: () => { secondApi!.submit('/close'); } });
    await second;
    expect(mockSend).toHaveBeenCalledOnce();
    expect(String(mockSend.mock.calls[0]![0])).toContain('earlier branch observation');
    expect(String(mockSend.mock.calls[0]![0])).toContain('worker「missing」');
    expect(String(mockSend.mock.calls[0]![0])).toContain(`Unix ms ${observedAfterActivation!.observedAt}`);
    const afterReplay = (await loadSessionResumeStore(path))!;
    expect(afterReplay.resumeNotices).toContainEqual(notice);
    expect(afterReplay.resumeNotices).toContainEqual(observedAfterActivation);
  });

  it.each(['error', 'rejected', 'unknown'] as const)('retains and replays stored observations after a %s send', async (outcome) => {
    const profile: Profile = { conductor: { backend: 'cursor' }, workers: [] };
    const path = resumeStorePathForIssue(repoRoot);
    const notice = { source: 'harness' as const, observedAt: 42, message: 'retained branch observation' };
    await saveSessionResumeStore(path, {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: RESUME_AGENT_ID,
      issueUrl: TEST_ISSUE.url, repoRoot, profile, cursorBootstrapComplete: true,
      resumeNotices: [notice], openQuestions: [], sequence: 0, workers: {}, updatedAt: Date.now(),
    });
    if (outcome === 'rejected') mockSend.mockRejectedValueOnce(new Error('unknown send'));
    else if (outcome === 'error') mockSend.mockResolvedValueOnce({ runId: 'first', status: 'error', error: { message: 'failed' } });
    else mockSend.mockResolvedValueOnce({ runId: 'first', status: 'finished' });
    mockSend.mockResolvedValue({ runId: 'next', status: 'finished', promptCompleted: true });
    const common = { issueUrl: TEST_ISSUE.url, repoRoot, profile, resumeAgentId: RESUME_AGENT_ID,
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      registerProcessSignalHandlers: false, waitForOperatorExit: true, continueOnConductorError: true };
    for (let i = 0; i < 2; i++) {
      let api: OperatorInputBindingApi | undefined;
      const running = runConductorSession({ ...common,
        bindOperatorInput: (value) => { api = value; value.submit(`input ${i}`); } });
      try {
        await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(i + 1));
      } finally {
        api?.submit('/close');
        await running;
      }
      expect(String(mockSend.mock.calls[i]![0])).toContain('retained branch observation');
      expect((await loadSessionResumeStore(path))?.resumeNotices).toContainEqual(notice);
    }
  });

  it('reuses a switched dirty issue worktree and reports it on the first input across resumes', async () => {
    vi.mocked(worktreeModule.resolveWorkerWorkspace).mockRestore();
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await writeFile(join(repoRoot, 'tracked.txt'), 'original\n');
    await runGit(['add', 'tracked.txt'], repoRoot);
    await runGit(['commit', '-m', 'initial'], repoRoot);
    const bridge = await createInProcessAcpBridge();
    const loadSession = vi.spyOn(bridge, 'loadSession');
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', promptCompleted: true, result: 'ok' });
    const common = { issueUrl: TEST_ISSUE.url, repoRoot, profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP, permissionPipeline: new PermissionPipeline({}),
      connectAcp: async () => bridge, ownsWorkerAcpConnections: false,
      disableGitHubMonitor: true, registerProcessSignalHandlers: false, waitForOperatorExit: true };
    let api: OperatorInputBindingApi | undefined;
    await runConductorSession({ ...common, bindOperatorInput: (value) => { api = value; },
      onPostLoopWait: () => { api!.submit('/close'); } });
    const storePath = resumeStorePathForIssue(repoRoot);
    const first = (await loadSessionResumeStore(storePath))!;
    const cwd = first.workers['ping-1']!.acpCwd!;
    const workerId = first.workers['ping-1']!.acpSessionId!;
    await runGit(['switch', '-c', 'followup'], cwd);
    await writeFile(join(cwd, 'tracked.txt'), 'dirty change\n');
    const before = await worktreeModule.listWorktrees(repoRoot);
    const branches = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot);
    for (let i = 0; i < 2; i++) {
      mockSend.mockClear();
      loadSession.mockClear();
      await runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID,
        bindOperatorInput: (value) => { api = value; value.submit(`continue ${i}`); },
        onPostLoopWait: () => { api!.submit('/close'); } });
      expect(String(mockSend.mock.calls[0]![0])).toContain('branch followup');
      expect(loadSession).toHaveBeenCalledWith(workerId, cwd, expect.anything());
      const saved = (await loadSessionResumeStore(storePath))!;
      expect(saved.workers['ping-1']).toMatchObject({ acpSessionId: workerId, acpCwd: cwd });
      expect(saved.resumeNotices?.filter((notice) => notice.message.includes('branch followup'))).toHaveLength(i + 1);
      expect(await readFile(join(cwd, 'tracked.txt'), 'utf8')).toBe('dirty change\n');
      expect(await worktreeModule.listWorktrees(repoRoot)).toEqual(before);
      expect(await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot)).toEqual(branches);
    }
  });

  it('continues a workspace through the run command with notes and no GitHub monitor', async () => {
    const cwd = join(repoRoot, 'run-workspace');
    await mkdir(cwd);
    const briefPath = join(cwd, 'brief.md');
    await writeFile(briefPath, 'Investigate this workspace');
    const bridge = await createInProcessAcpBridge();
    const newSession = vi.spyOn(bridge, 'newSession');
    const loadSession = vi.spyOn(bridge, 'loadSession');
    const monitor = vi.spyOn(githubMonitorModule, 'createGitHubMonitor');
    const fetchIssue = vi.mocked(issueContextModule.fetchIssueContext);
    let noteId = '';
    let resumedMemo = '';
    let phase: 'initial' | 'continue' = 'initial';
    let operatorApi: OperatorInputBindingApi | undefined;

    mockSend.mockImplementation(async () => {
      if (phase === 'initial') {
        const result = await conductorTools.create_note!.execute({ summary: 'Workspace note' });
        noteId = JSON.parse(result.content[0]!.text).noteId;
        await conductorTools.push_memo!.execute({ noteId, body: 'Remember this' });
      } else {
        const result = await conductorTools.read_note!.execute({ noteId });
        resumedMemo = JSON.parse(result.content[0]!.text).memos[0].body;
      }
      return { runId: phase, status: 'finished', result: 'ok' };
    });

    const runSession = vi.fn<typeof runConductorSession>((options) =>
      runConductorSession({
        ...options,
        defaultAcp: IN_PROCESS_DEFAULT_ACP,
        connectAcp: async () => bridge,
        ownsWorkerAcpConnections: false,
        ...(phase === 'initial'
          ? {
              waitForOperatorExit: true,
              bindOperatorInput: (api: OperatorInputBindingApi) => { operatorApi = api; },
              onPostLoopWait: () => { operatorApi!.submit('/close'); },
            }
          : {}),
      }));
    const deps = {
      runConductorSession: runSession,
      loadProfile: async () => ({ profile: PING_PROFILE_BASE, profilePath: '' }),
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      isOperatorRecoveryInspectionTty: () => false,
      writeStderr: () => {},
    };
    const options = { repoRoot, conductorCwd: cwd, name: 'run-test', maxTurns: 3 };
    expect((await executeRunCommand({ ...options, briefPath }, deps)).stopReason).toBe('completed');
    expect(noteId).toBeTruthy();
    const paths = resolveEnsemblePaths({ repoRoot });
    const saved = await loadSessionResumeStore(
      paths.workspaceSessionResumeStorePath('run-test', RESUME_AGENT_ID),
    );
    expect(saved?.workspaceWorktreeMode).toBe('in_repo');
    delete saved!.workspaceWorktreeMode; // Pre-feature workspace stores resume in-repo.
    await saveSessionResumeStore(paths.workspaceSessionResumeStorePath('run-test', RESUME_AGENT_ID), saved!);
    await expect(executeRunCommand({ ...options, resume: RESUME_AGENT_ID, worktree: 'isolated' }, deps))
      .rejects.toThrow(/saved mode is in_repo/);
    const olderId = 'agent-older';
    const otherId = 'agent-other-slug';
    await saveSessionResumeStore(paths.workspaceSessionResumeStorePath('run-test', olderId), {
      ...saved!,
      conductorAgentId: olderId,
      harnessPhase: 'close',
      modifiedAt: saved!.updatedAt - 10_000,
    });
    await saveSessionResumeStore(paths.workspaceSessionResumeStorePath('other-slug', otherId), {
      ...saved!,
      conductorAgentId: otherId,
      issueUrl: 'workspace://other-slug',
      harnessPhase: 'close',
      modifiedAt: saved!.updatedAt + 10_000,
    });
    const older = await loadSessionResumeStore(paths.workspaceSessionResumeStorePath('run-test', olderId));
    const other = await loadSessionResumeStore(paths.workspaceSessionResumeStorePath('other-slug', otherId));
    expect(older!.updatedAt).toBeLessThan(saved!.updatedAt);
    expect(other!.updatedAt).toBeGreaterThan(saved!.updatedAt);
    phase = 'continue';
    expect((await executeRunCommand({ ...options, continue: true }, deps)).stopReason).toBe('completed');
    expect(runSession).toHaveBeenLastCalledWith(expect.objectContaining({
      issueUrl: 'workspace://run-test',
      resumeAgentId: RESUME_AGENT_ID,
      disableGitHubMonitor: true,
      workerWorktreeMode: 'in_repo',
    }));
    expect(resumedMemo).toBe('Remember this');
    expect(newSession).toHaveBeenCalledWith(cwd);
    expect(loadSession).toHaveBeenCalledOnce();
    expect(fetchIssue).not.toHaveBeenCalled();
    expect(monitor).not.toHaveBeenCalled();
  });

  it.each([
    { lazy: false, exit: '/close' },
    { lazy: true, exit: '/exit' },
  ])('runs and resumes an isolated workspace (lazy=$lazy, $exit)', async ({ lazy, exit }) => {
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(repoRoot, 'user'));
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await writeFile(join(repoRoot, 'tracked'), 'committed');
    await runGit(['add', 'tracked'], repoRoot);
    await runGit(['commit', '-m', 'initial'], repoRoot);
    await writeFile(join(repoRoot, 'tracked'), 'dirty original');
    const briefPath = join(repoRoot, 'brief.md');
    await writeFile(briefPath, 'Test isolation');
    const worktreePath = join(await realpath(repoRoot), '.ensemble', 'worktrees', 'run-isolated-test');
    const storePath = resolveEnsemblePaths({ repoRoot }).workspaceSessionResumeStorePath('isolated-test', RESUME_AGENT_ID);
    const startWorkersOriginal = WorkerSession.prototype.startWorkers;
    const snapshotsAtWorkerStart: unknown[] = [];
    vi.spyOn(WorkerSession.prototype, 'startWorkers').mockImplementation(function (this: WorkerSession) {
      if (snapshotsAtWorkerStart.length === 0) {
        snapshotsAtWorkerStart.push(JSON.parse(readFileSync(storePath, 'utf8')));
      }
      return startWorkersOriginal.call(this);
    });
    let workerWrote = false;
    const bridge = await createInProcessAcpBridge(async ({ prompt }) => {
      if (JSON.stringify(prompt).includes('edit the worktree')) {
        await writeFile(join(worktreePath, 'tracked'), 'dirty worktree');
        workerWrote = true;
      }
      return { stopReason: 'end_turn' };
    });
    const newSession = vi.spyOn(bridge, 'newSession');
    const loadSession = vi.spyOn(bridge, 'loadSession');
    let firstRun = true;
    let dispatched = false;
    mockSend.mockImplementation(async () => {
      if (firstRun && lazy) await writeFile(join(worktreePath, 'tracked'), 'dirty worktree');
      if (firstRun && !lazy && !dispatched) {
        dispatched = true;
        await conductorTools.prompt_worker!.execute({ worker: 'ping-1', instruction: 'edit the worktree' });
      }
      return { runId: 'run', status: 'finished', result: 'ok' };
    });
    let operator: OperatorInputBindingApi | undefined;
    const runSession = vi.fn<typeof runConductorSession>((options) => runConductorSession({
      ...options,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
      ...(firstRun ? {
        waitForOperatorExit: true,
        bindOperatorInput: (api: OperatorInputBindingApi) => { operator = api; },
        onPostLoopWait: () => { operator!.submit(exit); },
      } : {}),
    }));
    const deps = {
      runConductorSession: runSession,
      loadProfile: async () => ({ profile: PING_PROFILE_BASE, profilePath: '' }),
      loadEnsembleConfig: async () => ({ ...DEFAULT_ENSEMBLE_CONFIG, session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: lazy, worktree: 'isolated' as const } }),
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      isOperatorRecoveryInspectionTty: () => false,
      writeStderr: () => {},
    };
    const options = { repoRoot, conductorCwd: repoRoot, name: 'isolated-test', maxTurns: 3 };
    expect((await executeRunCommand({ ...options, briefPath, worktree: 'isolated' }, deps)).stopReason).toBe('completed');
    expect(snapshotsAtWorkerStart[0]).toEqual(expect.objectContaining({ workspaceWorktreeMode: 'isolated' }));
    expect(await readFile(join(worktreePath, 'tracked'), 'utf8')).toBe('dirty worktree');
    expect(await readFile(join(repoRoot, 'tracked'), 'utf8')).toBe('dirty original');
    if (!lazy) {
      expect(newSession).toHaveBeenCalledWith(worktreePath);
      expect(workerWrote).toBe(true);
    }
    expect((await loadSessionResumeStore(storePath))?.workspaceWorktreeMode).toBe('isolated');
    firstRun = false;
    await expect(executeRunCommand({ ...options, resume: RESUME_AGENT_ID, worktree: 'in-repo' }, deps)).rejects.toThrow(/saved mode is isolated/);
    const resume = exit === '/close' ? { continue: true } : { resume: RESUME_AGENT_ID };
    expect((await executeRunCommand({ ...options, ...resume }, deps)).stopReason).toBe('completed');
    if (!lazy) expect(loadSession).toHaveBeenCalledWith(expect.any(String), worktreePath, expect.anything());
    expect(await readFile(join(worktreePath, 'tracked'), 'utf8')).toBe('dirty worktree');
    if (!lazy) {
      await renameWorkspaceSlug({ repoRoot, cwd: repoRoot, fromSlug: 'isolated-test', toSlug: 'renamed' });
      const renamedStore = resolveEnsemblePaths({ repoRoot }).workspaceSessionResumeStorePath('renamed', RESUME_AGENT_ID);
      expect((await loadSessionResumeStore(renamedStore))?.workspaceWorktreeMode).toBe('isolated');
      expect((await executeRunCommand({ ...options, name: 'renamed', resume: RESUME_AGENT_ID }, deps)).stopReason).toBe('completed');
      expect(await readFile(join(worktreePath, 'tracked'), 'utf8')).toBe('dirty worktree');
    } else {
      const record = join(repoRoot, 'user', 'workspaces', 'isolated-test', 'worktree', 'isolated.json');
      await rm(record);
      await expect(executeRunCommand({ ...options, resume: RESUME_AGENT_ID }, deps)).rejects.toThrow(/record is missing/);
      expect(await readFile(join(worktreePath, 'tracked'), 'utf8')).toBe('dirty worktree');
    }
  });

  it.each([false, true])('fails before starting an isolated session when the initial session store write fails (lazy=%s)', async (lazy) => {
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(repoRoot, 'user'));
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await writeFile(join(repoRoot, 'tracked'), 'committed');
    await runGit(['add', 'tracked'], repoRoot);
    await runGit(['commit', '-m', 'initial'], repoRoot);
    await writeFile(join(repoRoot, 'tracked'), 'dirty original');
    const briefPath = join(repoRoot, 'brief.md');
    await writeFile(briefPath, 'Test isolation');
    const worktreePath = join(await realpath(repoRoot), '.ensemble', 'worktrees', 'run-save-failure');
    const storePath = resolveEnsemblePaths({ repoRoot }).workspaceSessionResumeStorePath('save-failure', RESUME_AGENT_ID);
    const recordPath = join(repoRoot, 'user', 'workspaces', 'save-failure', 'worktree', 'isolated.json');
    const bridge = await createInProcessAcpBridge();
    const newSession = vi.spyOn(bridge, 'newSession');
    const promptSession = vi.spyOn(bridge, 'promptSession');
    const connectAcp = vi.fn(async () => bridge);
    const startWorkers = vi.spyOn(WorkerSession.prototype, 'startWorkers');
    const driver = vi.spyOn(conductorSessionDriver, 'runConductorSessionDriver');
    const save = vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore')
      .mockRejectedValue(new Error('injected session store failure'));
    const deps = {
      runConductorSession: (options: Parameters<typeof runConductorSession>[0]) => runConductorSession({
        ...options,
        defaultAcp: IN_PROCESS_DEFAULT_ACP,
        connectAcp,
        ownsWorkerAcpConnections: false,
      }),
      loadProfile: async () => ({ profile: PING_PROFILE_BASE, profilePath: '' }),
      loadEnsembleConfig: async () => ({ ...DEFAULT_ENSEMBLE_CONFIG, session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: lazy } }),
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      isOperatorRecoveryInspectionTty: () => false,
      writeStderr: () => {},
    };

    await expect(executeRunCommand({ repoRoot, conductorCwd: repoRoot, name: 'save-failure', briefPath, worktree: 'isolated' }, deps))
      .rejects.toThrow(/initial session snapshot could not be saved: injected session store failure/);
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(storePath, expect.objectContaining({ workspaceWorktreeMode: 'isolated' }), expect.anything(), expect.anything());
    expect(startWorkers).not.toHaveBeenCalled();
    expect(driver).not.toHaveBeenCalled();
    expect(connectAcp).not.toHaveBeenCalled();
    expect(newSession).not.toHaveBeenCalled();
    expect(promptSession).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
    expect(await loadSessionResumeStore(storePath)).toBeUndefined();
    expect(await readFile(join(repoRoot, 'tracked'), 'utf8')).toBe('dirty original');
    expect(await readFile(join(worktreePath, 'tracked'), 'utf8')).toBe('committed');
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).toEqual({
      repoRoot: await realpath(repoRoot), path: worktreePath, branch: 'ensemble/run-save-failure',
    });
    expect((await runGit(['worktree', 'list', '--porcelain'], repoRoot)).stdout).toContain(`worktree ${worktreePath}`);
  });

  it.each(['interrupted', 'error'] as const)('retains an isolated worktree on %s', async (termination) => {
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(repoRoot, 'user'));
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await writeFile(join(repoRoot, 'tracked'), 'base');
    await runGit(['add', 'tracked'], repoRoot);
    await runGit(['commit', '-m', 'initial'], repoRoot);
    const worktree = join(await realpath(repoRoot), '.ensemble', 'worktrees', `run-${termination}`);
    const shutdown = new AbortController();
    mockSend.mockImplementation(async () => {
      await writeFile(join(worktree, 'tracked'), 'unsaved');
      return termination === 'error'
        ? { runId: 'failed', status: 'error', error: { message: 'synthetic failure' } }
        : { runId: 'ok', status: 'finished', result: 'ok' };
    });
    const result = await runConductorSession({
      issueUrl: `workspace://${termination}`,
      repoRoot,
      conductorCwd: repoRoot,
      briefText: 'Investigate',
      profile: { ...PING_PROFILE_BASE, workers: [] },
      workspaceWorktreeOverride: 'isolated',
      shutdownSignal: shutdown.signal,
      ...(termination === 'interrupted' ? {
        waitForOperatorExit: true,
        bindOperatorInput: () => {},
        onPostLoopWait: () => shutdown.abort(),
      } : {}),
    });
    expect(result.stopReason).toBe(termination);
    expect(await readFile(join(worktree, 'tracked'), 'utf8')).toBe('unsaved');
    expect(await readFile(join(repoRoot, 'tracked'), 'utf8')).toBe('base');
  });

  it('refuses a per-worker workspace in isolated mode', async () => {
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(repoRoot, 'user'));
    const bridge = await createInProcessAcpBridge();
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ok' });
    await expect(runConductorSession({
      issueUrl: 'workspace://isolated-override',
      repoRoot,
      conductorCwd: repoRoot,
      briefText: 'Investigate',
      profile: { ...PING_PROFILE_BASE, workers: [{ name: 'ping-1', kind: 'ping', workspace: repoRoot, resolvedWorkspacePath: repoRoot }] },
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      connectAcp: async () => bridge,
      workspaceWorktreeOverride: 'isolated',
    })).rejects.toThrow(/workers\[\]\.workspace/);
  });

  it('migrates a legacy workspace worker and preserves its handoff', async () => {
    const cwd = join(repoRoot, 'workspace');
    await mkdir(cwd);
    const bridge = await createInProcessAcpBridge();
    const newSession = vi.spyOn(bridge, 'newSession');
    const loadSession = vi.spyOn(bridge, 'loadSession');
    const promptSession = vi.spyOn(bridge, 'promptSession');
    let noteId = '';
    let phase = 'initial';
    mockCreate.mockImplementation(async (options, resumeOptions) => {
      if (phase === 'failure') throw new Error('backend unavailable');
      conductorTools = (resumeOptions ?? options).customTools ?? {};
      return {
        agentId: RESUME_AGENT_ID,
        send: mockSend,
        close: mockClose,
        closeForResume: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async () => {
      if (phase === 'initial' && !noteId) {
        const result = await conductorTools.create_note!.execute({ summary: 'test' });
        noteId = JSON.parse(result.content[0]!.text).noteId;
        await conductorTools.push_memo!.execute({ noteId, body: 'saved memo' });
      } else if (phase === 'resume') {
        const result = await conductorTools.read_note!.execute({ noteId });
        expect(JSON.parse(result.content[0]!.text).memos[0].body).toBe('saved memo');
      }
      return { runId: phase, status: 'finished', result: 'ok' };
    });
    let operatorApi: OperatorInputBindingApi | undefined;
    const postLoop = vi.fn();
    const common = {
      issueUrl: 'workspace://test-workspace',
      repoRoot,
      conductorCwd: cwd,
      profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      maxTurns: 3,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
    };
    const first = runConductorSession({
      ...common,
      briefText: 'Investigate',
      waitForOperatorExit: true,
      onPostLoopWait: postLoop,
      bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(postLoop).toHaveBeenCalledOnce());
    expect(operatorApi!.submit('/close')).toBe(false);
    expect((await first).stopReason).toBe('completed');
    expect(newSession).toHaveBeenCalledWith(cwd);
    expect(promptSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('test-workspace'),
      expect.anything(),
    );
    expect(noteId).toBeTruthy();
    const resumePath = resolveEnsemblePaths({ repoRoot })
      .workspaceSessionResumeStorePath('test-workspace', RESUME_AGENT_ID);
    const beforeFailure = await readFile(resumePath, 'utf8');
    expect((await findLatestSessionResumeStoreForWorkspace({ repoRoot, slugKey: 'test-workspace' }))?.conductorAgentId)
      .toBe(RESUME_AGENT_ID);
    expect(await listWorkspaceSlugEntries({ repoRoot })).toContainEqual(
      expect.objectContaining({ slugKey: 'test-workspace', latestConductorAgentId: RESUME_AGENT_ID }),
    );
    phase = 'failure';
    await expect(runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID }))
      .rejects.toThrow('backend unavailable');
    expect(await readFile(resumePath, 'utf8')).toBe(beforeFailure);
    phase = 'resume';
    expect((await runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID })).stopReason).toBe('completed');
    expect(loadSession).toHaveBeenCalled();

    // Simulate a pre-separation workspace worker whose saved session has no marker.
    const legacy = (await loadSessionResumeStore(resumePath))!;
    const oldId = legacy.workers['ping-1']!.acpSessionId;
    delete legacy.workers['ping-1']!.workspacePromptVersion;
    await saveSessionResumeStore(resumePath, legacy);
    loadSession.mockClear();
    const migrationWait = vi.fn();
    let migrationOperator: OperatorInputBindingApi | undefined;
    const migration = runConductorSession({
      ...common, resumeAgentId: RESUME_AGENT_ID, waitForOperatorExit: true,
      onPostLoopWait: migrationWait, bindOperatorInput: (api) => { migrationOperator = api; },
    });
    await vi.waitFor(async () => {
      const saved = await loadSessionResumeStore(resumePath);
      expect(saved?.workers['ping-1']?.handoffPending).toBe(true);
    });
    const migrated = (await loadSessionResumeStore(resumePath))!.workers['ping-1']!;
    expect(migrated.workspacePromptVersion).toBe(1);
    expect(migrated.acpSessionId).not.toBe(oldId);
    expect(migrated.generations).toContainEqual(expect.objectContaining({
      acpSessionId: oldId, nextSessionId: migrated.acpSessionId, reason: 'workspace_prompt_migration',
    }));
    expect(loadSession).not.toHaveBeenCalledWith(oldId, expect.anything(), expect.anything());
    await vi.waitFor(() => expect(migrationWait).toHaveBeenCalled());
    expect(migrationOperator!.submit('/close')).toBe(false);
    await migration;
    expect((await loadSessionResumeStore(resumePath))!.workers['ping-1']).toMatchObject({
      acpSessionId: migrated.acpSessionId, workspacePromptVersion: 1, handoffPending: true,
    });
    loadSession.mockClear();
    expect((await runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID })).stopReason).toBe('completed');
    expect(loadSession).toHaveBeenCalledWith(migrated.acpSessionId, cwd, expect.anything());
    expect((await loadSessionResumeStore(resumePath))!.workers['ping-1']?.handoffPending).toBe(true);
  });

  it.each([
    { finalSlug: 'renamed', savedHome: true },
    { finalSlug: 'renamed-again', savedHome: false },
  ])('recreates a builtin Pi worker after rename to $finalSlug (saved HOME: $savedHome)', async ({ finalSlug, savedHome }) => {
    const fixtureHome = join(repoRoot, 'fixture-home');
    await mkdir(fixtureHome);
    vi.stubEnv('HOME', fixtureHome);
    vi.stubEnv('USERPROFILE', fixtureHome);
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(repoRoot, 'user'));
    vi.stubEnv('ENSEMBLE_PI_RESUME_SESSION_ID', 'inherited-session');
    vi.stubEnv('ENSEMBLE_PI_RESUME_CWD', join(repoRoot, 'inherited-cwd'));
    vi.stubEnv('ENSEMBLE_PI_LEGACY_WORKER_HOME', join(repoRoot, 'inherited-legacy-home'));
    const agentDir = join(repoRoot, 'user', 'pi');
    vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
    const cwd = join(repoRoot, 'workspace');
    await mkdir(cwd);
    const unrelatedEnv = { ISSUE_1353_UNRELATED_ENV: 'kept' };
    const config: EnsembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, pi: { agentDir } },
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        defaultPreset: 'pi', pi: { runtime: 'builtin' },
        env: {
          ...unrelatedEnv,
          ENSEMBLE_PI_RESUME_SESSION_ID: 'configured-session',
          ENSEMBLE_PI_RESUME_CWD: join(repoRoot, 'configured-cwd'),
          ENSEMBLE_PI_LEGACY_WORKER_HOME: join(repoRoot, 'configured-legacy-home'),
        },
      },
    };
    const paths = resolveEnsemblePaths({ repoRoot, piAgentDir: agentDir });
    const oldHome = paths.piWorkspaceWorkerDir('ping-1', 'test-workspace');
    const currentAgentDir = savedHome ? join(repoRoot, 'current-pi-user') : agentDir;
    const newHome = resolveEnsemblePaths({ repoRoot, piAgentDir: currentAgentDir })
      .piWorkspaceWorkerDir('ping-1', finalSlug);
    const bridge = await createInProcessAcpBridge();
    const newSession = vi.spyOn(bridge, 'newSession');
    const loadSession = vi.spyOn(bridge, 'loadSession');
    const promptSession = vi.spyOn(bridge, 'promptSession');
    const spawnEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    let phase = 'initial';
    let recreated = false;
    mockCreate.mockImplementation(async (options, resumeOptions) => {
      conductorTools = (resumeOptions ?? options).customTools ?? {};
      return {
        agentId: RESUME_AGENT_ID, send: mockSend, close: mockClose,
        closeForResume: mockClose, getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async () => {
      if (phase === 'rename-resume' && !recreated) {
        recreated = true;
        const status = await conductorTools.get_worker_status!.execute({ worker: 'ping-1' });
        expect(status.content[0]!.text).toContain('state: sleeping');
        await expect(conductorTools.prompt_worker!.execute({ worker: 'ping-1', instruction: 'work' }))
          .rejects.toThrow('must be recreated');
        expect(loadSession).not.toHaveBeenCalled();
        await expect(conductorTools.restart_worker!.execute({ worker: 'ping-1' }))
          .rejects.toThrow('not attached');
        newSession.mockRejectedValueOnce(new Error('fixture recreation failure'));
        await expect(conductorTools.recreate_worker!.execute({ worker: 'ping-1' }))
          .rejects.toThrow('fixture recreation failure');
        const afterFailure = (await loadSessionResumeStore(paths.workspaceSessionResumeStorePath(finalSlug, RESUME_AGENT_ID)))!.workers['ping-1']!;
        expect(afterFailure).toMatchObject({
          acpSessionId: oldWorkerId, piWorkerHome: oldHome,
          issueUrl: 'workspace://test-workspace', recreateRequired: true,
        });
        expect(afterFailure.generations ?? []).toHaveLength(0);
        await conductorTools.recreate_worker!.execute({ worker: 'ping-1' });
        await expect(conductorTools.prompt_worker!.execute({ worker: 'ping-1', instruction: 'work' }))
          .rejects.toThrow('handoff confirmation');
        const handoff = await conductorTools.inspect_worker_handoff!.execute({ worker: 'ping-1' });
        const token = /Confirmation token: (.+)/u.exec(handoff.content[0]!.text)?.[1];
        expect(token).toBeTruthy();
        await conductorTools.confirm_worker_handoff!.execute({ worker: 'ping-1', token });
        await conductorTools.prompt_worker!.execute({ worker: 'ping-1', instruction: 'work after handoff' });
        await vi.waitFor(() => expect(promptSession).toHaveBeenCalledWith(
          expect.any(String), expect.stringContaining('work after handoff'), expect.anything(),
        ));
      }
      return { runId: phase, status: 'finished', result: 'ok' };
    });
    let oldWorkerId = '';
    const common = {
      issueUrl: 'workspace://test-workspace', repoRoot, conductorCwd: cwd,
      profile: PING_PROFILE_BASE, ensembleConfig: config,
      defaultAcp: { config, env: {} }, maxTurns: 3,
      connectAcp: async (options: { spawn?: { env?: NodeJS.ProcessEnv } }) => {
        spawnEnvs.push(options.spawn?.env);
        return bridge;
      },
      ownsWorkerAcpConnections: false,
    };
    let operatorApi: OperatorInputBindingApi | undefined;
    const postLoop = vi.fn();
    const first = runConductorSession({
      ...common, briefText: 'Investigate', waitForOperatorExit: true,
      onPostLoopWait: postLoop, bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(postLoop).toHaveBeenCalledOnce());
    expect(operatorApi!.submit('/close')).toBe(false);
    expect((await first).stopReason).toBe('completed');
    const oldPath = paths.workspaceSessionResumeStorePath('test-workspace', RESUME_AGENT_ID);
    const oldStore = (await loadSessionResumeStore(oldPath))!;
    const oldWorker = oldStore.workers['ping-1']!;
    oldWorkerId = oldWorker.acpSessionId;
    expect(oldWorker.piWorkerHome).toBe(oldHome);
    expect(spawnEnvs[0]?.HOME === oldHome).toBe(true);
    phase = 'normal-resume';
    expect((await runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID })).stopReason).toBe('completed');
    expect(loadSession).toHaveBeenCalledWith(oldWorkerId, cwd, expect.anything());
    expect(spawnEnvs.at(-1)?.HOME === oldHome).toBe(true);
    expect(spawnEnvs.at(-1)?.ENSEMBLE_PI_RESUME_SESSION_ID === oldWorkerId).toBe(true);
    expect(spawnEnvs.at(-1)?.ENSEMBLE_PI_RESUME_CWD === cwd).toBe(true);
    loadSession.mockClear();
    if (!savedHome) {
      delete oldWorker.piWorkerHome;
      await saveSessionResumeStore(oldPath, oldStore);
    }
    await writeWorkspaceAnchor(cwd, 'test-workspace');
    await renameWorkspaceSlug({ repoRoot, cwd, fromSlug: 'test-workspace', toSlug: 'renamed' });
    if (finalSlug !== 'renamed') {
      await renameWorkspaceSlug({ repoRoot, cwd, fromSlug: 'renamed', toSlug: finalSlug });
    }
    const newPath = paths.workspaceSessionResumeStorePath(finalSlug, RESUME_AGENT_ID);
    const renamedWorker = (await loadSessionResumeStore(newPath))!.workers['ping-1']!;
    expect(renamedWorker).toMatchObject({
      acpSessionId: oldWorkerId, issueUrl: 'workspace://test-workspace', recreateRequired: true,
    });
    expect(renamedWorker.piWorkerHome).toBe(savedHome ? oldHome : undefined);
    config.conductor.pi = { agentDir: currentAgentDir };
    phase = 'rename-resume';
    expect((await runConductorSession({ ...common, issueUrl: `workspace://${finalSlug}`, resumeAgentId: RESUME_AGENT_ID })).stopReason).toBe('completed');
    expect(recreated).toBe(true);
    expect(loadSession).not.toHaveBeenCalled();
    expect(newSession).toHaveBeenCalledTimes(3);
    const freshEnv = spawnEnvs.at(-1)!;
    expect(freshEnv.HOME === newHome).toBe(true);
    expect(freshEnv.USERPROFILE === newHome).toBe(true);
    expect(freshEnv.PI_CODING_AGENT_SESSION_DIR === join(newHome, 'sessions')).toBe(true);
    expect(freshEnv.ENSEMBLE_PI_LEGACY_WORKER_HOME ===
      (savedHome ? undefined : paths.legacyPiWorkerDir('ping-1'))).toBe(true);
    expect(Object.hasOwn(freshEnv, 'ENSEMBLE_PI_LEGACY_WORKER_HOME')).toBe(!savedHome);
    expect(Object.hasOwn(freshEnv, 'ENSEMBLE_PI_RESUME_SESSION_ID')).toBe(false);
    expect(Object.hasOwn(freshEnv, 'ENSEMBLE_PI_RESUME_CWD')).toBe(false);
    expect(freshEnv.ISSUE_1353_UNRELATED_ENV === unrelatedEnv.ISSUE_1353_UNRELATED_ENV).toBe(true);
    expect(Object.hasOwn(config.acp.env!, 'ENSEMBLE_PI_LEGACY_WORKER_HOME')).toBe(true);
    expect(Object.hasOwn(config.acp.env!, 'ENSEMBLE_PI_RESUME_SESSION_ID')).toBe(true);
    expect(Object.hasOwn(config.acp.env!, 'ENSEMBLE_PI_RESUME_CWD')).toBe(true);
    const current = (await loadSessionResumeStore(newPath))!.workers['ping-1']!;
    const cleanConfig: EnsembleConfig = { ...config, acp: { ...config.acp, env: unrelatedEnv } };
    const expectedSpawn = configurePiWorkerRuntime(
      resolveWorkerAcpSpawn({ defaultOptions: { config: cleanConfig, env: {} } }),
      { repoRoot, workspaceSlugKey: finalSlug, workerName: 'ping-1', agentDir: currentAgentDir },
    );
    const expectedDigest = acpSpawnFingerprint(finalizeResolvedAcpSpawn(expectedSpawn)).envDigest;
    expect(current.acpSpawn?.envDigest === expectedDigest).toBe(true);
    expect(current).toMatchObject({ piWorkerHome: newHome, issueUrl: `workspace://${finalSlug}` });
    expect(current.acpSessionId).not.toBe(oldWorkerId);
    expect(current.generations?.at(-1)).toMatchObject({
      acpSessionId: oldWorkerId, piWorkerHome: oldHome,
      acpCwd: cwd, issueUrl: 'workspace://test-workspace', repoRoot,
      nextSessionId: current.acpSessionId,
    });
    phase = 'resume-again';
    expect((await runConductorSession({ ...common, issueUrl: `workspace://${finalSlug}`, resumeAgentId: RESUME_AGENT_ID })).stopReason).toBe('completed');
    expect(loadSession).toHaveBeenCalledWith(current.acpSessionId, cwd, expect.anything());
    expect(spawnEnvs.at(-1)?.ENSEMBLE_PI_RESUME_SESSION_ID === current.acpSessionId).toBe(true);
    expect(spawnEnvs.at(-1)?.ENSEMBLE_PI_RESUME_CWD === cwd).toBe(true);
  });

  it('rejects invalid saved builtin Pi identity and cwd after a workspace rename', async () => {
    const fixtureHome = join(repoRoot, 'fixture-home');
    await mkdir(fixtureHome);
    vi.stubEnv('HOME', fixtureHome);
    vi.stubEnv('USERPROFILE', fixtureHome);
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(repoRoot, 'user'));
    const agentDir = join(repoRoot, 'user', 'pi');
    vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
    const cwd = join(repoRoot, 'workspace');
    await mkdir(cwd);
    const config: EnsembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, pi: { agentDir } },
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'pi', pi: { runtime: 'builtin' } },
    };
    const paths = resolveEnsemblePaths({ repoRoot, piAgentDir: agentDir });
    const bridge = await createInProcessAcpBridge();
    const connectAcp = vi.fn(async () => bridge);
    const common = {
      issueUrl: 'workspace://test-workspace', repoRoot, conductorCwd: cwd,
      profile: PING_PROFILE_BASE, ensembleConfig: config,
      defaultAcp: { config, env: {} }, maxTurns: 3, connectAcp,
      ownsWorkerAcpConnections: false,
    };
    mockCreate.mockImplementation(async (options, resumeOptions) => {
      conductorTools = (resumeOptions ?? options).customTools ?? {};
      return {
        agentId: RESUME_AGENT_ID, send: mockSend, close: mockClose,
        closeForResume: mockClose, getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ok' });
    let operatorApi: OperatorInputBindingApi | undefined;
    const postLoop = vi.fn();
    const first = runConductorSession({
      ...common, briefText: 'Investigate', waitForOperatorExit: true,
      onPostLoopWait: postLoop, bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(postLoop).toHaveBeenCalledOnce());
    expect(operatorApi!.submit('/close')).toBe(false);
    await first;
    await writeWorkspaceAnchor(cwd, 'test-workspace');
    await renameWorkspaceSlug({ repoRoot, cwd, fromSlug: 'test-workspace', toSlug: 'renamed' });
    const path = paths.workspaceSessionResumeStorePath('renamed', RESUME_AGENT_ID);
    const original = (await loadSessionResumeStore(path))!;
    const cases = [
      { home: paths.piWorkspaceWorkerDir('ping-1', 'unrelated'), error: /home does not match worker identity/u },
      { home: paths.piWorkspaceWorkerDir('other-worker', 'test-workspace'), error: /home does not match worker identity/u },
      { missingCwd: true, error: /saved ACP cwd is missing/u },
      { issueUrl: 'workspace://invalid/path', error: /saved workspace identity is missing or invalid/u },
    ];
    for (const item of cases) {
      const damaged = structuredClone(original);
      const worker = damaged.workers['ping-1']!;
      if (item.home) worker.piWorkerHome = item.home;
      if (item.missingCwd) delete worker.acpCwd;
      if (item.issueUrl) worker.issueUrl = item.issueUrl;
      await saveSessionResumeStore(path, damaged);
      await expect(runConductorSession({ ...common, issueUrl: 'workspace://renamed', resumeAgentId: RESUME_AGENT_ID }))
        .rejects.toThrow(item.error);
      expect((await loadSessionResumeStore(path))!.workers['ping-1']?.acpSessionId)
        .toBe(original.workers['ping-1']!.acpSessionId);
      expect(connectAcp).toHaveBeenCalledTimes(1);
    }
  });

  it('renames and resumes a non-Pi workspace with its notes and a new worker generation', async () => {
    const cwd = join(repoRoot, 'workspace');
    await mkdir(cwd);
    const bridge = await createInProcessAcpBridge();
    const newSession = vi.spyOn(bridge, 'newSession');
    const loadSession = vi.spyOn(bridge, 'loadSession');
    const promptSession = vi.spyOn(bridge, 'promptSession');
    let noteId = '';
    let phase = 'initial';
    let recreated = false;
    mockCreate.mockImplementation(async (options, resumeOptions) => {
      if (phase === 'failure') throw new Error('backend unavailable');
      conductorTools = (resumeOptions ?? options).customTools ?? {};
      return {
        agentId: RESUME_AGENT_ID,
        send: mockSend,
        close: mockClose,
        closeForResume: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async () => {
      if (phase === 'initial' && !noteId) {
        const result = await conductorTools.create_note!.execute({ summary: 'test' });
        noteId = JSON.parse(result.content[0]!.text).noteId;
        await conductorTools.push_memo!.execute({ noteId, body: 'saved memo' });
      } else if (phase === 'resume') {
        const result = await conductorTools.read_note!.execute({ noteId });
        expect(JSON.parse(result.content[0]!.text).memos[0].body).toBe('saved memo');
        if (!recreated) {
          recreated = true;
          await conductorTools.recreate_worker!.execute({ worker: 'ping-1' });
          const handoff = await conductorTools.inspect_worker_handoff!.execute({ worker: 'ping-1' });
          const token = /Confirmation token: (.+)/u.exec(handoff.content[0]!.text)?.[1];
          expect(token).toBeTruthy();
          await conductorTools.confirm_worker_handoff!.execute({ worker: 'ping-1', token });
        }
      }
      return { runId: phase, status: 'finished', result: 'ok' };
    });
    let operatorApi: OperatorInputBindingApi | undefined;
    const postLoop = vi.fn();
    const common = {
      issueUrl: 'workspace://test-workspace',
      repoRoot,
      conductorCwd: cwd,
      profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      maxTurns: 3,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
    };
    const first = runConductorSession({
      ...common,
      briefText: 'Investigate',
      waitForOperatorExit: true,
      onPostLoopWait: postLoop,
      bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(postLoop).toHaveBeenCalledOnce());
    expect(operatorApi!.submit('/close')).toBe(false);
    expect((await first).stopReason).toBe('completed');
    expect(newSession).toHaveBeenCalledWith(cwd);
    expect(promptSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('test-workspace'),
      expect.anything(),
    );
    expect(noteId).toBeTruthy();
    const resumePath = resolveEnsemblePaths({ repoRoot })
      .workspaceSessionResumeStorePath('test-workspace', RESUME_AGENT_ID);
    const beforeFailure = await readFile(resumePath, 'utf8');
    expect((await findLatestSessionResumeStoreForWorkspace({ repoRoot, slugKey: 'test-workspace' }))?.conductorAgentId)
      .toBe(RESUME_AGENT_ID);
    expect(await listWorkspaceSlugEntries({ repoRoot })).toContainEqual(
      expect.objectContaining({ slugKey: 'test-workspace', latestConductorAgentId: RESUME_AGENT_ID }),
    );
    phase = 'failure';
    await expect(runConductorSession({ ...common, resumeAgentId: RESUME_AGENT_ID }))
      .rejects.toThrow('backend unavailable');
    expect(await readFile(resumePath, 'utf8')).toBe(beforeFailure);
    const oldStore = (await loadSessionResumeStore(resumePath))!;
    delete oldStore.workers['ping-1']!.workspacePromptVersion;
    await saveSessionResumeStore(resumePath, oldStore);
    await writeWorkspaceAnchor(cwd, 'test-workspace');
    await renameWorkspaceSlug({ repoRoot, cwd, fromSlug: 'test-workspace', toSlug: 'renamed' });
    phase = 'resume';
    expect((await runConductorSession({ ...common, issueUrl: 'workspace://renamed', resumeAgentId: RESUME_AGENT_ID })).stopReason).toBe('completed');
    expect(loadSession).not.toHaveBeenCalled();
    expect(recreated).toBe(true);
    const migrated = await loadSessionResumeStore(resolveEnsemblePaths({ repoRoot }).workspaceSessionResumeStorePath('renamed', RESUME_AGENT_ID));
    expect(migrated?.workers['ping-1']?.workspacePromptVersion).toBe(1);
    expect(migrated?.workers['ping-1']?.generations?.at(-1)).toMatchObject({
      acpSessionId: oldStore?.workers['ping-1']?.acpSessionId,
      issueUrl: 'workspace://test-workspace',
    });
  });

  it.skipIf(process.platform === 'win32')('restores an attached worker and workspace state after a process receives SIGINT', async () => {
    const userRoot = join(repoRoot, 'user');
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    const fixture = fileURLToPath(new URL('./helpers/workspace-sigint-child.mjs', import.meta.url));
    const childOptions = { env: { ...process.env, HOME: repoRoot, ENSEMBLE_USER_ROOT: userRoot }, silent: true };
    const first = fork(fixture, ['initial', repoRoot], childOptions);
    const children = [first];
    const stderr: string[] = [];
    const watchErrors = (child: typeof first) => {
      child.stderr!.on('data', (chunk) => stderr.push(String(chunk)));
    };
    watchErrors(first);
    type ChildMessage = {
      type: string;
      noteId: string;
      prompts: string[];
      stopReason: string;
      readMemo: string;
      loads: Array<{ sessionId: string; cwd: string }>;
    };
    const waitMessage = (child: typeof first, type: string): Promise<ChildMessage> => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.off('message', onMessage);
        child.off('exit', onExit);
        reject(new Error(`timed out waiting for ${type}\n${stderr.join('')}`));
      }, 20_000);
      const onMessage = (value: unknown) => {
        const message = value as ChildMessage;
        if (message.type !== type) return;
        clearTimeout(timeout);
        child.off('exit', onExit);
        child.off('message', onMessage);
        resolve(message);
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timeout);
        child.off('message', onMessage);
        reject(new Error(`child exited before ${type}: ${code}/${signal}\n${stderr.join('')}`));
      };
      child.on('message', onMessage);
      child.once('exit', onExit);
    });
    const waitExit = (child: typeof first) => new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })));
    try {
      const ready = await waitMessage(first, 'ready');
      expect(ready.noteId).toBeTruthy();
      expect(ready.prompts).toHaveLength(1);
      const firstResult = waitMessage(first, 'result');
      const firstExit = waitExit(first);
      expect(first.kill('SIGINT')).toBe(true);
      expect((await firstResult).stopReason).toBe('interrupted');
      expect(await firstExit).toEqual({ code: 0, signal: null });

      const path = resolveEnsemblePaths({ repoRoot })
        .workspaceSessionResumeStorePath('sigint-workspace', 'sigint-test-agent');
      const saved = await loadSessionResumeStore(path);
      expect(saved).toMatchObject({
        conductorAgentId: 'sigint-test-agent',
        issueUrl: 'workspace://sigint-workspace',
        lifecycle: 'interrupted',
        harnessPhase: 'abort',
        workers: { 'ping-1': { acpSessionId: ready.prompts[0], acpCwd: repoRoot } },
      });
      expect(saved!.harnessSocketPath).toBeUndefined();
      const resumed = fork(fixture, ['resume', repoRoot, ready.noteId, ready.prompts[0]], childOptions);
      children.push(resumed);
      watchErrors(resumed);
      const resumedResult = waitMessage(resumed, 'result');
      const resumedExit = waitExit(resumed);
      const result = await resumedResult;
      expect(await resumedExit).toEqual({ code: 0, signal: null });
      expect(result.stopReason).toBe('completed');
      expect(result.readMemo).toBe('before SIGINT');
      expect(result.loads).toContainEqual(expect.objectContaining({ sessionId: ready.prompts[0], cwd: repoRoot }));
      const note = await readWorkspaceNote({
        repoRoot, slugKey: 'sigint-workspace', noteId: ready.noteId, includeHistory: true,
      });
      expect(note.memos.map((memo) => memo.body)).toEqual(['before SIGINT', 'after resume']);
      const after = await loadSessionResumeStore(path);
      expect(after!.workers['ping-1']!.acpSessionId).toBe(ready.prompts[0]);
    } finally {
      await Promise.all(children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
        child.kill('SIGKILL');
        await closed;
      }));
    }
  });

  it('uses the current profile while restoring open questions and worker session/load', async () => {
    const bridge = await createInProcessAcpBridge();
    const loadSessionSpy = vi.spyOn(bridge, 'loadSession');
    const promptSessionSpy = vi.spyOn(bridge, 'promptSession');

    const worktree = {
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    };
    const sessionState = {
      workers: [{ name: 'ping-1', kind: 'ping' }],
      kinds: ['ping'],
    };
    const attachOptions = {
      issueUrl: TEST_ISSUE.url,
      name: 'ping-1',
      kind: 'ping',
      prompt: { instructions: [PING_SYSTEM_PROMPT] },
      sessionState,
      worktree,
    };
    const attached = await attachWorker({
      ...attachOptions,
      connectAcp: async () => bridge,
      ownsBridge: false,
    });
    const prompt = buildWorkerAttachPrompt(attachOptions, attached.session);
    const firstDispatch = await runAttachedWorkerPrompt(attached, prompt);
    await closeWorkerAcpSession(attached.session);
    loadSessionSpy.mockClear();
    promptSessionSpy.mockClear();

    const savedProfile: Profile = {
      ...PING_PROFILE_BASE,
      workers: [
        { name: 'ping-1', kind: 'ping' },
        { name: 'custom', kind: 'ping', workspace: 'other' },
        { name: 'resolved-only', kind: 'ping', resolvedWorkspacePath: join(repoRoot, 'other') },
      ],
      agents: {
        ping: {
          prompt: { instructions: ['stale saved worker instructions'] },
        },
      },
    };

    await saveSessionResumeStore(
      resumeStorePathForIssue(repoRoot),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: RESUME_AGENT_ID,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        cursorBootstrapComplete: true,
        profile: savedProfile,
        resumeNotices: [{ source: 'harness', observedAt: 42, message: 'previous observed difference' }],
        openQuestions: [
          {
            id: 'inq-resume-1',
            status: 'open',
            question: 'Continue after restart?',
            responseType: 'text',
            source: 'conductor',
            askedAt: Date.now(),
          },
        ],
        sequence: 1,
        workers: {
          'ping-1': {
            acpSessionId: firstDispatch.acpSessionId,
            acpCwd: worktree.path,
            originAcpCwd: join(repoRoot, 'historical-cwd'),
          },
          custom: { acpSessionId: 'custom-id', acpCwd: join(repoRoot, 'other') },
          'resolved-only': { acpSessionId: 'resolved-id', acpCwd: join(repoRoot, 'other') },
          missing: { acpSessionId: 'missing-id', acpCwd: join(repoRoot, 'unknown') },
        },
        updatedAt: Date.now(),
      },
    );

    let sendCount = 0;
    mockSend.mockImplementation(async () => {
      sendCount += 1;
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: sendCount >= 2 ? 'conductor-ok' : 'ack',
      };
    });

    const operator = createTestOperatorInputBinding((context) => {
      const question = context.openQuestions.find(
        (entry) => entry.id === 'inq-resume-1',
      );
      return question ? 'yes, continue' : undefined;
    });
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const sessionEvents: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => sessionEvents.push(event));
    let openQuestionsAtBinding: unknown;
    const bindOperatorInput: OperatorInputBinding = (api) => {
      openQuestionsAtBinding = yaml.load(
        readFileSync(
          openQuestionsStorePath({
            repoRoot,
            conductorAgentId: RESUME_AGENT_ID,
            issueUrl: TEST_ISSUE.url,
            location: 'canonical-slug',
          }),
          'utf8',
        ),
      );
      return operator.bindOperatorInput(api);
    };

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      bindOperatorInput,
      onOpenQuestionEnqueued: operator.onOpenQuestionEnqueued,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
    });

    expect(mockCreate).toHaveBeenCalledOnce();
    expect(worktreeModule.resolveWorkerWorkspace).toHaveBeenCalledWith(
      repoRoot, TEST_ISSUE, 'isolated', expect.objectContaining({
        resume: true, savedWorkerCwds: [worktree.path],
      }),
    );
    expect(loadSessionSpy).toHaveBeenCalledWith(
      firstDispatch.acpSessionId,
      expect.any(String),
      expect.any(Function),
    );
    expect(promptSessionSpy).toHaveBeenCalledWith(
      firstDispatch.acpSessionId,
      expect.stringContaining('前回の続き'),
      expect.objectContaining({ permissionHandler: expect.any(Function) }),
    );

    const messages = mockSend.mock.calls.map((call) => String(call[0]));
    // Resume starts restored workers before the driver, so their completed
    // outcome is queued and delivered after the operator answer.
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('yes, continue');
    expect(messages[0]).toContain('previous observed difference');
    expect(messages[0]).toContain('保存時の team profile');
    expect(isWorkerCompletedConductorMessage(messages[1]!)).toBe(true);
    const afterResume = await loadSessionResumeStore(resumeStorePathForIssue(repoRoot));
    expect(afterResume?.profile).toEqual(PING_PROFILE_BASE);
    expect(afterResume?.resumeNotices).toEqual(expect.arrayContaining([
      { source: 'harness', observedAt: 42, message: 'previous observed difference' },
      expect.objectContaining({ source: 'harness', message: expect.stringContaining('保存時の team profile') }),
    ]));
    expect(messages.some((message) => message.includes('Issue #1'))).toBe(false);
    expect(openQuestionsAtBinding).toMatchObject({
      version: 1,
      sequence: 1,
      openQuestions: [
        {
          id: 'inq-resume-1',
          status: 'open',
          question: 'Continue after restart?',
        },
      ],
    });

    expect(
      result.openQuestions.find((question) => question.id === 'inq-resume-1')
        ?.status,
    ).toBe('answered');
    expect(result.workerDispatches).toHaveLength(1);
    expect(result.workerDispatches[0]?.name).toBe('ping-1');
    expect(result.workerDispatches[0]?.acpSessionId).toBe(
      firstDispatch.acpSessionId,
    );
    expect(sessionEvents).toContainEqual(
      expect.objectContaining({
        type: 'harness.warning',
        message: expect.stringContaining(
          '保存時の team profile と現在の clone で解決した profile が異なります。以降は現在の profile を使います。',
        ),
      }),
    );
    expect(
      await loadOpenQuestionsStore(
        openQuestionsStorePath({
          repoRoot,
          conductorAgentId: RESUME_AGENT_ID,
          issueUrl: TEST_ISSUE.url,
          location: 'canonical-slug',
        }),
      ),
    ).toEqual({
      sequence: 1,
      openQuestions: result.openQuestions,
    });
  });

  it('prefers open questions YAML over the SessionResumeStore snapshot when resuming', async () => {
    await saveSessionResumeStore(
      resumeStorePathForIssue(repoRoot),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: RESUME_AGENT_ID,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        cursorBootstrapComplete: true,
        profile: { conductor: { backend: 'cursor' }, workers: [] },
        openQuestions: [
          {
            id: 'inq-json-1',
            status: 'open',
            question: 'This stale JSON question must not be restored.',
            responseType: 'text',
            source: 'conductor',
            askedAt: 1,
          },
        ],
        sequence: 1,
        workers: {},
        updatedAt: Date.now(),
      },
    );
    const canonicalOpenQuestionsPath = openQuestionsStorePath({
      repoRoot,
      conductorAgentId: RESUME_AGENT_ID,
      issueUrl: TEST_ISSUE.url,
      location: 'canonical-slug',
    });
    await saveOpenQuestionsStore(canonicalOpenQuestionsPath, {
      sequence: 8,
      openQuestions: [
        {
          id: 'inq-yaml-8',
          status: 'open',
          question: 'This question came from YAML.',
          responseType: 'text',
          source: 'conductor',
          askedAt: 2,
        },
      ],
    });

    mockSend.mockResolvedValue({
      runId: 'run-yaml-resume',
      status: 'finished',
      result: 'recorded answer',
    });
    const operator = createTestOperatorInputBinding((context) =>
      context.openQuestions.some((question) => question.id === 'inq-yaml-8')
        ? 'answer from YAML'
        : undefined,
    );

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: operator.bindOperatorInput,
      onOpenQuestionEnqueued: operator.onOpenQuestionEnqueued,
    });

    expect(mockSend).toHaveBeenCalledOnce();
    expect(String(mockSend.mock.calls[0]?.[0])).toContain('answer from YAML');
    expect(result.openQuestions).toEqual([
      expect.objectContaining({
        id: 'inq-yaml-8',
        question: 'This question came from YAML.',
        status: 'answered',
        answer: 'answer from YAML',
      }),
    ]);
    expect(result.openQuestions).not.toContainEqual(
      expect.objectContaining({ id: 'inq-json-1' }),
    );
    expect(
      await loadOpenQuestionsStore(
        openQuestionsStorePath({
          repoRoot,
          conductorAgentId: RESUME_AGENT_ID,
          issueUrl: TEST_ISSUE.url,
          location: 'canonical-slug',
        }),
      ),
    ).toEqual({
      sequence: 8,
      openQuestions: result.openQuestions,
    });
  });

  it('continues resuming when the optional tool-call history is corrupt', async () => {
    const historyPath = toolCallSnapshotHistoryPath({
      repoRoot,
      conductorAgentId: RESUME_AGENT_ID,
      issueUrl: TEST_ISSUE.url,
    });
    const corruptHistory = '{invalid json';
    await saveSessionResumeStore(
      resumeStorePathForIssue(repoRoot),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: RESUME_AGENT_ID,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        cursorBootstrapComplete: true,
        profile: { conductor: { backend: 'cursor' }, workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        updatedAt: Date.now(),
      },
    );
    await writeFile(historyPath, corruptHistory, 'utf8');
    mockSend.mockResolvedValue({
      runId: 'resume-corrupt-history',
      status: 'finished',
      result: 'resumed',
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      resumeAgentId: RESUME_AGENT_ID,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      sessionLogger,
    });

    expect(result.stopReason).toBe('completed');
    expect(emitted).toContainEqual(
      expect.objectContaining({
        type: 'harness.warning',
        message: expect.stringContaining('history is invalid and was discarded'),
      }),
    );
    await expect(readFile(historyPath, 'utf8')).resolves.toBe(corruptHistory);
  });

  it('dispatches permission.pending from a resumed worker without an initial send', async () => {
    const bridge = await createInProcessAcpBridge(undefined, {
      requestPermissionOnPrompt: true,
      permissionParams: STANDARD_PERMISSION_PARAMS,
    });
    const worktree = {
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    };
    const sessionState = {
      workers: [{ name: 'ping-1', kind: 'ping' }],
      kinds: ['ping'],
    };
    const attachOptions = {
      issueUrl: TEST_ISSUE.url,
      name: 'ping-1',
      kind: 'ping',
      prompt: { instructions: [PING_SYSTEM_PROMPT] },
      sessionState,
      worktree,
    };
    const attached = await attachWorker({
      ...attachOptions,
      connectAcp: async () => bridge,
      ownsBridge: false,
    });
    const firstDispatch = await runAttachedWorkerPrompt(
      attached,
      buildWorkerAttachPrompt(attachOptions, attached.session),
    );
    await closeWorkerAcpSession(attached.session);

    await saveSessionResumeStore(
      resumeStorePathForIssue(repoRoot),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: RESUME_AGENT_ID,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        cursorBootstrapComplete: true,
        profile: PING_PROFILE_BASE,
        openQuestions: [],
        sequence: 0,
        workers: {
          'ping-1': { acpSessionId: firstDispatch.acpSessionId },
        },
        updatedAt: Date.now(),
      },
    );

    const loadSessionSpy = vi.spyOn(bridge, 'loadSession');

    const permissionPipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });
    let sendCount = 0;
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (message.includes('permission 判断待ち')) {
        const requestId = extractYamlScalar(message, 'id');
        expect(requestId).toBeTruthy();
        await conductorTools.resolve_permission!.execute({
          requestId: requestId!,
          decision: 'allow',
        });
        return {
          runId: `run-${sendCount}`,
          status: 'finished',
          result: 'permission resolved',
        };
      }
      if (isWorkerCompletedConductorMessage(message)) {
        return {
          runId: `run-${sendCount}`,
          status: 'finished',
          result: 'conductor-ok',
        };
      }
      throw new Error(`Unexpected resume conductor message: ${message}`);
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => {
      emitted.push(event);
    });
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 5,
      permissionPipeline,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      sessionLogger,
    });

    expect(loadSessionSpy).toHaveBeenCalledWith(
      firstDispatch.acpSessionId,
      expect.any(String),
      expect.any(Function),
    );
    expect(emitted).toContainEqual(expect.objectContaining({
      type: 'permission.pending',
      permission: expect.objectContaining({
        request: expect.objectContaining({
          sessionId: firstDispatch.acpSessionId,
        }),
      }),
    }));
    const messages = mockSend.mock.calls.map((call) => String(call[0]));
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(messages[0]).toContain('permission 判断待ち');
    expect(messages[1]).toContain('worker.completed');
    expect(
      emitted
        .filter((event) => event.type === 'conductor.send.started')
        .some((event) => event.dispatchSource === 'initial'),
    ).toBe(false);
    expect(permissionPipeline.pending.size).toBe(0);
    expect(result.stopReason).toBe('completed');
    expect(result.workerDispatches).toHaveLength(1);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.teardown.phase' && event.phase === 'workers',
      ),
    ).toBe(true);
  });

  it('restores tool-call history for permission briefs and lookup after /close and resume', async () => {
    const toolCallUpdates: Array<Record<string, unknown>> =
      permissionRequestFixtures.editPriorToolCallUpdates.map((update) => ({
        ...update,
      }));
    const bridge = await createInProcessAcpBridge(undefined, {
      requestPermissionOnPrompt: true,
      permissionParams: permissionRequestFixtures.editPermissionIdOnly,
      toolCallUpdatesBeforePermission: toolCallUpdates,
    });
    const loadSessionSpy = vi.spyOn(bridge, 'loadSession');
    const worktree = {
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    };
    let phase: 'initial' | 'resume' = 'initial';
    let initialWorkerId: string | undefined;
    const closeForResume = vi.fn().mockResolvedValue(undefined);
    mockCreate.mockImplementation(async (options, resumeOptions) => {
      conductorTools = (resumeOptions ?? options).customTools ?? {};
      return {
        agentId: RESUME_AGENT_ID,
        send: mockSend,
        close: mockClose,
        closeForResume,
        getUsage: createMockConductorGetUsage(),
      };
    });

    mockSend.mockImplementation(async (message: string) => {
      if (message.includes('# permission.pending')) {
        const yamlStart = message.indexOf('```yaml\n');
        const yamlEnd = message.indexOf('\n```', yamlStart);
        const pending = yaml.load(
          message.slice(yamlStart + '```yaml\n'.length, yamlEnd),
        ) as {
          id: string;
          workerId: string;
          request: { raw: Record<string, unknown> };
          brief: {
            toolCallId: string;
            operation: { kind: string; path?: string; line?: number };
            missing: string[];
          };
        };

        if (phase === 'initial') {
          initialWorkerId = pending.workerId;
          expect(pending.brief).toMatchObject({
            toolCallId: 'call-edit-from-update',
            operation: {
              kind: 'edit',
              path: '/workspace/agents-ensemble/packages/core/src/example.ts',
              line: 27,
            },
            missing: [],
          });
          const snapshot = await conductorTools.get_tool_call!.execute({
            toolCallId: pending.brief.toolCallId,
          });
          expect(snapshot.structuredContent).toMatchObject({
            workerId: pending.workerId,
            sessionId: 'fake-session-1',
            toolCall: {
              toolCallId: 'call-edit-from-update',
              status: 'in_progress',
              locations: [
                {
                  path: '/workspace/agents-ensemble/packages/core/src/example.ts',
                  line: 27,
                },
              ],
            },
          });
        } else {
          expect(pending.workerId).not.toBe(initialWorkerId);
          expect(pending.request.raw.sessionId).toBe('fake-session-1');
          expect(pending.brief).toMatchObject({
            toolCallId: 'call-edit-from-update',
            operation: {
              kind: 'edit',
              path: '/workspace/agents-ensemble/packages/core/src/example.ts',
              line: 27,
            },
            missing: [],
          });
          const snapshot = await conductorTools.get_tool_call!.execute({
            toolCallId: pending.brief.toolCallId,
          });
          expect(snapshot.structuredContent).toMatchObject({
            workerId: pending.workerId,
            sessionId: 'fake-session-1',
            toolCall: {
              toolCallId: 'call-edit-from-update',
              status: 'in_progress',
              locations: [
                {
                  path: '/workspace/agents-ensemble/packages/core/src/example.ts',
                  line: 27,
                },
              ],
            },
          });
          const futureSnapshot = await conductorTools.get_tool_call!.execute({
            toolCallId: 'call-future-updated-at',
          });
          expect(futureSnapshot.structuredContent).toMatchObject({
            found: false,
            toolCallId: 'call-future-updated-at',
            reason: 'no_matching_snapshot',
            suggestedReads: [
              'permission.pending.request.raw',
              'permission.pending.brief.missing',
            ],
          });
        }

        await conductorTools.resolve_permission!.execute({
          requestId: pending.id,
          decision: 'allow',
        });
      }
      return {
        runId: `${phase}-run`,
        status: 'finished',
        result: 'ok',
      };
    });

    let firstOperatorApi: OperatorInputBindingApi | undefined;
    const firstPostLoopWait = vi.fn();
    const firstSessionEvents: SessionLogEvent[] = [];
    const firstSessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    firstSessionLogger.subscribe((event) => firstSessionEvents.push(event));
    const firstSessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      maxTurns: 10,
      permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
      workerWorktree: worktree,
      waitForOperatorExit: true,
      onPostLoopWait: firstPostLoopWait,
      sessionLogger: firstSessionLogger,
      bindOperatorInput: (api) => {
        firstOperatorApi = api;
      },
    });
    await vi.waitFor(() => expect(firstPostLoopWait).toHaveBeenCalledOnce());
    expect(firstOperatorApi!.submit('/close')).toBe(false);
    const firstResult = await firstSessionPromise;

    expect(firstResult.stopReason).toBe('completed');
    expect(closeForResume).toHaveBeenCalledOnce();
    expect(firstSessionEvents).toContainEqual({ type: 'session.operator_close' });
    expect(initialWorkerId).toBeTruthy();
    const initialPrompt = String(mockSend.mock.calls[0]?.[0] ?? '');
    expect(initialPrompt).toContain('permission 判断待ち');
    expect(initialPrompt).not.toContain('# permission.pending');

    const historyPath = toolCallSnapshotHistoryPath({
      repoRoot,
      conductorAgentId: RESUME_AGENT_ID,
      issueUrl: TEST_ISSUE.url,
    });
    const savedHistory = JSON.parse(await readFile(historyPath, 'utf8')) as {
      snapshots: Array<{
        workerId: string;
        workerName: string;
        sessionId: string;
      }>;
    };
    expect(savedHistory.snapshots).toContainEqual(
      expect.objectContaining({
        workerId: initialWorkerId,
        workerName: 'ping-1',
        sessionId: 'fake-session-1',
      }),
    );
    const futureEntry = {
      ...savedHistory.snapshots[0]!,
      updatedAt: Date.now() + 2 * TOOL_CALL_SNAPSHOT_HISTORY_TTL_MS,
      snapshot: {
        toolCallId: 'call-future-updated-at',
        kind: 'shell',
        rawInput: { command: 'private future command' },
        locations: [{ path: '/private/future/path' }],
      },
    };
    await writeFile(
      historyPath,
      JSON.stringify({
        ...savedHistory,
        snapshots: [...savedHistory.snapshots, futureEntry],
      }),
      'utf8',
    );

    toolCallUpdates.length = 0;
    phase = 'resume';
    const resumedResult = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: PING_PROFILE_BASE,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 10,
      permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
      workerWorktree: worktree,
    });

    expect(resumedResult.stopReason).toBe('completed');
    expect(loadSessionSpy).toHaveBeenCalledWith(
      'fake-session-1',
      expect.any(String),
      expect.any(Function),
    );
    const rewrittenHistory = JSON.parse(await readFile(historyPath, 'utf8')) as {
      snapshots: Array<{
        snapshot: { toolCallId: string };
      }>;
    };
    expect(rewrittenHistory.snapshots).toContainEqual(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          toolCallId: 'call-edit-from-update',
        }),
      }),
    );
    expect(rewrittenHistory.snapshots).not.toContainEqual(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          toolCallId: 'call-future-updated-at',
        }),
      }),
    );
    expect(JSON.stringify(rewrittenHistory)).not.toContain('private future command');
    expect(JSON.stringify(rewrittenHistory)).not.toContain('/private/future/path');
  });

  it('restores worker session/load with custom workspace acpCwd on resume', async () => {
    const docsDir = join(repoRoot, 'docs-repo');
    await mkdir(docsDir, { recursive: true });
    const bridge = await createInProcessAcpBridge();
    const loadSessionSpy = vi.spyOn(bridge, 'loadSession');

    const worktree = {
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    };
    const workspaceProfile: Profile = {
      conductor: { backend: 'cursor' },
      agents: { ping: { prompt: { instructions: [PING_SYSTEM_PROMPT] } } },
      workers: [
        {
          name: 'librarian',
          kind: 'ping',
          workspace: 'docs-repo',
          resolvedWorkspacePath: docsDir,
        },
      ],
    };
    const sessionState = {
      workers: [{ name: 'librarian', kind: 'ping' }],
      kinds: ['ping'],
    };
    const attachOptions = {
      issueUrl: TEST_ISSUE.url,
      name: 'librarian',
      kind: 'ping',
      prompt: { instructions: [PING_SYSTEM_PROMPT] },
      sessionState,
      worktree,
      resolvedWorkspacePath: docsDir,
    };
    const attached = await attachWorker({
      ...attachOptions,
      connectAcp: async () => bridge,
      ownsBridge: false,
    });
    const prompt = buildWorkerAttachPrompt(attachOptions, attached.session);
    const firstDispatch = await runAttachedWorkerPrompt(attached, prompt);
    await closeWorkerAcpSession(attached.session);
    loadSessionSpy.mockClear();

    await saveSessionResumeStore(
      resumeStorePathForIssue(repoRoot),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: RESUME_AGENT_ID,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        cursorBootstrapComplete: true,
        profile: workspaceProfile,
        openQuestions: [],
        sequence: 0,
        workers: {
          librarian: {
            acpSessionId: firstDispatch.acpSessionId,
            acpCwd: docsDir,
          },
        },
        updatedAt: Date.now(),
      },
    );

    mockSend.mockImplementation(async (message: string) => {
      if (isWorkerCompletedConductorMessage(message)) {
        return {
          runId: 'run-workspace-resume',
          status: 'finished',
          result: 'conductor-ok',
        };
      }
      return {
        runId: 'run-workspace-resume-progress',
        status: 'finished',
        result: 'ack',
      };
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: workspaceProfile,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
    });

    expect(loadSessionSpy).toHaveBeenCalledWith(
      firstDispatch.acpSessionId,
      docsDir,
      expect.any(Function),
    );
  });

  it('uses the current workspace and reports a saved resume store acpCwd mismatch', async () => {
    const docsDir = join(repoRoot, 'docs-repo');
    await mkdir(docsDir, { recursive: true });
    const bridge = await createInProcessAcpBridge();
    const loadSessionSpy = vi.spyOn(bridge, 'loadSession');

    const worktree = {
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    };
    const workspaceProfile: Profile = {
      conductor: { backend: 'cursor' },
      agents: { ping: { prompt: { instructions: [PING_SYSTEM_PROMPT] } } },
      workers: [
        {
          name: 'librarian',
          kind: 'ping',
          workspace: 'docs-repo',
          resolvedWorkspacePath: docsDir,
        },
      ],
    };
    const sessionState = {
      workers: [{ name: 'librarian', kind: 'ping' }],
      kinds: ['ping'],
    };
    const attachOptions = {
      issueUrl: TEST_ISSUE.url,
      name: 'librarian',
      kind: 'ping',
      prompt: { instructions: [PING_SYSTEM_PROMPT] },
      sessionState,
      worktree,
      resolvedWorkspacePath: docsDir,
    };
    const attached = await attachWorker({
      ...attachOptions,
      connectAcp: async () => bridge,
      ownsBridge: false,
    });
    const prompt = buildWorkerAttachPrompt(attachOptions, attached.session);
    const firstDispatch = await runAttachedWorkerPrompt(attached, prompt);
    await closeWorkerAcpSession(attached.session);

    await saveSessionResumeStore(
      resumeStorePathForIssue(repoRoot),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: RESUME_AGENT_ID,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        cursorBootstrapComplete: true,
        profile: workspaceProfile,
        openQuestions: [],
        sequence: 0,
        workers: {
          librarian: {
            acpSessionId: firstDispatch.acpSessionId,
            acpCwd: join(repoRoot, 'stale-workspace'),
          },
        },
        updatedAt: Date.now(),
      },
    );

    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const sessionEvents: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => sessionEvents.push(event));

    mockSend.mockImplementation(async (message: string) => {
      if (message.includes('## worker 失敗')) {
        return {
          runId: 'run-workspace-mismatch',
          status: 'finished',
          result: 'conductor-ok',
        };
      }
      return {
        runId: 'run-workspace-mismatch-progress',
        status: 'finished',
        result: 'ack',
      };
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: workspaceProfile,
      defaultAcp: IN_PROCESS_DEFAULT_ACP,
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      connectAcp: async () => bridge,
      ownsWorkerAcpConnections: false,
    });

    expect(result.workerFailures).toHaveLength(0);
    expect(loadSessionSpy).toHaveBeenCalledWith(
      firstDispatch.acpSessionId,
      docsDir,
      expect.any(Function),
    );
    const warningMessages = sessionEvents
      .filter((event) => event.type === 'harness.warning')
      .map((event) => event.message)
      .join('\n');
    expect(warningMessages).toContain(
      `worker「librarian」の保存時 ACP cwd ${join(repoRoot, 'stale-workspace')} と現在の workspace ${docsDir} が異なります。現在の workspace で ACP session/load を試みます。`,
    );
    expect(warningMessages).toContain(
      `worker「librarian」の保存時 ACP cwd ${join(repoRoot, 'stale-workspace')} は見つかりません。そこにだけあった未コミット変更は復元できず、保存 Store に commit SHA がないため欠落 commit の有無も照合できません。`,
    );
  });

  it('keeps the saved builtin Pi session id when resume load fails', async () => {
    const worktree = {
      ...TEST_WORKTREE,
      path: join(repoRoot, 'worktree'),
    };
    const piProfile: Profile = {
      conductor: { backend: 'cursor' },
      agents: { ping: { prompt: { instructions: [PING_SYSTEM_PROMPT] } } },
      workers: [{ name: 'pi-worker', kind: 'ping' }],
    };
    const loadSession = vi
      .fn()
      .mockRejectedValue(new Error('Unknown sessionId: saved-pi-session'));
    const newSession = vi.fn().mockResolvedValue('fresh-pi-session');
    const promptSession = vi.fn();
    const bridge = {
      loadSession,
      newSession,
      promptSession,
      close: vi.fn(),
    };
    const resumePath = resumeStorePathForIssue(repoRoot);

    await saveSessionResumeStore(resumePath, {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: RESUME_AGENT_ID,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: piProfile as never,
      cursorBootstrapComplete: true,
      openQuestions: [],
      sequence: 0,
      workers: {
        'pi-worker': {
          acpSessionId: 'saved-pi-session',
          acpCwd: worktree.path,
          acpSpawn: {
            preset: 'pi',
            command: 'node',
            args: [],
            piRuntime: 'builtin',
          },
        },
      },
      updatedAt: Date.now(),
    });

    let sendCount = 0;
    mockSend.mockImplementation(async () => ({
      runId: `run-pi-resume-failure-${sendCount++}`,
      status: 'finished',
      result: 'conductor-ok',
    }));

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: piProfile,
      defaultAcp: {
        defaultAcpCli: 'pi',
        config: {
          acp: {
            defaultPreset: 'pi',
            pi: { runtime: 'builtin' },
          },
        } as EnsembleConfig,
      },
      resumeAgentId: RESUME_AGENT_ID,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      connectAcp: async () => bridge as never,
      ownsWorkerAcpConnections: false,
      workerWorktree: worktree,
    });

    expect(result.workerFailures).toHaveLength(1);
    expect(result.workerFailures[0]?.name).toBe('pi-worker');
    expect(result.workerFailures[0]?.error).toMatch(
      /could not resume builtin Pi ACP session "saved-pi-session".*Refusing to start a new session without the saved context.*Unknown sessionId/u,
    );
    expect(loadSession).toHaveBeenCalledWith(
      'saved-pi-session',
      worktree.path,
      expect.any(Function),
    );
    expect(newSession).not.toHaveBeenCalled();
    expect(promptSession).not.toHaveBeenCalled();

    const savedAfterResume = await loadSessionResumeStore(resumePath);
    expect(savedAfterResume?.workers['pi-worker']?.acpSessionId).toBe(
      'saved-pi-session',
    );
  });
});

function resumeStorePathForIssue(
  repoRoot: string,
  conductorAgentId = RESUME_AGENT_ID,
): string {
  return resolveEnsemblePaths({ repoRoot }).canonicalSessionResumeStorePath(
    TEST_ISSUE.url,
    conductorAgentId,
  );
}
