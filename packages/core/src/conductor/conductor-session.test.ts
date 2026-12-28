import { acquireSessionOwnerLock } from '../session/session-owner-lock.js';
import { conductorFailureLogPath } from '../session/conductor-failure-log.js';
import { loadSessionUsageHistory, sessionUsageHistoryPath } from '../session/session-usage-history.js';
import * as usageHistoryModule from '../session/session-usage-history.js';
import { exportSessionBundle } from '../session/export-session-bundle.js';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceNote, readWorkspaceNote } from '../notes/workspace-notes-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENSEMBLE_CONFIG } from '../config/defaults.js';
import { DefaultResourceLoader, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent';
import {
  computeAcpModelConfigDigest,
  computeEnsembleConfigDigest,
  computeResumeFeasibilityConfigDigest,
} from '../config/ensemble-config-digest.js';
import { loadEnsembleConfig } from '../config/load-ensemble-config.js';
import { setProjectTrust } from '../project-trust.js';
import {
  acpSpawnFingerprint,
  computeAcpSpawnEnvDigest,
  resolveWorkerAcpSpawn,
} from '../acp/resolve-acp-spawn.js';
import {
  resolveBuiltinPiCliEnvWrapperPath,
  resolveBundledPiCliPath,
} from '../acp/pi-runtime.js';
import * as acpBinModule from '../acp/resolve-bundled-acp-bin.js';
import { resolveEnsemblePaths } from '../ensemble-paths.js';
import type { AcpBridge } from '../acp/acp-bridge.js';
import { AcpSessionConfigOptionError } from '../acp/acp-client.js';
import type { PermissionDecision, PermissionHandler } from '../acp/types.js';
import * as issueContextModule from '../github/issue-context.js';
import * as resolveGitHubAuthTokenModule from '../github/resolve-github-auth-token.js';
import { GitHubMonitorError } from '../github/github-monitor-error.js';
import type {
  GitHubMonitor,
  GitHubMonitorOptions,
} from '../github/github-monitor.js';
import type {
  GitHubClient,
  GitHubPullRequestRef,
} from '../github/github-client.js';
import type { GitHubMonitorCursor } from '../github/github-monitor-cursor.js';
import { PermissionPipeline } from '../permission/permission-pipeline.js';
import { encode, gateDisplay, gateFrameBody, gateInput, selectOptions, gateMetadataBody, metadataNamespace } from '../../test/fixtures/permission-title-frame.js';
import {
  createPiConductorAuthContext,
  resolvePiConductorApiKey,
} from './conductor-pi-auth.js';
import { loadPiResources, resolvePiResourceRoots } from './pi-resource-loader.js';
import { computeMcpConfigDigest } from '../mcp/load-mcp-config.js';
import {
  loadSessionResumeStore,
  saveSessionResumeStore as saveResumeStoreWithLease,
  SessionResumeStoreNotFoundError,
  SESSION_RESUME_STORE_VERSION,
  type SessionResumeStore,
} from '../session/session-resume-store.js';
import {
  isOneTimeSecretPlatformSupported,
  ONE_TIME_SECRET_ENV,
} from '../session/one-time-secret-control.js';
import { WorkerSession } from '../runtime/worker-session.js';
import { WorkerRuntime } from '../runtime/worker-runtime.js';
import { ConductorInbox } from '../runtime/conductor-inbox.js';
import * as sessionResumeStoreModule from '../session/session-resume-store.js';
import { loadSessionStateStore } from '../session/session-state-store.js';
import {
  loadOpenQuestionsStore,
  openQuestionsStorePath as resolveOpenQuestionsStorePath,
} from '../session/open-questions-store.js';
import * as openQuestionsStoreModule from '../session/open-questions-store.js';
import {
  OPEN_QUESTION_CONTROL_METHODS,
  OpenQuestionControlRemoteError,
  sendOpenQuestionControlRequest,
} from '../session/open-question-control.js';
import * as openQuestionControlModule from '../session/open-question-control.js';
import { SessionLogger, type SessionLogEvent } from './session/session-logger.js';
import { formatSessionEventForConductor } from './session/format-session-event.js';
import { executeRecoveryInboxCommand } from './recovery-inbox-command.js';
import { ConductorRecoveryInbox } from './conductor-recovery-inbox.js';
import { ConductorDispatchLifecycle } from './conductor-dispatch-lifecycle.js';
import { SessionEventQueue } from './session/session-event-queue.js';
import { getUnsentAttentionReferences, listUnsentAttention } from './unsent-attention.js';
import { runConductorSession as runConductorSessionImpl } from './conductor-session.js';
import type { OperatorInputBindingApi } from './operator-input-binding.js';
import { createTestOperatorInputBinding } from './testing/test-operator-input-binding.js';
import * as worktreeModule from '../worktree/worktree.js';
import type {
  GitHubUpdateKind,
  GitHubUpdatePayload,
} from '../github/github-update-types.js';
import { createMockConductorGetUsage } from '../testing/mock-conductor-get-usage.js';
import type { ConductorToolResult } from './conductor-tool.js';
import type { ConductorAgentCreateOptions } from './conductor-agent.js';
import { piConductorSessionDir } from './pi-conductor-session-dir.js';
import { toPiCodingAgentTools } from './conductor-tool-pi-adapter.js';
import { SessionOwnership } from '../session/session-ownership.js';

const TEST_ISSUE = {
  owner: 'org',
  repo: 'repo',
  number: 1,
  url: 'https://github.com/org/repo/issues/1',
};

// Most assertions in this suite inspect the active session store. New Issue
// sessions write there; legacy hash fixtures use resolveEnsemblePaths directly.
function sessionResumeStorePath(input: {
  repoRoot: string;
  conductorAgentId: string;
  issueUrl?: string;
}): string {
  return resolveEnsemblePaths({ repoRoot: input.repoRoot })
    .canonicalSessionResumeStorePath(
      input.issueUrl ?? TEST_ISSUE.url,
      input.conductorAgentId,
    );
}

function openQuestionsStorePath(
  input: Omit<Parameters<typeof resolveOpenQuestionsStorePath>[0], 'issueUrl'> & {
    issueUrl?: string;
  },
): string {
  return resolveOpenQuestionsStorePath({
    ...input,
    issueUrl: input.issueUrl ?? TEST_ISSUE.url,
    location: input.location ?? 'canonical-slug',
  });
}

const {
  mockSend,
  mockClose,
  mockCreate,
  mockResume,
  mockCreateCursorSdkConductorAgentFactory,
  mockCreatePiConductorAgentFactory,
  mockCreatePiRangeExtractionContext,
} = vi.hoisted(() => {
  const mockSend = vi.fn();
  const mockClose = vi.fn().mockResolvedValue(undefined);
  const mockCreate = vi.fn();
  const mockResume = vi.fn();
  const mockCreateCursorSdkConductorAgentFactory = vi.fn();
  const mockCreatePiConductorAgentFactory = vi.fn();
  const mockCreatePiRangeExtractionContext = vi.fn();
  return {
    mockSend,
    mockClose,
    mockCreate,
    mockResume,
    mockCreateCursorSdkConductorAgentFactory,
    mockCreatePiConductorAgentFactory,
    mockCreatePiRangeExtractionContext,
  };
});

vi.mock('./cursor-sdk-conductor-agent.js', () => ({
  createCursorSdkConductorAgentFactory: mockCreateCursorSdkConductorAgentFactory,
}));

vi.mock('./pi-conductor-agent.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./pi-conductor-agent.js')>(),
  createPiConductorAgentFactory: mockCreatePiConductorAgentFactory,
}));

vi.mock('./pi-range-extraction-model.js', () => ({
  createPiRangeExtractionContext: mockCreatePiRangeExtractionContext,
}));

const { mockCreateGitHubMonitor } = vi.hoisted(() => {
  const mockCreateGitHubMonitor = vi.fn();
  return { mockCreateGitHubMonitor };
});

vi.mock('../github/github-monitor.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../github/github-monitor.js')>();
  return {
    ...original,
    createGitHubMonitor: mockCreateGitHubMonitor,
  };
});

function issueCommentUpdate(body: string): GitHubUpdatePayload {
  return {
    items: [
      {
        id: 'issue-comment:99',
        kind: 'issue.comment',
        summary: body,
        bodyPreview: body,
      },
    ],
  };
}

function githubUpdate(kind: GitHubUpdateKind): GitHubUpdatePayload {
  return {
    items: [
      {
        id: `${kind}:99`,
        kind,
        summary: `${kind} update`,
      },
    ],
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function settleWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`Promise did not settle within ${timeoutMs}ms.`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function drainAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function writeSessionResumeStore(path: string, store: SessionResumeStore): Promise<void> {
  const owner = await SessionOwnership.acquire(path);
  try {
    await owner.runWrite((lease) => saveResumeStoreWithLease(path, store, owner, lease));
  } finally {
    await owner.closeWritesAndDrain();
    owner.release();
  }
}

async function saveSessionResumeStore(
  path: string,
  resumeStore: SessionResumeStore,
): Promise<void> {
  // These fixtures cover unrelated resume behavior and model a completed
  // default-Cursor bootstrap. Unknown legacy-bootstrap tests use the raw writer.
  const backend = resumeStore.conductorBackend ?? 'cursor';
  await writeSessionResumeStore(path, {
    ...resumeStore,
    ...(backend === 'cursor' &&
    resumeStore.cursorBootstrapComplete === undefined
      ? { cursorBootstrapComplete: true }
      : {}),
  });
}

describe('runConductorSession resume / shutdown', () => {
  let repoRoot = '';
  let userEnsembleRoot = '';

  beforeEach(async () => {
    vi.stubEnv('PI_CODING_AGENT_DIR', undefined);
    repoRoot = resolve(await mkdtemp(join(tmpdir(), 'ensemble-conductor-')));
    userEnsembleRoot = resolve(await mkdtemp(join(tmpdir(), 'ensemble-conductor-user-')));
    vi.stubEnv('HOME', userEnsembleRoot);
    // Keep the normal HOME/.ensemble layout even when the caller sets a user root.
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(userEnsembleRoot, '.ensemble'));

    vi.spyOn(issueContextModule, 'fetchIssueContext').mockResolvedValue({
      issue: TEST_ISSUE,
      title: 'Test',
      body: 'body',
      state: 'OPEN',
      labels: [],
      comments: [],
    });
    vi.spyOn(resolveGitHubAuthTokenModule, 'resolveGitHubAuthToken').mockResolvedValue({
      token: 'test-github-token',
      source: 'GITHUB_TOKEN',
    });
    mockSend.mockReset();
    mockClose.mockClear();
    mockCreate.mockReset();
    mockResume.mockReset();
    mockCreateCursorSdkConductorAgentFactory.mockReset();
    mockCreatePiConductorAgentFactory.mockReset();
    mockCreatePiRangeExtractionContext.mockReset();
    mockCreateCursorSdkConductorAgentFactory.mockReturnValue({
      create: mockCreate,
      resume: mockResume,
    });
    mockCreatePiConductorAgentFactory.mockReturnValue({
      create: mockCreate,
      resume: mockResume,
    });
    mockCreate.mockImplementation(async () => ({
      agentId: 'agent-test',
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockResume.mockImplementation(async () => ({
      agentId: 'agent-test',
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockCreateGitHubMonitor.mockReset();
    mockCreateGitHubMonitor.mockImplementation(
      (options: GitHubMonitorOptions) => {
        const cursor: GitHubMonitorCursor = options.cursor ?? {
          pullRequests: {},
        };
        const registerPullRequest = vi.fn(
          (
            registration: Parameters<
              GitHubMonitor['registerPullRequest']
            >[0],
          ) => {
            cursor.explicitPullRequests ??= {};
            cursor.explicitPullRequests[String(registration.prNumber)] = {
              registeredAt: registration.registeredAt,
              ...(registration.kinds ? { kinds: [...registration.kinds] } : {}),
            };
            options.onCursorChange?.(cursor);
          },
        );
        const unregisterPullRequest = vi.fn((prNumber: number) => {
          delete cursor.explicitPullRequests?.[String(prNumber)];
          options.onCursorChange?.(cursor);
        });
        return {
          start: vi.fn(),
          stop: vi.fn().mockResolvedValue(undefined),
          flush: vi.fn(),
          getCursor: vi.fn().mockReturnValue(cursor),
          acknowledgeUpdates: vi.fn(),
          registerPullRequest,
          unregisterPullRequest,
          onUpdate: options.onUpdate,
        };
      },
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(userEnsembleRoot, { recursive: true, force: true });
  });

  async function runConductorSession(
    options: Parameters<typeof runConductorSessionImpl>[0],
  ) {
    const loadedConfig =
      options.ensembleConfig ??
      (await loadEnsembleConfig(options.repoRoot, { userEnsembleRoot }));
    // This suite's legacy fixtures model Cursor unless they explicitly select
    // Pi. The default-backend contract test passes DEFAULT_ENSEMBLE_CONFIG by
    // identity so it exercises the actual code default.
    const usePi =
      options.profile.conductor?.backend === 'pi' ||
      options.ensembleConfig === DEFAULT_ENSEMBLE_CONFIG;
    const ensembleConfig = usePi
      ? loadedConfig
      : {
          ...loadedConfig,
          conductor: { ...loadedConfig.conductor, backend: 'cursor' as const },
        };
    const profile = usePi
      ? options.profile
      : {
          ...options.profile,
          conductor: {
            ...options.profile.conductor,
            backend: 'cursor' as const,
          },
        };
    return runConductorSessionImpl({
      ...options,
      profile,
      ensembleConfig,
      mcpConfigOptions: {
        ...options.mcpConfigOptions,
        userEnsembleRoot,
      },
    });
  }

  function stubUnusedControlServer() {
    vi.spyOn(openQuestionControlModule, 'startOpenQuestionControlServer')
      .mockResolvedValue({
        socketPath: join(repoRoot, 'unused-control.sock'),
        hasInFlightRequests: () => false,
        quiesce: async () => {},
        close: async () => {},
      });
  }

  async function saveLegacyCursorResumeStore(agentId: string): Promise<string> {
    const legacyStore = JSON.parse(
      await readFile(
        new URL(
          '../../test/fixtures/session-resume-store-v1-legacy.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as SessionResumeStore;
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await writeSessionResumeStore(resumeStorePath, {
      ...legacyStore,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      cursorBootstrapRunId: 'legacy-bootstrap-run',
    });
    return resumeStorePath;
  }

  it('closes admission before synchronous completion observers and retains prequeued input', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true, result: 'done' });
    let tools!: NonNullable<ConductorAgentCreateOptions['customTools']>;
    mockCreate.mockImplementation(async (input: ConductorAgentCreateOptions) => {
      tools = input.customTools!;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    let api!: OperatorInputBindingApi;
    let rejectedTool: Promise<ConductorToolResult> | undefined;
    const onSendComplete = vi.fn(() => {
      expect(api.getContext().autonomousTurns).toBe(1);
      expect(api.submit('reentrant input')).toBe(false);
      expect(api.submit('/reconnect')).toBe(false);
      rejectedTool = tools.prompt_worker!.execute({ worker: 'any', instruction: 'after gate' });
      void rejectedTool.catch(() => {});
    });
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      bindOperatorInput: binding => { api = binding; expect(api.submit('prequeued secret')).toBe(true); },
      onSendComplete,
    });
    expect(onSendComplete).toHaveBeenCalledOnce();
    expect(rejectedTool).toBeDefined();
    await expect(rejectedTool).rejects.toThrow('closing');
    expect(mockSend).toHaveBeenCalledOnce();
    expect(result.closing).toMatchObject({ state: { reason: 'autonomous-turn-limit' }, operatorQueue: 1, operatorHeld: 0,
      workerStop: { targeted: 0, confirmed: 0, unconfirmed: 0, timedOut: false, initializationConfirmed: true }, connectionClose: 'confirmed' });
    expect(JSON.stringify(result.closing)).not.toContain('prequeued secret');
  });

  it('preserves closing metadata and teardown receipts if the completion observer throws', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      bindOperatorInput: api => { expect(api.submit('private queued input')).toBe(true); },
      onSendComplete: () => { throw new Error('observer failed'); },
    });
    let failure: unknown;
    try { await session; } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ closing: {
      operatorQueue: 1, workerStop: { targeted: 0, unconfirmed: 0 }, connectionClose: 'confirmed',
    } });
    expect(JSON.stringify((failure as AggregateError & { closing: unknown }).closing)).not.toContain('private queued input');
  });

  it('preserves closing metadata when a teardown observer throws', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe(event => { if (event.type === 'harness.teardown.phase' && event.phase === 'conductor') throw new Error('observer failure'); });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, sessionLogger: logger,
      permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, maxTurns: 1, useTui: false,
    });
    await expect(session).rejects.toMatchObject({ closing: { workerStop: { targeted: 0, unconfirmed: 0 }, connectionClose: 'confirmed' } });
  });

  it('preserves both execution and cleanup errors during closing', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    vi.spyOn(logger, 'finish').mockImplementation(() => { throw new Error('execution failure'); });
    logger.subscribe(event => { if (event.type === 'harness.teardown.phase' && event.phase === 'conductor') throw new Error('cleanup failure'); });
    let failure: unknown;
    try {
      await runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, sessionLogger: logger,
        permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
        disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      });
    } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(AggregateError);
    expect(logger.finish).toHaveBeenCalled();
    const errors = (failure as AggregateError).errors;
    expect(errors[0].message).toBe('execution failure');
    expect(errors[1].message).toBe('cleanup failure');
    expect(failure).toMatchObject({ closing: { teardownConfirmed: false } });
  });

  it.each(['disposer', 'workers', 'conductor', 'flushSessionResumeStore', 'combined'] as const)(
    'continues closing after %s cleanup failures', async mode => {
      const socketClose = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(openQuestionControlModule, 'startOpenQuestionControlServer').mockResolvedValue({
        socketPath: '/unused/test.sock', quiesce: async () => {}, close: socketClose,
      });
      mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
      const stop = vi.spyOn(WorkerSession.prototype, 'stop');
      const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
      logger.subscribe(event => {
        if (event.type === 'harness.teardown.phase' && (mode === event.phase || (mode === 'combined' && ['workers', 'conductor'].includes(event.phase)))) {
          throw new Error(`phase-${event.phase}`);
        }
      });
      let failure: unknown;
      try {
        await runConductorSession({
          issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, sessionLogger: logger,
          permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
          disableGitHubMonitor: true, maxTurns: 1, useTui: false,
          bindOperatorInput: () => () => { if (mode === 'disposer' || mode === 'combined') throw new Error('disposer-failure'); },
        });
      } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(AggregateError);
      const messages = (failure as AggregateError).errors.map(error => error.message);
      if (mode === 'disposer' || mode === 'combined') expect(messages).toContain('disposer-failure');
      if (mode === 'workers' || mode === 'combined') expect(messages).toContain('phase-workers');
      if (mode === 'conductor' || mode === 'combined') expect(messages).toContain('phase-conductor');
      if (mode === 'flushSessionResumeStore') expect(messages).toContain('phase-flushSessionResumeStore');
      expect(socketClose).toHaveBeenCalledOnce();
      expect(stop).toHaveBeenCalledOnce();
      expect(mockClose).toHaveBeenCalledOnce();
      expect(failure).toMatchObject({ closing: { connectionClose: 'confirmed', teardownConfirmed: false } });
    },
  );

  it('continues after socket cleanup and warning observer both fail', async () => {
    const socketClose = vi.fn().mockRejectedValue(new Error('socket-close-failure'));
    vi.spyOn(openQuestionControlModule, 'startOpenQuestionControlServer').mockResolvedValue({
      socketPath: '/unused/test.sock', quiesce: async () => {}, close: socketClose,
    });
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const stop = vi.spyOn(WorkerSession.prototype, 'stop');
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe(event => { if (event.type === 'harness.warning' && event.message.startsWith('Open Question control socket cleanup failed')) throw new Error('warning-failure'); });
    let failure: unknown;
    try {
      await runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, sessionLogger: logger,
        permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
        disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      });
    } catch (error) { failure = error; }
    expect((failure as AggregateError).errors.map(error => error.message)).toEqual(expect.arrayContaining(['socket-close-failure', 'warning-failure']));
    expect(socketClose).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(mockClose).toHaveBeenCalledOnce();
    expect(failure).toMatchObject({ closing: { teardownConfirmed: false } });
  });

  it('continues close with unavailable snapshot and reports stop as unknown when it fails', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const counts = WorkerRuntime.prototype.pendingInstructionCounts;
    let calls = 0;
    vi.spyOn(WorkerRuntime.prototype, 'pendingInstructionCounts').mockImplementation(function (this: WorkerRuntime) {
      if (++calls > 1) throw new Error('snapshot failure');
      return counts.call(this);
    });
    vi.spyOn(WorkerRuntime.prototype, 'startClosingWork').mockRejectedValue(new Error('stop tracking failure'));
    const stop = vi.spyOn(WorkerSession.prototype, 'stop');
    let failure: unknown;
    try {
      await runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline(),
        registerProcessSignalHandlers: false, disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      });
    } catch (error) { failure = error; }
    expect(failure).toMatchObject({ closing: { snapshotUnavailable: true, teardownConfirmed: false } });
    expect((failure as AggregateError).errors.map(error => error.message)).toEqual(expect.arrayContaining(['snapshot failure', 'stop tracking failure']));
    expect(stop).toHaveBeenCalledWith({ force: true });
    expect(mockClose).toHaveBeenCalledOnce();
  });

  it('keeps close unconfirmed when forced retry succeeds after a failed stop', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const originalStop = WorkerSession.prototype.stop;
    let calls = 0;
    const stop = vi.spyOn(WorkerSession.prototype, 'stop').mockImplementation(function (this: WorkerSession, options) {
      if (++calls === 1) return Promise.reject(new Error('first close failed'));
      return originalStop.call(this, options);
    });
    let failure: unknown;
    try {
      await runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline(),
        registerProcessSignalHandlers: false, disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      });
    } catch (error) { failure = error; }
    expect((failure as AggregateError).errors.map(error => error.message)).toContain('first close failed');
    expect(stop).toHaveBeenNthCalledWith(2, { force: true });
    expect(mockClose).toHaveBeenCalledOnce();
    expect(failure).toMatchObject({ closing: { connectionClose: 'unconfirmed', teardownConfirmed: false } });
  });

  it('forces worker teardown if starting the closing work throws', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    vi.spyOn(WorkerRuntime.prototype, 'startClosingWork').mockImplementation(() => { throw new Error('start stop failure'); });
    const stop = vi.spyOn(WorkerSession.prototype, 'stop');
    let failure: unknown;
    try {
      await runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline(),
        registerProcessSignalHandlers: false, disableGitHubMonitor: true, maxTurns: 1, useTui: false,
      });
    } catch (error) { failure = error; }
    expect((failure as AggregateError).errors.map(error => error.message)).toContain('start stop failure');
    expect(failure).toMatchObject({ closing: { teardownConfirmed: false } });
    expect(stop).toHaveBeenCalledWith({ force: true });
    expect(mockClose).toHaveBeenCalledOnce();
  });

  it.each([['success', false, true], ['failure', true, true], ['shared', false, false]] as const)(
    'tracks active worker stop and separate close (%s)', async (_case, closeFailure, ownsWorkerAcpConnections) => {
    stubUnusedControlServer();
    const initial = createDeferred<{ runId: string; status: 'finished'; promptCompleted: true }>();
    const old = createDeferred<{ stopReason: string }>();
    mockSend.mockReturnValue(initial.promise);
    let tools!: NonNullable<ConductorAgentCreateOptions['customTools']>;
    mockCreate.mockImplementation(async (input: ConductorAgentCreateOptions) => {
      tools = input.customTools!;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    const bridge = {
      newSession: vi.fn().mockResolvedValue('worker-session'),
      promptSession: vi.fn(async (_id: string, prompt: string) => {
        if (prompt === 'business') return old.promise;
        return { stopReason: 'end_turn' };
      }),
      cancelSession: vi.fn(() => old.resolve({ stopReason: 'cancelled' })),
      close: closeFailure ? vi.fn().mockRejectedValue(new Error('close failed')) : vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [{ name: 'worker', kind: 'implementer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      connectAcp: vi.fn().mockResolvedValue(bridge), permissionPipeline: new PermissionPipeline(), ownsWorkerAcpConnections,
      disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false,
      useTui: false, maxTurns: 1,
    });
    await vi.waitFor(() => { expect(tools).toBeDefined(); expect(bridge.promptSession).toHaveBeenCalledOnce(); });
    await tools.prompt_worker!.execute({ worker: 'worker', instruction: 'business' });
    await vi.waitFor(() => expect(bridge.promptSession).toHaveBeenCalledTimes(2));
    initial.resolve({ runId: 'initial', status: 'finished', promptCompleted: true });
    if (closeFailure) {
      await expect(session).rejects.toMatchObject({ closing: { workerStop: { targeted: 1, confirmed: 1 }, connectionClose: 'unconfirmed' } });
    } else {
      const result = await session;
      expect(result.closing).toMatchObject({ workerStop: { targeted: 1, confirmed: 1, unconfirmed: 0, timedOut: false }, connectionClose: ownsWorkerAcpConnections ? 'confirmed' : 'unconfirmed' });
    }
    expect(bridge.cancelSession).toHaveBeenCalledOnce();
    expect(bridge.promptSession).toHaveBeenCalledTimes(3);
    expect(bridge.close).toHaveBeenCalledTimes(ownsWorkerAcpConnections ? (closeFailure ? 2 : 1) : 0);
  });

  it('denies existing and reentrant ACP permissions through the session transition', async () => {
    stubUnusedControlServer();
    const pipeline = new PermissionPipeline({ policy: { allowTools: [], allowReadOnlyTools: false } });
    const initial = createDeferred<{ runId: string; status: 'finished'; promptCompleted: true }>();
    mockSend.mockReturnValue(initial.promise);
    let handler: PermissionHandler | undefined;
    const bridge = {
      newSession: vi.fn().mockResolvedValue('worker-session'),
      promptSession: vi.fn(async (_id: string, _prompt: string, options: { permissionHandler?: PermissionHandler }) => {
        handler = options.permissionHandler;
        return { stopReason: 'end_turn' };
      }),
      cancelSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const request = { toolName: 'Shell', options: [
      { optionId: 'allowed', kind: 'allow_once' }, { optionId: 'denied', kind: 'reject_once' },
    ] };
    let late: Promise<PermissionDecision> | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'worker', kind: 'implementer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      connectAcp: vi.fn().mockResolvedValue(bridge), permissionPipeline: pipeline,
      disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false,
      useTui: false, maxTurns: 1,
      onSendComplete: () => { late = Promise.resolve(handler!(request)); },
    });
    await vi.waitFor(() => { expect(handler).toBeDefined(); expect(mockSend).toHaveBeenCalledOnce(); });
    const pending = Promise.resolve(handler!(request));
    await vi.waitFor(() => expect(pipeline.pending.size).toBe(1));
    initial.resolve({ runId: 'initial', status: 'finished', promptCompleted: true });
    const result = await session;
    expect(result.closing?.state.reason).toBe('autonomous-turn-limit');
    expect(mockSend).toHaveBeenCalledOnce();
    expect(pipeline.pending.size).toBe(0);
    const denied = { outcome: { outcome: 'selected', optionId: 'denied' } };
    await expect(pending).resolves.toEqual(denied);
    expect(late).toBeDefined();
    await expect(late).resolves.toEqual(denied);
  });

  it.each([[true, 1], [false, 0]] as const)('keeps admission open for useTui=%s maxTurns=%s', async (useTui, maxTurns) => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'normal', status: 'finished', promptCompleted: true, result: 'done' });
    let api!: OperatorInputBindingApi;
    const onSendComplete = vi.fn(() => {
      if (onSendComplete.mock.calls.length === 1) expect(api.submit('continue')).toBe(true);
    });
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      permissionPipeline: new PermissionPipeline(), registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, maxTurns, useTui, stopOnUnansweredInput: true,
      bindOperatorInput: binding => { api = binding; }, onSendComplete,
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(result.closing).toBeUndefined();
  });

  it('fails fast when resumeAgentId is set but no saved session resume store exists', async () => {
    await expect(
      runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        resumeAgentId: 'missing-agent',
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
      }),
    ).rejects.toThrow(SessionResumeStoreNotFoundError);

    expect(mockCreate).not.toHaveBeenCalled();
  });

  it.each([null, false] as const)('uses latest source-project trust for new session and builtin worker worktree: %s', async (initialDecision) => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'trust-session', status: 'finished', result: 'done' });
    const worktree = join(repoRoot, 'issue-worktree');
    const userPi = join(userEnsembleRoot, 'pi-user');
    const projectPi = join(repoRoot, '.ensemble', 'pi');
    const marker = join(repoRoot, 'project-extension-executed');
    await mkdir(worktree, { recursive: true });
    await mkdir(join(repoRoot, '.agents'), { recursive: true });
    await mkdir(join(projectPi, 'extensions'), { recursive: true });
    await mkdir(join(repoRoot, '.agents', 'skills', 'project-sentinel'), { recursive: true });
    await mkdir(join(userPi, 'skills', 'user-sentinel'), { recursive: true });
    await writeFile(join(repoRoot, '.agents', 'skills', 'project-sentinel', 'SKILL.md'), '---\ndescription: project skill\n---\nproject');
    await writeFile(join(userPi, 'skills', 'user-sentinel', 'SKILL.md'), '---\ndescription: user skill\n---\nuser');
    await mkdir(join(worktree, '.ensemble', 'pi'), { recursive: true });
    await writeFile(join(userPi, 'settings.json'), '{"defaultModel":"user-pi-sentinel"}');
    await writeFile(join(projectPi, 'settings.json'), '{"defaultModel":"project-pi-sentinel"}');
    await writeFile(join(worktree, '.ensemble', 'pi', 'settings.json'), '{"defaultModel":"wrong-worktree-sentinel"}');
    await writeFile(join(projectPi, 'extensions', 'sentinel.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); export default () => {};`);
    await writeFile(join(userEnsembleRoot, 'mcp.json'), JSON.stringify({ mcpServers: { selected: { command: 'user-sentinel' } } }));
    await writeFile(join(repoRoot, '.agents', 'mcp.json'), JSON.stringify({ mcpServers: { selected: { command: 'project-sentinel' } } }));
    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'pi' as const, pi: { agentDir: userPi }, mcp: { servers: ['selected'] } },
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'pi' as const, pi: { runtime: 'builtin' as const } },
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    const observedWorkerTrust: string[] = [];
    const startWorkers = WorkerSession.prototype.startWorkers;
    vi.spyOn(WorkerSession.prototype, 'startWorkers').mockImplementation(function (this: WorkerSession) {
      const options = (this as unknown as { options: { workers: Array<{ spawn?: { env?: NodeJS.ProcessEnv } }> } }).options;
      observedWorkerTrust.push(options.workers[0]?.spawn?.env?.ENSEMBLE_PI_PROJECT_TRUSTED ?? 'missing');
      startWorkers.call(this);
    });
    const base = {
      issueUrl: TEST_ISSUE.url, repoRoot, conductorCwd: worktree,
      profile: { conductor: { backend: 'pi' as const }, workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config, defaultAcp: { config, env: {} },
      workerWorktree: { path: worktree, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      registerProcessSignalHandlers: false, waitForOperatorExit: false,
    };
    async function assertPiSnapshot(options: ConductorAgentCreateOptions, trusted: boolean) {
      expect(options.pi).toMatchObject({ agentDir: userPi, projectDir: projectPi });
      const resources = await loadPiResources({ ...options });
      expect(resources.settings.defaultModel).toBe(trusted ? 'project-pi-sentinel' : 'user-pi-sentinel');
      const settingsManager = SettingsManager.inMemory();
      settingsManager.setProjectTrusted(trusted);
      const loader = new DefaultResourceLoader({ cwd: options.cwd, agentDir: userPi, settingsManager, noExtensions: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, additionalSkillPaths: resources.skillPaths });
      await loader.reload();
      const names = loader.getSkills().skills.map((skill) => skill.name);
      expect(names).toContain('user-sentinel');
      expect(names.includes('project-sentinel')).toBe(trusted);
      if (trusted) await expect(readFile(marker, 'utf8')).resolves.toBe('executed');
      else await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    if (initialDecision !== null) setProjectTrust(repoRoot, initialDecision);
    const initial = await runConductorSession(base);
    const first = mockCreate.mock.calls.at(-1)?.[0] as ConductorAgentCreateOptions;
    expect(first).toMatchObject({ cwd: worktree, projectTrusted: false, mcpServers: { selected: { command: 'user-sentinel' } } });
    expect(observedWorkerTrust.at(-1)).toBe('0');
    await assertPiSnapshot(first, false);
    for (const decision of [true, false, true, null] as const) {
      await rm(marker, { force: true });
      setProjectTrust(repoRoot, decision);
      await runConductorSession({ ...base, resumeAgentId: initial.agentId });
      const trusted = decision === true;
      const resumed = mockResume.mock.calls.at(-1)?.[1] as ConductorAgentCreateOptions;
      expect(resumed).toMatchObject({ cwd: worktree, projectTrusted: trusted, mcpServers: { selected: { command: trusted ? 'project-sentinel' : 'user-sentinel' } } });
      expect(observedWorkerTrust.at(-1)).toBe(trusted ? '1' : '0');
      await assertPiSnapshot(resumed, trusted);
    }
  });

  it('records the creating CLI version and preserves it across resume', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({
      runId: 'run-cli-version',
      status: 'finished',
      result: 'done',
    });
    const persistedVersions: (string | undefined)[] = [];
    const persistResumeStore = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(
      async (path, resumeStore, owner, lease) => {
        persistedVersions.push(resumeStore.createdHarnessCliVersion);
        await persistResumeStore(path, resumeStore, owner, lease);
      },
    );
    const initial = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      cliPackageVersion: '0.20.0-created',
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });
    const paths = resolveEnsemblePaths({ repoRoot });
    const resumeStorePath = paths.canonicalSessionResumeStorePath(
      TEST_ISSUE.url,
      initial.agentId,
    );
    const hashResumeStorePath = paths.legacyHashSessionResumeStorePath(initial.agentId);
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      version: SESSION_RESUME_STORE_VERSION,
      createdHarnessCliVersion: '0.20.0-created',
    });
    await expect(access(hashResumeStorePath)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(persistedVersions[0]).toBe('0.20.0-created');

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: initial.agentId,
      cliPackageVersion: '0.21.0-resumed',
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      bindOperatorInput: (api) => {
        api.submit('/exit');
      },
    });

    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      createdHarnessCliVersion: '0.20.0-created',
    });
  });

  it('releases session ownership after a drained close and permits resume', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'run-forced-lock', status: 'finished', result: 'done' });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      bindOperatorInput: (api) => { api.submit('/close'); },
    });
    await expect(runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: 'agent-test',
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    })).resolves.toMatchObject({ stopReason: 'completed' });
  });

  it('rejects a different harness session sharing the provider and releases its partial ownership', async () => {
    stubUnusedControlServer();
    for (const id of ['harness-one', 'harness-two']) {
      await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: id }), {
        version: SESSION_RESUME_STORE_VERSION, conductorAgentId: id,
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
        openQuestions: [], sequence: 0, workers: {}, updatedAt: 1,
      });
    }
    mockResume.mockImplementation(async () => ({
      agentId: 'shared-provider', send: mockSend, close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    let api: OperatorInputBindingApi | undefined;
    const first = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      resumeAgentId: 'harness-one', permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      await expect(runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
        resumeAgentId: 'harness-two', permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false, waitForOperatorExit: false,
      })).rejects.toThrow(/already in use/);
      const retry = await SessionOwnership.acquire(sessionResumeStorePath({ repoRoot, conductorAgentId: 'harness-two' }));
      await retry.closeWritesAndDrain();
      retry.release();
      const releaseGlobal = await acquireSessionOwnerLock('harness-two');
      releaseGlobal();
    } finally {
      api?.submit('/close');
      await first;
    }
  });

  it('retains both ownerships when session cleanup fails', async () => {
    stubUnusedControlServer();
    mockClose.mockRejectedValueOnce(new Error('simulated close failure'));
    mockSend.mockResolvedValue({ runId: 'cleanup-failure', status: 'finished', result: 'done' });
    await expect(runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    })).rejects.toThrow(/shutdown failed/);
    const path = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
    await expect(SessionOwnership.acquire(path)).rejects.toThrow(/restart it/);
    await expect(SessionOwnership.acquireProvider(path)).rejects.toThrow(/restart it/);
    await expect(acquireSessionOwnerLock('agent-test')).rejects.toThrow(/another process/);
  });

  it.each(['connect', 'load', 'load-close-fails'])(
    'retains all ownerships after /close during delayed ACP %s',
    async (stage) => {
      stubUnusedControlServer();
      const agentId = `delayed-acp-${stage}`;
      const path = sessionResumeStorePath({ repoRoot, conductorAgentId: agentId });
      await saveSessionResumeStore(path, {
        version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url, repoRoot,
        profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
        openQuestions: [], sequence: 0,
        workers: { implementer: { acpSessionId: 'saved-worker', acpCwd: repoRoot } }, updatedAt: 1,
      });
      const connectGate = createDeferred<AcpBridge>();
      const loadGate = createDeferred<void>();
      const close = stage === 'load-close-fails'
        ? vi.fn().mockRejectedValue(new Error('late close failed'))
        : vi.fn().mockResolvedValue(undefined);
      const bridge = {
        loadSession: vi.fn(() => stage === 'connect' ? Promise.resolve() : loadGate.promise),
        newSession: vi.fn().mockResolvedValue('fresh-worker'),
        promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }),
        cancelSession: vi.fn(), close,
      } as unknown as AcpBridge;
      const connect = vi.fn(() => stage === 'connect' ? connectGate.promise : Promise.resolve(bridge));
      mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
      let api: OperatorInputBindingApi | undefined;
      const options = {
        issueUrl: TEST_ISSUE.url, repoRoot,
        profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
        workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
        resumeAgentId: agentId, defaultAcp: { defaultAcpCommand: process.execPath },
        connectAcp: connect, disableGitHubMonitor: true, maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
        waitForOperatorExit: true, bindOperatorInput: (binding: OperatorInputBindingApi) => { api = binding; },
      };
      const session = runConductorSession(options);
      await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
      if (stage !== 'connect') await vi.waitFor(() => expect(bridge.loadSession).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(api).toBeDefined());
      const shutdownStarted = Date.now();
      api!.submit('/close');
      await expect(session).rejects.toThrow(/restart the owning process/);
      expect(Date.now() - shutdownStarted).toBeLessThan(2_000);
      await expect(runConductorSession(options)).rejects.toThrow(/another process/);
      await expect(SessionOwnership.acquire(path)).rejects.toThrow(/restart it/);
      const providerPath = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
      await expect(SessionOwnership.acquireProvider(providerPath)).rejects.toThrow(/restart it/);
      if (stage === 'connect') connectGate.resolve(bridge);
      else loadGate.resolve();
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(bridge.promptSession).not.toHaveBeenCalled();
      await expect(runConductorSession(options)).rejects.toThrow(/another process/);
    },
  );

  it('bounds an unresolved worker close and keeps ownership after /close', async () => {
    stubUnusedControlServer();
    const closeGate = createDeferred<void>();
    const bridge = {
      newSession: vi.fn().mockResolvedValue('worker-session'),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'ready' }),
      close: vi.fn(() => closeGate.promise), cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
    let api: OperatorInputBindingApi | undefined;
    const postLoopWait = vi.fn();
    const options = {
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      defaultAcp: { defaultAcpCommand: process.execPath }, connectAcp: vi.fn().mockResolvedValue(bridge),
      disableGitHubMonitor: true, maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true, onPostLoopWait: postLoopWait,
      bindOperatorInput: (binding: OperatorInputBindingApi) => { api = binding; },
    };
    const session = runConductorSession(options);
    await vi.waitFor(() => expect(postLoopWait).toHaveBeenCalledOnce());
    const shutdownStarted = Date.now();
    api!.submit('/close');
    await expect(session).rejects.toThrow(/restart the owning process/);
    expect(Date.now() - shutdownStarted).toBeLessThan(3_000);
    await expect(runConductorSession({ ...options, resumeAgentId: 'agent-test' })).rejects.toThrow(/another process/);
    const path = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
    await expect(SessionOwnership.acquire(path)).rejects.toThrow(/restart it/);
    await expect(SessionOwnership.acquireProvider(path)).rejects.toThrow(/restart it/);
    closeGate.resolve();
  });

  it('persists the first lazy worker session ID and exposes strict restart_worker', async () => {
    stubUnusedControlServer();
    vi.spyOn(acpBinModule, 'resolveBundledAcpBin')
      .mockReturnValue(process.execPath);
    vi.spyOn(acpBinModule, 'resolveAcpBin').mockReturnValue(process.execPath);
    vi.spyOn(acpBinModule, 'resolveAcpBinFromPath')
      .mockReturnValue(process.execPath);
    const firstBridge = {
      newSession: vi.fn().mockResolvedValue('lazy-worker-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const failedRestartBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockRejectedValue(new Error('session map temporarily unavailable')),
      promptSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const restartedBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn()
      .mockResolvedValueOnce(firstBridge)
      .mockResolvedValueOnce(failedRestartBridge)
      .mockResolvedValueOnce(restartedBridge);
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    let api: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config,
      defaultAcp: { config, env: {} },
      connectAcp,
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true,
      maxTurns: 5,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      expect(tools?.restart_worker).toBeDefined();
      await tools!.prompt_worker!.execute({
        worker: 'implementer',
        instruction: 'start the lazy worker',
      });
      await vi.waitFor(() => expect(firstBridge.promptSession).toHaveBeenCalledTimes(2));

      const storePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        expect((await loadSessionResumeStore(storePath))?.workers.implementer?.acpSessionId)
          .toBe('lazy-worker-session');
      });

      await expect(tools!.restart_worker!.execute({
        worker: 'implementer',
      })).rejects.toThrow(/retry restart_worker/u);
      expect(failedRestartBridge.newSession).not.toHaveBeenCalled();
      expect(failedRestartBridge.close).toHaveBeenCalledOnce();
      expect((await loadSessionResumeStore(storePath))?.workers.implementer?.acpSessionId)
        .toBe('lazy-worker-session');

      const restartResult = await tools!.restart_worker!.execute({
        worker: 'implementer',
      });
      expect(restartResult.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('会話履歴を引き継いでいます'),
      });
      expect(firstBridge.close).toHaveBeenCalledOnce();
      expect(restartedBridge.loadSession).toHaveBeenCalledWith(
        'lazy-worker-session',
        repoRoot,
        expect.any(Function),
      );
      expect(restartedBridge.newSession).not.toHaveBeenCalled();
      expect((await loadSessionResumeStore(storePath))?.workers.implementer).toMatchObject({
        acpSessionId: 'lazy-worker-session',
        acpCwd: repoRoot,
      });
    } finally {
      api?.submit('/exit');
      await session;
    }
  });

  it('persists an idle ACP exit without dispatching a worker failure', async () => {
    const previousDebug = process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
    const previousSecret = process.env.ISSUE_984_SECRET;
    process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = '1';
    process.env.ISSUE_984_SECRET = 'diagnostic-private-token';
    stubUnusedControlServer();
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const config = { ...DEFAULT_ENSEMBLE_CONFIG, session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true } };
    const script = [
      'const readline = require("node:readline");',
      'readline.createInterface({input: process.stdin}).on("line", line => {',
      '  const m = JSON.parse(line);',
      '  if (!m.id) return;',
      '  const result = m.method === "session/new" ? {sessionId:"test-session"} : m.method === "session/prompt" ? {stopReason:"end_turn"} : {};',
      '  process.stdout.write(JSON.stringify({jsonrpc:"2.0", id:m.id, result}) + "\\n");',
      '  if (m.method === "session/prompt") setTimeout(() => { process.stderr.write("reason diagnostic-private-token\\n"); process.exit(19); }, 500);',
      '});',
    ].join('\n');
    const onPostLoopWait = vi.fn();
    let api: OperatorInputBindingApi | undefined;
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config,
      defaultAcp: { defaultAcpCommand: process.execPath, defaultAcpArgs: ['-e', script], config, env: {} },
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      maxTurns: 5, registerProcessSignalHandlers: false, waitForOperatorExit: true,
      onPostLoopWait, bindOperatorInput: (binding) => { api = binding; }, sessionLogger: logger,
    });
    const storePath = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      await tools!.prompt_worker!.execute({ worker: 'implementer', instruction: 'start' });
      await vi.waitFor(async () => {
        const diagnostics = (await loadSessionResumeStore(storePath))?.workerProcessDiagnostics?.implementer;
        expect(diagnostics?.some((diagnostic) => diagnostic.exitCode === 19)).toBe(true);
      }, { timeout: 8_000 });
      const saved = await loadSessionResumeStore(storePath);
      expect(saved?.workerFailures?.implementer).toBeUndefined();
      expect(saved?.workerProcessDiagnostics?.implementer).toHaveLength(1);
      expect(saved?.workerProcessDiagnostics?.implementer?.[0]).toMatchObject({ identity: 'external', exitCode: 19, stderr: { state: 'complete' } });
      expect(saved?.workerProcessDiagnostics?.implementer?.[0]?.stderr.tail).toContain('[REDACTED]');
      expect(JSON.stringify(saved?.workerProcessDiagnostics)).not.toContain('diagnostic-private-token');
      expect(logger.workerFailures).toHaveLength(0);
      const status = await tools!.get_worker_status!.execute({ worker: 'implementer' });
      expect(JSON.stringify(status)).toContain('processDiagnostic');
      expect(JSON.stringify(status)).toContain('idle');
      expect(JSON.stringify(status)).not.toContain('diagnostic-private-token');
      expect(JSON.stringify(status)).not.toContain('[REDACTED]');
      const sent = await tools!.prompt_worker!.execute({ worker: 'implementer', instruction: 'after exit' });
      expect(sent.structuredContent).toMatchObject({ status: 'sent' });
      await vi.waitFor(async () => {
        const current = await loadSessionResumeStore(storePath);
        expect(current?.workerFailures?.implementer).toHaveLength(1);
        expect(current?.workerFailures?.implementer?.[0]?.processAttemptId).toBe(saved?.workerProcessDiagnostics?.implementer?.[0]?.attemptId);
        expect(current?.workerProcessDiagnostics?.implementer).toHaveLength(1);
      });
    } finally {
      api?.submit('/exit');
      try { await session; } finally {
        if (previousDebug === undefined) delete process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
        else process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = previousDebug;
        if (previousSecret === undefined) delete process.env.ISSUE_984_SECRET;
        else process.env.ISSUE_984_SECRET = previousSecret;
      }
    }
  }, 15_000);

  it('links an early process exit to the attach failure without duplicating the diagnostic', async () => {
    stubUnusedControlServer();
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const config = { ...DEFAULT_ENSEMBLE_CONFIG, session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true } };
    const onPostLoopWait = vi.fn();
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config,
      defaultAcp: { defaultAcpCommand: process.execPath, defaultAcpArgs: ['-e', 'process.stderr.write("private\\n"); process.exit(41)'], config, env: {} },
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      maxTurns: 5, registerProcessSignalHandlers: false, waitForOperatorExit: true,
      onPostLoopWait, bindOperatorInput: (binding) => { api = binding; },
    });
    const storePath = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      await tools!.prompt_worker!.execute({ worker: 'implementer', instruction: 'start' });
      await vi.waitFor(async () => {
        const failures = (await loadSessionResumeStore(storePath))?.workerFailures?.implementer;
        expect(failures?.[0]?.stage).toBe('attach');
      }, { timeout: 8_000 });
      const saved = await loadSessionResumeStore(storePath);
      const failures = saved?.workerFailures?.implementer;
      const diagnostics = saved?.workerProcessDiagnostics?.implementer;
      expect(failures).toHaveLength(1);
      expect(diagnostics).toHaveLength(1);
      expect(failures?.[0]).toMatchObject({ error: expect.stringContaining('code=41'), processAttemptId: diagnostics?.[0]?.attemptId });
      expect(diagnostics?.[0]?.exitCode).toBe(41);
      expect(JSON.stringify({ failures, diagnostics })).not.toContain('private');
    } finally {
      api?.submit('/exit');
      await session;
    }
  }, 15_000);

  it('warns when an idle process diagnostic cannot be saved', async () => {
    stubUnusedControlServer();
    const bridge = {
      newSession: vi.fn().mockResolvedValue('test-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'ready' }),
      close: vi.fn().mockResolvedValue(undefined), cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    let callback: NonNullable<import('../acp/acp-process.js').SpawnAcpProcessOptions['onProcessDiagnostic']> | undefined;
    const connectAcp: import('../dispatch/worker-acp-session.js').ConnectWorkerAcpFn = async (options) => {
      callback = options.spawn?.onProcessDiagnostic;
      return bridge;
    };
    mockCreate.mockImplementationOnce(async () => ({ agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() }));
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const config = DEFAULT_ENSEMBLE_CONFIG;
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    const warnings: string[] = [];
    logger.subscribe((event) => { if (event.type === 'harness.warning') warnings.push(event.message); });
    const onPostLoopWait = vi.fn();
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config, defaultAcp: { defaultAcpCommand: process.execPath, config, env: {} }, connectAcp,
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true, maxTurns: 5,
      registerProcessSignalHandlers: false, waitForOperatorExit: true, onPostLoopWait,
      bindOperatorInput: (binding) => { api = binding; }, sessionLogger: logger,
    });
    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      expect(callback).toBeDefined();
      const persist = sessionResumeStoreModule.saveSessionResumeStore;
      vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(async (path, store, owner, lease) => {
        if (store.workerProcessDiagnostics?.implementer?.length) throw new Error('injected process diagnostic save failure');
        return persist(path, store, owner, lease);
      });
      callback!({ attemptId: 'dfbe6951-3f1a-4eed-90cb-251c3d537034', observedAt: Date.now(), identity: 'external', outcome: 'exit', exitCode: 4, signal: null, stderr: { state: 'disabled', truncated: false } }, 'implementer');
      await vi.waitFor(() => expect(warnings.some((warning) => warning.includes('injected process diagnostic save failure'))).toBe(true));
      const saved = await loadSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }));
      expect(saved?.workerProcessDiagnostics).toBeUndefined();
      expect(logger.workerFailures).toHaveLength(0);
    } finally {
      api?.submit('/exit');
      await session;
    }
  }, 15_000);

  it('keeps a failed first-attach candidate as trace-only, not a restart target', async () => {
    stubUnusedControlServer();
    const failedBridge = {
      newSession: vi.fn().mockRejectedValue(
        new AcpSessionConfigOptionError('configuration rejected', {
          acpSessionId: 'unconfirmed-first-session',
        }),
      ),
      loadSession: vi.fn(),
      promptSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn().mockResolvedValue(failedBridge);
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    const onPostLoopWait = vi.fn();
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config,
      defaultAcp: { defaultAcpCommand: process.execPath, config, env: {} },
      connectAcp,
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true,
      maxTurns: 5,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (binding) => { api = binding; },
    });
    const storePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });

    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      await expect(
        tools!.prompt_worker!.execute({
          worker: 'implementer',
          instruction: 'trigger first attach',
        }),
      ).resolves.toMatchObject({
        structuredContent: { status: 'sent', worker: 'implementer' },
      });
      await vi.waitFor(async () => {
        expect(
          (await loadSessionResumeStore(storePath))?.workerFailures?.implementer,
        ).toHaveLength(1);
      });
      const saved = await loadSessionResumeStore(storePath);
      expect(saved?.workers.implementer).toBeUndefined();
      expect(saved?.workerFailures?.implementer).toMatchObject([
          {
            scope: 'worker',
            acpSessionId: 'unconfirmed-first-session',
            stage: 'attach',
            error: 'configuration rejected',
          },
        ]);
      await expect(
        tools!.restart_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/no confirmed current ACP session ID/u);
      await expect(
        tools!.recreate_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/no confirmed current ACP session ID/u);
      expect(failedBridge.loadSession).not.toHaveBeenCalled();
    } finally {
      api?.submit('/exit');
      await session;
    }
  });

  it.each(['before', 'after'] as const)(
    'does not report an initial attach ID as restartable when its Store save fails %s rename',
    async (failurePoint) => {
      stubUnusedControlServer();
      const candidateId = `uncertain-first-session-${failurePoint}`;
      const failedBridge = {
        newSession: vi.fn().mockResolvedValue(candidateId),
        loadSession: vi.fn(),
        promptSession: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
        cancelSession: vi.fn(),
      } as unknown as AcpBridge;
      const connectAcp = vi.fn().mockResolvedValue(failedBridge);
      const persist = sessionResumeStoreModule.saveSessionResumeStore;
      let candidateSaveAttempts = 0;
      vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore')
        .mockImplementation(async (path, store, owner, lease) => {
          if (store.workers.implementer?.acpSessionId === candidateId) {
            candidateSaveAttempts++;
            if (failurePoint === 'after') {
              await persist(path, store, owner, lease);
            }
            throw new Error(`injected ${failurePoint}-rename session ID save failure`);
          }
          return persist(path, store, owner, lease);
        });

      let tools: Parameters<typeof mockCreate>[0]['customTools'];
      mockCreate.mockImplementationOnce(async (options) => {
        tools = options.customTools;
        return {
          agentId: 'agent-test',
          send: mockSend,
          close: mockClose,
          getUsage: createMockConductorGetUsage(),
        };
      });
      mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      const emitted: SessionLogEvent[] = [];
      sessionLogger.subscribe((event) => emitted.push(event));
      const config = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
      };
      const onPostLoopWait = vi.fn();
      let api: OperatorInputBindingApi | undefined;
      const session = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
        ensembleConfig: config,
        defaultAcp: { defaultAcpCommand: process.execPath, config, env: {} },
        connectAcp,
        workerWorktree: {
          path: repoRoot,
          branch: 'ensemble/issue-1',
          issue: TEST_ISSUE,
          inRepo: true,
        },
        permissionPipeline: new PermissionPipeline({}),
        disableGitHubMonitor: true,
        maxTurns: 5,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
        onPostLoopWait,
        sessionLogger,
        bindOperatorInput: (binding) => { api = binding; },
      });
      const storePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });

      try {
        await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
        await tools!.prompt_worker!.execute({
          worker: 'implementer',
          instruction: 'trigger first attach',
        });
        await vi.waitFor(() => {
          expect(emitted.some((event) => event.type === 'worker.failed')).toBe(true);
          expect(
            emitted.some(
              (event) =>
                event.type === 'harness.warning' &&
                event.message.includes('failure history を SessionResumeStore に保存できませんでした'),
            ),
          ).toBe(true);
        });

        const failureEvent = emitted.find(
          (event): event is Extract<SessionLogEvent, { type: 'worker.failed' }> =>
            event.type === 'worker.failed',
        );
        expect(failureEvent?.failure).toMatchObject({
          scope: 'worker',
          failureStage: 'attach',
          acpSessionId: candidateId,
        });
        expect(failureEvent?.failure.error).toContain('save outcome is unknown');
        expect(failureEvent?.failure).not.toHaveProperty('restartSessionId');
        const conductorMessage = formatSessionEventForConductor({
          type: 'worker.failed',
          failure: failureEvent!.failure,
        });
        expect(conductorMessage).toContain(`acpSessionId: ${candidateId}`);
        expect(conductorMessage).not.toContain('restartSessionId');

        expect(candidateSaveAttempts).toBe(1);
        const saved = await loadSessionResumeStore(storePath);
        expect(saved?.workers.implementer?.acpSessionId).toBe(
          failurePoint === 'after' ? candidateId : undefined,
        );
        expect(saved?.workerFailures?.implementer).toBeUndefined();
        expect(failedBridge.promptSession).not.toHaveBeenCalled();
        expect(failedBridge.loadSession).not.toHaveBeenCalled();

        await expect(
          tools!.restart_worker!.execute({ worker: 'implementer' }),
        ).rejects.toThrow();
        await expect(
          tools!.recreate_worker!.execute({ worker: 'implementer' }),
        ).rejects.toThrow();
        expect(connectAcp).toHaveBeenCalledOnce();
        expect(failedBridge.newSession).toHaveBeenCalledOnce();
      } finally {
        api?.submit('/exit');
        await session.catch(() => undefined);
      }
    },
  );

  it('retains failed candidate IDs across repeated recreation and restarts only the current ID', async () => {
    stubUnusedControlServer();
    const original = {
      newSession: vi.fn().mockResolvedValue('original-session'),
      loadSession: vi.fn(),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const configFailed = {
      newSession: vi.fn().mockRejectedValue(
        new AcpSessionConfigOptionError('config option could not be applied', {
          acpSessionId: 'issued-but-unconfigured-session',
        }),
      ),
      loadSession: vi.fn(),
      promptSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const bootstrapFailed = {
      newSession: vi.fn().mockResolvedValue('bootstrap-failed-session'),
      loadSession: vi.fn(),
      promptSession: vi.fn().mockRejectedValue(new Error('bootstrap failed')),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const recreated = {
      newSession: vi.fn().mockResolvedValue('current-session-3'),
      promptSession: vi.fn()
        .mockResolvedValueOnce({
          stopReason: 'end_turn',
          responseText: 'handoff report',
        })
        .mockRejectedValueOnce(new Error('ordinary prompt failed')),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const restarted = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn()
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(configFailed)
      .mockResolvedValueOnce(bootstrapFailed)
      .mockResolvedValueOnce(recreated)
      .mockResolvedValueOnce(restarted);
    const recreationSnapshots: SessionResumeStore[] = [];
    const persistResumeStore = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore')
      .mockImplementation(async (path, store, owner, lease) => {
        const worker = store.workers.implementer;
        if (
          worker?.acpSessionId === 'current-session-3' &&
          worker.generations?.some(
            (generation) => generation.nextSessionId === 'current-session-3',
          )
        ) {
          recreationSnapshots.push(structuredClone(store));
        }
        return persistResumeStore(path, store, owner, lease);
      });
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const onPostLoopWait = vi.fn();
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp,
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (binding) => { api = binding; },
    });
    const storePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });

    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      await expect(
        tools!.recreate_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/config option could not be applied/u);
      let saved = await loadSessionResumeStore(storePath);
      expect(saved?.workers.implementer?.acpSessionId).toBe('original-session');
      expect(saved?.workerFailures?.implementer).toMatchObject([
        {
          scope: 'recreate',
          acpSessionId: 'issued-but-unconfigured-session',
          restartSessionId: 'original-session',
          stage: 'attach',
        },
      ]);

      await expect(
        tools!.recreate_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/bootstrap failed/u);
      saved = await loadSessionResumeStore(storePath);
      expect(saved?.workers.implementer?.acpSessionId).toBe('original-session');
      expect(saved?.workerFailures?.implementer).toMatchObject([
        {
          scope: 'recreate',
          acpSessionId: 'issued-but-unconfigured-session',
          restartSessionId: 'original-session',
          stage: 'attach',
        },
        {
          scope: 'recreate',
          acpSessionId: 'bootstrap-failed-session',
          restartSessionId: 'original-session',
          stage: 'init',
        },
      ]);

      await tools!.recreate_worker!.execute({ worker: 'implementer' });
      saved = await loadSessionResumeStore(storePath);
      expect(recreationSnapshots).toHaveLength(1);
      expect(recreationSnapshots[0]).toMatchObject({
        workers: {
          implementer: {
            acpSessionId: 'current-session-3',
            generations: [
              {
                acpSessionId: 'original-session',
                nextSessionId: 'current-session-3',
                reason: 'explicit',
              },
            ],
          },
        },
        workerFailures: {
          implementer: [
            {
              acpSessionId: 'issued-but-unconfigured-session',
              restartSessionId: 'original-session',
              error: 'config option could not be applied',
            },
            {
              acpSessionId: 'bootstrap-failed-session',
              restartSessionId: 'original-session',
              error: 'bootstrap failed',
            },
          ],
        },
      });
      expect(saved?.workers.implementer?.acpSessionId).toBe('current-session-3');
      expect(saved?.workers.implementer?.generations).toMatchObject([
        {
          acpSessionId: 'original-session',
          nextSessionId: 'current-session-3',
          reason: 'explicit',
        },
      ]);
      expect(saved?.workerFailures?.implementer).toMatchObject([
        {
          scope: 'recreate',
          acpSessionId: 'issued-but-unconfigured-session',
          restartSessionId: 'original-session',
          stage: 'attach',
          error: 'config option could not be applied',
        },
        {
          scope: 'recreate',
          acpSessionId: 'bootstrap-failed-session',
          restartSessionId: 'original-session',
          stage: 'init',
          error: 'bootstrap failed',
        },
      ]);

      const handoff = await tools!.inspect_worker_handoff!.execute({
        worker: 'implementer',
      });
      const handoffToken = JSON.stringify(handoff).match(
        /Confirmation token: ([a-f0-9-]+)/u,
      )?.[1];
      expect(handoffToken).toBeDefined();
      await tools!.confirm_worker_handoff!.execute({
        worker: 'implementer',
        token: handoffToken,
      });
      await tools!.prompt_worker!.execute({
        worker: 'implementer',
        instruction: 'run one ordinary prompt',
      });
      await vi.waitFor(async () => {
        const current = await loadSessionResumeStore(storePath);
        expect(current?.workerFailures?.implementer).toHaveLength(3);
      });
      saved = await loadSessionResumeStore(storePath);
      expect(saved?.workerFailures?.implementer?.[2]).toMatchObject({
        scope: 'round',
        acpSessionId: 'current-session-3',
        restartSessionId: 'current-session-3',
        stage: 'round',
        error: 'ordinary prompt failed',
      });
      const status = await tools!.list_workers!.execute({});
      expect(status.structuredContent).toMatchObject({
        workerFailureCount: 2,
        workers: [{ name: 'implementer', state: 'idle' }],
      });

      await tools!.restart_worker!.execute({ worker: 'implementer' });
      expect(restarted.loadSession).toHaveBeenCalledWith(
        'current-session-3',
        repoRoot,
        expect.any(Function),
      );
      expect(restarted.newSession).not.toHaveBeenCalled();
      expect(original.loadSession).not.toHaveBeenCalled();
      expect(configFailed.loadSession).not.toHaveBeenCalled();
      expect(bootstrapFailed.loadSession).not.toHaveBeenCalled();
    } finally {
      api?.submit('/exit');
      await session;
    }
  });

  it('logs and notifies when failure history cannot be saved, then blocks session changes', async () => {
    stubUnusedControlServer();
    const original = {
      newSession: vi.fn().mockResolvedValue('saved-current-session'),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const failedCandidate = {
      newSession: vi.fn().mockRejectedValue(
        new AcpSessionConfigOptionError('configuration rejected', {
          acpSessionId: 'issued-candidate-session',
        }),
      ),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn()
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(failedCandidate);
    const persist = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore')
      .mockImplementation(async (path, store, owner, lease) => {
        if (store.workerFailures?.implementer?.length) {
          throw new Error('injected failure-history save error');
        }
        return persist(path, store, owner, lease);
      });
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const emitted: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => emitted.push(event));
    const onPostLoopWait = vi.fn();
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp,
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      sessionLogger,
      bindOperatorInput: (binding) => { api = binding; },
    });
    const storePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });

    try {
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      await expect(
        tools!.recreate_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/configuration rejected/u);
      expect(failedCandidate.close).toHaveBeenCalledOnce();
      expect((await loadSessionResumeStore(storePath))?.workers.implementer).toMatchObject({
        acpSessionId: 'saved-current-session',
      });
      expect(
        (await loadSessionResumeStore(storePath))?.workerFailures?.implementer,
      ).toBeUndefined();
      expect(
        emitted.some(
          (event) =>
            event.type === 'worker.failed' &&
            event.failure.scope === 'recreate' &&
            event.failure.acpSessionId === 'issued-candidate-session',
        ),
      ).toBe(true);
      expect(
        emitted.some(
          (event) =>
            event.type === 'harness.warning' &&
            event.message.includes('failure history を SessionResumeStore に保存できませんでした') &&
            event.message.includes('failure log は best effort'),
        ),
      ).toBe(true);
      await expect(
        tools!.restart_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/save outcome is unknown/u);
      await expect(
        tools!.recreate_worker!.execute({ worker: 'implementer' }),
      ).rejects.toThrow(/save outcome is unknown/u);
      expect(connectAcp).toHaveBeenCalledTimes(2);
    } finally {
      api?.submit('/exit');
      await session.catch(() => undefined);
    }
  });

  it('retains ownership while a delayed worker recreation finishes after /close', async () => {
    stubUnusedControlServer();
    const candidateGate = createDeferred<AcpBridge>();
    const oldBridge = {
      newSession: vi.fn().mockResolvedValue('original-worker'),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'ready' }),
      close: vi.fn().mockResolvedValue(undefined), cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const candidate = {
      newSession: vi.fn().mockResolvedValue('replacement-worker'),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'ready' }),
      close: vi.fn().mockRejectedValue(new Error('late candidate close failed')), cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const connect = vi.fn().mockResolvedValueOnce(oldBridge).mockImplementationOnce(() => candidateGate.promise);
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
    let api: OperatorInputBindingApi | undefined;
    const postLoopWait = vi.fn();
    const options = {
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      defaultAcp: { defaultAcpCommand: process.execPath }, connectAcp: connect,
      disableGitHubMonitor: true, maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true, onPostLoopWait: postLoopWait,
      bindOperatorInput: (binding: OperatorInputBindingApi) => { api = binding; },
    };
    const session = runConductorSession(options);
    await vi.waitFor(() => expect(postLoopWait).toHaveBeenCalledOnce());
    const recreation = tools!.recreate_worker!.execute({ worker: 'implementer' });
    const recreationResult = recreation.catch((error: unknown) => error);
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    const shutdownStarted = Date.now();
    api!.submit('/close');
    await expect(session).rejects.toThrow(/restart the owning process/);
    expect(Date.now() - shutdownStarted).toBeLessThan(2_000);
    const resumeOptions = { ...options, resumeAgentId: 'agent-test' };
    await expect(runConductorSession(resumeOptions)).rejects.toThrow(/another process/);
    const path = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
    await expect(SessionOwnership.acquire(path)).rejects.toThrow(/restart it/);
    await expect(SessionOwnership.acquireProvider(path)).rejects.toThrow(/restart it/);
    candidateGate.resolve(candidate);
    expect(await recreationResult).toBeInstanceOf(Error);
    expect(candidate.newSession).toHaveBeenCalledOnce();
    expect(candidate.promptSession).not.toHaveBeenCalled();
    expect(candidate.close).toHaveBeenCalledOnce();
    await expect(runConductorSession(resumeOptions)).rejects.toThrow(/another process/);
  });

  it('does not resume from a valid path-hash store', async () => {
    stubUnusedControlServer();
    const agentId = 'resume-legacy-cli-version';
    const legacyStore = JSON.parse(
      await readFile(
        new URL(
          '../../test/fixtures/session-resume-store-v1-legacy.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as SessionResumeStore;
    const resumeStorePath = resolveEnsemblePaths({ repoRoot })
      .legacyHashSessionResumeStorePath(agentId);
    const slugResumeStorePath = resolveEnsemblePaths({ repoRoot })
      .canonicalSessionResumeStorePath(TEST_ISSUE.url, agentId);
    await saveSessionResumeStore(resumeStorePath, {
      ...legacyStore,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const legacySourceBeforeResume = await readFile(resumeStorePath);
    await expect(
      runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        resumeAgentId: agentId,
        cliPackageVersion: '0.21.0-current',
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
      }),
    ).rejects.toThrow(SessionResumeStoreNotFoundError);
    await expect(loadSessionResumeStore(slugResumeStorePath)).resolves.toBeUndefined();
    await expect(readFile(resumeStorePath)).resolves.toEqual(
      legacySourceBeforeResume,
    );
  });

  it('resumes from the canonical slug store and flushes it without rewriting the stale hash copy', async () => {
    const agentId = 'resume-canonical-slug';
    const paths = resolveEnsemblePaths({ repoRoot });
    const hashPath = paths.legacyHashSessionResumeStorePath(agentId);
    const slugPath = paths.canonicalSessionResumeStorePath(
      TEST_ISSUE.url,
      agentId,
    );
    const hashStore = {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      openQuestions: [],
      sequence: 0,
      workers: {},
      lifecycle: 'closed' as const,
      updatedAt: 100,
    };
    await saveSessionResumeStore(hashPath, hashStore);
    const staleHashStore = await loadSessionResumeStore(hashPath);
    await saveSessionResumeStore(slugPath, {
      ...hashStore,
      lifecycle: 'exited',
      updatedAt: 1,
    });

    mockResume.mockImplementationOnce(async () => {
      await expect(loadSessionResumeStore(slugPath)).resolves.toMatchObject({
        lifecycle: 'unknown',
        harnessPhase: 'running',
        updatedAt: expect.any(Number),
      });
      await expect(loadSessionResumeStore(hashPath)).resolves.toEqual(
        staleHashStore,
      );
      throw new Error('stop after canonical store flush');
    });

    await expect(
      runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        resumeAgentId: agentId,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
      }),
    ).rejects.toThrow('stop after canonical store flush');
  });

  it('emits ACP-only worker totals after init and mixed-source rounds', async () => {
    let tools: ConductorAgentCreateOptions['customTools'];
    let api: OperatorInputBindingApi | undefined;
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'ready' });
    const events: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    sessionLogger.subscribe((event) => events.push(event));
    const bridge = {
      newSession: vi.fn().mockResolvedValue('worker-session'),
      promptSession: vi.fn(async (_id: string, prompt: string) => {
        if (prompt === 'estimated') return { stopReason: 'end_turn', responseText: 'estimated text' };
        if (prompt === 'measured') return { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 6 } };
        return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 0 } };
      }),
      cancelSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'worker', kind: 'implementer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      connectAcp: vi.fn().mockResolvedValue(bridge), permissionPipeline: new PermissionPipeline({}),
      disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true,
      registerProcessSignalHandlers: false, waitForOperatorExit: true, maxTurns: 50,
      sessionLogger, bindOperatorInput: (binding) => { api = binding; },
    });
    const rounds = () => events.filter((event): event is Extract<SessionLogEvent, { type: 'worker.round' }> => event.type === 'worker.round');
    try {
      await vi.waitFor(() => { expect(api).toBeDefined(); expect(tools).toBeDefined(); expect(rounds()).toHaveLength(1); });
      expect(rounds()[0]).toMatchObject({ dispatch: { source: 'harness' }, acpTokenTotals: { inputTokens: 100, outputTokens: 0 } });
      await tools!.prompt_worker!.execute({ worker: 'worker', instruction: 'estimated' });
      await vi.waitFor(() => expect(rounds()).toHaveLength(2));
      expect(rounds()[1]?.acpTokenTotals).toEqual({ inputTokens: 100, outputTokens: 0 });
      await tools!.prompt_worker!.execute({ worker: 'worker', instruction: 'measured' });
      await vi.waitFor(() => expect(rounds()).toHaveLength(3));
      expect(rounds()[2]?.acpTokenTotals).toEqual({ inputTokens: 150, outputTokens: 6 });
    } finally {
      api?.submit('/exit');
      await session;
    }
  });

  it('observes real worker rounds, permissions and failure through operator listing', async () => {
    const { createListOperatorSessionsTool } = await import('../../../operator-agent/src/tools/list-operator-sessions-tool.js');
    const { createOperatorWatchPool } = await import('../../../operator-agent/src/watch/operator-watch-pool.js');
    const { createOperatorDispatchQueue } = await import('../../../operator-agent/src/dispatch/operator-dispatch.js');
    const { evaluateOperatorIdleCandidate } = await import('../../../operator-agent/src/dispatch/operator-idle-candidates.js');
    let tools: ConductorAgentCreateOptions['customTools'];
    let api: OperatorInputBindingApi | undefined;
    const pipeline = new PermissionPipeline({});
    const roundA = createDeferred<{ stopReason: string }>();
    const roundB = createDeferred<{ stopReason: string }>();
    const failingRound = createDeferred<{ stopReason: string }>();
    const secondFailingRound = createDeferred<{ stopReason: string }>();
    const thirdFailingRound = createDeferred<{ stopReason: string }>();
    const failureNotificationGate = createDeferred<void>();
    const secondFailureNotificationGate = createDeferred<void>();
    const failureSendGate = createDeferred<void>();
    const secondFailureSendGate = createDeferred<void>();
    const thirdFailureSendGate = createDeferred<void>();
    const cancel = vi.fn().mockResolvedValue(undefined);
    let failureBlocked = false;
    let secondFailureBlocked = false;
    let failureSendStarted = false;
    let failureNotifications = 0;
    let failureSends = 0;
    const originalSubscribe = ConductorInbox.prototype.subscribe;
    vi.spyOn(ConductorInbox.prototype, 'subscribe').mockImplementation(function (listener) {
      return originalSubscribe.call(this, async (message) => {
        if (message.type === 'worker.failed') {
          if (++failureNotifications === 1) { failureBlocked = true; await failureNotificationGate.promise; }
          else { secondFailureBlocked = true; await secondFailureNotificationGate.promise; }
        }
        return listener(message);
      });
    });
    mockCreate.mockImplementationOnce(async (options) => {
      tools = options.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, cancel, getUsage: createMockConductorGetUsage() };
    });
    mockResume.mockImplementation(async () => ({ agentId: 'agent-test', send: mockSend, close: mockClose, cancel, getUsage: createMockConductorGetUsage() }));
    mockSend.mockImplementation(async (message: string) => {
      if (message.includes('worker.failed') || message.includes('worker.round.failed')) {
        failureSends++;
        if (failureSends === 1) {
          failureSendStarted = true;
          await failureSendGate.promise;
          return { runId: 'failed-send', status: 'error', error: { message: 'synthetic send failure' } };
        }
        if (failureSends === 2) {
          await secondFailureSendGate.promise;
          return { runId: 'recovered-send', status: 'finished', result: 'done' };
        }
        if (failureSends === 3) {
          await thirdFailureSendGate.promise;
          return { runId: 'interrupted-send', status: 'cancelled' };
        }
      }
      return { runId: 'run', status: 'finished', result: 'done' };
    });
    const permissions = new Map<string, PermissionHandler>();
    let connection = 0;
    const connectAcp = vi.fn(async () => {
      const name = ++connection === 1 ? 'a' : 'b';
      return {
        newSession: vi.fn().mockResolvedValue(`session-${name}`),
        promptSession: vi.fn(async (_id: string, prompt: string, options?: { permissionHandler?: PermissionHandler }) => {
          if (prompt === 'round-a') { permissions.set('a', options!.permissionHandler!); return roundA.promise; }
          if (prompt === 'round-b') return roundB.promise;
          if (prompt === 'round-fail') { await failingRound.promise; throw new Error('worker failed'); }
          if (prompt === 'round-fail-2') { await secondFailingRound.promise; throw new Error('second worker failed'); }
          if (prompt === 'round-fail-3') { await thirdFailingRound.promise; throw new Error('third worker failed'); }
          return { stopReason: 'end_turn' };
        }),
        cancelSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
      } as unknown as AcpBridge;
    });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'a', kind: 'implementer' }, { name: 'b', kind: 'reviewer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      connectAcp, permissionPipeline: pipeline, registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true, waitForOperatorExit: true, maxTurns: 50,
      continueOnConductorError: true, operatorCanInspectRecovery: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    const userRoot = resolveEnsemblePaths({ repoRoot }).userRoot;
    const list = createListOperatorSessionsTool({ userEnsembleRoot: userRoot });
    const getStatus = async (status: string) => {
      const result = JSON.parse((await list.execute({ includeGithub: false, workStatus: status })).content[0]!.text);
      return result.sessions;
    };
    let pool: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    try {
      await vi.waitFor(() => { expect(api).toBeDefined(); expect(tools).toBeDefined(); });
      await vi.waitFor(async () => expect(await getStatus('waiting')).toHaveLength(1));
      await tools!.prompt_worker!.execute({ worker: 'a', instruction: 'round-a' });
      await tools!.prompt_worker!.execute({ worker: 'b', instruction: 'round-b' });
      await vi.waitFor(() => expect(permissions.has('a')).toBe(true));
      await vi.waitFor(async () => expect(await getStatus('working')).toMatchObject([{ workStatus: { status: 'working', source: 'uds', observedAt: expect.any(Number) } }]));
      const decision = permissions.get('a')!({
        sessionId: 'session-a', toolName: 'Shell', command: 'tmux kill-session -t x',
        options: [
          { optionId: 'fixture-allow', kind: 'allow_once' },
          { optionId: 'fixture-reject', kind: 'reject_once' },
        ],
      });
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(1));
      expect(await getStatus('working')).toHaveLength(1);
      roundB.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(async () => expect(await getStatus('waiting')).toHaveLength(1));
      await tools!.report_session_state!.execute({ statusLine: '作業状況を確認中' });
      pool = await createOperatorWatchPool({ userEnsembleRoot: userRoot, dispatchQueue: createOperatorDispatchQueue() });
      await pool.register('agent-test', { pollIntervalMs: 60_000, debounceMs: 0 });
      await vi.waitFor(async () => {
        await pool!.pollOnce('agent-test');
        expect(pool!.listIdleCandidateObservations()).toHaveLength(1);
      });
      const watchList = createListOperatorSessionsTool({ userEnsembleRoot: userRoot }, (id) => pool!.getLiveStatus(id));
      const watched = JSON.parse((await watchList.execute({ includeGithub: false, workStatus: 'waiting' })).content[0]!.text);
      expect(watched.sessions).toMatchObject([{ workStatus: { status: 'waiting', source: 'uds', observedAt: pool.getLiveStatus('agent-test')!.checkedAt } }]);
      const candidateObservation = pool.listIdleCandidateObservations()[0];
      expect(candidateObservation).toBeDefined();
      const candidate = evaluateOperatorIdleCandidate(candidateObservation!, { idlePhaseThresholdMs: 0, staleRunningThresholdMs: 0 }, candidateObservation!.checkedAt);
      expect(candidate?.kind).toBe('stale_running');
      expect(candidate?.text).toContain('停止・失敗・停滞とは断定せず');
      const pending = pipeline.pending.list()[0]!;
      await tools!.resolve_permission!.execute({ requestId: pending.id, decision: 'allow' });
      await expect(decision).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'fixture-allow' } });
      await vi.waitFor(async () => expect(await getStatus('working')).toHaveLength(1));
      roundA.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(async () => expect(await getStatus('waiting')).toHaveLength(1));
      await tools!.prompt_worker!.execute({ worker: 'a', instruction: 'round-fail' });
      failingRound.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(failureBlocked).toBe(true));
      await vi.waitFor(async () => expect(await getStatus('unknown')).toHaveLength(1));
      expect(await getStatus('waiting')).toHaveLength(0);
      failureNotificationGate.resolve();
      await vi.waitFor(() => expect(failureSendStarted, JSON.stringify(mockSend.mock.calls.map((call) => call[0]))).toBe(true), { timeout: 5000 });
      expect(await getStatus('unknown')).toHaveLength(1);
      failureSendGate.resolve();
      await vi.waitFor(async () => expect(await getStatus('unknown')).toHaveLength(1));
      expect(api!.submit('after worker failure')).toBe(true);
      expect(api!.submit('/reconnect')).toBe(true);
      await vi.waitFor(() => expect(failureSends).toBe(2));
      expect(await getStatus('unknown')).toHaveLength(1);
      expect(mockSend.mock.calls.some(([message]) => message.includes('after worker failure'))).toBe(false);
      const failureMessages = mockSend.mock.calls.map(([message]) => String(message)).filter(message => message.includes('worker.failed') || message.includes('worker.round.failed'));
      expect(failureMessages).toHaveLength(2);
      expect(failureMessages[1]).toContain('worker failed');
      secondFailureSendGate.resolve();
      await vi.waitFor(() => expect(mockSend.mock.calls.some(([message]) => message.includes('after worker failure'))).toBe(true));
      await vi.waitFor(async () => expect(await getStatus('waiting')).toHaveLength(1));
      await tools!.prompt_worker!.execute({ worker: 'b', instruction: 'round-fail-2' });
      secondFailingRound.resolve({ stopReason: 'end_turn' });
      await vi.waitFor(() => expect(secondFailureBlocked).toBe(true));
      secondFailureNotificationGate.resolve();
      await vi.waitFor(() => expect(failureSends).toBe(3));
      expect(api!.submit('interrupt failure notification', { delivery: 'interrupt' })).toBe(true);
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
      thirdFailureSendGate.resolve();
      await vi.waitFor(() => expect(mockSend.mock.calls.some(([message]) => message.includes('interrupt failure notification'))).toBe(true));
      expect(failureSends).toBe(3);
      expect(await getStatus('unknown')).toHaveLength(1);
      api!.submit('/exit');
      const result = await settleWithin(session, 10_000);
      expect(result.stopReason).toBe('completed');
      expect(result.workerFailures).toHaveLength(2);
    } finally {
      failureNotificationGate.resolve(); failureSendGate.resolve();
      secondFailureSendGate.resolve(); thirdFailureSendGate.resolve();
      secondFailureNotificationGate.resolve(); secondFailingRound.resolve({ stopReason: 'end_turn' });
      thirdFailingRound.resolve({ stopReason: 'end_turn' });
      roundA.resolve({ stopReason: 'end_turn' }); roundB.resolve({ stopReason: 'end_turn' });
      pool?.close(); api?.submit('/exit');
      await settleWithin(session, 10_000);
    }
  }, 30_000);

  it('keeps a rejected Issue input inspectable in the live process without sending it', async () => {
    mockSend.mockResolvedValue({ runId: 'initial', status: 'finished', result: 'ready' });
    let api: OperatorInputBindingApi | undefined;
    let rejected: object | undefined;
    const begin = SessionEventQueue.prototype.beginProvisionalRemoval;
    vi.spyOn(SessionEventQueue.prototype, 'beginProvisionalRemoval').mockImplementation(function (events) {
      const transaction = begin.call(this, events);
      const event = events.find(item => item.type === 'operator.message' && item.text === 'unsent vertical input');
      if (event) { rejected = event; Object.assign(event, { invalid: Infinity }); }
      return transaction;
    });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, waitForOperatorExit: true, operatorCanInspectRecovery: true,
      bindOperatorInput: binding => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalled());
      const calls = mockSend.mock.calls.length;
      expect(api!.submit('unsent vertical input')).toBe(true);
      await vi.waitFor(() => {
        expect(rejected).toBeDefined();
        expect(getUnsentAttentionReferences(listUnsentAttention().at(-1)!.id)?.[0]).toBe(rejected);
      });
      const retained = listUnsentAttention().at(-1)!;
      expect(retained).toMatchObject({ workflow: 'issue', outcome: 'not-sent', reason: 'invalid-boundary-before-send' });
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(rejected);
      expect(mockSend).toHaveBeenCalledTimes(calls);
      expect(executeRecoveryInboxCommand(api, '/recovery list').inspection?.text).toContain(retained.id);
      expect(executeRecoveryInboxCommand(api, `/recovery held-show ${retained.id}`, { canDisplaySensitiveContent: true }).inspection?.text).toContain('unsent vertical input');
      expect(api!.submit('later vertical input')).toBe(true);
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(calls + 1));
      expect(String(mockSend.mock.calls.at(-1)?.[0])).toContain('later vertical input');
      expect(String(mockSend.mock.calls.at(-1)?.[0])).not.toContain('unsent vertical input');
    } finally {
      api?.submit('/exit');
      await settleWithin(session, 10_000);
    }
  }, 30_000);

  it.each(['not-installed', 'installed', 'indeterminate'] as const)(
    'inspects the lifecycle-owned batch after a %s snapshot commit exception', async (location) => {
      let api: OperatorInputBindingApi | undefined;
      const originalCommit = ConductorRecoveryInbox.prototype.commit;
      vi.spyOn(ConductorRecoveryInbox.prototype, 'commit').mockImplementation(function (...args) {
        if (location === 'not-installed') return undefined;
        originalCommit.apply(this, args);
        throw new Error('private snapshot failure');
      });
      if (location === 'indeterminate') {
        vi.spyOn(ConductorRecoveryInbox.prototype, 'getCommittedReservation').mockImplementation(() => { throw new Error('private lookup failure'); });
      }
      let originalSends = 0;
      const recoveryResult = createDeferred<{ runId: string; status: 'finished'; result: string }>();
      mockSend.mockImplementation(async (message: string) => {
        if (message.includes('private original input')) {
          if (++originalSends === 1) return { runId: 'failed', status: 'error', error: { message: 'private provider failure' } };
          return recoveryResult.promise;
        }
        return { runId: 'ready', status: 'finished', result: 'ready' };
      });
      const begin = vi.spyOn(ConductorDispatchLifecycle.prototype, 'beginNormalSend');
      const session = runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
        permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
        disableGitHubMonitor: true, waitForOperatorExit: true, continueOnConductorError: true,
        operatorCanInspectRecovery: true, bindOperatorInput: binding => { api = binding; },
      });
      try {
        await vi.waitFor(() => { expect(api).toBeDefined(); expect(mockSend).toHaveBeenCalled(); });
        expect(api!.submit('private original input')).toBe(true);
        await vi.waitFor(() => expect(api!.listRetainedRecoveryBatches?.()).toHaveLength(1));
        const summary = api!.listRetainedRecoveryBatches!()[0]!;
        expect(summary).toMatchObject({ id: expect.stringMatching(/^batch-recovery-\d+$/), batchId: expect.stringMatching(/^normal-/), attemptId: expect.any(String), snapshotLocation: location, itemIds: [expect.any(String)], eventTypes: ['operator.message'] });
        const lifecycle = begin.mock.instances.at(-1)!;
        const core = () => (lifecycle as unknown as { coreState: { durableInbox: { batches: Array<{ id: string; selectedMembers?: unknown[] }>; budget: unknown; stopGates: unknown } } }).coreState;
        const owner = core().durableInbox.batches.find(batch => batch.id === summary.batchId)!;
        const members = owner.selectedMembers;
        const beforeInspection = structuredClone(core());
        const listed = executeRecoveryInboxCommand(api, '/recovery list').inspection!.text;
        expect(listed).toContain(summary.id);
        expect(listed).toContain(summary.batchId);
        expect(listed).toContain(summary.attemptId);
        expect(listed).toContain(summary.itemIds[0]);
        expect(listed).toContain(location);
        expect(listed).not.toContain('private original input');
        expect(listed).not.toContain('private snapshot failure');
        const hidden = executeRecoveryInboxCommand(api, `/recovery show ${summary.id}`).inspection!;
        expect(hidden.text).not.toContain('private original input');
        const shown = executeRecoveryInboxCommand(api, `/recovery show ${summary.id}`, { canDisplaySensitiveContent: true }).inspection!;
        expect(shown.sensitive).toBe(true);
        expect(shown.text).toContain('private original input');
        expect(shown.text).not.toContain('private provider failure');
        expect(shown.text).not.toContain('private snapshot failure');
        expect(core()).toEqual(beforeInspection);
        expect(core().durableInbox.batches.find(batch => batch.id === summary.batchId)?.selectedMembers).toBe(members);
        expect(executeRecoveryInboxCommand(api, `/recovery clear ${summary.id}`).inspection!.text).toContain('配送確認や gate の解除も行いません');
        expect(api!.listRetainedRecoveryBatches!()).toEqual([]);
        const installed = api!.listRecoverySnapshots!();
        if (location !== 'not-installed') expect(installed).toHaveLength(1);
        else expect(installed).toHaveLength(0);
        expect(core()).toEqual(beforeInspection);
        expect(core().durableInbox.batches.find(batch => batch.id === summary.batchId)?.selectedMembers).toBe(members);
        expect(api!.submit('later input')).toBe(true);
        expect(api!.submit('/reconnect')).toBe(true);
        await vi.waitFor(() => expect(originalSends).toBe(2));
        // An installed snapshot is a capacity occupant, not the retry source.
        // Recovery proceeds while that snapshot is still present.
        if (installed.length) {
          expect(api!.listRecoverySnapshots!()).toHaveLength(1);
          expect(executeRecoveryInboxCommand(api, `/recovery clear ${installed[0]!.recoveryId}`).handled).toBe(true);
        }
        expect(begin.mock.calls.at(-1)?.[4]).toBe(summary.batchId);
        expect(core().durableInbox.batches.find(batch => batch.id === summary.batchId)?.selectedMembers).toBe(members);
        expect(mockSend.mock.calls.some(([message]) => String(message).includes('later input'))).toBe(false);
        recoveryResult.resolve({ runId: 'recovered', status: 'finished', result: 'done' });
        await vi.waitFor(() => expect(mockSend.mock.calls.some(([message]) => String(message).includes('later input'))).toBe(true));
        const relevant = mockSend.mock.calls.map(([message]) => String(message)).filter(message => message.includes('private original input') || message.includes('later input'));
        expect(relevant.map(message => message.includes('private original input') ? 'original' : 'later')).toEqual(['original', 'original', 'later']);
        expect(core().durableInbox.batches.some(batch => batch.id === summary.batchId)).toBe(false);
      } finally {
        recoveryResult.resolve({ runId: 'recovered', status: 'finished', result: 'done' });
        api?.submit('/exit');
        await settleWithin(session, 10_000);
      }
    }, 30_000,
  );

  it('recovers successive failed batches before later input in an Issue session', async () => {
    let api: OperatorInputBindingApi | undefined;
    const seen = new Map<string, number>();
    mockSend.mockImplementation(async (message: string) => {
      const key = ['first failure', 'second failure'].find(text => message.includes(text));
      if (key) {
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        if (count === 1) return { runId: `failed-${key}`, status: 'error', error: { message: 'synthetic failure' } };
      }
      return { runId: 'ready', status: 'finished', result: 'ready' };
    });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, disableGitHubMonitor: true,
      waitForOperatorExit: true, continueOnConductorError: true,
      operatorCanInspectRecovery: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalled());
      expect(api!.submit('first failure')).toBe(true);
      await vi.waitFor(() => expect(seen.get('first failure')).toBe(1));
      await vi.waitFor(() => expect(api!.listRecoverySnapshots!()).toHaveLength(1));
      const first = api!.listRecoverySnapshots!()[0]!.recoveryId;
      expect(api!.submit('second failure')).toBe(true);
      expect(seen.get('second failure')).toBeUndefined();
      expect(api!.submit('/reconnect')).toBe(true);
      await vi.waitFor(() => expect(seen.get('first failure')).toBe(2));
      await vi.waitFor(() => expect(seen.get('second failure')).toBe(1));
      await vi.waitFor(() => expect(api!.listRecoverySnapshots!()).toHaveLength(2));
      const second = api!.listRecoverySnapshots!()[1]!.recoveryId;
      expect(second).not.toBe(first);
      const list = executeRecoveryInboxCommand(api, '/recovery list').inspection!.text;
      expect(list).toContain(first);
      expect(list).toContain(second);
      expect(executeRecoveryInboxCommand(api, `/recovery show ${first}`, { canDisplaySensitiveContent: true }).inspection!.text).toContain('first failure');
      expect(executeRecoveryInboxCommand(api, `/recovery show ${second}`, { canDisplaySensitiveContent: true }).inspection!.text).toContain('second failure');
      expect(api!.submit('/reconnect')).toBe(true);
      await vi.waitFor(() => expect(seen.get('second failure')).toBe(2));
      const relevant = mockSend.mock.calls.map(([message]) => String(message)).filter(message => message.includes('first failure') || message.includes('second failure'));
      expect(relevant.map(message => message.includes('first failure') ? 'first' : 'second')).toEqual(['first', 'first', 'second', 'second']);
    } finally {
      api?.submit('/exit');
      await settleWithin(session, 10_000);
    }
  }, 30_000);

  it('resumes migrated Issue data and ignores path-hash sidecars', async () => {
    const agentId = 'resume-hash-location-snapshot';
    const paths = resolveEnsemblePaths({ repoRoot });
    const hashPath = paths.legacyHashSessionResumeStorePath(agentId);
    const slugOpenQuestionsPath = paths.canonicalOpenQuestionsPath(
      TEST_ISSUE.url,
      agentId,
    );
    const hashOpenQuestionsPath = paths.legacyHashOpenQuestionsPath(agentId);
    // The resumed backend reports its provider session ID separately from the
    // harness conductorAgentId used by the ResumeStore and question snapshot.
    const slugSessionStatePath = paths.canonicalSessionStatePath(
      TEST_ISSUE.url,
      'agent-test',
    );
    const hashSessionStatePath = paths.legacyHashSessionStatePath('agent-test');
    const migratedResumeStore = {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      openQuestions: [],
      sequence: 0,
      workers: {},
      updatedAt: 1,
    };
    await saveSessionResumeStore(hashPath, migratedResumeStore);
    const hashResumeStoreBeforeResume = await readFile(hashPath);
    await saveSessionResumeStore(
      paths.canonicalSessionResumeStorePath(TEST_ISSUE.url, agentId),
      migratedResumeStore,
    );
    const writeQuestionSnapshot = async (path: string, id: string, text: string) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(
        path,
        [
          'version: 1',
          'sequence: 2',
          'openQuestions:',
          `  - id: ${id}`,
          `    question: ${JSON.stringify(text)}`,
          '    responseType: text',
          '    source: conductor',
          '    status: open',
          '    askedAt: 1',
          '',
        ].join('\n'),
        'utf8',
      );
    };
    await writeQuestionSnapshot(
      slugOpenQuestionsPath,
      'inq-1',
      'orphan slug question',
    );
    await writeQuestionSnapshot(
      hashOpenQuestionsPath,
      'inq-2',
      'selected hash question',
    );
    const writeSessionState = async (path: string, statusLine: string) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(
        path,
        [
          'version: 2',
          'current:',
          `  statusLine: ${JSON.stringify(statusLine)}`,
          '  reportedAt: 2',
          'history: []',
          '',
        ].join('\n'),
        'utf8',
      );
    };
    await writeSessionState(slugSessionStatePath, 'existing slug status');
    await writeSessionState(hashSessionStatePath, 'selected hash status');
    const slugQuestionsBeforeResume = await readFile(slugOpenQuestionsPath);
    const hashQuestionsBeforeResume = await readFile(hashOpenQuestionsPath);
    const slugStateBeforeResume = await readFile(slugSessionStatePath);
    const hashStateBeforeResume = await readFile(hashSessionStatePath);

    let restoredAtBinding: ReturnType<OperatorInputBindingApi['getContext']>['openQuestions'] = [];
    let observation:
      | {
          openQuestions: Array<{ id: string; question: string }>;
          sessionState?: { current: { statusLine: string } };
          workStatus?: string;
        }
      | undefined;
    mockSend.mockImplementationOnce(async () => {
      const selectedStore = await loadSessionResumeStore(
        paths.canonicalSessionResumeStorePath(TEST_ISSUE.url, agentId),
      );
      expect(selectedStore?.harnessSocketPath).toBeTruthy();
      observation = await sendOpenQuestionControlRequest<NonNullable<typeof observation>>(
        selectedStore!.harnessSocketPath!,
        { method: OPEN_QUESTION_CONTROL_METHODS.observe },
      );
      return {
        runId: 'run-hash-location-snapshot',
        status: 'finished',
        result: 'snapshot restored',
      };
    });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: agentId,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      bindOperatorInput: (api) => {
        restoredAtBinding = api.getContext().openQuestions;
        api.submit('inspect the restored snapshot');
      },
    });

    expect(restoredAtBinding).toEqual([
      expect.objectContaining({
        id: 'inq-1',
        question: 'orphan slug question',
      }),
    ]);
    expect(observation?.workStatus).toBe('unknown');
    expect(observation?.openQuestions).toEqual([
      expect.objectContaining({
        id: 'inq-1',
        question: 'orphan slug question',
      }),
    ]);
    expect(observation?.sessionState?.current.statusLine).toBe(
      'existing slug status',
    );
    await expect(readFile(hashPath)).resolves.toEqual(
      hashResumeStoreBeforeResume,
    );
    await expect(readFile(slugOpenQuestionsPath)).resolves.toEqual(
      slugQuestionsBeforeResume,
    );
    await expect(readFile(hashOpenQuestionsPath)).resolves.toEqual(
      hashQuestionsBeforeResume,
    );
    await expect(readFile(slugSessionStatePath)).resolves.toEqual(
      slugStateBeforeResume,
    );
    await expect(readFile(hashSessionStatePath)).resolves.toEqual(
      hashStateBeforeResume,
    );
  });

  it.each(['user-path-hash', 'project-legacy'] as const)(
    'does not resume from %s ResumeStore or sidecars',
    async (location) => {
      const paths = resolveEnsemblePaths({ repoRoot });
      const agentId = `resume-ignore-${location}`;
      const sourceStorePath =
        location === 'user-path-hash'
          ? paths.legacyHashSessionResumeStorePath(agentId)
          : paths.legacySessionResumeStorePath(agentId);
      const sourceQuestionsPath =
        location === 'user-path-hash'
          ? paths.legacyHashOpenQuestionsPath(agentId)
          : paths.legacyOpenQuestionsPath(agentId);
      const sourceStatePath =
        location === 'user-path-hash'
          ? paths.legacyHashSessionStatePath(agentId)
          : paths.legacySessionStatePath(agentId);
      const canonicalStorePath = paths.canonicalSessionResumeStorePath(
        TEST_ISSUE.url,
        agentId,
      );
      const canonicalQuestionsPath = paths.canonicalOpenQuestionsPath(
        TEST_ISSUE.url,
        agentId,
      );
      const canonicalStatePath = paths.canonicalSessionStatePath(
        TEST_ISSUE.url,
        agentId,
      );
      await saveSessionResumeStore(sourceStorePath, {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        lifecycle: 'closed',
        updatedAt: 1,
      });
      await mkdir(dirname(sourceQuestionsPath), { recursive: true });
      await writeFile(
        sourceQuestionsPath,
        'version: 1\nsequence: 2\nopenQuestions: []\n',
        'utf8',
      );
      await mkdir(dirname(sourceStatePath), { recursive: true });
      await writeFile(
        sourceStatePath,
        'version: 2\ncurrent:\n  statusLine: legacy\n  reportedAt: 2\nhistory: []\n',
        'utf8',
      );
      const sourceStoreBefore = await readFile(sourceStorePath);
      const sourceQuestionsBefore = await readFile(sourceQuestionsPath);
      const sourceStateBefore = await readFile(sourceStatePath);

      await expect(
        runConductorSession({
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile: { workers: [] },
          resumeAgentId: agentId,
          permissionPipeline: new PermissionPipeline({}),
          registerProcessSignalHandlers: false,
        }),
      ).rejects.toThrow(SessionResumeStoreNotFoundError);
      expect(mockResume).not.toHaveBeenCalled();
      await expect(readFile(sourceStorePath)).resolves.toEqual(sourceStoreBefore);
      await expect(readFile(sourceQuestionsPath)).resolves.toEqual(
        sourceQuestionsBefore,
      );
      await expect(readFile(sourceStatePath)).resolves.toEqual(sourceStateBefore);
      await expect(loadSessionResumeStore(canonicalStorePath)).resolves.toBeUndefined();
      await expect(loadOpenQuestionsStore(canonicalQuestionsPath)).resolves.toBeUndefined();
      await expect(loadSessionStateStore(canonicalStatePath)).resolves.toBeUndefined();
    },
  );

  it('continues a slug resume after its first harness socket flush fails without exposing a stale hash endpoint', async () => {
    const agentId = 'resume-slug-first-socket-flush-failure';
    const paths = resolveEnsemblePaths({ repoRoot });
    const hashPath = paths.legacyHashSessionResumeStorePath(agentId);
    const slugPath = paths.canonicalSessionResumeStorePath(
      TEST_ISSUE.url,
      agentId,
    );
    const hashStore = {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      openQuestions: [],
      sequence: 0,
      workers: {},
      lifecycle: 'closed' as const,
      updatedAt: 100,
    };
    await saveSessionResumeStore(hashPath, hashStore);
    const staleHashStore = await loadSessionResumeStore(hashPath);
    await saveSessionResumeStore(slugPath, {
      ...hashStore,
      lifecycle: 'closed',
      updatedAt: 101,
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const persistResumeStore = sessionResumeStoreModule.saveSessionResumeStore;
    let firstSocketFlush: {
      path: string;
      storeHadSocket: boolean;
      selectedStoreBeforeFlushHadSocket: boolean;
    } | undefined;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(
      async (path, resumeStore, owner, lease) => {
        if (!firstSocketFlush && resumeStore.harnessSocketPath) {
          const selectedBeforeFlush = await loadSessionResumeStore(path);
          const previousHash = await loadSessionResumeStore(hashPath);
          firstSocketFlush = {
            path,
            storeHadSocket: true,
            selectedStoreBeforeFlushHadSocket:
              selectedBeforeFlush?.harnessSocketPath !== undefined,
          };
          expect(previousHash).toEqual(staleHashStore);
          throw new Error('simulated first slug socket flush failure');
        }
        await persistResumeStore(path, resumeStore, owner, lease);
      },
    );
    mockSend.mockResolvedValueOnce({
      runId: 'run-slug-socket-flush-failure',
      status: 'finished',
      result: 'continued after the socket flush warning',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: agentId,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(firstSocketFlush).toEqual({
      path: slugPath,
      storeHadSocket: true,
      selectedStoreBeforeFlushHadSocket: false,
    });
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('simulated first slug socket flush failure'),
      ),
    ).toBe(true);
    await expect(loadSessionResumeStore(hashPath)).resolves.toEqual(
      staleHashStore,
    );
  });

  it('resumes with the current backend and reports a saved backend change', async () => {
    const agentId = 'resume-backend-mismatch';
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        conductorBackend: 'pi',
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        cursorBootstrapComplete: true,
        updatedAt: 0,
      },
    );

    stubUnusedControlServer();
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockSend.mockResolvedValue({
      runId: 'run-current-backend-resume',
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
      resumeAgentId: agentId,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(result.stopReason).toBe('completed');
    expect(mockResume).toHaveBeenCalledOnce();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockCreateCursorSdkConductorAgentFactory).toHaveBeenCalled();
    expect(mockCreatePiConductorAgentFactory).not.toHaveBeenCalled();
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('保存時の conductor backend は pi'),
      ),
    ).toBe(true);
  });

  it('resumes a slug session from another clone with current config and reports unrecoverable local state', async () => {
    const agentId = 'resume-from-another-clone';
    const originRepoRoot = join(repoRoot, 'origin-clone');
    const currentConductorCwd = join(repoRoot, 'current-conductor');
    await mkdir(currentConductorCwd, { recursive: true });
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        backend: 'pi' as const,
        model: 'current-clone-model',
      },
    };
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        conductorBackend: 'pi',
        conductorCwd: join(originRepoRoot, 'conductor'),
        issueUrl: TEST_ISSUE.url,
        repoRoot: originRepoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        ensembleConfigDigest: 'old-config-digest',
        mcpConfigDigest: 'old-mcp-digest',
        harnessPhase: 'close',
        updatedAt: 0,
      },
    );
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockSend.mockResolvedValue({
      runId: 'run-cross-clone-resume',
      status: 'finished',
      result: 'resumed from current clone',
    });
    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      conductorCwd: currentConductorCwd,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig,
      resumeAgentId: agentId,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(result.stopReason).toBe('completed');
    expect(mockResume).toHaveBeenCalledOnce();
    expect(mockResume.mock.calls[0]?.[1]).toMatchObject({
      cwd: currentConductorCwd,
      modelId: 'current-clone-model',
      resumeCwds: [
        join(originRepoRoot, 'conductor'),
        originRepoRoot,
      ],
    });
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes(`保存時の repoRoot ${originRepoRoot}`),
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes(
            `保存時の repoRoot ${originRepoRoot} と現在の repoRoot ${repoRoot}`,
          ),
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes(
            '以前の statusLine と履歴を復元する必要がある場合',
          ),
      ),
    ).toBe(true);
  });

  it.each(['closed', 'exited'] as const)(
    'marks stale %s lifecycle active during resume and restores it when startup rejects',
    async (lifecycle) => {
      const agentId = `resume-${lifecycle}-lifecycle`;
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: agentId,
      });
      await saveSessionResumeStore(resumeStorePath, {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        lifecycle,
        updatedAt: 1,
      });
      mockResume.mockImplementationOnce(async () => {
        const persisted = await loadSessionResumeStore(resumeStorePath);
        expect(persisted?.lifecycle).toBe('unknown');
        throw new Error('simulated crash before first regular session resume store flush');
      });

      await expect(
        runConductorSession({
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile: { workers: [] },
          resumeAgentId: agentId,
          permissionPipeline: new PermissionPipeline({}),
          registerProcessSignalHandlers: false,
        }),
      ).rejects.toThrow(
        'simulated crash before first regular session resume store flush',
      );

      const restoredResumeStore =
        await loadSessionResumeStore(resumeStorePath);
      expect(restoredResumeStore?.lifecycle).toBe(lifecycle);
      expect(restoredResumeStore?.harnessPhase).not.toBe('running');
    },
  );

  it('puts Issue material in the initial Pi user input, not the system prompt', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-pi-kickoff',
      status: 'finished',
      result: 'started',
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: DEFAULT_ENSEMBLE_CONFIG,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreatePiConductorAgentFactory).toHaveBeenCalledOnce();
    expect(mockCreateCursorSdkConductorAgentFactory).not.toHaveBeenCalled();
    expect(result.sessionUsage?.compactionCount).toBe(0);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.not.stringContaining('## Description\n\nbody'),
        builtinTools: true,
        issueUrl: TEST_ISSUE.url,
      }),
    );
    expect(mockSend).toHaveBeenCalledWith(
      expect.stringContaining(TEST_ISSUE.url),
      expect.objectContaining({
        history: { sendCount: 1, dispatchSource: 'initial' },
      }),
    );
    expect(mockSend.mock.calls[0]?.[0]).toContain('## Description\n\nbody');
    expect(mockSend.mock.calls[0]?.[0].match(/## Description/g)).toHaveLength(1);
  });

  it.each(['interrupted', 'not-invoked'] as const)(
    'saves and resumes after initial Pi input was %s without silently supplying it',
    async mode => {
      const shutdown = new AbortController();
      const history: string[] = [];
      const controlServer = {
        socketPath: join(repoRoot, 'unused-control.sock'),
        hasInFlightRequests: () => false,
        quiesce: async () => {}, close: async () => {},
      };
      const startControl = vi.spyOn(openQuestionControlModule, 'startOpenQuestionControlServer')
        .mockResolvedValue(controlServer);
      if (mode === 'interrupted') {
        // The final startup shutdown check has passed; interrupt before the driver starts.
        startControl.mockImplementationOnce(async () => { shutdown.abort(); return controlServer; });
      }
      let rejectInitial = mode === 'not-invoked';
      mockSend.mockImplementation(async (message: string) => {
        if (rejectInitial) {
          rejectInitial = false;
          return { runId: 'rejected', status: 'error', invocation: 'not-invoked' };
        }
        history.push(message);
        return { runId: 'resumed', status: 'finished', promptCompleted: true };
      });
      const base = {
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
        ensembleConfig: DEFAULT_ENSEMBLE_CONFIG,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false, waitForOperatorExit: false,
      };
      if (mode === 'interrupted') {
        await runConductorSession({ ...base, shutdownSignal: shutdown.signal });
        expect(mockSend).not.toHaveBeenCalled();
      } else {
        await expect(runConductorSession(base)).rejects.toThrow('rejected before backend invocation');
        expect(mockSend.mock.calls[0]![0]).toContain('## Description\n\nbody');
      }
      const path = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
      await expect(loadSessionResumeStore(path)).resolves.toMatchObject({ conductorAgentId: 'agent-test' });
      expect(history).toEqual([]); // mock backend records only invoked sends
      mockSend.mockClear();
      const operator = createTestOperatorInputBinding(() => 'next operator input');
      await runConductorSession({ ...base, resumeAgentId: 'agent-test', bindOperatorInput: operator.bindOperatorInput });
      expect(mockResume).toHaveBeenCalledOnce();
      expect(mockSend).toHaveBeenCalledOnce();
      expect(history).toHaveLength(1);
      expect(history[0]).toContain('next operator input');
      expect(history[0]).not.toContain('## Description\n\nbody');
      expect(mockResume.mock.calls[0]![1].systemPrompt).not.toContain('## Description\n\nbody');
    },
  );

  it('sends Issue material before an already queued operator input', async () => {
    mockSend.mockResolvedValue({ runId: 'ordered', status: 'finished', promptCompleted: true, result: 'done' });
    const operator = createTestOperatorInputBinding(() => 'operator initial instruction');
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: DEFAULT_ENSEMBLE_CONFIG,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: operator.bindOperatorInput,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0]![0]).toContain('## Description\n\nbody');
    expect(mockSend.mock.calls[0]![0]).not.toContain('operator initial instruction');
    expect(mockSend.mock.calls[1]![0]).toContain('operator initial instruction');
    expect(mockSend.mock.calls[1]![0]).not.toContain('## Description\n\nbody');
  });

  it('emits a harness warning for an explicit default worker tag without a mapping', async () => {
    stubUnusedControlServer();
    vi.spyOn(acpBinModule, 'resolveBundledAcpBin')
      .mockReturnValue(process.execPath);
    vi.spyOn(acpBinModule, 'resolveAcpBin').mockReturnValue(process.execPath);
    vi.spyOn(acpBinModule, 'resolveAcpBinFromPath')
      .mockReturnValue(process.execPath);
    mockSend.mockResolvedValue({
      runId: 'run-custom-model-tag',
      status: 'finished',
      result: 'started',
    });
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        models: {},
        tags: {},
      },
      session: {
        ...DEFAULT_ENSEMBLE_CONFIG.session,
        lazyWorkers: true,
      },
    };
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [
          { name: 'researcher', kind: 'researcher', modelTag: 'default' },
        ],
      },
      ensembleConfig,
      defaultAcp: { config: ensembleConfig, env: {} },
      workerWorktree: {
        path: join(repoRoot, 'worker'),
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(emitted).toContainEqual({
      type: 'harness.warning',
      message:
        'Worker "researcher": Worker modelTag "default" is not registered in acp.tags; using the ACP preset default model.',
    });
    expect(result.sessionModels.workers).toEqual([
      {
        name: 'researcher',
        kind: 'researcher',
        modelTag: 'default',
        acpPreset: 'cursor',
      },
    ]);
  });

  it('passes the resolved conductor reasoning to the backend and session summary', async () => {
    vi.stubEnv('CONDUCTOR_REASONING', 'env-level');
    mockSend.mockResolvedValue({
      runId: 'run-reasoning',
      status: 'finished',
      result: 'started',
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend: 'pi',
          reasoning: 'config-level',
        },
      },
      reasoning: 'cli-level',
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ reasoning: 'cli-level' }),
    );
    expect(result.sessionModels.conductor).toEqual({
      backend: 'pi',
      configuredModelId: 'default',
      configuredReasoning: 'cli-level',
    });
  });

  it.each([
    { backend: 'pi' as const, mode: 'create' as const },
    { backend: 'cursor' as const, mode: 'create' as const },
    { backend: 'pi' as const, mode: 'resume' as const },
    { backend: 'cursor' as const, mode: 'resume' as const },
  ])(
    'cleans up startup resources when the $backend $mode rejects',
    async ({ backend, mode }) => {
      const agentId = `resume-${backend}-startup-failure`;
      const profile = {
        conductor: { backend },
        workers: [{ name: 'implementer', kind: 'implementer' }],
      };
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend,
          reasoning: 'high',
        },
      };
      const failure = new Error(`${backend} reasoning fail-fast`);
      if (mode === 'create') {
        mockCreate.mockRejectedValueOnce(failure);
      } else {
        mockResume.mockRejectedValueOnce(failure);
        await saveSessionResumeStore(
          sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
          {
            version: SESSION_RESUME_STORE_VERSION,
            conductorAgentId: agentId,
            conductorBackend: backend,
            issueUrl: TEST_ISSUE.url,
            repoRoot,
            profile: { ...profile, workers: [] },
            cursorBootstrapComplete: true,
            resumeNotices: [{ source: 'harness', observedAt: 42, message: 'previous difference' }],
            openQuestions: [],
            sequence: 0,
            // Observed after activation, before backend resume fails.
            workers: { missing: { acpSessionId: 'prior-worker' } },
            mcpConfigDigest: computeMcpConfigDigest({}),
            ensembleConfigDigest:
              computeEnsembleConfigDigest(ensembleConfig),
            lifecycle: 'closed',
            harnessPhase: 'close',
            updatedAt: 1,
          },
        );
      }

      const connectAcp = vi.fn(async () =>
        ({
          newSession: vi.fn().mockResolvedValue('worker-session'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession: vi.fn().mockResolvedValue({
            stopReason: 'end_turn',
            responseText: 'ready',
          }),
          cancelSession: vi.fn().mockResolvedValue(undefined),
          close: vi.fn().mockResolvedValue(undefined),
        }) as unknown as AcpBridge,
      );
      const startWorkers = vi.spyOn(WorkerSession.prototype, 'startWorkers');
      const stopWorkers = vi.spyOn(WorkerSession.prototype, 'stop');
      const signalListenersBefore = {
        sigint: process.listeners('SIGINT'),
        sigterm: process.listeners('SIGTERM'),
      };

      await expect(
        runConductorSession({
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile,
          ensembleConfig,
          ...(mode === 'resume' ? { resumeAgentId: agentId } : {}),
          permissionPipeline: new PermissionPipeline({}),
          workerWorktree: {
            path: repoRoot,
            branch: 'main',
            issue: TEST_ISSUE,
            inRepo: true,
          },
          defaultAcp: { defaultAcpCommand: process.execPath },
          connectAcp,
          waitForOperatorExit: false,
        }),
      ).rejects.toThrow(failure.message);

      expect(startWorkers).not.toHaveBeenCalled();
      expect(stopWorkers).toHaveBeenCalledOnce();
      expect(stopWorkers).toHaveBeenCalledWith({ force: true });
      expect(connectAcp).not.toHaveBeenCalled();
      expect(process.listeners('SIGINT')).toEqual(signalListenersBefore.sigint);
      expect(process.listeners('SIGTERM')).toEqual(signalListenersBefore.sigterm);
      if (mode === 'resume') {
        const restoredResumeStore = await loadSessionResumeStore(
          sessionResumeStorePath({
            repoRoot,
            conductorAgentId: agentId,
          }),
        );
        expect(restoredResumeStore).toMatchObject({
          lifecycle: 'closed',
          harnessPhase: 'close',
          profile: { ...profile, workers: [] },
          resumeNotices: expect.arrayContaining([
            { source: 'harness', observedAt: 42, message: 'previous difference' },
            expect.objectContaining({ source: 'harness', message: expect.stringContaining('team profile') }),
            expect.objectContaining({ source: 'harness', message: expect.stringContaining('worker「missing」') }),
          ]),
          workers: { missing: { acpSessionId: 'prior-worker' } },
        });
      }
    },
  );

  it.each(['create', 'resume'] as const)(
    'does not start eager workers when shutdown arrives during a pending backend %s',
    async (mode) => {
      const agentId = `resume-shutdown-during-${mode}-factory`;
      const backend = 'cursor' as const;
      const profile = {
        conductor: { backend },
        workers: [{ name: 'implementer', kind: 'implementer' }],
      };
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend,
        },
      };
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: agentId,
      });
      if (mode === 'resume') {
        await saveSessionResumeStore(resumeStorePath, {
          version: SESSION_RESUME_STORE_VERSION,
          conductorAgentId: agentId,
          conductorBackend: backend,
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile,
          openQuestions: [],
          sequence: 0,
          workers: {},
          mcpConfigDigest: computeMcpConfigDigest({}),
          ensembleConfigDigestScheme: 'resume-feasibility',
          ensembleConfigDigest:
            computeResumeFeasibilityConfigDigest(ensembleConfig),
          lifecycle: 'closed',
          harnessPhase: 'close',
          updatedAt: 1,
        });
      }

      const factoryStarted = createDeferred<void>();
      const factoryResult = createDeferred<{
        agentId: string;
        send: typeof mockSend;
        close: typeof mockClose;
        closeForResume: ReturnType<typeof vi.fn>;
        getUsage: ReturnType<typeof createMockConductorGetUsage>;
      }>();
      const close = vi.fn().mockResolvedValue(undefined);
      const closeForResume = vi.fn().mockResolvedValue(undefined);
      const agent = {
        agentId,
        send: mockSend,
        close,
        closeForResume,
        getUsage: createMockConductorGetUsage(),
      };
      const factory = mode === 'resume' ? mockResume : mockCreate;
      factory.mockImplementationOnce(async () => {
        factoryStarted.resolve();
        return factoryResult.promise;
      });

      const connectAcp = vi.fn();
      const startWorkers = vi.spyOn(WorkerSession.prototype, 'startWorkers');
      const stopWorkers = vi.spyOn(WorkerSession.prototype, 'stop');
      const shutdown = new AbortController();
      const signalListenersBefore = {
        sigint: process.listeners('SIGINT'),
        sigterm: process.listeners('SIGTERM'),
      };
      const emitted: SessionLogEvent[] = [];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      sessionLogger.subscribe((event) => emitted.push(event));

      const startup = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile,
        ensembleConfig,
        conductorAgentFactory: { create: mockCreate, resume: mockResume },
        ...(mode === 'resume' ? { resumeAgentId: agentId } : {}),
        permissionPipeline: new PermissionPipeline({}),
        workerWorktree: {
          path: repoRoot,
          branch: 'main',
          issue: TEST_ISSUE,
          inRepo: true,
        },
        defaultAcp: { defaultAcpCommand: process.execPath },
        connectAcp,
        shutdownSignal: shutdown.signal,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
        sessionLogger,
      });

      await settleWithin(factoryStarted.promise, 2_000);
      shutdown.abort();
      await drainAsync();
      factoryResult.resolve(agent);

      await expect(startup).rejects.toThrow(/aborted/i);

      expect(factory).toHaveBeenCalledOnce();
      expect(closeForResume).toHaveBeenCalledTimes(mode === 'resume' ? 1 : 0);
      expect(close).toHaveBeenCalledTimes(mode === 'create' ? 1 : 0);
      expect(startWorkers).not.toHaveBeenCalled();
      expect(stopWorkers).toHaveBeenCalledWith({ force: true });
      expect(connectAcp).not.toHaveBeenCalled();
      expect(
        emitted.some((event) => event.type === 'harness.worker.bootstrap'),
      ).toBe(false);
      expect(process.listeners('SIGINT')).toEqual(signalListenersBefore.sigint);
      expect(process.listeners('SIGTERM')).toEqual(signalListenersBefore.sigterm);

      if (mode === 'resume') {
        await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
          lifecycle: 'closed',
          harnessPhase: 'close',
          ensembleConfigDigestScheme: 'resume-feasibility',
          ensembleConfigDigest:
            computeResumeFeasibilityConfigDigest(ensembleConfig),
        });
      }
    },
  );

  it.each([
    { failure: 'backend cleanup', closeFails: true },
    { failure: 'resume record rollback write', closeFails: false },
  ])(
    'keeps the resume record unknown/running when $failure fails',
    async ({ closeFails }) => {
      const agentId = `resume-shutdown-cleanup-failure-${closeFails}`;
      const backend = 'cursor' as const;
      const profile = {
        conductor: { backend },
        workers: [],
      };
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend,
        },
      };
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: agentId,
      });
      await saveSessionResumeStore(resumeStorePath, {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        conductorBackend: backend,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile,
        openQuestions: [],
        sequence: 0,
        mcpConfigDigest: computeMcpConfigDigest({}),
        ensembleConfigDigestScheme: 'resume-feasibility',
        ensembleConfigDigest:
          computeResumeFeasibilityConfigDigest(ensembleConfig),
        resumeNotices: [{ source: 'harness', observedAt: 42, message: 'previous observation' }],
        workers: { missing: { acpSessionId: 'old-worker' } },
        lifecycle: 'closed',
        harnessPhase: 'close',
        updatedAt: 1,
      });

      const factoryStarted = createDeferred<void>();
      const factoryResult = createDeferred<{
        agentId: string;
        send: typeof mockSend;
        close: typeof mockClose;
        closeForResume: ReturnType<typeof vi.fn>;
        getUsage: ReturnType<typeof createMockConductorGetUsage>;
      }>();
      const closeFailure = new Error('simulated backend cleanup failure');
      const rollbackFailure = new Error('simulated resume store rollback failure');
      const closeForResume = closeFails
        ? vi.fn().mockRejectedValue(closeFailure)
        : vi.fn().mockResolvedValue(undefined);
      const agent = {
        agentId,
        send: mockSend,
        close: mockClose,
        closeForResume,
        getUsage: createMockConductorGetUsage(),
      };
      mockResume.mockImplementationOnce(async () => {
        factoryStarted.resolve();
        return factoryResult.promise;
      });

      const persistResumeStore = sessionResumeStoreModule.saveSessionResumeStore;
      let rollbackAttempted = false;
      vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore')
        .mockImplementation(async (path, resumeStore, owner, lease) => {
          if (
            path === resumeStorePath &&
            resumeStore.lifecycle === 'closed' &&
            resumeStore.harnessPhase === 'close'
          ) {
            rollbackAttempted = true;
            if (!closeFails) throw rollbackFailure;
          }
          await persistResumeStore(path, resumeStore, owner, lease);
        });

      const emitted: SessionLogEvent[] = [];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      sessionLogger.subscribe((event) => emitted.push(event));
      const shutdown = new AbortController();
      const signalListenersBefore = {
        sigint: process.listeners('SIGINT'),
        sigterm: process.listeners('SIGTERM'),
      };
      const startup = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile,
        ensembleConfig,
        conductorAgentFactory: { create: mockCreate, resume: mockResume },
        resumeAgentId: agentId,
        permissionPipeline: new PermissionPipeline({}),
        shutdownSignal: shutdown.signal,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
        sessionLogger,
      });

      await settleWithin(factoryStarted.promise, 2_000);
      shutdown.abort();
      await drainAsync();
      factoryResult.resolve(agent);

      await expect(startup).rejects.toThrow(/aborted/i);

      expect(closeForResume).toHaveBeenCalledOnce();
      expect(rollbackAttempted).toBe(!closeFails);
      if (closeFails) {
        expect(emitted).toContainEqual(
          expect.objectContaining({
            type: 'harness.warning',
            message: expect.stringContaining(closeFailure.message),
          }),
        );
        expect(emitted).toContainEqual(
          expect.objectContaining({
            type: 'harness.warning',
            message: expect.stringContaining(
              '再開記録を unknown/running のまま保ちます',
            ),
          }),
        );
      } else {
        expect(emitted).toContainEqual(
          expect.objectContaining({
            type: 'harness.warning',
            message: expect.stringContaining(rollbackFailure.message),
          }),
        );
      }
      await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
        lifecycle: 'unknown',
        harnessPhase: 'running',
        ensembleConfigDigestScheme: 'resume-feasibility',
        ensembleConfigDigest:
          computeResumeFeasibilityConfigDigest(ensembleConfig),
        resumeNotices: expect.arrayContaining([
          { source: 'harness', observedAt: 42, message: 'previous observation' },
          expect.objectContaining({ message: expect.stringContaining('worker「missing」') }),
        ]),
      });
      expect(process.listeners('SIGINT')).toEqual(signalListenersBefore.sigint);
      expect(process.listeners('SIGTERM')).toEqual(signalListenersBefore.sigterm);
    },
  );

  it('keeps the old comparison baseline when the first resume activation save fails', async () => {
    const agentId = 'resume-activation-write-failure';
    const path = sessionResumeStorePath({ repoRoot, conductorAgentId: agentId });
    const savedProfile = { conductor: { backend: 'cursor' as const }, workers: [] };
    const original = {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      conductorBackend: 'cursor' as const, issueUrl: TEST_ISSUE.url, repoRoot,
      profile: savedProfile, openQuestions: [], sequence: 0, workers: {},
      lifecycle: 'closed' as const, harnessPhase: 'close' as const, updatedAt: 1,
      resumeNotices: [{ source: 'harness' as const, observedAt: 42, message: 'prior observation' }],
    };
    await saveSessionResumeStore(path, original);
    const before = await readFile(path, 'utf8');
    const actualSave = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(async (target, snapshot, owner, lease) => {
      if (target === path && snapshot.lifecycle === 'unknown') throw new Error('activation save failed');
      return actualSave(target, snapshot, owner, lease);
    });
    await expect(runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, resumeAgentId: agentId,
      profile: { ...savedProfile, workers: [{ name: 'implementer', kind: 'implementer' }] },
      conductorAgentFactory: { create: mockCreate, resume: mockResume },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
    })).rejects.toThrow('activation save failed');
    expect(await readFile(path, 'utf8')).toBe(before);
    expect(mockResume).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'returns resolved worker and conductor models with lazyWorkers=%s',
    async (lazyWorkers) => {
      stubUnusedControlServer();
      vi.spyOn(acpBinModule, 'resolveBundledAcpBin')
        .mockReturnValue(process.execPath);
      vi.spyOn(acpBinModule, 'resolveAcpBin').mockReturnValue(process.execPath);
      const config = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        acp: {
          defaultPreset: 'codex' as const,
          tags: { lite: 'lite' },
          models: {
            lite: { model: 'worker-model', reasoning: 'low' },
          },
        },
        session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers },
      };
      const connectAcp = vi.fn(async () => ({
        newSession: vi.fn().mockResolvedValue('worker-session'),
        loadSession: vi.fn().mockResolvedValue(undefined),
        promptSession: vi.fn().mockResolvedValue({
          stopReason: 'end_turn',
          responseText: 'ready',
        }),
        cancelSession: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
      }) as unknown as AcpBridge);
      mockSend.mockResolvedValue({
        runId: 'run-models',
        status: 'finished',
        result: 'done',
        modelId: 'reported-conductor',
      });

      const result = await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: {
          workers: [
            { name: 'worker-1', kind: 'implementer', modelTag: 'lite' },
            { name: 'reviewer', kind: 'reviewer' },
          ],
        },
        ensembleConfig: config,
        modelId: 'configured-conductor',
        defaultAcp: { config, env: {} },
        workerWorktree: {
          path: repoRoot,
          branch: 'main',
          issue: TEST_ISSUE,
          inRepo: true,
        },
        connectAcp,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });

      expect(result.stopReason).toBe('completed');
      expect(result.sessionModels).toEqual({
        conductor: {
          backend: 'cursor',
          configuredModelId: 'configured-conductor',
          lastUsedModelId: 'reported-conductor',
        },
        workers: [
          {
            name: 'worker-1',
            kind: 'implementer',
            modelTag: 'lite',
            acpPreset: 'codex',
            model: 'worker-model',
            reasoning: 'low',
          },
          {
            name: 'reviewer',
            kind: 'reviewer',
            modelTag: 'default',
            acpPreset: 'codex',
          },
        ],
      });
      expect(connectAcp).toHaveBeenCalledTimes(lazyWorkers ? 0 : 2);
      const history = await loadSessionUsageHistory(sessionUsageHistoryPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: result.agentId }));
      expect(history?.runs[0]?.models.workers[0]).toMatchObject({ name: 'worker-1', requestedModel: 'worker-model' });
      expect(history?.runs[0]?.models.workers[0]).not.toHaveProperty('model');
    },
  );

  it.each([true, false])('injects workspace context only for workspace sessions (%s)', async (workspace) => {
    stubUnusedControlServer();
    vi.spyOn(acpBinModule, 'resolveBundledAcpBin').mockReturnValue(process.execPath);
    vi.stubEnv('ENSEMBLE_WORKSPACE_SLUG', 'stale');
    mockSend.mockResolvedValue({ runId: 'workspace-env', status: 'finished', result: 'done' });
    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'codex' as const },
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    let observed: NodeJS.ProcessEnv | undefined;
    const startWorkers = WorkerSession.prototype.startWorkers;
    vi.spyOn(WorkerSession.prototype, 'startWorkers').mockImplementation(function (this: WorkerSession) {
      const options = (this as unknown as { options: { workers: Array<{ spawn?: { env?: NodeJS.ProcessEnv } }> } }).options;
      observed = { ...options.workers[0]?.spawn?.env };
      startWorkers.call(this);
    });
    await runConductorSession({
      issueUrl: workspace ? 'workspace://research' : TEST_ISSUE.url,
      repoRoot, conductorCwd: repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config, defaultAcp: { config, env: {} },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: false,
    });
    expect(observed?.ENSEMBLE_WORKSPACE_SLUG).toBe(workspace ? 'research' : undefined);
    expect(observed?.ENSEMBLE_WORKSPACE_REPO_ROOT).toBe(workspace ? repoRoot : undefined);
    expect(observed?.ENSEMBLE_WORKSPACE_CONDUCTOR_CWD).toBe(workspace ? repoRoot : undefined);
  });

  it.skipIf(process.platform === 'win32').each([true, false])('runs Notes through an ACP worker and Bash with workspace context %s', async (workspace) => {
    stubUnusedControlServer();
    vi.stubEnv('ENSEMBLE_USER_ROOT', userEnsembleRoot);
    vi.stubEnv('ENSEMBLE_WORKSPACE_SLUG', 'stale');
    vi.stubEnv('ENSEMBLE_WORKSPACE_REPO_ROOT', '/stale');
    vi.stubEnv('ENSEMBLE_WORKSPACE_CONDUCTOR_CWD', '/stale');
    const note = await createWorkspaceNote({ repoRoot, slugKey: 'research', summary: 'worker record' });
    const capture = join(repoRoot, 'worker-result.json');
    const fixture = join(repoRoot, 'fixture.cjs');
    const cli = fileURLToPath(new URL('../../../cli/dist/index.js', import.meta.url));
    await writeFile(fixture, String.raw`
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  while (buffer.includes('\n')) {
    const end = buffer.indexOf('\n');
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id === undefined) continue;
    if (message.method === 'session/new') {
      const child = spawnSync('/bin/bash', ['-c', 'printf "%s\\n" "from worker bash" | "$NOTES_TEST_NODE" "$NOTES_TEST_CLI" notes push --note "$NOTES_TEST_NOTE" --json'], { encoding: 'utf8' });
      fs.writeFileSync(process.env.NOTES_TEST_CAPTURE, JSON.stringify({ status: child.status, stdout: child.stdout, stderr: child.stderr, slug: process.env.ENSEMBLE_WORKSPACE_SLUG, repo: process.env.ENSEMBLE_WORKSPACE_REPO_ROOT, cwd: process.env.ENSEMBLE_WORKSPACE_CONDUCTOR_CWD }));
    }
    const result = message.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : message.method === 'session/new' ? { sessionId: 'worker-session' } : message.method === 'session/prompt' ? { stopReason: 'end_turn' } : {};
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
  }
});
`);
    vi.stubEnv('NOTES_TEST_NODE', process.execPath);
    vi.stubEnv('NOTES_TEST_CLI', cli);
    vi.stubEnv('NOTES_TEST_NOTE', note.id);
    vi.stubEnv('NOTES_TEST_CAPTURE', capture);
    mockSend.mockImplementation(async () => {
      await vi.waitFor(async () => { await access(capture); }, { timeout: 15000 });
      return { runId: 'worker-notes', status: 'finished', result: 'done' };
    });
    await runConductorSession({
      issueUrl: workspace ? 'workspace://research' : TEST_ISSUE.url,
      repoRoot, conductorCwd: repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath, defaultAcpArgs: [fixture] },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      disableGitHubMonitor: true, waitForOperatorExit: false,
    });
    const result = JSON.parse(await readFile(capture, 'utf8'));
    if (workspace) {
      expect(result).toMatchObject({ status: 0, slug: 'research', repo: repoRoot, cwd: repoRoot });
      expect(JSON.parse(result.stdout).body).toBe('from worker bash');
      expect((await readWorkspaceNote({ repoRoot, slugKey: 'research', noteId: note.id })).memos[0]?.body).toBe('from worker bash');
    } else {
      expect(result).toMatchObject({ status: 2, stdout: '' });
      expect(result).not.toHaveProperty('slug');
      expect(result).not.toHaveProperty('repo');
      expect(result).not.toHaveProperty('cwd');
      expect((await readWorkspaceNote({ repoRoot, slugKey: 'research', noteId: note.id })).memos).toHaveLength(0);
    }
  }, 30000);

  it('keeps one-time secret helper credentials out of worker fingerprints and resume state', async () => {
    if (!isOneTimeSecretPlatformSupported()) return;
    stubUnusedControlServer();
    vi.spyOn(acpBinModule, 'resolveBundledAcpBin')
      .mockReturnValue(process.execPath);
    mockSend.mockResolvedValue({
      runId: 'run-one-time-secret-env',
      status: 'finished',
      result: 'done',
    });

    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'codex' as const },
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    let observedEnvironment: NodeJS.ProcessEnv | undefined;
    let observedFingerprint: unknown;
    const startWorkers = WorkerSession.prototype.startWorkers;
    vi.spyOn(WorkerSession.prototype, 'startWorkers').mockImplementation(
      function (this: WorkerSession) {
        const options = (
          this as unknown as {
            options: {
              workers: Array<{
                spawn?: { env?: NodeJS.ProcessEnv };
                acpFingerprint?: unknown;
              }>;
            };
          }
        ).options;
        observedEnvironment = { ...options.workers[0]?.spawn?.env };
        observedFingerprint = options.workers[0]?.acpFingerprint;
        startWorkers.call(this);
      },
    );

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      ensembleConfig: config,
      defaultAcp: { config, env: {} },
      secretCliEntrypoint: process.execPath,
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.stopReason).toBe('completed');
    expect(observedEnvironment).toMatchObject({
      [ONE_TIME_SECRET_ENV.active]: '1',
      [ONE_TIME_SECRET_ENV.worker]: 'implementer',
      [ONE_TIME_SECRET_ENV.node]: process.execPath,
      [ONE_TIME_SECRET_ENV.cli]: process.execPath,
    });
    expect(observedEnvironment?.[ONE_TIME_SECRET_ENV.socket]).toMatch(/^\/.+\/s\.sock$/);
    const workerToken = observedEnvironment?.[ONE_TIME_SECRET_ENV.token];
    expect(workerToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(observedFingerprint)).not.toContain(workerToken);

    const resumeStore = await readFile(
      sessionResumeStorePath({ repoRoot, conductorAgentId: result.agentId }),
      'utf8',
    );
    expect(resumeStore).not.toContain(workerToken);
    expect(resumeStore).not.toContain(ONE_TIME_SECRET_ENV.active);
    expect(resumeStore).not.toContain(ONE_TIME_SECRET_ENV.socket);
    expect(resumeStore).not.toContain(observedEnvironment![ONE_TIME_SECRET_ENV.socket]);
  });

  it.each([undefined, 'reported-on-error'])(
    'returns model configuration when the failed conductor send reports %s',
    async (reportedModel) => {
      stubUnusedControlServer();
      mockSend.mockResolvedValue({
        runId: 'run-failed',
        status: 'error',
        error: { message: 'fixture send failed' },
        modelId: reportedModel,
      });

      const result = await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        modelId: 'configured-conductor',
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });

      expect(result.stopReason).toBe('error');
      expect(result.sessionModels).toEqual({
        conductor: {
          backend: 'cursor',
          configuredModelId: 'configured-conductor',
          ...(reportedModel ? { lastUsedModelId: reportedModel } : {}),
        },
        workers: [],
      });
    },
  );

  it('passes the config model to the factory when a direct API call omits modelId', async () => {
    stubUnusedControlServer();
    vi.stubEnv('CONDUCTOR_MODEL_ID', undefined);
    mockSend.mockResolvedValue({
      runId: 'run-config-only', status: 'finished', result: 'done',
    });
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          model: 'configured-only-model',
        },
      },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.stopReason).toBe('completed');
    expect(mockCreate).toHaveBeenCalledOnce();
    expect(mockCreate.mock.calls[0]?.[0].modelId).toBe('configured-only-model');
    expect(result.sessionModels.conductor).toStrictEqual({
      backend: 'cursor', configuredModelId: 'configured-only-model',
    });
  });

  it.each([
    {
      factoryKind: 'Cursor explicit override',
      backend: 'cursor' as const,
      useCustomFactory: false,
      apiModelId: 'api-model',
      envModelId: 'env-model',
      configModelId: 'config-model',
      expectedFactoryModelId: 'api-model',
      expectedConfiguredModelId: 'api-model',
    },
    {
      factoryKind: 'Pi environment override',
      backend: 'pi' as const,
      useCustomFactory: false,
      apiModelId: undefined,
      envModelId: 'anthropic/env-model',
      configModelId: 'anthropic/config-model',
      expectedFactoryModelId: 'anthropic/env-model',
      expectedConfiguredModelId: 'anthropic/env-model',
    },
    {
      factoryKind: 'custom factory environment override',
      backend: 'cursor' as const,
      useCustomFactory: true,
      apiModelId: undefined,
      envModelId: 'env-model',
      configModelId: 'config-model',
      expectedFactoryModelId: 'env-model',
      expectedConfiguredModelId: 'env-model',
    },
    {
      factoryKind: 'custom factory config',
      backend: 'cursor' as const,
      useCustomFactory: true,
      apiModelId: undefined,
      envModelId: '',
      configModelId: 'custom-config-model',
      expectedFactoryModelId: 'custom-config-model',
      expectedConfiguredModelId: 'custom-config-model',
    },
    {
      factoryKind: 'custom factory backend default',
      backend: 'cursor' as const,
      useCustomFactory: true,
      apiModelId: undefined,
      envModelId: '',
      configModelId: 'default',
      expectedFactoryModelId: undefined,
      expectedConfiguredModelId: 'default',
    },
    {
      factoryKind: 'custom factory explicit backend default',
      backend: 'cursor' as const,
      useCustomFactory: true,
      apiModelId: 'default',
      envModelId: 'env-model',
      configModelId: 'config-model',
      expectedFactoryModelId: 'default',
      expectedConfiguredModelId: 'default',
    },
    {
      factoryKind: 'custom factory environment backend default',
      backend: 'cursor' as const,
      useCustomFactory: true,
      apiModelId: undefined,
      envModelId: 'auto',
      configModelId: 'config-model',
      expectedFactoryModelId: 'default',
      expectedConfiguredModelId: 'default',
    },
    {
      factoryKind: 'Cursor config',
      backend: 'cursor' as const,
      useCustomFactory: false,
      apiModelId: undefined,
      envModelId: '',
      configModelId: 'cursor-config-model',
      expectedFactoryModelId: 'cursor-config-model',
      expectedConfiguredModelId: 'cursor-config-model',
    },
    {
      factoryKind: 'Pi config',
      backend: 'pi' as const,
      useCustomFactory: false,
      apiModelId: undefined,
      envModelId: '',
      configModelId: 'anthropic/pi-config-model',
      expectedFactoryModelId: 'anthropic/pi-config-model',
      expectedConfiguredModelId: 'anthropic/pi-config-model',
    },
    {
      factoryKind: 'Cursor backend default',
      backend: 'cursor' as const,
      useCustomFactory: false,
      apiModelId: undefined,
      envModelId: '',
      configModelId: 'default',
      expectedFactoryModelId: 'default',
      expectedConfiguredModelId: 'default',
    },
    {
      factoryKind: 'Pi backend default',
      backend: 'pi' as const,
      useCustomFactory: false,
      apiModelId: undefined,
      envModelId: '',
      configModelId: 'default',
      expectedFactoryModelId: 'default',
      expectedConfiguredModelId: 'default',
    },
  ])(
    'resolves $factoryKind consistently for create and resume',
    async ({
      factoryKind,
      backend,
      useCustomFactory,
      apiModelId,
      envModelId,
      configModelId,
      expectedFactoryModelId,
      expectedConfiguredModelId,
    }) => {
      stubUnusedControlServer();
      vi.stubEnv('CONDUCTOR_MODEL_ID', envModelId);
      mockSend.mockResolvedValue({
        runId: `run-${factoryKind}-model`,
        status: 'finished',
        result: 'done',
      });
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend,
          model: configModelId,
        },
      };
      const profile = { conductor: { backend }, workers: [] };
      const customFactory =
        useCustomFactory
          ? { create: mockCreate, resume: mockResume }
          : undefined;

      const initial = await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile,
        ensembleConfig,
        ...(apiModelId !== undefined ? { modelId: apiModelId } : {}),
        ...(customFactory ? { conductorAgentFactory: customFactory } : {}),
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });

      if (!useCustomFactory && backend === 'cursor') {
        expect(mockCreateCursorSdkConductorAgentFactory).toHaveBeenCalledOnce();
      } else if (!useCustomFactory && backend === 'pi') {
        expect(mockCreatePiConductorAgentFactory).toHaveBeenCalledOnce();
      }
      expect(mockCreate.mock.calls[0]?.[0].modelId).toBe(
        expectedFactoryModelId,
      );
      expect(initial.sessionModels.conductor.configuredModelId).toBe(
        expectedConfiguredModelId,
      );

      await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile,
        ensembleConfig,
        resumeAgentId: initial.agentId,
        ...(apiModelId !== undefined ? { modelId: apiModelId } : {}),
        ...(customFactory ? { conductorAgentFactory: customFactory } : {}),
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
        bindOperatorInput: (api) => {
          api.submit('/exit');
        },
      });

      expect(mockResume).toHaveBeenCalledOnce();
      expect(mockResume.mock.calls[0]?.[1].modelId).toBe(
        expectedFactoryModelId,
      );
    },
  );

  it.each([
    {
      overrideSource: 'API modelId',
      initialApiModelId: 'initial-api-model',
      resumeApiModelId: 'resumed-api-model',
      initialEnvModelId: 'lower-priority-env-model',
      resumeEnvModelId: 'lower-priority-env-model',
      expectedInitialModelId: 'initial-api-model',
      expectedResumeModelId: 'resumed-api-model',
    },
    {
      overrideSource: 'CONDUCTOR_MODEL_ID',
      initialApiModelId: undefined,
      resumeApiModelId: undefined,
      initialEnvModelId: 'initial-env-model',
      resumeEnvModelId: 'resumed-env-model',
      expectedInitialModelId: 'initial-env-model',
      expectedResumeModelId: 'resumed-env-model',
    },
  ])(
    're-resolves changed $overrideSource on resume with the same config digest',
    async ({
      initialApiModelId,
      resumeApiModelId,
      initialEnvModelId,
      resumeEnvModelId,
      expectedInitialModelId,
      expectedResumeModelId,
    }) => {
      stubUnusedControlServer();
      vi.stubEnv('CONDUCTOR_MODEL_ID', initialEnvModelId);
      mockSend.mockResolvedValue({
        runId: 'run-changed-model-override',
        status: 'finished',
        result: 'done',
      });
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend: 'cursor' as const,
          model: 'config-model',
        },
      };
      const expectedConfigDigest =
        computeResumeFeasibilityConfigDigest(ensembleConfig);
      const customFactory = { create: mockCreate, resume: mockResume };
      const commonOptions = {
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { conductor: { backend: 'cursor' as const }, workers: [] },
        ensembleConfig,
        conductorAgentFactory: customFactory,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      };

      const initial = await runConductorSession({
        ...commonOptions,
        ...(initialApiModelId !== undefined
          ? { modelId: initialApiModelId }
          : {}),
      });

      expect(mockCreate).toHaveBeenCalledOnce();
      expect(mockCreate.mock.calls[0]?.[0].modelId).toBe(
        expectedInitialModelId,
      );
      const initialResumeStore = await loadSessionResumeStore(
        sessionResumeStorePath({
          repoRoot,
          conductorAgentId: initial.agentId,
        }),
      );
      expect(initialResumeStore?.ensembleConfigDigest).toBe(
        expectedConfigDigest,
      );

      vi.stubEnv('CONDUCTOR_MODEL_ID', resumeEnvModelId);
      const resumed = await runConductorSession({
        ...commonOptions,
        resumeAgentId: initial.agentId,
        ...(resumeApiModelId !== undefined
          ? { modelId: resumeApiModelId }
          : {}),
        bindOperatorInput: (api) => {
          api.submit('/exit');
        },
      });

      expect(resumed.stopReason).toBe('completed');
      expect(mockResume).toHaveBeenCalledOnce();
      expect(mockResume.mock.calls[0]?.[1].modelId).toBe(
        expectedResumeModelId,
      );
      const resumedResumeStore = await loadSessionResumeStore(
        sessionResumeStorePath({
          repoRoot,
          conductorAgentId: initial.agentId,
        }),
      );
      expect(resumedResumeStore?.ensembleConfigDigest).toBe(
        expectedConfigDigest,
      );
    },
  );

  it('does not carry a reported model across resume when the new run has no send', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValueOnce({
      runId: 'run-before-resume',
      status: 'finished',
      result: 'done',
      modelId: 'reported-before-resume',
    });
    const initial = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      modelId: 'configured-conductor',
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });
    expect(initial.sessionModels.conductor.lastUsedModelId).toBe('reported-before-resume');
    mockSend.mockClear();

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: initial.agentId,
      modelId: 'configured-conductor',
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      bindOperatorInput: (api) => { api.submit('/exit'); },
    });

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockResume).toHaveBeenCalledOnce();
    expect(result.sessionModels).toStrictEqual({
      conductor: { backend: 'cursor', configuredModelId: 'configured-conductor' },
      workers: [],
    });
  });

  it('exports saved usage after a stop and a resumed run', async () => {
    mockSend.mockResolvedValueOnce({ runId: 'first', status: 'finished', result: 'done', modelId: 'model-a', usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 } });
    const options = { issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false };
    const events: SessionLogEvent[] = [];
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe((event) => events.push(event));
    let firstApi!: OperatorInputBindingApi;
    const firstPostLoop = vi.fn();
    const first = runConductorSession({ ...options, waitForOperatorExit: true, sessionLogger: logger, onPostLoopWait: firstPostLoop, bindOperatorInput: (binding) => { firstApi = binding; } });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'conductor.send' && event.runId === 'first')).toBe(true));
    await vi.waitFor(() => expect(firstPostLoop).toHaveBeenCalled());
    firstApi.submit('/close');
    await first;
    expect((await loadSessionUsageHistory(sessionUsageHistoryPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' })))?.runs[0]?.groups[0]).toMatchObject({ modelId: 'model-a', tokens: { inputTokens: 12, outputTokens: 5 } });
    mockSend.mockResolvedValueOnce({ runId: 'second', status: 'finished', result: 'done', modelId: 'model-b', usage: { inputTokens: 3, outputTokens: 7, totalTokens: 10 } });
    let api!: OperatorInputBindingApi;
    const postLoop = vi.fn();
    const resumed = runConductorSession({ ...options, resumeAgentId: 'agent-test', waitForOperatorExit: true, onPostLoopWait: postLoop, bindOperatorInput: (binding) => { api = binding; } });
    await vi.waitFor(() => expect(api).toBeDefined());
    api.submit('continue');
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(postLoop).toHaveBeenCalled());
    api.submit('/close');
    await resumed;
    expect(mockResume).toHaveBeenCalledOnce();
    const out = join(repoRoot, 'usage-export');
    await exportSessionBundle({ repoRoot, conductorAgentId: 'agent-test', issueUrl: TEST_ISSUE.url, outputDirectory: out, ensembleVersion: 'test', cliVersion: 'test' });
    const usage = JSON.parse(await readFile(join(out, 'session/usage.json'), 'utf8'));
    expect(usage).toMatchObject({ status: 'recorded', recordedRunCount: 2, totals: { inputTokens: 15, outputTokens: 12 }, cost: { status: 'unsupported' } });
    expect(usage.runs.map((run: { groups: Array<{ modelId: string }> }) => run.groups[0]?.modelId)).toEqual(['model-a', 'model-b']);
    expect(usage.runs[0].runId).not.toBe(usage.runs[1].runId);
  });

  it('saves the fixed usage snapshot even when worker teardown fails', async () => {
    mockCreate.mockResolvedValueOnce({ agentId: 'agent-usage-stop-failure', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() });
    mockSend.mockResolvedValue({ runId: 'first', status: 'finished', result: 'done', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
    vi.spyOn(WorkerSession.prototype, 'stop').mockRejectedValueOnce(new Error('worker stop failed'));
    await expect(runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: false })).rejects.toThrow('ownership is retained');
    const history = await loadSessionUsageHistory(sessionUsageHistoryPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-usage-stop-failure' }));
    expect(history?.runs[0]?.groups[0]).toMatchObject({ source: 'sdk', tokens: { inputTokens: 4, outputTokens: 2 } });
  });

  it('reports a usage write failure without preventing teardown or resume', async () => {
    mockSend.mockResolvedValue({ runId: 'first', status: 'finished', result: 'done', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
    const events: SessionLogEvent[] = [];
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe((event) => events.push(event));
    const options = { issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false };
    vi.spyOn(usageHistoryModule, 'saveSessionUsageRun').mockRejectedValueOnce(new Error('disk full'));
    await expect(runConductorSession({ ...options, sessionLogger: logger, waitForOperatorExit: false })).resolves.toMatchObject({ agentId: 'agent-test' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'harness.warning', message: expect.stringContaining('usage 履歴を保存できません') }));
    await expect(runConductorSession({ ...options, resumeAgentId: 'agent-test', waitForOperatorExit: false, bindOperatorInput: (api) => { api.submit('/exit'); } })).resolves.toMatchObject({ agentId: 'agent-test' });
  });

  it('saves the fixed nonzero snapshot on shutdown signal and excludes usage arriving during teardown', async () => {
    const shutdown = new AbortController();
    const pending = createDeferred<{ runId: string; status: string; result: string; modelId: string; usage: { inputTokens: number; outputTokens: number; totalTokens: number } }>();
    mockSend.mockResolvedValueOnce({ runId: 'before-signal', status: 'finished', result: 'done', modelId: 'early-model', usage: { inputTokens: 8, outputTokens: 3, totalTokens: 11 } });
    mockSend.mockReturnValueOnce(pending.promise);
    const events: SessionLogEvent[] = [];
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe((event) => events.push(event));
    mockClose.mockImplementationOnce(async () => {
      pending.resolve({ runId: 'after-signal', status: 'finished', result: 'done', modelId: 'late-model', usage: { inputTokens: 99, outputTokens: 9, totalTokens: 108 } });
      await vi.waitFor(() => expect(events.some((event) => event.type === 'conductor.send' && event.runId === 'after-signal')).toBe(true));
    });
    let api!: OperatorInputBindingApi;
    const postLoop = vi.fn();
    const session = runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}), shutdownSignal: shutdown.signal, registerProcessSignalHandlers: false, waitForOperatorExit: true, sessionLogger: logger, onPostLoopWait: postLoop, bindOperatorInput: (binding) => { api = binding; } });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'conductor.send' && event.runId === 'before-signal')).toBe(true));
    await vi.waitFor(() => expect(postLoop).toHaveBeenCalled());
    api.submit('continue');
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    // SIGINT's registered handler aborts this same shutdown signal; do not signal the test process.
    shutdown.abort();
    const result = await session;
    expect(result.sessionModels.conductor.lastUsedModelId).toBe('early-model');
    const history = await loadSessionUsageHistory(sessionUsageHistoryPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' }));
    expect(history?.runs).toHaveLength(1);
    expect(history?.runs[0]?.models.conductor.lastUsedModelId).toBe('early-model');
    expect(history?.runs[0]?.groups).toEqual([expect.objectContaining({ agentKind: 'conductor', modelId: 'early-model', tokens: { inputTokens: 8, outputTokens: 3, totalTokens: 11 } })]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'conductor.send', runId: 'after-signal', late: true }));
  });

  it('keeps the fixed usage and model snapshot when a send completes during teardown', async () => {
    const pending = createDeferred<{ runId: string; status: string; result: string; modelId: string; usage: { inputTokens: number; outputTokens: number; totalTokens: number } }>();
    mockSend.mockReturnValueOnce(pending.promise);
    const events: SessionLogEvent[] = [];
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe((event) => events.push(event));
    mockClose.mockImplementationOnce(async () => {
      pending.resolve({ runId: 'late', status: 'finished', result: 'done', modelId: 'late-model', usage: { inputTokens: 99, outputTokens: 9, totalTokens: 108 } });
      await vi.waitFor(() => expect(events.some((event) => event.type === 'conductor.send' && event.runId === 'late')).toBe(true));
    });
    let api!: OperatorInputBindingApi;
    const session = runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: true, sessionLogger: logger, bindOperatorInput: (binding) => { api = binding; } });
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledOnce());
    api.submit('/close');
    const result = await session;
    expect(result.sessionModels.conductor.lastUsedModelId).toBeUndefined();
    expect(result.sessionUsage).toBeUndefined();
    const path = sessionUsageHistoryPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' });
    const run = (await loadSessionUsageHistory(path))?.runs[0];
    expect(run?.groups).toEqual([]);
    expect(run?.models.conductor.lastUsedModelId).toBeUndefined();
    expect(events).toContainEqual(expect.objectContaining({ type: 'conductor.send', runId: 'late', late: true }));
  });

  it('does not wait for or include a conductor send completed after the usage snapshot', async () => {
    const pending = createDeferred<{ runId: string; status: string; result: string; modelId: string; usage: { inputTokens: number; outputTokens: number; totalTokens: number } }>();
    mockSend.mockReturnValueOnce(pending.promise);
    const events: SessionLogEvent[] = [];
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe((event) => events.push(event));
    const onSendComplete = vi.fn();
    let api!: OperatorInputBindingApi;
    const session = runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: true, sessionLogger: logger, onSendComplete, bindOperatorInput: (binding) => { api = binding; } });
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledOnce());
    api.submit('/close');
    const result = await session;
    expect(result.sessionModels.conductor.lastUsedModelId).toBeUndefined();
    const path = sessionUsageHistoryPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' });
    expect((await loadSessionUsageHistory(path))?.runs[0]?.groups).toEqual([]);
    const snapshot = () => logger.snapshot({ agentId: 'agent-test', escalations: [], openQuestions: [], sessionModels: result.sessionModels });
    const before = snapshot();
    pending.resolve({ runId: 'late', status: 'finished', result: 'done', modelId: 'late-model', usage: { inputTokens: 99, outputTokens: 9, totalTokens: 108 } });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'conductor.send' && event.runId === 'late')).toBe(true));
    expect(events).toContainEqual(expect.objectContaining({ type: 'conductor.send', runId: 'late', late: true }));
    expect(onSendComplete).toHaveBeenCalledWith(expect.objectContaining({ runId: 'late', late: true }));
    expect(snapshot()).toMatchObject({ sendCount: before.sendCount, lastRunStatus: before.lastRunStatus, lastResult: before.lastResult });
    expect(result.sessionModels.conductor.lastUsedModelId).toBeUndefined();
    expect((await loadSessionUsageHistory(path))?.runs[0]?.groups).toEqual([]);
  });

  it('does not expose a compaction counter for the Cursor SDK backend', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-cursor-usage',
      status: 'finished',
      result: 'done',
      usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreateCursorSdkConductorAgentFactory).toHaveBeenCalledOnce();
    expect(result.sessionUsage).toBeDefined();
    expect(result.sessionUsage).not.toHaveProperty('compactionCount');
  });

  it('forwards Pi compaction and retry notifications to SessionLogger', async () => {
    const events: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    sessionLogger.subscribe((event) => events.push(event));
    let originalOptions!: ConductorAgentCreateOptions;
    mockCreate.mockImplementationOnce(async (options: ConductorAgentCreateOptions) => {
      originalOptions = options;
      options.onWarning?.('Pi settings warning');
      options.onCompactionEvent?.({ type: 'start', reason: 'overflow' });
      options.onCompactionEvent?.({ type: 'end', reason: 'overflow', outcome: 'failed', errorMessage: 'failed' });
      options.onRetryEvent?.({ type: 'auto_retry_end', success: false, attempt: 2, finalError: 'failed' });
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: vi.fn().mockResolvedValue({}) };
    });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, sessionLogger,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: false,
    });
    const failureLog = await readFile(conductorFailureLogPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' }), 'utf8');
    expect(failureLog).toContain('compaction_failed');
    expect(failureLog).toContain('retry_failed');
    expect(failureLog).not.toContain('errorMessage');
    mockResume.mockImplementationOnce(async (_id, options: ConductorAgentCreateOptions) => {
      options.onCompactionEvent?.({ type: 'end', reason: 'threshold', outcome: 'failed', errorMessage: 'second-secret' });
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: vi.fn().mockResolvedValue({}) };
    });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, resumeAgentId: 'agent-test',
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: false,
      bindOperatorInput: (api) => { api.submit('/exit'); },
    });
    const resumedLog = await readFile(conductorFailureLogPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' }), 'utf8');
    expect(resumedLog.split('\n').filter(Boolean)).toHaveLength(3);
    expect(resumedLog).not.toContain('second-secret');
    expect(events.filter((event) => event.type === 'conductor.compaction' || event.type === 'conductor.retry')).toEqual([
      { type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } },
      { type: 'conductor.compaction', event: { type: 'end', reason: 'overflow', outcome: 'failed', errorMessage: 'failed' } },
      { type: 'conductor.retry', event: { type: 'auto_retry_end', success: false, attempt: 2, finalError: 'failed' } },
    ]);
    expect(events).toContainEqual({
      type: 'harness.warning',
      message: 'Pi settings warning',
    });
    originalOptions.onRetryEvent?.({ type: 'auto_retry_end', success: false, attempt: 3, finalError: 'late' });
    expect(await readFile(conductorFailureLogPath({ repoRoot, issueUrl: TEST_ISSUE.url, conductorAgentId: 'agent-test' }), 'utf8')).toBe(resumedLog);
  });

  it('warns once after three consecutive compaction failures and resets after a non-failure', async () => {
    const events: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    sessionLogger.subscribe((event) => events.push(event));
    let conductorOptions!: ConductorAgentCreateOptions;
    mockCreate.mockImplementationOnce(async (options: ConductorAgentCreateOptions) => {
      conductorOptions = options;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      sessionLogger,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    const failed = {
      type: 'end' as const,
      reason: 'threshold' as const,
      outcome: 'failed' as const,
      errorMessage: 'not included in the operator warning',
    };
    const aborted = {
      type: 'end' as const,
      reason: 'manual' as const,
      outcome: 'aborted' as const,
    };
    const succeeded = {
      type: 'end' as const,
      reason: 'threshold' as const,
      outcome: 'success' as const,
    };
    conductorOptions.onCompactionEvent?.(failed);
    conductorOptions.onCompactionEvent?.(failed);
    conductorOptions.onCompactionEvent?.(aborted);
    conductorOptions.onCompactionEvent?.(failed);
    expect(
      events.filter(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('compaction が3回連続で失敗'),
      ),
    ).toHaveLength(0);

    conductorOptions.onCompactionEvent?.(failed);
    conductorOptions.onCompactionEvent?.(failed);
    expect(
      events.filter(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('compaction が3回連続で失敗'),
      ),
    ).toHaveLength(1);
    conductorOptions.onCompactionEvent?.(failed);
    expect(
      events.filter(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('compaction が3回連続で失敗'),
      ),
    ).toHaveLength(1);

    conductorOptions.onCompactionEvent?.(succeeded);
    conductorOptions.onCompactionEvent?.(failed);
    conductorOptions.onCompactionEvent?.(failed);
    expect(
      events.filter(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('compaction が3回連続で失敗'),
      ),
    ).toHaveLength(1);
    conductorOptions.onCompactionEvent?.(failed);
    expect(
      events.filter(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('compaction が3回連続で失敗'),
      ),
    ).toHaveLength(2);

    const warnings = events.filter(
      (event) =>
        event.type === 'harness.warning' &&
        event.message.includes('compaction が3回連続で失敗'),
    );
    expect(warnings.every((event) => !event.message.includes('not included'))).toBe(true);
  });

  it('shares Pi tokens and successful compactions with get_session_usage while omitting estimated cost', async () => {
    let createOptions: ConductorAgentCreateOptions | undefined;
    mockCreate.mockImplementationOnce(async (options: ConductorAgentCreateOptions) => {
      createOptions = options;
      options.onContextCompaction?.();
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: vi.fn().mockResolvedValue({}),
      };
    });
    mockSend.mockResolvedValue({
      runId: 'run-pi-usage',
      status: 'finished',
      result: 'done',
      usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.sessionUsage).toMatchObject({
      totals: {
        rounds: 1,
        tokens: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
      },
      compactionCount: 1,
    });
    expect(result.sessionUsage).not.toHaveProperty('cost');

    const usageTool = createOptions?.customTools?.get_session_usage;
    expect(usageTool).toBeDefined();
    const usageResult = await usageTool!.execute({});
    expect(usageResult.structuredContent).toMatchObject({
      totals: {
        rounds: 1,
        tokens: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
      },
      compactionCount: 1,
    });
    expect(usageResult.structuredContent).not.toHaveProperty('cost');
  });

  it.each(['pi', 'cursor'] as const)('passes connection headers only to the %s backend', async backend => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({ runId: 'headers-run', status: 'finished', result: 'done' });
    const ensembleConfig = { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend, connection: { headers: { 'user-agent': 'fixture-value' } } } };
    await runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot, profile: { conductor: { backend }, workers: [] }, ensembleConfig, permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: false });
    expect(mockCreate.mock.calls[0]![0].connectionHeaders).toEqual(backend === 'pi' ? { 'user-agent': 'fixture-value' } : undefined);
  });

  it.each([
    [TEST_ISSUE.url, 'conductor'],
    [TEST_ISSUE.url, 'configured'],
    ['workspace://history-test', 'conductor'],
    ['workspace://history-test', 'configured'],
  ] as const)('extracts through the Pi adapter for %s using the %s model', async (historyUrl, selection) => {
    let tools: ConductorAgentCreateOptions['customTools'];
    await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
    await writeFile(join(repoRoot, '.ensemble', 'config.yaml'), `conductor:\n  connection:\n    headers:\n      User-Agent: extraction-fixture\n${selection === 'configured' ? '  pi:\n    extraction:\n      model: fixture/chosen\n' : ''}`);
    mockCreatePiRangeExtractionContext.mockImplementationOnce(async (options, signal) => {
      const { projectDir } = resolvePiResourceRoots(options);
      await mkdir(projectDir, { recursive: true });
      await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { fixture: {
        api: 'openai-completions', baseUrl: 'https://example.invalid/v1', apiKey: '!printf fixture-key',
        models: [{ id: 'model', contextWindow: 4096, maxTokens: 512 }, { id: 'chosen', contextWindow: 4096, maxTokens: 512 }],
      } } }));
      const actual = await vi.importActual<typeof import('./pi-range-extraction-model.js')>('./pi-range-extraction-model.js');
      return actual.createPiRangeExtractionContext(options, signal);
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(init!.body as string);
      const user = body.messages.find((message: any) => message.role === 'user');
      const content = typeof user.content === 'string' ? user.content : user.content.map((part: any) => part.text).join('');
      const data = JSON.parse(content);
      const answer = JSON.stringify({ findings: [{ text: 'finding', refs: [data.fragments[0].ref] }] });
      return new Response([
        `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'model', choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] })}\n\n`,
        'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      tools = agentOptions.customTools;
      agentOptions.onPiModelResolved?.('fixture/model');
      return {
        agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage(),
      } as any;
    });
    const huge = '本文😀\\"\n'.repeat(8000);
    const hugeId = 'x'.repeat(20_000);
    const endId = 'y'.repeat(20_000);
    mockSend.mockImplementationOnce(async () => {
      const time = '2027-01-01T00:00:00.000Z';
      const item = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp: time, message });
      const transcript = [
        { type: 'session', version: 3, id: 'agent-test', cwd: repoRoot, timestamp: time },
        item('a', null, { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'report_session_state', arguments: { statusLine: '作業開始', workUnitStart: true } }], timestamp: 1, api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse' }),
        item(hugeId, 'a', { role: 'toolResult', toolCallId: 'call', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 1 }),
        item('large', hugeId, { role: 'user', content: [{ type: 'text', text: huge }], timestamp: 1 }),
        item(endId, 'large', { role: 'user', content: [{ type: 'text', text: 'end' }], timestamp: 1 }),
      ];
      const dir = piConductorSessionDir({ cwd: repoRoot, issueUrl: historyUrl });
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'history.jsonl'), transcript.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
      const piTools = toPiCodingAgentTools(tools!);
      const list = piTools.find((tool) => tool.name === 'list_work_units')!;
      const read = piTools.find((tool) => tool.name === 'read_session_range')!;
      const extract = piTools.find((tool) => tool.name === 'extract_session_range')!;
      const invoke = async (tool: typeof list, args: object) => {
        const result = await tool.execute('call-id', args as never, undefined, undefined, undefined as never);
        const response = result.content[0]!.text;
        expect(Buffer.byteLength(response)).toBeLessThanOrEqual(16 * 1024);
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(16 * 1024);
        return JSON.parse(response);
      };
      let listed = await invoke(list, {});
      const snapshotId = listed.snapshotId;
      let listText = '';
      let listFragments = 0;
      while (true) {
        expect(listed.offset).toBe(listText.length);
        listText += listed.fragment;
        listFragments++;
        if (listed.pageComplete) break;
        listed = await invoke(list, { cursor: listed.cursor });
      }
      expect(listFragments).toBeGreaterThan(1);
      const unit = JSON.parse(listText).units[0];
      expect(unit.startEntryId).toBe(hugeId);
      expect(unit.endEntryId).toBe(endId);
      let part = await invoke(read, { snapshotId, workUnitStartEntryId: unit.startEntryId, limit: 1 });
      let text = '';
      const pages: any[] = [];
      let fragments = 0;
      while (true) {
        expect(part.offset).toBe(text.length);
        text += part.fragment;
        fragments++;
        if (part.pageComplete) { pages.push(JSON.parse(text)); text = ''; }
        if (part.rangeComplete) break;
        part = await invoke(read, { cursor: part.cursor });
      }
      expect(fragments).toBeGreaterThan(3);
      const messages = pages.flatMap((page) => page.messages);
      expect(messages.map((entry: any) => entry.entryId)).toEqual(['a', hugeId, 'large', endId]);
      expect(messages[2].entry.message.content[0].text).toBe(huge);
      let extracted = await invoke(extract, { snapshotId, workUnitStartEntryId: unit.startEntryId, focus: 'decisions' });
      let extractedText = '';
      const replayCursor = extracted.replayCursor;
      const requestCount = fetchMock.mock.calls.length;
      while (true) {
        expect(extracted.offset).toBe(extractedText.length);
        extractedText += extracted.fragment;
        if (extracted.complete) break;
        extracted = await invoke(extract, { cursor: extracted.cursor });
      }
      const result = JSON.parse(extractedText);
      expect(result.snapshotId).toBe(snapshotId);
      expect(result.findings.some((finding: any) => finding.entryIds.includes(hugeId))).toBe(true);
      await invoke(extract, { cursor: replayCursor });
      expect(fetchMock).toHaveBeenCalledTimes(requestCount);
      expect(mockCreatePiRangeExtractionContext).toHaveBeenCalledOnce();
      expect(mockCreatePiRangeExtractionContext.mock.calls[0]![0].modelId).toBe(selection === 'configured' ? 'fixture/chosen' : 'fixture/model');
      expect(mockCreatePiRangeExtractionContext.mock.calls[0]![0].connectionHeaders).toEqual({ 'user-agent': 'extraction-fixture' });
      expect(new Headers(fetchMock.mock.calls[0]![1]!.headers).get('user-agent')).toBe('extraction-fixture');
      expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).model).toBe(selection === 'configured' ? 'chosen' : 'model');
      return { runId: 'history', status: 'finished', result: 'done' };
    });
    await runConductorSession({
      issueUrl: historyUrl, repoRoot, conductorCwd: repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: false,
    });
    await expect(tools!.list_work_units!.execute({})).rejects.toThrow('shutdown');
    await expect(tools!.extract_session_range!.execute({})).rejects.toThrow('shutdown');
  });

  it('disposes history tools when Pi startup fails', async () => {
    let tools: ConductorAgentCreateOptions['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      tools = agentOptions.customTools;
      throw new Error('injected startup failure');
    });
    await expect(runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: false,
    })).rejects.toThrow('injected startup failure');
    await expect(tools!.list_work_units!.execute({})).rejects.toThrow('shutdown');
  });

  it('does not register Pi history tools for a Cursor conductor', async () => {
    mockSend.mockResolvedValue({ runId: 'cursor', status: 'finished', result: 'done' });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false, waitForOperatorExit: false,
    });
    const tools = mockCreate.mock.calls[0]![0].customTools;
    expect(tools?.list_work_units).toBeUndefined();
    expect(tools?.read_session_range).toBeUndefined();
  });

  it('persists and observes a work-unit start without changing the status display', async () => {
    let conductorTools: ConductorAgentCreateOptions['customTools'];
    let statusResult: ConductorToolResult | undefined;
    let observedState: unknown;
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementationOnce(async () => {
      await conductorTools!.report_session_state!.execute({
        statusLine: 'レビューと修正を開始', workUnitStart: true,
      });
      statusResult = await conductorTools!.report_session_state!.execute({
        statusLine: 'レビュー中：CIテスト待ち', workUnitStart: false,
      });
      const paths = resolveEnsemblePaths({ repoRoot });
      const store = await loadSessionResumeStore(paths.canonicalSessionResumeStorePath(TEST_ISSUE.url, 'agent-test'));
      const observation = await sendOpenQuestionControlRequest<{ sessionState: unknown }>(
        store!.harnessSocketPath!, { method: OPEN_QUESTION_CONTROL_METHODS.observe },
      );
      observedState = observation.sessionState;
      return {
        runId: 'run-session-status',
        status: 'finished',
        result: 'reported',
      };
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(conductorTools?.report_session_state).toBeDefined();
    expect(statusResult?.structuredContent).toEqual({
      statusLine: 'レビュー中：CIテスト待ち',
    });
    const paths = resolveEnsemblePaths({ repoRoot });
    const slugStatePath = paths.canonicalSessionStatePath(
      TEST_ISSUE.url,
      'agent-test',
    );
    await expect(loadSessionStateStore(slugStatePath)).resolves.toMatchObject({
      current: {
        statusLine: 'レビュー中：CIテスト待ち',
        reportedAt: expect.any(Number),
      },
      history: [{
        statusLine: 'レビューと修正を開始',
        reportedAt: expect.any(Number),
        workUnitStart: true,
      }],
    });
    expect(observedState).toMatchObject({
      current: { statusLine: 'レビュー中：CIテスト待ち', reportedAt: expect.any(Number) },
      history: [{ statusLine: 'レビューと修正を開始', workUnitStart: true }],
    });
    expect((observedState as { current: object }).current).not.toHaveProperty('workUnitStart');
    await expect(access(paths.legacyHashSessionStatePath('agent-test'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('adds the user-wide document to conductor and worker prompts from the shared user root', async () => {
    await writeFile(
      join(userEnsembleRoot, 'AGENTS.md'),
      'Shared operator context for every repository.',
    );
    let workerPrompt = '';
    const promptSession = vi.fn(async (_sessionId: string, prompt: string) => {
      workerPrompt = prompt;
      return { stopReason: 'end_turn', responseText: 'ready' };
    });
    const connectAcp = vi.fn(async () =>
      ({
        newSession: vi.fn().mockResolvedValue('worker-session'),
        loadSession: vi.fn().mockResolvedValue(undefined),
        promptSession,
        cancelSession: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
      }) as unknown as AcpBridge,
    );
    mockSend.mockResolvedValue({
      runId: 'run-user-instructions',
      status: 'finished',
      result: 'started',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'main',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.stringContaining(
          'Shared operator context for every repository.',
        ),
      }),
    );
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.stringContaining('## Prepared Materials'),
      }),
    );
    expect(workerPrompt).toContain(
      '### User instructions (~/.ensemble/AGENTS.md)',
    );
    expect(workerPrompt).toContain(
      'Shared operator context for every repository.',
    );
  });

  it(
    'fails before fetching the Issue or starting the agent when the user document is unreadable',
    async () => {
      await mkdir(join(userEnsembleRoot, 'AGENTS.md'));

      await expect(
        runConductorSession({
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile: { workers: [] },
          permissionPipeline: new PermissionPipeline({}),
          registerProcessSignalHandlers: false,
        }),
      ).rejects.toThrow(/Failed to read user instructions at .*AGENTS\.md/);

      expect(issueContextModule.fetchIssueContext).not.toHaveBeenCalled();
      expect(mockCreate).not.toHaveBeenCalled();
    },
  );

  it('passes profile conductor builtinTools to the backend factory', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-pi-tools-disabled',
      status: 'finished',
      result: 'started',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi', builtinTools: false }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ builtinTools: false }),
    );
  });

  it('passes resolved Pi resource roots and chunked-compaction settings to create options', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-pi-resources',
      status: 'finished',
      result: 'started',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend: 'pi',
          pi: {
            agentDir: '~/.custom-pi',
            projectDir: '.custom-project-pi',
            compaction: { enabled: false, model: 'fixture/model', stageMaxTokens: { continuation: 7000 } },
          },
        },
      },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        pi: {
          agentDir: join(homedir(), '.custom-pi'),
          projectDir: join(repoRoot, '.custom-project-pi'),
        },
        piCompaction: { enabled: false, model: 'fixture/model', stageMaxTokens: { continuation: 7000 } },
      }),
    );
  });

  it.each([
    { name: 'default', env: undefined, config: undefined, expected: 'home', backend: 'pi', workspace: false },
    { name: 'empty env', env: '', config: undefined, expected: 'home', backend: 'pi', workspace: false },
    { name: 'Pi env', env: 'environment-pi', config: undefined, expected: 'env', backend: 'pi', workspace: false },
    { name: 'config wins', env: 'environment-pi', config: './configured-pi', expected: 'config', backend: 'pi', workspace: false },
    { name: 'tilde config', env: undefined, config: '~/configured-pi', expected: 'tilde', backend: 'pi', workspace: false },
    { name: 'empty programmatic config', env: 'environment-pi', config: '', expected: 'env', backend: 'pi', workspace: false },
    { name: 'whitespace Pi env', env: '   ', config: undefined, expected: 'whitespace', backend: 'pi', workspace: false },
    { name: 'Cursor conductor', env: undefined, config: undefined, expected: 'home', backend: 'cursor', workspace: false },
    { name: 'workspace', env: undefined, config: undefined, expected: 'home', backend: 'pi', workspace: true },
  ] as const)('shares the session Pi root with builtin worker: $name', async (scenario) => {
    stubUnusedControlServer();
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(userEnsembleRoot, 'separate-ensemble'));
    vi.stubEnv('PI_CODING_AGENT_DIR', scenario.env);
    mockSend.mockResolvedValue({ runId: 'root-case', status: 'finished', result: 'done' });
    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        backend: scenario.backend,
        ...(scenario.config !== undefined ? { pi: { agentDir: scenario.config } } : {}),
      },
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'pi' as const, pi: { runtime: 'builtin' as const } },
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    let observed: NodeJS.ProcessEnv | undefined;
    const startWorkers = WorkerSession.prototype.startWorkers;
    vi.spyOn(WorkerSession.prototype, 'startWorkers').mockImplementation(function (this: WorkerSession) {
      const options = (this as unknown as { options: { workers: Array<{ spawn?: { env?: NodeJS.ProcessEnv } }> } }).options;
      observed = { ...options.workers[0]?.spawn?.env };
      startWorkers.call(this);
    });
    const issueUrl = scenario.workspace ? 'workspace://research' : TEST_ISSUE.url;
    await runConductorSession({
      issueUrl, repoRoot, conductorCwd: repoRoot,
      profile: { conductor: { backend: scenario.backend }, workers: [{ name: 'implementer', kind: 'implementer' }] },
      ensembleConfig: config, defaultAcp: { config, env: {} },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      registerProcessSignalHandlers: false, waitForOperatorExit: false,
    });
    const expected = {
      home: join(userEnsembleRoot, '.ensemble', 'pi'),
      env: join(repoRoot, 'environment-pi'),
      config: join(repoRoot, 'configured-pi'),
      tilde: join(userEnsembleRoot, 'configured-pi'),
      whitespace: join(repoRoot, '   '),
    }[scenario.expected];
    if (scenario.backend === 'pi') {
      const options = mockCreate.mock.calls[0]![0] as ConductorAgentCreateOptions;
      expect(resolvePiResourceRoots({ cwd: options.cwd, pi: options.pi }).agentDir).toBe(expected);
    }
    const paths = resolveEnsemblePaths({ repoRoot, piAgentDir: expected });
    const home = scenario.workspace
      ? paths.piWorkspaceWorkerDir('implementer', 'research')
      : paths.piWorkerDir('implementer', TEST_ISSUE.number);
    expect(observed).toMatchObject({
      PI_CODING_AGENT_DIR: expected,
      HOME: home,
      USERPROFILE: home,
      PI_CODING_AGENT_SESSION_DIR: join(home, 'sessions'),
    });
    expect(piConductorSessionDir({ cwd: repoRoot, issueUrl })).toContain(join('separate-ensemble', scenario.workspace ? 'workspaces' : 'sessions'));
  });

  it('shares a custom Pi user root with builtin workers and isolates their logs', async () => {
    stubUnusedControlServer();
    mockSend.mockResolvedValue({
      runId: 'run-builtin-pi-root',
      status: 'finished',
      result: 'done',
    });
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        backend: 'pi' as const,
        pi: { agentDir: './custom-pi-user' },
      },
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        defaultPreset: 'pi' as const,
        pi: { runtime: 'builtin' as const },
      },
    };
    let conductorTools: ConductorAgentCreateOptions['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-builtin-pi-root',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementationOnce(async () => {
      await conductorTools!.prompt_worker!.execute({
        worker: 'implementer',
        instruction: 'verify the builtin Pi worker resource roots',
      });
      return {
        runId: 'run-builtin-pi-root',
        status: 'finished',
        result: 'done',
      };
    });
    const bridge = {
      newSession: vi.fn().mockResolvedValue('builtin-pi-worker-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      cancelSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn().mockResolvedValue(bridge);
    const workerPath = join(repoRoot, '.ensemble', 'worktrees', 'issue-1');
    await mkdir(workerPath, { recursive: true });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        conductor: { backend: 'pi' },
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      ensembleConfig,
      defaultAcp: { config: ensembleConfig, env: {} },
      workerWorktree: {
        path: workerPath,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      connectAcp,
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    const workerSpawn = connectAcp.mock.calls[0]?.[0].spawn;
    const paths = resolveEnsemblePaths({
      repoRoot,
      piAgentDir: join(repoRoot, 'custom-pi-user'),
    });
    expect(workerSpawn?.env).toMatchObject({
      HOME: paths.piWorkerDir('implementer', TEST_ISSUE.number),
      USERPROFILE: paths.piWorkerDir('implementer', TEST_ISSUE.number),
      PI_CODING_AGENT_DIR: join(repoRoot, 'custom-pi-user'),
      PI_CODING_AGENT_SESSION_DIR:
        paths.piWorkerSessionsDir('implementer', TEST_ISSUE.number),
    });
    expect(workerSpawn?.env).not.toHaveProperty('PI_ACP_SESSION_MAP_PATH');
    expect(workerSpawn?.env?.PI_ACP_PI_COMMAND).toBe(
      resolveBuiltinPiCliEnvWrapperPath(),
    );
    expect(workerSpawn?.env?.ENSEMBLE_PI_CLI_EXECUTABLE).toBe(
      resolveBundledPiCliPath(),
    );
    const resumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-builtin-pi-root',
      }),
    );
    expect(resumeStore?.workers.implementer?.piWorkerHome).toBe(
      paths.piWorkerDir('implementer', TEST_ISSUE.number),
    );
  });

  it.each([true, false])('resumes builtin Pi with saved home present=%s after agentDir changes', async (hasSavedHome) => {
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(userEnsembleRoot, 'separate-ensemble'));
    const agentId = 'resume-builtin-pi-saved-home';
    const oldAgentDir = join(repoRoot, 'old-pi-agent');
    const currentAgentDir = join(repoRoot, 'current-pi-agent');
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        pi: { agentDir: currentAgentDir },
      },
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        defaultPreset: 'pi' as const,
        pi: { runtime: 'builtin' as const },
      },
    };
    const savedWorkerHome = resolveEnsemblePaths({
      repoRoot,
      piAgentDir: oldAgentDir,
    }).piWorkerDir('implementer', TEST_ISSUE.number);
    const expectedWorkerHome = hasSavedHome
      ? savedWorkerHome
      : resolveEnsemblePaths({ repoRoot }).piWorkerDir('implementer', TEST_ISSUE.number);
    const savedSpawn = acpSpawnFingerprint(
      resolveWorkerAcpSpawn({
        defaultOptions: { config: ensembleConfig, env: {} },
      }),
    );
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        conductorBackend: 'pi',
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: {
          workers: [{ name: 'implementer', kind: 'implementer' }],
        },
        openQuestions: [],
        sequence: 0,
        workers: {
          implementer: {
            acpSessionId: 'saved-builtin-pi-session',
            acpCwd: repoRoot,
            ...(hasSavedHome ? { piWorkerHome: savedWorkerHome } : {}),
            acpSpawn: savedSpawn,
          },
        },
        updatedAt: 0,
      },
    );

    const bridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn().mockResolvedValue('unexpected-new-session'),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      cancelSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn().mockResolvedValue(bridge);
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockSend.mockResolvedValue({
      runId: 'run-resume-builtin-pi-saved-home',
      status: 'finished',
      result: 'resumed',
    });

    stubUnusedControlServer();
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        conductor: { backend: 'pi' },
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      ensembleConfig,
      defaultAcp: { config: ensembleConfig, env: {} },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      connectAcp,
      maxTurns: 5,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    const resumeOptions = mockResume.mock.calls[0]![1] as ConductorAgentCreateOptions;
    expect(resolvePiResourceRoots({ cwd: resumeOptions.cwd, pi: resumeOptions.pi }).agentDir).toBe(currentAgentDir);
    expect(connectAcp.mock.calls[0]?.[0].spawn.env).toMatchObject({
      HOME: expectedWorkerHome,
      USERPROFILE: expectedWorkerHome,
      PI_CODING_AGENT_DIR: currentAgentDir,
      PI_CODING_AGENT_SESSION_DIR: join(expectedWorkerHome, 'sessions'),
      ENSEMBLE_PI_RESUME_SESSION_ID: 'saved-builtin-pi-session',
      ENSEMBLE_PI_RESUME_CWD: repoRoot,
    });
    expect(bridge.loadSession).toHaveBeenCalledWith(
      'saved-builtin-pi-session',
      repoRoot,
      expect.any(Function),
    );
    expect(bridge.newSession).not.toHaveBeenCalled();
    const resumedStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
    );
    expect(resumedStore?.workers.implementer?.piWorkerHome).toBe(
      expectedWorkerHome,
    );
  });

  it('does not fail at backend selection before the Pi agent is created', async () => {
    const resolveWorkerWorkspace = vi
      .spyOn(worktreeModule, 'resolveWorkerWorkspace')
      .mockResolvedValue({
        path: join(repoRoot, 'worker'),
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: false,
      });
    mockSend.mockResolvedValue({
      runId: 'run-pi-selection',
      status: 'finished',
      result: 'done',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(resolveWorkerWorkspace).not.toHaveBeenCalled();
    expect(mockCreatePiConductorAgentFactory).toHaveBeenCalledOnce();
  });

  it('persists the selected profile backend in the session resume store', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-pi-stub',
      status: 'finished',
      result: 'done',
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      conductorAgentFactory: { create: mockCreate, resume: mockResume },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.sessionUsage).toBeDefined();
    expect(result.sessionUsage).not.toHaveProperty('compactionCount');

    const resumeStore = await loadSessionResumeStore(
      resolveEnsemblePaths({ repoRoot }).canonicalSessionResumeStorePath(
        TEST_ISSUE.url,
        'agent-test',
      ),
    );
    expect(resumeStore?.conductorBackend).toBe('pi');
  });

  it('persists the Cursor bootstrap run ID and conductor cwd for provider history', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-cursor-bootstrap',
      status: 'finished',
      result: 'started',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' },
      },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    const cursorResumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
    );
    expect(cursorResumeStore).toMatchObject({
      conductorBackend: 'cursor',
      conductorCwd: expect.any(String),
      cursorBootstrapRunId: 'run-cursor-bootstrap',
    });
  });

  it('does not close the old conductor twice when teardown follows failed reconnect', async () => {
    stubUnusedControlServer();
    const oldClose = vi.fn().mockResolvedValue(undefined);
    const initialSend = vi.fn().mockResolvedValue({
      runId: 'run-cursor-auth-error',
      status: 'error',
      error: { code: 'auth', message: 'Cursor authentication failed' },
    });
    const agent = {
      agentId: 'cursor-reconnect-close-once',
      send: initialSend,
      close: oldClose,
      getUsage: createMockConductorGetUsage(),
    };
    const factory = {
      create: vi.fn().mockResolvedValue(agent),
      resume: vi.fn().mockRejectedValue(new Error('resume unavailable')),
    };
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        backend: 'cursor' as const,
      },
    };

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      ensembleConfig,
      conductorAgentFactory: factory,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(initialSend).toHaveBeenCalledOnce();
    expect(factory.resume).toHaveBeenCalledOnce();
    expect(oldClose).toHaveBeenCalledOnce();
  });

  it('restores incomplete Cursor bootstrap state on --continue without replaying the failed prompt', async () => {
    stubUnusedControlServer();
    const agentId = 'cursor-bootstrap-incomplete-resume';
    const initialPromptSend = vi.fn().mockResolvedValue({
      runId: 'run-cursor-bootstrap-auth-error',
      status: 'error',
      error: { code: 'auth', message: 'Cursor authentication failed' },
    });
    const initialAgentClose = vi.fn().mockResolvedValue(undefined);
    const initialAgent = {
      agentId,
      send: initialPromptSend,
      close: initialAgentClose,
      getUsage: createMockConductorGetUsage(),
    };
    const automaticallyResumedSend = vi.fn();
    const automaticallyResumedClose = vi.fn().mockResolvedValue(undefined);
    const automaticallyResumedAgent = {
      agentId,
      send: automaticallyResumedSend,
      close: automaticallyResumedClose,
      getUsage: createMockConductorGetUsage(),
    };
    const continuedSend = vi.fn().mockResolvedValue({
      runId: 'run-after-continue',
      status: 'finished',
      result: 'continued',
    });
    const continuedAgent = {
      agentId,
      send: continuedSend,
      close: vi.fn().mockResolvedValue(undefined),
      getUsage: createMockConductorGetUsage(),
    };
    const factory = {
      create: vi.fn().mockResolvedValue(initialAgent),
      resume: vi
        .fn()
        .mockResolvedValueOnce(automaticallyResumedAgent)
        .mockResolvedValueOnce(continuedAgent),
    };
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        backend: 'cursor' as const,
      },
    };
    const profile = {
      conductor: { backend: 'cursor' as const },
      workers: [],
    };

    const firstRun = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile,
      ensembleConfig,
      conductorAgentFactory: factory,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(firstRun.stopReason).toBe('error');
    expect(initialPromptSend).toHaveBeenCalledOnce();
    expect(factory.resume).toHaveBeenCalledOnce();
    expect(automaticallyResumedSend).not.toHaveBeenCalled();
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      cursorBootstrapComplete: false,
    });

    const nextOperatorInput = 'continue with a fresh operator instruction';
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile,
      ensembleConfig,
      conductorAgentFactory: factory,
      resumeAgentId: agentId,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      bindOperatorInput: (api) => {
        api.submit(nextOperatorInput);
      },
    });

    const compiledPrompt = (
      factory.create.mock.calls[0]![0] as ConductorAgentCreateOptions
    ).systemPrompt;
    expect(factory.resume).toHaveBeenCalledTimes(2);
    expect(continuedSend).toHaveBeenCalledOnce();
    const continuedPrompt = continuedSend.mock.calls[0]![0] as string;
    expect(continuedPrompt).toContain(compiledPrompt);
    expect(continuedPrompt).toContain('## 今回のセッションイベント');
    expect(continuedPrompt).toContain(nextOperatorInput);
    expect(continuedPrompt).not.toContain(
      'Cursor authentication failed',
    );
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      cursorBootstrapComplete: true,
    });
  });

  it('refuses a non-TTY resume when a legacy Cursor bootstrap result is unknown', async () => {
    const agentId = 'legacy-cursor-bootstrap-non-tty';
    const resumeStorePath = await saveLegacyCursorResumeStore(agentId);
    const factory = {
      create: vi.fn(),
      resume: vi.fn(),
    };
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        backend: 'cursor' as const,
      },
    };

    await expect(
      runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { conductor: { backend: 'cursor' }, workers: [] },
        ensembleConfig,
        conductorAgentFactory: factory,
        resumeAgentId: agentId,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      }),
    ).rejects.toThrow(
      'stdin / stdout / stderr がすべて対話 TTY の環境で `--continue` し',
    );

    expect(factory.resume).not.toHaveBeenCalled();
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      cursorBootstrapRunId: 'legacy-bootstrap-run',
    });
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.not.toHaveProperty(
      'cursorBootstrapComplete',
    );
  });

  it.each([
    {
      assumption: 'assume-complete',
      savedValue: true,
      expectCompiledPrompt: false,
    },
    {
      assumption: 'assume-incomplete',
      savedValue: false,
      expectCompiledPrompt: true,
    },
  ] as const)(
    'persists legacy bootstrap choice $assumption and honors it after --continue',
    async ({ assumption, savedValue, expectCompiledPrompt }) => {
      stubUnusedControlServer();
      const agentId = `legacy-cursor-bootstrap-tty-${assumption}`;
      const resumeStorePath = await saveLegacyCursorResumeStore(agentId);
      const firstSend = vi.fn();
      let bootstrapStoredAtDispatch: boolean | undefined;
      const secondSend = vi.fn().mockImplementation(async () => {
        bootstrapStoredAtDispatch = (
          await loadSessionResumeStore(resumeStorePath)
        )?.cursorBootstrapComplete;
        return {
          runId: 'run-after-legacy-bootstrap-choice',
          status: 'finished',
          result: 'continued',
        };
      });
      const firstAgent = {
        agentId,
        send: firstSend,
        close: vi.fn().mockResolvedValue(undefined),
        getUsage: createMockConductorGetUsage(),
      };
      const secondAgent = {
        agentId,
        send: secondSend,
        close: vi.fn().mockResolvedValue(undefined),
        getUsage: createMockConductorGetUsage(),
      };
      const factory = {
        create: vi.fn(),
        resume: vi
          .fn()
          .mockResolvedValueOnce(firstAgent)
          .mockResolvedValueOnce(secondAgent),
      };
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend: 'cursor' as const,
        },
      };
      const profile = {
        conductor: { backend: 'cursor' as const },
        workers: [],
      };
      const firstLog = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      const firstEvents: SessionLogEvent[] = [];
      firstLog.subscribe((event) => firstEvents.push(event));
      const firstShutdown = new AbortController();
      let firstApi: OperatorInputBindingApi | undefined;
      const firstSession = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile,
        ensembleConfig,
        conductorAgentFactory: factory,
        resumeAgentId: agentId,
        permissionPipeline: new PermissionPipeline({}),
        sessionLogger: firstLog,
        shutdownSignal: firstShutdown.signal,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
        operatorCanInspectRecovery: true,
        bindOperatorInput: (api) => {
          firstApi = api;
        },
      });

      const secondShutdown = new AbortController();
      let secondApi: OperatorInputBindingApi | undefined;
      let secondSession: Promise<unknown> | undefined;
      try {
        await vi.waitFor(() => expect(firstApi).toBeDefined());
        expect(firstApi!.getCursorBootstrapStatus?.()).toBe('unknown');
        await expect(loadSessionResumeStore(resumeStorePath)).resolves.not.toHaveProperty(
          'cursorBootstrapComplete',
        );
        expect(
          firstEvents.some(
            (event) =>
              event.type === 'harness.warning' &&
              event.message.includes('compiled prompt が provider に届いたか判定できません'),
          ),
        ).toBe(true);
        const status = executeRecoveryInboxCommand(
          firstApi,
          '/recovery bootstrap',
          { canDisplaySensitiveContent: true },
        );
        expect(status.inspection?.text).toContain('dispatch は選択まで停止');
        expect(firstSend).not.toHaveBeenCalled();

        const choice = executeRecoveryInboxCommand(
          firstApi,
          `/recovery bootstrap ${assumption}`,
          { canDisplaySensitiveContent: true },
        );
        expect(choice.inspection?.text).toContain('SessionResumeStore に保存');
        await vi.waitFor(() =>
          expect(firstApi!.getCursorBootstrapStatus?.()).toBe(
            assumption === 'assume-complete' ? 'complete' : 'incomplete',
          ),
        );
        await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
          cursorBootstrapComplete: savedValue,
        });
        expect(firstSend).not.toHaveBeenCalled();

        expect(firstApi!.submit('/exit')).toBe(false);
        await firstSession;

        secondSession = runConductorSession({
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile,
          ensembleConfig,
          conductorAgentFactory: factory,
          resumeAgentId: agentId,
          permissionPipeline: new PermissionPipeline({}),
          shutdownSignal: secondShutdown.signal,
          registerProcessSignalHandlers: false,
          waitForOperatorExit: true,
          bindOperatorInput: (api) => {
            secondApi = api;
            api.submit('fresh input after --continue');
          },
        });

        await vi.waitFor(() => expect(secondSend).toHaveBeenCalledOnce());
        await secondSend.mock.results[0]!.value;
        const resumedPrompt = (
          factory.resume.mock.calls[1]![1] as ConductorAgentCreateOptions
        ).systemPrompt;
        const dispatchedMessage = secondSend.mock.calls[0]![0] as string;
        if (expectCompiledPrompt) {
          expect(dispatchedMessage).toContain(resumedPrompt);
        } else {
          expect(dispatchedMessage).not.toContain(resumedPrompt);
        }
        expect(dispatchedMessage).toContain('fresh input after --continue');
        expect(dispatchedMessage).not.toContain('legacy-bootstrap-run');
        expect(bootstrapStoredAtDispatch).toBe(savedValue);
        await vi.waitFor(async () => {
          await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
            cursorBootstrapComplete: true,
          });
        });
      } finally {
        firstApi?.submit('/exit');
        firstShutdown.abort();
        await firstSession.catch(() => undefined);
        secondApi?.submit('/exit');
        secondShutdown.abort();
        await secondSession?.catch(() => undefined);
      }
    },
  );

  it('persists the v2 resume-feasibility digest without config values', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-pi-config-digest',
      status: 'finished',
      result: 'done',
    });
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        model: 'litellm/model-test',
        backend: 'pi' as const,
      },
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        env: { PROVIDER_TOKEN: 'private-test-value' },
      },
    };

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    const path = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });
    const resumeStore = await loadSessionResumeStore(path);
    expect(resumeStore?.ensembleConfigDigestScheme).toBe(
      'resume-feasibility',
    );
    expect(resumeStore?.ensembleConfigDigest).toBe(
      computeResumeFeasibilityConfigDigest(ensembleConfig),
    );
    expect(resumeStore?.acpModelConfigDigest).toBe(
      computeAcpModelConfigDigest(ensembleConfig),
    );
    expect(await readFile(path, 'utf8')).not.toContain('private-test-value');
  });

  it.each([undefined, 'full'] as const)(
    'resumes after a conductor reasoning change for scheme-less and full stores (%s)',
    async (ensembleConfigDigestScheme) => {
      const agentId = 'resume-config-mismatch';
      const legacySecretMarker = 'LEGACY_WORKER_ACP_SECRET_MARKER';
      const originalConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          model: 'model-before',
          reasoning: 'low',
        },
      };
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: agentId,
      });
      await saveSessionResumeStore(resumeStorePath, {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        ...(ensembleConfigDigestScheme
          ? { ensembleConfigDigestScheme }
          : {}),
        ensembleConfigDigest: computeEnsembleConfigDigest(originalConfig),
        updatedAt: 0,
      });
      const legacyResumeStore = JSON.parse(
        await readFile(resumeStorePath, 'utf8'),
      ) as {
        updatedAt: number;
        workers: Record<string, Record<string, unknown>>;
      };
      legacyResumeStore.workers.implementer = {
        acpSessionId: 'legacy-worker-session',
        acpSpawn: {
          preset: 'custom',
          command: 'custom-acp',
          args: [],
          env: { API_TOKEN: legacySecretMarker },
        },
      };
      await writeFile(resumeStorePath, JSON.stringify(legacyResumeStore));
      const updatedAtBeforeMigration = legacyResumeStore.updatedAt;

      stubUnusedControlServer();
      mockResume.mockImplementationOnce(async () => ({
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      }));
      mockSend.mockResolvedValue({
        runId: `run-config-digest-${ensembleConfigDigestScheme ?? 'legacy'}`,
        status: 'finished',
        result: 'resumed with current config',
      });

      const result = await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        ensembleConfig: {
          ...originalConfig,
          conductor: {
            ...originalConfig.conductor,
            reasoning: 'high',
          },
        },
        resumeAgentId: agentId,
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });

      expect(result.stopReason).toBe('completed');
      expect(mockResume).toHaveBeenCalledOnce();
      expect(mockCreate).not.toHaveBeenCalled();
      const migratedResumeStoreText = await readFile(resumeStorePath, 'utf8');
      expect(migratedResumeStoreText).not.toContain(legacySecretMarker);
      expect(JSON.parse(migratedResumeStoreText)).toMatchObject({
        ...(ensembleConfigDigestScheme
          ? { ensembleConfigDigestScheme }
          : {}),
        ensembleConfigDigest: computeEnsembleConfigDigest(originalConfig),
        workers: {
          implementer: {
            acpSessionId: 'legacy-worker-session',
            acpSpawn: {
              envDigest: computeAcpSpawnEnvDigest({
                API_TOKEN: legacySecretMarker,
              }),
            },
          },
        },
      });
      expect(JSON.parse(migratedResumeStoreText).updatedAt).toBeGreaterThan(
        updatedAtBeforeMigration,
      );
    },
  );

  it('resumes across model, reasoning, and env changes while retaining diagnostic digests', async () => {
    const agentId = 'resume-feasibility-neutral-config-changes';
    const originalConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: {
        ...DEFAULT_ENSEMBLE_CONFIG.conductor,
        model: 'conductor-model-before',
        reasoning: 'low',
      },
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        defaultPreset: 'codex' as const,
        env: { MODEL_PROVIDER: 'provider-before' },
        models: {
          strong: { model: 'provider/model-before', reasoning: 'low' },
        },
        tags: { high: 'strong' },
      },
      session: {
        ...DEFAULT_ENSEMBLE_CONFIG.session,
        worktree: 'in-repo' as const,
      },
    };
    const changedConfig = {
      ...originalConfig,
      conductor: {
        ...originalConfig.conductor,
        model: 'conductor-model-after',
        reasoning: 'high',
      },
      acp: {
        ...originalConfig.acp,
        env: { MODEL_PROVIDER: 'provider-after' },
        models: {
          strong: { model: 'provider/model-after', reasoning: 'high' },
        },
      },
    };
    const expectedSpawn = acpSpawnFingerprint(
      resolveWorkerAcpSpawn({
        modelTag: 'high',
        defaultOptions: { config: originalConfig, env: {} },
      }),
    );
    const currentSpawn = acpSpawnFingerprint(
      resolveWorkerAcpSpawn({
        modelTag: 'high',
        defaultOptions: { config: changedConfig, env: {} },
      }),
    );
    expect(expectedSpawn.model).not.toBe(currentSpawn.model);
    expect(expectedSpawn.reasoning).not.toBe(currentSpawn.reasoning);
    expect(expectedSpawn.envDigest).not.toBe(currentSpawn.envDigest);
    expect(computeResumeFeasibilityConfigDigest(changedConfig)).toBe(
      computeResumeFeasibilityConfigDigest(originalConfig),
    );
    expect(computeAcpModelConfigDigest(changedConfig)).not.toBe(
      computeAcpModelConfigDigest(originalConfig),
    );

    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: {
          workers: [
            { name: 'implementer', kind: 'implementer', modelTag: 'high' },
          ],
        },
        openQuestions: [],
        sequence: 0,
        workers: {
          implementer: {
            acpSessionId: 'saved-worker-session',
            acpCwd: repoRoot,
            acpSpawn: expectedSpawn,
          },
        },
        ensembleConfigDigestScheme: 'resume-feasibility',
        ensembleConfigDigest:
          computeResumeFeasibilityConfigDigest(originalConfig),
        acpModelConfigDigest: computeAcpModelConfigDigest(originalConfig),
        updatedAt: 0,
      },
    );

    const resumedBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn().mockResolvedValue('unexpected-new-session'),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      cancelSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn().mockResolvedValue(resumedBridge);
    mockSend.mockResolvedValue({
      runId: 'run-acp-config-change-resume',
      status: 'finished',
      result: 'done',
    });

    stubUnusedControlServer();
    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [
          { name: 'implementer', kind: 'implementer', modelTag: 'high' },
        ],
      },
      ensembleConfig: changedConfig,
      defaultAcp: { config: changedConfig, env: {} },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      connectAcp,
      maxTurns: 5,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.stopReason).toBe('completed');
    expect(mockResume).toHaveBeenCalledOnce();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockResume.mock.calls[0]?.[1]).toMatchObject({
      modelId: 'conductor-model-after',
      reasoning: 'high',
    });
    expect(connectAcp).toHaveBeenCalledOnce();
    expect(resumedBridge.loadSession).toHaveBeenCalledWith(
      'saved-worker-session',
      repoRoot,
      expect.any(Function),
    );
    expect(resumedBridge.newSession).not.toHaveBeenCalled();
    const resumedStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
    );
    expect(resumedStore?.acpModelConfigDigest).toBe(
      computeAcpModelConfigDigest(originalConfig),
    );
    expect(resumedStore?.workers.implementer?.acpSpawn).toMatchObject({
      model: 'provider/model-after',
      reasoning: 'high',
      envDigest: currentSpawn.envDigest,
    });
  });

  it('reports recovery after a resumed worker thread becomes unreadable without replaying its instruction', async () => {
    const agentId = 'resume-unreadable-worker-thread';
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await saveSessionResumeStore(resumeStorePath, {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      openQuestions: [],
      sequence: 0,
      workers: {
        implementer: {
          acpSessionId: 'saved-worker-session',
          acpCwd: repoRoot,
        },
      },
      updatedAt: 1,
    });

    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider or account encrypted. Start a new thread.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn', responseText: 'resumed' })
      .mockRejectedValueOnce(historyError);
    const oldBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn(),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const persistedIdsAtPromptStart: string[] = [];
    const newPromptSession = vi.fn(
      async (_sessionId: string, _prompt: string) => {
        const store = await loadSessionResumeStore(resumeStorePath);
        persistedIdsAtPromptStart.push(
          store?.workers.implementer?.acpSessionId ?? '',
        );
        return { stopReason: 'end_turn', responseText: 'ready' };
      },
    );
    const newBridge = {
      loadSession: vi.fn(),
      newSession: vi.fn().mockResolvedValue('fresh-worker-session'),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    const outboundMessages: string[] = [];
    let sendCount = 0;
    mockResume.mockImplementationOnce(async (_resumeAgentId, agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async (message: string) => {
      sendCount++;
      outboundMessages.push(message);
      if (sendCount === 1) {
        await conductorTools!.prompt_worker!.execute({
          worker: 'implementer',
          instruction: 'inspect the current issue',
        });
      }
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'done',
      };
    });
    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp,
      maxTurns: 10,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(result.stopReason).toBe('completed');
    expect(oldBridge.loadSession).toHaveBeenCalledWith(
      'saved-worker-session',
      repoRoot,
      expect.any(Function),
    );
    expect(oldBridge.close).toHaveBeenCalledOnce();
    expect(connectAcp).toHaveBeenCalledTimes(2);
    expect(newBridge.newSession).toHaveBeenCalledOnce();
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(persistedIdsAtPromptStart).toEqual(['saved-worker-session']);
    expect(newPromptSession.mock.calls[0]?.[0]).toBe('fresh-worker-session');
    expect(newPromptSession.mock.calls[0]?.[1]).not.toContain(
      'inspect the current issue',
    );
    const persistedStore = await loadSessionResumeStore(resumeStorePath);
    expect(persistedStore?.workers.implementer?.acpSessionId).toBe(
      'fresh-worker-session',
    );
    expect(persistedStore?.workers.implementer?.generations).toEqual([
      expect.objectContaining({
        acpSessionId: 'saved-worker-session',
        nextSessionId: 'fresh-worker-session',
        reason: 'prompt_history_unreadable',
        repoRoot,
        issueUrl: TEST_ISSUE.url,
      }),
    ]);
    expect(persistedStore?.workers.implementer?.handoffPending).toBe(true);
    expect(newPromptSession.mock.calls[0]?.[1]).toContain('以前の会話はこの session に引き継がれていません');
    expect(
      outboundMessages.some((message) =>
        message.includes('inspect the current issue'),
      ),
    ).toBe(false);
    expect(
      emitted.some(
        (event) =>
          event.type === 'worker.failed' &&
          event.failure.error.includes('instruction was not replayed'),
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes(
            'worker.session.recovered name=implementer',
          ),
      ),
    ).toBe(true);

    // A process restart must retain the confirmation gate until the conductor
    // explicitly acknowledges the handoff, without losing the saved history.
    const resumedLoad = createDeferred<void>();
    const resumedReport = createDeferred<{ stopReason: string; responseText: string }>();
    const resumedBridge = {
      loadSession: vi.fn().mockReturnValue(resumedLoad.promise),
      newSession: vi.fn(),
      promptSession: vi.fn().mockReturnValue(resumedReport.promise),
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    mockResume.mockImplementationOnce(async (_id, options) => {
      conductorTools = options.customTools;
      return { agentId, send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    let resumedOperatorApi: OperatorInputBindingApi | undefined;
    const postLoopWait = vi.fn();
    const resumed = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      resumeAgentId: agentId, defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp: vi.fn().mockResolvedValue(resumedBridge), maxTurns: 10,
      disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: true, onPostLoopWait: postLoopWait,
      bindOperatorInput: (api) => { resumedOperatorApi = api; },
    });
    await vi.waitFor(() => expect(resumedBridge.loadSession).toHaveBeenCalledOnce());
    await expect(conductorTools!.confirm_worker_handoff!.execute({ worker: 'implementer', token: 'unknown' })).rejects.toThrow('handoff report');
    expect((await loadSessionResumeStore(resumeStorePath))?.workers.implementer?.handoffPending).toBe(true);
    resumedLoad.resolve();
    await vi.waitFor(() => expect(resumedBridge.promptSession).toHaveBeenCalledOnce());
    await expect(conductorTools!.confirm_worker_handoff!.execute({ worker: 'implementer', token: 'unknown' })).rejects.toThrow('handoff report');
    expect(resumedBridge.promptSession.mock.calls[0]?.[1]).toContain('引き継ぎ確認が完了していません');
    expect(resumedBridge.promptSession.mock.calls[0]?.[1]).not.toContain('中断していた作業を再開してください');
    resumedReport.resolve({ stopReason: 'end_turn', responseText: 'handoff reviewed' });
    await vi.waitFor(() => expect(postLoopWait).toHaveBeenCalledOnce());
    expect((await loadSessionResumeStore(resumeStorePath))?.workers.implementer?.handoffPending).toBe(true);
    await expect(conductorTools!.confirm_worker_handoff!.execute({ worker: 'implementer', token: 'unknown' })).rejects.toThrow('Inspect the handoff report');
    const handoff = await conductorTools!.inspect_worker_handoff!.execute({ worker: 'implementer' });
    const handoffText = JSON.stringify(handoff);
    expect(handoffText).toContain('handoff reviewed');
    const token = handoffText.match(/Confirmation token: ([a-f0-9-]+)/)?.[1];
    expect(token).toBeDefined();
    await conductorTools!.confirm_worker_handoff!.execute({ worker: 'implementer', token });
    expect((await loadSessionResumeStore(resumeStorePath))?.workers.implementer?.handoffPending).toBeUndefined();
    resumedOperatorApi!.submit('/close');
    await resumed;
    const afterRestart = await loadSessionResumeStore(resumeStorePath);
    expect(afterRestart?.workers.implementer?.acpSessionId).toBe('fresh-worker-session');
    expect(afterRestart?.workers.implementer?.generations).toHaveLength(1);
  });

  it.each(['before', 'after'])('does not claim a restart target when recovery save fails %s rename', async (failurePoint) => {
    const agentId = `recovery-save-${failurePoint}`;
    const path = sessionResumeStorePath({ repoRoot, conductorAgentId: agentId });
    await saveSessionResumeStore(path, {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      openQuestions: [], sequence: 0,
      workers: { implementer: { acpSessionId: 'old', acpCwd: repoRoot } },
      updatedAt: 1,
    });
    const persist = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(async (target, store, owner, lease) => {
      if (store.workers.implementer?.acpSessionId === 'new') {
        if (failurePoint === 'after') await persist(target, store, owner, lease);
        throw new Error('injected recovery save failure');
      }
      return persist(target, store, owner, lease);
    });
    const historyError = new Error("The current provider can't read this thread's earlier reasoning, which another provider encrypted.");
    const oldBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValueOnce({ stopReason: 'end_turn' }).mockRejectedValueOnce(historyError),
      close: vi.fn().mockResolvedValue(undefined), cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('new'),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'handoff' }),
      close: vi.fn().mockResolvedValue(undefined), cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    let tools: Parameters<typeof mockCreate>[0]['customTools'];
    mockResume.mockImplementationOnce(async (_id, options) => {
      tools = options.customTools;
      return { agentId, send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    let sent = false;
    mockSend.mockImplementation(async () => {
      if (!sent) {
        sent = true;
        await tools!.prompt_worker!.execute({ worker: 'implementer', instruction: 'inspect' });
      }
      return { runId: 'run', status: 'finished', result: 'done' };
    });
    stubUnusedControlServer();
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const emitted: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => emitted.push(event));
    await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      workerWorktree: { path: repoRoot, branch: 'ensemble/issue-1', issue: TEST_ISSUE, inRepo: true },
      resumeAgentId: agentId, defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(newBridge),
      maxTurns: 10, disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });
    const failureEvent = emitted.find(
      (event): event is Extract<SessionLogEvent, { type: 'worker.failed' }> =>
        event.type === 'worker.failed' &&
        event.failure.acpSessionId === 'new',
    );
    expect(failureEvent?.failure).toMatchObject({
      acpSessionId: 'new',
    });
    expect(failureEvent?.failure.error).toContain(
      'Worker session switch could not be confirmed',
    );
    expect(failureEvent?.failure).not.toHaveProperty('restartSessionId');
    expect(
      sessionLogger.workerFailures.find(
        (failure) => failure.acpSessionId === 'new',
      ),
    ).not.toHaveProperty('restartSessionId');

    const saved = await loadSessionResumeStore(path);
    expect(saved?.workers.implementer?.acpSessionId).toBe(
      failurePoint === 'after' ? 'new' : 'old',
    );
    expect(saved?.workerFailures?.implementer).toBeUndefined();
    if (failurePoint === 'after') {
      expect(saved?.workers.implementer?.generations).toEqual([
        expect.objectContaining({ acpSessionId: 'old', nextSessionId: 'new' }),
      ]);
    }
  });

  it('does not persist an unbootstrapped recovery session and resumes from the prior ID after restart', async () => {
    const agentId = 'resume-worker-bootstrap-failure';
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await saveSessionResumeStore(resumeStorePath, {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      openQuestions: [],
      sequence: 0,
      workers: {
        implementer: {
          acpSessionId: 'saved-worker-session',
          acpCwd: repoRoot,
        },
      },
      updatedAt: 1,
    });

    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn', responseText: 'resumed' })
      .mockRejectedValueOnce(historyError);
    const oldBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn(),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const failedBootstrapPrompt = vi
      .fn()
      .mockRejectedValue(new Error('bootstrap failed'));
    const failedBootstrapBridge = {
      loadSession: vi.fn(),
      newSession: vi.fn().mockResolvedValue('uninitialized-worker-session'),
      promptSession: failedBootstrapPrompt,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const firstConnectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(failedBootstrapBridge);

    let firstConductorTools:
      | Parameters<typeof mockCreate>[0]['customTools']
      | undefined;
    const firstOutboundMessages: string[] = [];
    let firstSendCount = 0;
    mockResume.mockImplementationOnce(async (_resumeAgentId, agentOptions) => {
      firstConductorTools = agentOptions.customTools;
      return {
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async (message: string) => {
      firstSendCount++;
      firstOutboundMessages.push(message);
      if (firstSendCount === 1) {
        await firstConductorTools!.prompt_worker!.execute({
          worker: 'implementer',
          instruction: 'inspect the current issue',
        });
      }
      return {
        runId: `first-run-${firstSendCount}`,
        status: 'finished',
        result: 'done',
      };
    });
    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    const firstResult = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp: firstConnectAcp,
      maxTurns: 10,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(firstResult.stopReason).toBe('completed');
    expect(oldBridge.loadSession).toHaveBeenCalledWith(
      'saved-worker-session',
      repoRoot,
      expect.any(Function),
    );
    expect(failedBootstrapBridge.newSession).toHaveBeenCalledOnce();
    expect(failedBootstrapPrompt).toHaveBeenCalledOnce();
    expect(firstOutboundMessages.some((message) => message.includes(
      'worker.session.recovered',
    ))).toBe(false);
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      workers: {
        implementer: { acpSessionId: 'saved-worker-session' },
      },
    });
    expect(
      emitted.some(
        (event) =>
          event.type === 'worker.failed' &&
          event.failure.error.includes('bootstrap'),
      ),
    ).toBe(true);

    mockSend.mockReset();
    mockSend.mockResolvedValue({
      runId: 'second-run',
      status: 'finished',
      result: 'done',
    });
    const secondPromptSession = vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'resumed again',
    });
    const secondBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn(),
      promptSession: secondPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const secondConnectAcp = vi.fn().mockResolvedValue(secondBridge);
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));

    const secondResult = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp: secondConnectAcp,
      maxTurns: 10,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(secondResult.stopReason).toBe('completed');
    expect(secondConnectAcp).toHaveBeenCalledOnce();
    expect(secondBridge.loadSession).toHaveBeenCalledWith(
      'saved-worker-session',
      repoRoot,
      expect.any(Function),
    );
    expect(secondBridge.loadSession).not.toHaveBeenCalledWith(
      'uninitialized-worker-session',
      expect.anything(),
      expect.anything(),
    );
    expect(secondPromptSession).toHaveBeenCalledOnce();
    expect(secondPromptSession.mock.calls[0]?.[0]).toBe('saved-worker-session');
    expect(secondPromptSession.mock.calls[0]?.[1]).toContain('前回の続き');
  });

  it('bootstraps and persists a fresh session when the resume init prompt cannot read history', async () => {
    const agentId = 'resume-worker-init-prompt-history-error';
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await saveSessionResumeStore(resumeStorePath, {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      openQuestions: [],
      sequence: 0,
      workers: {
        implementer: {
          acpSessionId: 'saved-worker-session',
          acpCwd: repoRoot,
        },
      },
      updatedAt: 1,
    });

    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn(),
      promptSession: vi.fn().mockRejectedValue(historyError),
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const idsAtBootstrap: string[] = [];
    const newPromptSession = vi.fn(async (_sessionId: string, prompt: string) => {
      const store = await loadSessionResumeStore(resumeStorePath);
      idsAtBootstrap.push(
        store?.workers.implementer?.acpSessionId ?? '',
      );
      expect(prompt).toContain('implementer');
      return { stopReason: 'end_turn', responseText: 'ready' };
    });
    const newBridge = {
      loadSession: vi.fn(),
      newSession: vi.fn().mockResolvedValue('fresh-worker-session'),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    mockSend.mockResolvedValue({
      runId: 'init-prompt-recovery',
      status: 'finished',
      result: 'done',
    });
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp,
      maxTurns: 10,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(result.stopReason).toBe('completed');
    expect(oldBridge.loadSession).toHaveBeenCalledOnce();
    expect(oldBridge.promptSession).toHaveBeenCalledOnce();
    expect(newBridge.newSession).toHaveBeenCalledOnce();
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(idsAtBootstrap).toEqual(['saved-worker-session']);
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      workers: {
        implementer: { acpSessionId: 'fresh-worker-session' },
      },
    });
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('worker.session.recovered'),
      ),
    ).toBe(true);
  });

  it.each([
    {
      path: 'session.worktree',
      change: (config: typeof DEFAULT_ENSEMBLE_CONFIG) => ({
        ...config,
        session: { ...config.session, worktree: 'in-repo' as const },
      }),
    },
    {
      path: 'acp.defaultPreset',
      change: (config: typeof DEFAULT_ENSEMBLE_CONFIG) => ({
        ...config,
        acp: { ...config.acp, defaultPreset: 'claude' as const },
      }),
    },
  ])(
    'resumes with the current config after the $path digest changes',
    async ({ change }) => {
      const agentId = 'resume-feasibility-critical-change';
      const originalConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: {
          ...DEFAULT_ENSEMBLE_CONFIG.conductor,
          backend: 'pi' as const,
        },
      };
      await saveSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
        {
          version: SESSION_RESUME_STORE_VERSION,
          conductorAgentId: agentId,
          conductorBackend: 'pi',
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile: { workers: [] },
          openQuestions: [],
          sequence: 0,
          workers: {},
          ensembleConfigDigestScheme: 'resume-feasibility',
          ensembleConfigDigest:
            computeResumeFeasibilityConfigDigest(originalConfig),
          updatedAt: 0,
        },
      );

      mockResume.mockImplementationOnce(async () => ({
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      }));
      mockSend.mockResolvedValue({
        runId: `run-resume-config-change-${agentId}`,
        status: 'finished',
        result: 'resumed',
      });
      stubUnusedControlServer();
      const result = await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { conductor: { backend: 'pi' }, workers: [] },
        ensembleConfig: change(originalConfig),
        resumeAgentId: agentId,
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });
      expect(result.stopReason).toBe('completed');
      expect(mockResume).toHaveBeenCalledOnce();
      expect(mockCreate).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, 'full'] as const)(
    'preserves the legacy whole-config digest when scheme is %s and the session resumes',
    async (ensembleConfigDigestScheme) => {
      const agentId = 'resume-full-digest-preserved';
      const ensembleConfig = {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' as const },
      };
      const ensembleConfigDigest = computeEnsembleConfigDigest(ensembleConfig);
      await saveSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
        {
          version: SESSION_RESUME_STORE_VERSION,
          conductorAgentId: agentId,
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile: { workers: [] },
          openQuestions: [],
          sequence: 0,
          workers: {},
          ...(ensembleConfigDigestScheme
            ? { ensembleConfigDigestScheme }
            : {}),
          ensembleConfigDigest,
          updatedAt: 0,
        },
      );
      mockSend.mockResolvedValue({
        runId: 'run-full-digest-resume',
        status: 'finished',
        result: 'done',
      });
      mockResume.mockImplementationOnce(async () => ({
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      }));

      stubUnusedControlServer();
      await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        ensembleConfig,
        resumeAgentId: agentId,
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });

      const resumedStore = await loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      );
      expect(resumedStore?.ensembleConfigDigestScheme).toBe(
        ensembleConfigDigestScheme,
      );
      expect(resumedStore?.ensembleConfigDigest).toBe(ensembleConfigDigest);
    },
  );

  it.each([undefined, 'full'] as const)(
    'warns and preserves the missing digest when legacy scheme is %s',
    async (ensembleConfigDigestScheme) => {
      const agentId = 'resume-no-config-digest';
      await saveSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
        {
          version: SESSION_RESUME_STORE_VERSION,
          conductorAgentId: agentId,
          issueUrl: TEST_ISSUE.url,
          repoRoot,
          profile: { workers: [] },
          openQuestions: [],
          sequence: 0,
          workers: {},
          ...(ensembleConfigDigestScheme
            ? { ensembleConfigDigestScheme }
            : {}),
          updatedAt: 0,
        },
      );
      mockSend.mockResolvedValue({
        runId: 'run-no-config-digest-resume',
        status: 'finished',
        result: 'done',
      });
      mockResume.mockImplementationOnce(async () => ({
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      }));
      const emitted: SessionLogEvent[] = [];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      sessionLogger.subscribe((event) => emitted.push(event));

      stubUnusedControlServer();
      await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        ensembleConfig: {
          ...DEFAULT_ENSEMBLE_CONFIG,
          session: {
            ...DEFAULT_ENSEMBLE_CONFIG.session,
            worktree: 'in-repo',
          },
        },
        resumeAgentId: agentId,
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
        sessionLogger,
      });

      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: 'harness.warning',
          message: expect.stringContaining(
            'config digest がないため差分を比較できません',
          ),
        }),
      );
      const resumedStore = await loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      );
      expect(resumedStore?.ensembleConfigDigestScheme).toBe(
        ensembleConfigDigestScheme,
      );
      expect(resumedStore?.ensembleConfigDigest).toBeUndefined();
    },
  );

  it('warns and preserves a missing ACP model digest without blocking or backfilling resume', async () => {
    const agentId = 'resume-without-acp-model-digest';
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' as const },
    };
    const ensembleConfigDigest =
      computeResumeFeasibilityConfigDigest(ensembleConfig);
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        ensembleConfigDigestScheme: 'resume-feasibility',
        ensembleConfigDigest,
        updatedAt: 0,
      },
    );
    mockSend.mockResolvedValue({
      runId: 'run-missing-acp-model-digest',
      status: 'finished',
      result: 'done',
    });
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    stubUnusedControlServer();
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig,
      resumeAgentId: agentId,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      sessionLogger,
    });

    expect(emitted).toContainEqual(
      expect.objectContaining({
        type: 'harness.warning',
        message: expect.stringContaining(
          'this diagnostic metadata is unavailable and will not be backfilled',
        ),
      }),
    );
    const resumedStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
    );
    expect(resumedStore?.ensembleConfigDigest).toBe(ensembleConfigDigest);
    expect(resumedStore?.acpModelConfigDigest).toBeUndefined();
  });

  it('passes resolved MCP configuration to ConductorAgent.resume for explicit resume', async () => {
    setProjectTrust(repoRoot, true);
    const agentId = 'resume-agent';
    const projectMcpRoot = join(repoRoot, '.agents');
    await mkdir(projectMcpRoot, { recursive: true });
    await writeFile(
      join(projectMcpRoot, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          projectDocs: {
            type: 'http',
            url: 'https://example.test/mcp',
          },
        },
      }),
    );
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        mcpConfigDigest: computeMcpConfigDigest({}),
        updatedAt: 0,
      },
    );
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, mcp: { servers: ['projectDocs'] } } },
      resumeAgentId: agentId,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockResume).toHaveBeenCalledWith(
      agentId,
      expect.objectContaining({
        systemPrompt: expect.not.stringContaining('## Description\n\nbody'),
        mcpServers: {
          projectDocs: {
            type: 'http',
            url: 'https://example.test/mcp',
          },
        },
      }),
    );
    expect(mockCreate).not.toHaveBeenCalled();
    const updated = await loadSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }));
    expect(updated?.mcpConfigDigest).toBe(computeMcpConfigDigest({
      projectDocs: { type: 'http', url: 'https://example.test/mcp' },
    }));
  });

  it('exposes restored open questions through the operator context on resume', async () => {
    const agentId = 'resume-agent-with-questions';
    const restoredQuestions = [
      {
        id: 'inq-1',
        question: 'Resume first?',
        responseType: 'text' as const,
        source: 'conductor' as const,
        status: 'open' as const,
        askedAt: 1,
      },
      {
        id: 'inq-2',
        question: 'Resume second?',
        responseType: 'yes_no' as const,
        source: 'conductor' as const,
        status: 'open' as const,
        askedAt: 2,
      },
    ];
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: restoredQuestions,
        sequence: restoredQuestions.length,
        workers: {},
        updatedAt: 0,
      },
    );
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    let operatorContext: ReturnType<OperatorInputBindingApi['getContext']> | undefined;
    let queuedAnswers: ReturnType<OperatorInputBindingApi['getContext']>['queuedMessages'];
    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: agentId,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
      bindOperatorInput: (api) => {
        operatorContext = api.getContext();
        for (const question of restoredQuestions) {
          api.submit('answer', { targetOpenQuestionId: question.id });
        }
        queuedAnswers = api.getContext().queuedMessages;
        return () => {};
      },
    });

    expect(operatorContext?.openQuestions).toEqual(restoredQuestions);
    expect(queuedAnswers).toEqual([
      expect.objectContaining({ openQuestionAnswer: true, answerPreview: 'inq-1: answer' }),
      expect.objectContaining({ openQuestionAnswer: true, answerPreview: 'inq-2: answer' }),
    ]);
  });

  it('treats targeted command-looking input as answers before command and delivery parsing', async () => {
    const agentId = 'resume-targeted-commands';
    const answers = ['close', 'exit', 'reconnect', '/close', '/exit', '/reconnect', '/idle keep'];
    const questions = answers.map((_, index) => ({
      id: `inq-${index}`, question: 'Answer?', responseType: 'text' as const,
      source: 'conductor' as const, status: 'open' as const, askedAt: index + 1,
    }));
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: questions, sequence: questions.length, workers: {}, updatedAt: 0,
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
    await runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: false,
      bindOperatorInput: (api) => {
        answers.forEach((answer, index) => {
          expect(api.submit(answer, { targetOpenQuestionId: `inq-${index}` })).toBe(true);
        });
        expect(api.getContext().queuedMessages).toEqual(answers.map((answer, index) =>
          expect.objectContaining({ delivery: 'next', openQuestionAnswer: true, answerPreview: `inq-${index}: ${answer}` }),
        ));
      },
    });
  });

  it('terminates a matching interrupted normal batch and sends the interrupt without replay', async () => {
    const agentId = 'resume-matched-interrupt';
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: [], sequence: 0, workers: {}, updatedAt: 0,
    });
    const active = createDeferred<{ runId: string; status: string; result: string }>();
    const cancel = vi.fn(async () => {
      active.resolve({ runId: 'target', status: 'cancelled', result: 'partial' });
    });
    mockSend.mockReturnValueOnce(active.promise).mockResolvedValue({
      runId: 'interrupt', status: 'finished', result: 'done',
    });
    mockResume.mockResolvedValue({
      agentId, send: mockSend, cancel, close: mockClose, getUsage: createMockConductorGetUsage(),
    });
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      expect(api!.submit('original normal batch')).toBe(true);
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
      expect(api!.submit('stop and handle this', { delivery: 'interrupt' })).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2), { timeout: 1000 });
      expect(String(mockSend.mock.calls[1]![0])).toContain('stop and handle this');
      expect(String(mockSend.mock.calls[1]![0])).not.toContain('original normal batch');
    } finally {
      active.resolve({ runId: 'target', status: 'cancelled', result: 'partial' });
      api?.submit('/exit');
      await session;
    }
  });

  it('does not cancel the old or resumed agent while automatic reconnect is in progress', async () => {
    const agentId = 'resume-interrupt-during-reconnect';
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: [], sequence: 0, workers: {}, updatedAt: 0,
    });
    const resumeGate = createDeferred<void>();
    const oldCancel = vi.fn().mockResolvedValue(undefined);
    const newCancel = vi.fn().mockResolvedValue(undefined);
    const oldAgent = { agentId, send: mockSend, cancel: oldCancel, close: mockClose, getUsage: createMockConductorGetUsage() };
    const newAgent = { agentId, send: vi.fn(), cancel: newCancel, close: vi.fn(), getUsage: createMockConductorGetUsage() };
    mockSend.mockResolvedValueOnce({ runId: 'failed', status: 'error', error: { message: 'network error' } });
    mockResume.mockResolvedValueOnce(oldAgent).mockImplementationOnce(async () => {
      await resumeGate.promise;
      return newAgent;
    });
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      expect(api!.submit('start send')).toBe(true);
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(2));
      expect(api!.submit('interrupt during reconnect', { delivery: 'interrupt' })).toBe(true);
      expect(oldCancel).not.toHaveBeenCalled();
      expect(newCancel).not.toHaveBeenCalled();
    } finally {
      resumeGate.resolve();
      api?.submit('/exit');
      await session;
    }
  });

  it('keeps targeted answers at next and preserves general message delivery and interrupt cancellation', async () => {
    const agentId = 'resume-delivery-regression';
    const questions = ['inq-1', 'inq-2'].map((id, index) => ({
      id, question: `Question ${index + 1}?`, responseType: 'text' as const,
      source: 'conductor' as const, status: 'open' as const, askedAt: index + 1,
    }));
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: questions, sequence: questions.length, workers: {}, updatedAt: 0,
    });
    const activeSend = createDeferred<{ runId: string; status: string; result: string }>();
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockSend.mockReturnValueOnce(activeSend.promise).mockResolvedValue({
      runId: 'next', status: 'finished', result: 'done',
    });
    mockResume.mockResolvedValue({
      agentId, send: mockSend, cancel, close: mockClose, getUsage: createMockConductorGetUsage(),
    });
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      expect(api!.submit('start active send')).toBe(true);
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
      expect(api!.submit('ordinary idle', { delivery: 'idle' })).toBe(true);
      expect(api!.submit('missing target', { targetOpenQuestionId: 'missing', delivery: 'interrupt' })).toBe(true);
      expect(api!.submit('first answer', { targetOpenQuestionId: 'inq-1', delivery: 'idle' })).toBe(true);
      expect(api!.submit('second answer', { targetOpenQuestionId: 'inq-2', delivery: 'interrupt' })).toBe(true);
      expect(api!.getContext().openQuestions).toEqual([]);
      expect(api!.getContext().queuedMessages).toEqual([
        expect.objectContaining({ text: 'ordinary idle', delivery: 'idle', openQuestionAnswer: false }),
        expect.objectContaining({ text: 'missing target', delivery: 'next', openQuestionAnswer: false }),
        expect.objectContaining({ delivery: 'next', openQuestionAnswer: true, answerPreview: 'inq-1: first answer' }),
        expect.objectContaining({ delivery: 'next', openQuestionAnswer: true, answerPreview: 'inq-2: second answer' }),
      ]);
      expect(cancel).not.toHaveBeenCalled();
      expect(api!.submit('ordinary interrupt', { delivery: 'interrupt' })).toBe(true);
      expect(api!.getContext().queuedMessages).toContainEqual(
        expect.objectContaining({ text: 'ordinary interrupt', delivery: 'interrupt', openQuestionAnswer: false }),
      );
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      activeSend.resolve({ runId: 'active', status: 'finished', result: 'done' });
      api?.submit('/exit');
      await session;
    }
  });

  it.each(['idle', 'interrupt'] as const)(
    'preserves %s delivery for an implicitly answered single question', async (delivery) => {
      const agentId = `resume-implicit-${delivery}`;
      await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
        version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
        openQuestions: [{
          id: 'inq-1', question: 'Question?', responseType: 'text',
          source: 'conductor', status: 'open', askedAt: 1,
        }],
        sequence: 1, workers: {}, updatedAt: 0,
      });
      const activeSend = createDeferred<{ runId: string; status: string; result: string }>();
      const cancel = vi.fn().mockResolvedValue(undefined);
      mockSend.mockReturnValueOnce(activeSend.promise).mockResolvedValue({
        runId: 'next', status: 'finished', result: 'done',
      });
      mockResume.mockResolvedValue({
        agentId, send: mockSend, cancel, close: mockClose, getUsage: createMockConductorGetUsage(),
      });
      let api: OperatorInputBindingApi | undefined;
      const session = runConductorSession({
        issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
        maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false, waitForOperatorExit: true,
        bindOperatorInput: (binding) => { api = binding; },
      });
      try {
        await vi.waitFor(() => expect(api).toBeDefined());
        // A missing explicit target leaves the sole question open while starting a send.
        expect(api!.submit('start', { targetOpenQuestionId: 'missing' })).toBe(true);
        await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
        expect(api!.submit('implicit answer', { delivery })).toBe(true);
        expect(api!.getContext().openQuestions).toEqual([]);
        expect(api!.getContext().queuedMessages).toEqual([
          expect.objectContaining({ delivery, openQuestionAnswer: true, answerPreview: 'inq-1: implicit answer' }),
        ]);
        expect(cancel).toHaveBeenCalledTimes(delivery === 'interrupt' ? 1 : 0);
      } finally {
        activeSend.resolve({ runId: 'active', status: 'finished', result: 'done' });
        api?.submit('/exit');
        await session;
      }
    },
  );

  it('routes explicit general input to a non-resolving operator message and preserves delivery', async () => {
    const agentId = 'resume-general-input';
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: [{
        id: 'inq-1', question: 'Question?', responseType: 'text',
        source: 'conductor', status: 'open', askedAt: 1,
      }],
      sequence: 1, workers: {}, updatedAt: 0,
    });
    const activeSend = createDeferred<{ runId: string; status: string; result: string }>();
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockSend.mockReturnValueOnce(activeSend.promise).mockResolvedValue({
      runId: 'next', status: 'finished', result: 'done',
    });
    mockResume.mockResolvedValue({
      agentId, send: mockSend, cancel, close: mockClose, getUsage: createMockConductorGetUsage(),
    });
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      // A single open question must stay open even though it is the only one.
      expect(api!.submit('start', { targetOpenQuestionId: 'missing' })).toBe(true);
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
      expect(api!.submit('free input', { general: true, delivery: 'idle' })).toBe(true);
      expect(api!.getContext().openQuestions).toHaveLength(1);
      expect(api!.getContext().openQuestions[0]).toMatchObject({ id: 'inq-1', status: 'open' });
      expect(api!.getContext().queuedMessages).toContainEqual(
        expect.objectContaining({ text: 'free input', delivery: 'idle', openQuestionAnswer: false }),
      );
      // No answer preview must be attached to a general message.
      const generalEvent = api!.getContext().queuedMessages?.find(
        (message) => message.text === 'free input',
      );
      expect(generalEvent?.answerPreview).toBeUndefined();
      expect(cancel).not.toHaveBeenCalled();
      // Command intercepts and delivery prefixes still apply to explicit general input.
      expect(api!.submit('/idle keep', { general: true })).toBe(true);
      expect(api!.getContext().openQuestions).toHaveLength(1);
      expect(api!.getContext().queuedMessages).toContainEqual(
        expect.objectContaining({ text: 'keep', delivery: 'idle', openQuestionAnswer: false }),
      );
      expect(api!.submit('/close', { general: true })).toBe(false);
    } finally {
      activeSend.resolve({ runId: 'active', status: 'finished', result: 'done' });
      api?.submit('/exit');
      await session;
    }
  });

  it('rejects ambiguous submit options before side effects and leaves questions open', async () => {
    const agentId = 'resume-ambiguous-options';
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: [{
        id: 'inq-1', question: 'Question?', responseType: 'text',
        source: 'conductor', status: 'open', askedAt: 1,
      }],
      sequence: 1, workers: {}, updatedAt: 0,
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
    let api: OperatorInputBindingApi | undefined;
    const warnings: string[] = [];
    const sessionLogger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    sessionLogger.subscribe((event) => {
      if (event.type === 'harness.warning') warnings.push(event.message);
    });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      sessionLogger,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      // Cast through unknown to model JS callers / untyped external bindings.
      const submit = api!.submit as (message: string, options?: unknown) => boolean;
      // Ambiguous: explicit target together with the general flag.
      expect(submit('ambiguous target+general', { targetOpenQuestionId: 'inq-1', general: true })).toBe(false);
      // Ambiguous: targetOpenQuestionId attribute present but undefined, with general.
      expect(submit('ambiguous undefined target+general', { targetOpenQuestionId: undefined, general: true })).toBe(false);
      // Ambiguous: a real target with a general attribute present (undefined).
      expect(submit('ambiguous target flag', { targetOpenQuestionId: 'inq-1', general: undefined })).toBe(false);
      // No question was resolved and nothing was enqueued by the rejected calls.
      expect(api!.getContext().openQuestions).toHaveLength(1);
      expect(api!.getContext().openQuestions[0]).toMatchObject({ id: 'inq-1', status: 'open' });
      expect(api!.getContext().queuedMessages ?? []).toEqual([]);
      expect(warnings.some((message) => message.includes('併記'))).toBe(true);
    } finally {
      api?.submit('/exit');
      await session;
    }
  });

  it('treats a delivery-only option as auto instead of general', async () => {
    const agentId = 'resume-delivery-only';
    await saveSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }), {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      openQuestions: [{
        id: 'inq-1', question: 'Question?', responseType: 'text',
        source: 'conductor', status: 'open', askedAt: 1,
      }],
      sequence: 1, workers: {}, updatedAt: 0,
    });
    mockSend.mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, resumeAgentId: agentId,
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      await vi.waitFor(() => expect(api).toBeDefined());
      // delivery-only keeps the legacy auto interpretation: the sole question is answered.
      expect(api!.submit('legacy answer', { delivery: 'next' })).toBe(true);
      expect(api!.getContext().openQuestions).toHaveLength(0);
      expect(api!.getContext().queuedMessages).toContainEqual(
        expect.objectContaining({ openQuestionAnswer: true, answerPreview: 'inq-1: legacy answer' }),
      );
    } finally {
      api?.submit('/exit');
      await session;
    }
  });

  it('starts without MCP when no selection exists and rejects an undefined selection', async () => {
    const projectMcpRoot = join(repoRoot, '.agents');
    await mkdir(projectMcpRoot, { recursive: true });
    await writeFile(join(projectMcpRoot, 'mcp.json'), JSON.stringify({ mcpServers: { unused: { command: 'unused' } } }));
    mockSend.mockResolvedValue({ runId: 'run-1', status: 'finished', result: 'done' });
    const base = {
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    };
    await runConductorSession(base);
    expect(mockCreate.mock.calls.at(-1)?.[0]).not.toHaveProperty('mcpServers');
    const store = await loadSessionResumeStore(sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }));
    expect(store?.mcpConfigDigest).toBe(computeMcpConfigDigest({}));
    mockCreate.mockClear();
    await expect(runConductorSession({ ...base, ensembleConfig: {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, mcp: { servers: ['missing'] } },
    } })).rejects.toThrow(/MCP server "missing".*mcp.json/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('passes project MCP configuration to the conductor options', async () => {
    setProjectTrust(repoRoot, true);
    const projectMcpRoot = join(repoRoot, '.agents');
    await mkdir(projectMcpRoot, { recursive: true });
    await writeFile(
      join(projectMcpRoot, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          projectDocs: {
            type: 'http',
            url: 'https://example.test/mcp',
          },
        },
      }),
    );
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, mcp: { servers: ['projectDocs'] } } },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.not.stringContaining('## Description\n\nbody'),
        mcpServers: expect.objectContaining({
          projectDocs: {
            type: 'http',
            url: 'https://example.test/mcp',
          },
        }),
      }),
    );
    const resumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
    );
    expect(resumeStore?.conductorBackend).toBe('cursor');
  });

  it('answers a live Open Question through UDS, persists it, and dispatches operator.message', async () => {
    const paths = resolveEnsemblePaths({ repoRoot });
    const resumeStorePath = paths.canonicalSessionResumeStorePath(
      TEST_ISSUE.url,
      'agent-test',
    );
    const openQuestionsPath = paths.canonicalOpenQuestionsPath(
      TEST_ISSUE.url,
      'agent-test',
    );
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    let operatorInput: OperatorInputBindingApi | undefined;
    let sendCount = 0;
    const receivedOperatorMessage = createDeferred<string>();
    const shutdown = new AbortController();
    const queuedAnswers: NonNullable<ReturnType<OperatorInputBindingApi['getContext']>['queuedMessages']> = [];
    const sessionLogger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    sessionLogger.subscribe((event) => {
      if (event.type === 'operator.input' || event.type === 'operator.queue.changed') {
        queuedAnswers.push(...(operatorInput?.getContext().queuedMessages ?? []));
      }
    });
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (sendCount === 1) {
        await conductorTools!.ask_human!.execute({
          question: 'Proceed with the release?',
          responseType: 'yes_no',
          relatedPermissionId: 'perm-1',
        });
      } else {
        receivedOperatorMessage.resolve(message);
      }
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'done',
      };
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      bindOperatorInput: (api) => {
        operatorInput = api;
        return () => {};
      },
    });

    try {
      await vi.waitFor(async () => {
        const resumeStore = await loadSessionResumeStore(resumeStorePath);
        expect(resumeStore?.harnessSocketPath).toBeTruthy();
      });
      const resumeStore = await loadSessionResumeStore(resumeStorePath);
      const socketPath = resumeStore?.harnessSocketPath;
      expect(socketPath).toBeTruthy();

      let liveList: {
        questions: Array<{ id: string; question: string }>;
      } = { questions: [] };
      await vi.waitFor(async () => {
        liveList = await sendOpenQuestionControlRequest(socketPath!, {
          method: OPEN_QUESTION_CONTROL_METHODS.list,
          params: {},
        });
        expect(liveList.questions).toHaveLength(1);
      });
      const registryList = await conductorTools!.list_open_questions!.execute({
        status: 'open',
      });
      const registryItems = JSON.parse(
        registryList.content[0]!.text,
      ).items as Array<{ id: string; question: string; status: string }>;
      const liveQuestions = liveList.questions.map(({ id, question }) => ({
        id,
        question,
      }));
      expect(liveQuestions).toEqual(registryItems.map(({ id, question }) => ({
        id,
        question,
      })));

      await vi.waitFor(async () => {
        const store = await loadOpenQuestionsStore(openQuestionsPath);
        expect(store?.openQuestions).toHaveLength(1);
      });
      const openQuestionsStore = await loadOpenQuestionsStore(openQuestionsPath);
      expect(liveQuestions).toEqual(
        openQuestionsStore?.openQuestions
          .filter(({ status }) => status === 'open')
          .map(({ id, question }) => ({ id, question })),
      );
      await sendOpenQuestionControlRequest(socketPath!, {
        method: OPEN_QUESTION_CONTROL_METHODS.answer,
        params: { questionId: liveList.questions[0]!.id, answer: 'yes' },
      });

      const store = await loadOpenQuestionsStore(openQuestionsPath);
      expect(store?.openQuestions[0]).toMatchObject({
        status: 'answered',
        answer: 'yes',
        answeredBy: 'operator',
        assent: 'yes',
        approved: true,
        relatedPermissionId: 'perm-1',
      });
      const persistedResumeStore = await loadSessionResumeStore(resumeStorePath);
      expect(persistedResumeStore?.openQuestions).toEqual(store?.openQuestions);
      expect(persistedResumeStore?.harnessSocketPath).toBe(socketPath);

      await expect(receivedOperatorMessage.promise).resolves.toContain(
        '【open question 回答】inq-1: Proceed with the release? → yes (by operator)',
      );
      expect(queuedAnswers).toContainEqual(expect.objectContaining({
        openQuestionAnswer: true,
        answerPreview: 'inq-1: yes',
      }));
      expect(sendCount).toBe(2);
      expect(
        await conductorTools!.list_open_questions!.execute({ status: 'open' }),
      ).toMatchObject({
        content: [
          {
            text: expect.stringContaining('"count": 0'),
          },
        ],
      });

      operatorInput!.submit('/close');
      await expect(sessionPromise).resolves.toMatchObject({
        openQuestions: [
          expect.objectContaining({
            status: 'answered',
            answeredBy: 'operator',
            approved: true,
          }),
        ],
      });
      const finalResumeStore = await loadSessionResumeStore(resumeStorePath);
      expect(finalResumeStore?.lifecycle).toBe('closed');
      expect(finalResumeStore?.harnessSocketPath).toBeUndefined();
      await expect(access(paths.legacyHashSessionResumeStorePath('agent-test'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(access(paths.legacyHashOpenQuestionsPath('agent-test'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(stat(socketPath!)).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      shutdown.abort();
      await sessionPromise.catch(() => {});
    }
  });

  it('drains a live UDS answer through persistence and dispatch before /close', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    let operatorInput: OperatorInputBindingApi | undefined;
    let sendCount = 0;
    const dispatchStarted = createDeferred<void>();
    const finishDispatch = createDeferred<void>();
    const answerFlushStarted = createDeferred<void>();
    const finishAnswerFlush = createDeferred<void>();
    const shutdown = new AbortController();
    const persistOpenQuestions = openQuestionsStoreModule.saveOpenQuestionsStore;
    vi.spyOn(
      openQuestionsStoreModule,
      'saveOpenQuestionsStore',
    ).mockImplementation(async (path, snapshot, owner, lease) => {
      if (snapshot.openQuestions.some(({ status }) => status === 'answered')) {
        answerFlushStarted.resolve();
        await finishAnswerFlush.promise;
      }
      await persistOpenQuestions(path, snapshot, owner, lease);
    });

    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (sendCount === 1) {
        await conductorTools!.ask_human!.execute({
          question: 'Proceed with the release?',
          responseType: 'yes_no',
          relatedPermissionId: 'perm-1',
        });
      } else {
        dispatchStarted.resolve();
        await finishDispatch.promise;
        expect(message).toContain(
          '【open question 回答】inq-1: Proceed with the release? → yes (by operator)',
        );
      }
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'done',
      };
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      bindOperatorInput: (api) => {
        operatorInput = api;
        return () => {};
      },
    });
    let sessionSettled = false;
    void sessionPromise.then(
      () => {
        sessionSettled = true;
      },
      () => {
        sessionSettled = true;
      },
    );

    try {
      await vi.waitFor(async () => {
        const resumeStore = await loadSessionResumeStore(
          sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
        );
        expect(resumeStore?.harnessSocketPath).toBeTruthy();
      });
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      const resumeStore = await loadSessionResumeStore(resumeStorePath);
      const socketPath = resumeStore?.harnessSocketPath;
      expect(socketPath).toBeTruthy();

      await vi.waitFor(async () => {
        const store = await loadOpenQuestionsStore(
          openQuestionsStorePath({
            repoRoot,
            conductorAgentId: 'agent-test',
          }),
        );
        expect(store?.openQuestions).toHaveLength(1);
      });
      const store = await loadOpenQuestionsStore(
        openQuestionsStorePath({
          repoRoot,
          conductorAgentId: 'agent-test',
        }),
      );
      const answerRequest = sendOpenQuestionControlRequest<{
        question: { id: string; status: string; answeredBy: string };
      }>(socketPath!, {
        method: OPEN_QUESTION_CONTROL_METHODS.answer,
        params: {
          questionId: store!.openQuestions[0]!.id,
          answer: 'yes',
        },
      });
      let answerSettled = false;
      void answerRequest.then(
        () => {
          answerSettled = true;
        },
        () => {
          answerSettled = true;
        },
      );

      await answerFlushStarted.promise;
      expect(sendCount).toBe(1);
      expect(operatorInput!.submit('/close')).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sessionSettled).toBe(false);
      expect(answerSettled).toBe(false);

      finishAnswerFlush.resolve();
      await vi.waitFor(async () => {
        const persisted = await loadOpenQuestionsStore(
          openQuestionsStorePath({
            repoRoot,
            conductorAgentId: 'agent-test',
          }),
        );
        expect(persisted?.openQuestions[0]?.status).toBe('answered');
      });
      expect(answerSettled).toBe(false);
      await dispatchStarted.promise;
      finishDispatch.resolve();
      await expect(answerRequest).resolves.toMatchObject({
        question: {
          id: store!.openQuestions[0]!.id,
          status: 'answered',
          answeredBy: 'operator',
        },
      });
      await expect(sessionPromise).resolves.toMatchObject({
        openQuestions: [
          expect.objectContaining({
            status: 'answered',
            answeredBy: 'operator',
            approved: true,
          }),
        ],
      });

      const persistedStore = await loadOpenQuestionsStore(
        openQuestionsStorePath({
          repoRoot,
          conductorAgentId: 'agent-test',
        }),
      );
      const persistedResumeStore = await loadSessionResumeStore(resumeStorePath);
      expect(persistedStore?.openQuestions[0]).toMatchObject({
        status: 'answered',
        answer: 'yes',
        answeredBy: 'operator',
        approved: true,
      });
      expect(persistedResumeStore?.openQuestions).toEqual(
        persistedStore?.openQuestions,
      );
      expect(sendCount).toBe(2);
      expect(persistedResumeStore?.lifecycle).toBe('closed');
      expect(persistedResumeStore?.harnessSocketPath).toBeUndefined();
    } finally {
      finishAnswerFlush.resolve();
      finishDispatch.resolve();
      shutdown.abort();
      await sessionPromise.catch(() => {});
    }
  });

  it.each(['operator /close', 'shutdown signal'] as const)(
    'bounds teardown and reports unknown when UDS answer dispatch never settles (%s)',
    async (shutdownMode) => {
      let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
      let operatorInput: OperatorInputBindingApi | undefined;
      let sendCount = 0;
      const dispatchStarted = createDeferred<void>();
      const finishDispatch = createDeferred<void>();
      const lateDispatchReturned = createDeferred<void>();
      const shutdown = new AbortController();

      mockCreate.mockImplementationOnce(async (agentOptions) => {
        conductorTools = agentOptions.customTools;
        return {
          agentId: 'agent-test',
          send: mockSend,
          close: mockClose,
          getUsage: createMockConductorGetUsage(),
        };
      });
      mockSend.mockImplementation(async (message: string) => {
        sendCount += 1;
        if (sendCount === 1) {
          await conductorTools!.ask_human!.execute({
            question: 'Proceed with the release?',
            responseType: 'yes_no',
            relatedPermissionId: 'perm-1',
          });
        } else {
          expect(message).toContain(
            '【open question 回答】inq-1: Proceed with the release? → yes (by operator)',
          );
          dispatchStarted.resolve();
          await finishDispatch.promise;
          lateDispatchReturned.resolve();
          return {
            runId: `run-${sendCount}`,
            status: 'error',
            error: { message: 'Connection stalled repeatedly' },
          };
        }
        return {
          runId: `run-${sendCount}`,
          status: 'finished',
          result: 'done',
        };
      });

      const sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        shutdownSignal: shutdown.signal,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
        bindOperatorInput: (api) => {
          operatorInput = api;
          return () => {};
        },
      });

      try {
        await vi.waitFor(async () => {
          const resumeStore = await loadSessionResumeStore(
            sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
          );
          expect(resumeStore?.harnessSocketPath).toBeTruthy();
        });
        const resumeStorePath = sessionResumeStorePath({
          repoRoot,
          conductorAgentId: 'agent-test',
        });
        const socketPath = (
          await loadSessionResumeStore(resumeStorePath)
        )?.harnessSocketPath;
        expect(socketPath).toBeTruthy();

        const storePath = openQuestionsStorePath({
          repoRoot,
          conductorAgentId: 'agent-test',
        });
        await vi.waitFor(async () => {
          expect(
            (await loadOpenQuestionsStore(storePath))?.openQuestions,
          ).toHaveLength(1);
        });
        const questionId = (await loadOpenQuestionsStore(storePath))!
          .openQuestions[0]!.id;
        const answerOutcome = sendOpenQuestionControlRequest<{
          question: { id: string; status: string; answeredBy: string };
        }>(socketPath!, {
          method: OPEN_QUESTION_CONTROL_METHODS.answer,
          params: { questionId, answer: 'yes' },
        }).then(
          (result) => ({ kind: 'success' as const, result }),
          (error: unknown) => ({ kind: 'error' as const, error }),
        );

        await settleWithin(dispatchStarted.promise, 5_000);
        await vi.waitFor(async () => {
          expect(
            (await loadOpenQuestionsStore(storePath))?.openQuestions[0]
              ?.status,
          ).toBe('answered');
        });

        if (shutdownMode === 'operator /close') {
          expect(operatorInput!.submit('/close')).toBe(false);
        } else {
          shutdown.abort();
        }

        const [sessionResult, outcome] = await Promise.all([
          settleWithin(sessionPromise, 12_000),
          settleWithin(answerOutcome, 12_000),
        ]);
        expect(outcome.kind).toBe('error');
        if (outcome.kind === 'error') {
          expect(outcome.error).toBeInstanceOf(OpenQuestionControlRemoteError);
          expect(outcome.error).toMatchObject({
            rpcCode: -32005,
            data: {
              outcome: 'unknown',
              answerStatus: 'recorded',
              dispatchStatus: 'unknown',
            },
          });
          expect(outcome.error.message.toLowerCase()).toContain(
            'do not resubmit',
          );
        }
        expect(sessionResult.openQuestions).toEqual([
          expect.objectContaining({
            id: questionId,
            status: 'answered',
            answer: 'yes',
            answeredBy: 'operator',
          }),
        ]);

        const persistedStore = await loadOpenQuestionsStore(storePath);
        const persistedResumeStore = await loadSessionResumeStore(resumeStorePath);
        expect(persistedStore?.openQuestions).toHaveLength(1);
        expect(persistedStore?.openQuestions[0]).toMatchObject({
          id: questionId,
          status: 'answered',
          answer: 'yes',
          answeredBy: 'operator',
        });
        expect(persistedResumeStore?.openQuestions).toEqual(
          persistedStore?.openQuestions,
        );
        expect(persistedResumeStore?.harnessSocketPath).toBeUndefined();
        expect(sendCount).toBe(2);

        const terminalResumeStore = persistedResumeStore;
        finishDispatch.resolve();
        await settleWithin(lateDispatchReturned.promise, 1_000);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(mockResume).not.toHaveBeenCalled();
        expect(sendCount).toBe(2);
        const resumeStoreAfterLateSend = await loadSessionResumeStore(resumeStorePath);
        expect(resumeStoreAfterLateSend?.lifecycle).toBe(
          shutdownMode === 'operator /close' ? 'closed' : 'interrupted',
        );
        expect(resumeStoreAfterLateSend?.harnessPhase).toBe(
          shutdownMode === 'operator /close' ? 'close' : 'abort',
        );
        expect(resumeStoreAfterLateSend?.modifiedAt).toBe(
          terminalResumeStore?.modifiedAt,
        );
        expect(resumeStoreAfterLateSend?.updatedAt).toBe(
          terminalResumeStore?.updatedAt,
        );
        expect(resumeStoreAfterLateSend?.harnessSocketPath).toBeUndefined();
      } finally {
        finishDispatch.resolve();
        shutdown.abort();
        await sessionPromise.catch(() => {});
      }
    },
    20_000,
  );

  it.each(['operator /close', 'shutdown signal'] as const)(
    'does not retry a transport error during the Open Question drain grace period (%s)',
    async (shutdownMode) => {
      let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
      let operatorInput: OperatorInputBindingApi | undefined;
      let sendCount = 0;
      const dispatchStarted = createDeferred<void>();
      const returnTransportError = createDeferred<void>();
      const shutdown = new AbortController();

      mockCreate.mockImplementationOnce(async (agentOptions) => {
        conductorTools = agentOptions.customTools;
        return {
          agentId: 'agent-test',
          send: mockSend,
          close: mockClose,
          getUsage: createMockConductorGetUsage(),
        };
      });
      mockSend.mockImplementation(async (message: string) => {
        sendCount += 1;
        if (sendCount === 1) {
          await conductorTools!.ask_human!.execute({
            question: 'Proceed with the release?',
            responseType: 'yes_no',
            relatedPermissionId: 'perm-1',
          });
          return {
            runId: 'run-1',
            status: 'finished',
            result: 'question recorded',
          };
        }
        expect(message).toContain(
          '【open question 回答】inq-1: Proceed with the release? → yes (by operator)',
        );
        dispatchStarted.resolve();
        await returnTransportError.promise;
        return {
          runId: `run-${sendCount}`,
          status: 'error',
          error: { message: 'Connection stalled repeatedly' },
        };
      });

      const sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        shutdownSignal: shutdown.signal,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
        bindOperatorInput: (api) => {
          operatorInput = api;
          return () => {};
        },
      });

      try {
        const resumeStorePath = sessionResumeStorePath({
          repoRoot,
          conductorAgentId: 'agent-test',
        });
        await vi.waitFor(async () => {
          expect((await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath).toBeTruthy();
        });
        const socketPath = (await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath;
        const storePath = openQuestionsStorePath({
          repoRoot,
          conductorAgentId: 'agent-test',
        });
        await vi.waitFor(async () => {
          expect((await loadOpenQuestionsStore(storePath))?.openQuestions).toHaveLength(1);
        });
        const questionId = (await loadOpenQuestionsStore(storePath))!
          .openQuestions[0]!.id;
        const answerOutcome = sendOpenQuestionControlRequest(
          socketPath!,
          {
            method: OPEN_QUESTION_CONTROL_METHODS.answer,
            params: { questionId, answer: 'yes' },
          },
        ).then(
          () => ({ kind: 'success' as const }),
          (error: unknown) => ({ kind: 'error' as const, error }),
        );

        await settleWithin(dispatchStarted.promise, 5_000);
        if (shutdownMode === 'operator /close') {
          expect(operatorInput!.submit('/close')).toBe(false);
        } else {
          shutdown.abort();
        }
        returnTransportError.resolve();

        const [sessionResult, outcome] = await Promise.all([
          settleWithin(sessionPromise, 5_000),
          settleWithin(answerOutcome, 5_000),
        ]);
        expect(outcome.kind).toBe('error');
        if (outcome.kind === 'error') {
          expect(outcome.error).toBeInstanceOf(OpenQuestionControlRemoteError);
          expect(outcome.error).toMatchObject({
            rpcCode: -32005,
            data: {
              outcome: 'unknown',
              answerStatus: 'recorded',
              dispatchStatus: 'unknown',
            },
          });
        }
        expect(sessionResult.openQuestions).toEqual([
          expect.objectContaining({
            id: questionId,
            status: 'answered',
            answer: 'yes',
            answeredBy: 'operator',
          }),
        ]);
        expect(sendCount).toBe(2);
        expect(mockResume).not.toHaveBeenCalled();
        const persistedStore = await loadOpenQuestionsStore(storePath);
        const persistedResumeStore = await loadSessionResumeStore(resumeStorePath);
        expect(persistedStore?.openQuestions[0]?.status).toBe('answered');
        expect(persistedResumeStore?.openQuestions).toEqual(
          persistedStore?.openQuestions,
        );
      } finally {
        returnTransportError.resolve();
        shutdown.abort();
        await sessionPromise.catch(() => {});
      }
    },
  );

  it('keeps a live answer unapplied and undispatched when YAML persistence fails', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    let operatorInput: OperatorInputBindingApi | undefined;
    let sendCount = 0;
    const shutdown = new AbortController();
    const persistOpenQuestions = openQuestionsStoreModule.saveOpenQuestionsStore;
    vi.spyOn(
      openQuestionsStoreModule,
      'saveOpenQuestionsStore',
    ).mockImplementation(async (path, snapshot, owner, lease) => {
      if (snapshot.openQuestions.some(({ status }) => status === 'answered')) {
        throw new Error('simulated open questions YAML persistence failure');
      }
      await persistOpenQuestions(path, snapshot, owner, lease);
    });

    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async () => {
      sendCount += 1;
      await conductorTools!.ask_human!.execute({
        question: 'Proceed with the release?',
        responseType: 'yes_no',
        relatedPermissionId: 'perm-1',
      });
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'question recorded',
      };
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      bindOperatorInput: (api) => {
        operatorInput = api;
        return () => {};
      },
    });

    try {
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        expect((await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath).toBeTruthy();
      });
      const socketPath = (await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath;
      const storePath = openQuestionsStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        expect((await loadOpenQuestionsStore(storePath))?.openQuestions).toHaveLength(1);
      });
      const questionId = (await loadOpenQuestionsStore(storePath))!
        .openQuestions[0]!.id;
      const outcome = await sendOpenQuestionControlRequest(socketPath!, {
        method: OPEN_QUESTION_CONTROL_METHODS.answer,
        params: { questionId, answer: 'yes' },
      }).then(
        () => ({ kind: 'success' as const }),
        (error: unknown) => ({ kind: 'error' as const, error }),
      );

      expect(outcome.kind).toBe('error');
      if (outcome.kind === 'error') {
        expect(outcome.error).toBeInstanceOf(OpenQuestionControlRemoteError);
        expect(outcome.error).toMatchObject({
          rpcCode: -32603,
          data: undefined,
          message: 'Open Question operation failed.',
        });
      }
      const liveQuestions = await sendOpenQuestionControlRequest<{
        questions: Array<{ id: string }>;
      }>(socketPath!, {
        method: OPEN_QUESTION_CONTROL_METHODS.list,
      });
      expect(liveQuestions.questions).toEqual([
        expect.objectContaining({ id: questionId }),
      ]);
      expect((await loadOpenQuestionsStore(storePath))?.openQuestions[0]).toMatchObject({
        id: questionId,
        status: 'open',
      });
      expect((await loadSessionResumeStore(resumeStorePath))?.openQuestions[0]).toMatchObject({
        id: questionId,
        status: 'open',
      });
      expect(sendCount).toBe(1);
      expect(emitted.some((event) => event.type === 'operator.input')).toBe(false);
      expect(operatorInput!.submit('/close')).toBe(false);
      await expect(sessionPromise).resolves.toMatchObject({
        openQuestions: [
          expect.objectContaining({ id: questionId, status: 'open' }),
        ],
      });
    } finally {
      shutdown.abort();
      await sessionPromise.catch(() => {});
    }
  });

  it('registers the GitHub watch tool and persists a tool registration', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementationOnce(async () => {
      await conductorTools!.register_github_watch!.execute({ prNumber: 354 });
      const resumeStore = await loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
      );
      expect(resumeStore?.githubMonitor?.explicitPullRequests?.['354']).toMatchObject({
        registeredAt: expect.any(String),
        kinds: ['pr.review', 'pr.review_comment', 'ci.completed'],
      });
      return {
        runId: 'run-1',
        status: 'finished',
        result: 'registered',
      };
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(conductorTools?.register_github_watch).toBeDefined();
    expect(conductorTools?.unregister_github_watch).toBeDefined();
    const resumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
    );
    expect(resumeStore?.githubMonitor?.explicitPullRequests?.['354']).toMatchObject({
      registeredAt: expect.any(String),
      kinds: ['pr.review', 'pr.review_comment', 'ci.completed'],
    });
  });

  it('retries registration persistence after a session resume store flush failure', async () => {
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });
    let failResumeStoreFlush = false;
    const persistResumeStore = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(
      async (path, resumeStore, owner, lease) => {
        if (failResumeStoreFlush && path === resumeStorePath) {
          throw new Error('simulated session resume store flush failure');
        }
        await persistResumeStore(path, resumeStore, owner, lease);
      },
    );

    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementationOnce(async () => {
      const register = conductorTools!.register_github_watch!;
      failResumeStoreFlush = true;
      await expect(register.execute({ prNumber: 354 })).rejects.toThrow(
        'simulated session resume store flush failure',
      );

      const resumeStoreAfterFailure = await loadSessionResumeStore(resumeStorePath);
      expect(
        resumeStoreAfterFailure?.githubMonitor?.explicitPullRequests?.['354'],
      ).toBeUndefined();
      const monitor = mockCreateGitHubMonitor.mock.results[0]!
        .value as GitHubMonitor;
      expect(monitor.getCursor().explicitPullRequests?.['354']).toMatchObject({
        registeredAt: expect.any(String),
      });

      failResumeStoreFlush = false;
      const retryResult = await register.execute({ prNumber: 354 });
      expect(retryResult.structuredContent).toMatchObject({ ok: true });
      const resumeStoreAfterRetry = await loadSessionResumeStore(resumeStorePath);
      expect(
        resumeStoreAfterRetry?.githubMonitor?.explicitPullRequests,
      ).toEqual(monitor.getCursor().explicitPullRequests);
      expect(monitor.registerPullRequest).toHaveBeenCalledTimes(2);

      return {
        runId: 'run-1',
        status: 'finished',
        result: 'registered after retry',
      };
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });
  });

  it('unregisters a resumed GitHub watch and preserves its poll cursor in SessionResumeStore', async () => {
    const agentId = 'resume-agent-with-github-watch';
    await saveSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: agentId,
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        githubMonitor: {
          pullRequests: { '354': { lastReviewId: '10' } },
          explicitPullRequests: {
            '354': {
              registeredAt: '2026-09-07T05:00:00.000Z',
              kinds: ['pr.review', 'pr.review_comment', 'ci.completed'],
            },
          },
        },
        updatedAt: 0,
      },
    );

    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockResume.mockImplementation(async (_agentId, agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });

    let unregisterPullRequest: ReturnType<typeof vi.fn> | undefined;
    mockCreateGitHubMonitor.mockImplementationOnce((monitorOptions) => {
      const cursor = monitorOptions.cursor!;
      unregisterPullRequest = vi.fn((prNumber: number) => {
        delete cursor.explicitPullRequests?.[String(prNumber)];
        monitorOptions.onCursorChange?.(cursor);
      });
      return {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        flush: vi.fn(),
        getCursor: vi.fn(() => cursor),
        registerPullRequest: vi.fn(),
        unregisterPullRequest,
      };
    });
    let operatorApi: OperatorInputBindingApi | undefined;
    const postLoopWait = vi.fn();
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      resumeAgentId: agentId,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait: postLoopWait,
      bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(postLoopWait).toHaveBeenCalledOnce());
    await conductorTools!.unregister_github_watch!.execute({ prNumber: 354 });
    operatorApi!.submit('/close');
    await session;

    expect(mockResume).toHaveBeenCalled();
    expect(conductorTools?.unregister_github_watch).toBeDefined();
    expect(unregisterPullRequest).toHaveBeenCalledWith(354);
    await vi.waitFor(async () => {
      const resumeStore = await loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
      );
      expect(resumeStore?.githubMonitor?.explicitPullRequests).toEqual({});
    });
    const resumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: agentId }),
    );
    expect(resumeStore?.githubMonitor?.explicitPullRequests).toEqual({});
    expect(resumeStore?.githubMonitor?.pullRequests?.['354']).toEqual({
      lastReviewId: '10',
    });
  });

  it('retries unregistration persistence after a session resume store flush failure', async () => {
    const agentId = 'resume-agent-with-github-watch-retry';
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await saveSessionResumeStore(resumeStorePath, {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      openQuestions: [],
      sequence: 0,
      workers: {},
      githubMonitor: {
        pullRequests: { '354': { lastReviewId: '10' } },
        explicitPullRequests: {
          '354': {
            registeredAt: '2026-09-07T05:00:00.000Z',
            kinds: ['pr.review', 'pr.review_comment', 'ci.completed'],
          },
        },
      },
      updatedAt: 0,
    });

    let failResumeStoreFlush = false;
    const persistResumeStore = sessionResumeStoreModule.saveSessionResumeStore;
    vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore').mockImplementation(
      async (path, resumeStore, owner, lease) => {
        if (failResumeStoreFlush && path === resumeStorePath) {
          throw new Error('simulated session resume store flush failure');
        }
        await persistResumeStore(path, resumeStore, owner, lease);
      },
    );

    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockResume.mockImplementationOnce(async (_resumeAgentId, agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId,
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementationOnce(async () => {
      const unregister = conductorTools!.unregister_github_watch!;
      failResumeStoreFlush = true;
      await expect(unregister.execute({ prNumber: 354 })).rejects.toThrow(
        'simulated session resume store flush failure',
      );

      const resumeStoreAfterFailure = await loadSessionResumeStore(resumeStorePath);
      expect(
        resumeStoreAfterFailure?.githubMonitor?.explicitPullRequests?.['354'],
      ).toMatchObject({ registeredAt: '2026-09-07T05:00:00.000Z' });
      const monitor = mockCreateGitHubMonitor.mock.results[0]!
        .value as GitHubMonitor;
      expect(monitor.getCursor().explicitPullRequests).toEqual({});

      failResumeStoreFlush = false;
      const retryResult = await unregister.execute({ prNumber: 354 });
      expect(retryResult.structuredContent).toMatchObject({ ok: true });
      const resumeStoreAfterRetry = await loadSessionResumeStore(resumeStorePath);
      expect(resumeStoreAfterRetry?.githubMonitor?.explicitPullRequests).toEqual(
        monitor.getCursor().explicitPullRequests,
      );
      expect(resumeStoreAfterRetry?.githubMonitor?.pullRequests?.['354']).toEqual({
        lastReviewId: '10',
      });
      expect(monitor.unregisterPullRequest).toHaveBeenCalledTimes(2);

      return {
        runId: 'run-1',
        status: 'finished',
        result: 'unregistered after retry',
      };
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      resumeAgentId: agentId,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });
  });

  it.each(['cursor', 'pi'] as const)('records the actual %s conductor input with reflection', async (backend) => {
    const shutdown = new AbortController();
    const onSendComplete = vi.fn();
    mockSend.mockResolvedValue({ runId: 'run-reflection', status: 'finished', promptCompleted: true, result: 'done' });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [], conductor: { backend, reflection: { intervalTurns: 1, message: '振り返りを記録' } } },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onSendComplete,
    });
    try {
      const path = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
      await vi.waitFor(async () => {
        expect((await loadSessionResumeStore(path))?.harnessSocketPath).toBeTruthy();
        expect(onSendComplete).toHaveBeenCalledTimes(1);
      });
      const socketPath = (await loadSessionResumeStore(path))!.harnessSocketPath!;
      await sendOpenQuestionControlRequest(socketPath, {
        method: OPEN_QUESTION_CONTROL_METHODS.sendMessage,
        params: { text: 'オペレータの指示', delivery: 'next' },
      });
      await vi.waitFor(() => expect(onSendComplete).toHaveBeenCalledTimes(2));
      const sent = String(mockSend.mock.calls[1]![0]);
      expect(sent).toContain('オペレータの指示');
      expect(sent).toContain('振り返りを記録');
      const history = await sendOpenQuestionControlRequest<{ messages: Array<{ inbound: string }> }>(socketPath, {
        method: OPEN_QUESTION_CONTROL_METHODS.conductorMessagesList,
      });
      expect(history.messages).toHaveLength(1);
      expect(history.messages[0]!.inbound).toBe(sent);
    } finally {
      shutdown.abort();
      await session;
    }
  });

  it('excludes the bootstrap send and records a later operator message with formatted inbound', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    let sendCount = 0;
    const delivered = createDeferred<string>();
    const sendCompleted = createDeferred<void>();
    const shutdown = new AbortController();
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (sendCount === 1) {
        await conductorTools!.ask_human!.execute({
          question: 'Proceed with the review?',
          responseType: 'yes_no',
        });
      } else {
        delivered.resolve(message);
      }
      sendCompleted.resolve();
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'done',
      };
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
    });

    try {
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        expect((await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath).toBeTruthy();
      });
      const socketPath = (await loadSessionResumeStore(resumeStorePath))!.harnessSocketPath!;
      const observation = await sendOpenQuestionControlRequest<{
        sequence: number;
        openQuestions: Array<{ id: string; status: string }>;
      }>(socketPath, {
        method: OPEN_QUESTION_CONTROL_METHODS.observe,
      });
      expect(observation).toMatchObject({
        sequence: 1,
        openQuestions: [{ id: 'inq-1', status: 'open' }],
      });

      await settleWithin(sendCompleted.promise, 5_000);
      await expect(
        sendOpenQuestionControlRequest(socketPath, {
          method: OPEN_QUESTION_CONTROL_METHODS.conductorMessagesList,
        }),
      ).resolves.toEqual({ messages: [], hasMore: false });
      await expect(
        sendOpenQuestionControlRequest(socketPath, {
          method: OPEN_QUESTION_CONTROL_METHODS.lastConductorMessageGet,
        }),
      ).resolves.toEqual({
        message: { text: 'done', at: expect.any(Number), sendCount: 1 },
      });

      await expect(
        sendOpenQuestionControlRequest(socketPath, {
          method: OPEN_QUESTION_CONTROL_METHODS.sendMessage,
          params: {
            text: 'レビューの進捗を確認してください',
            delivery: 'next',
          },
        }),
      ).resolves.toEqual({ queued: true, delivery: 'next' });
      await expect(settleWithin(delivered.promise, 5_000)).resolves.toBe(
        'レビューの進捗を確認してください',
      );
      await settleWithin(sendCompleted.promise, 5_000);
      const messages = await sendOpenQuestionControlRequest<{
        messages: Array<{
          text: string;
          inbound: string;
          sendCount: number;
          dispatchSource?: string;
        }>;
        hasMore: boolean;
      }>(socketPath, {
        method: OPEN_QUESTION_CONTROL_METHODS.conductorMessagesList,
        params: { limit: 10, order: 'asc' },
      });
      expect(messages).toEqual({
        messages: [
          expect.objectContaining({
            text: 'done',
            inbound: 'レビューの進捗を確認してください',
            sendCount: 2,
            dispatchSource: 'operator',
          }),
        ],
        hasMore: false,
      });
      const afterMessage = await sendOpenQuestionControlRequest<{
        openQuestions: Array<{ id: string; status: string }>;
      }>(socketPath, { method: OPEN_QUESTION_CONTROL_METHODS.observe });
      expect(afterMessage.openQuestions[0]).toMatchObject({
        id: 'inq-1',
        status: 'open',
      });
    } finally {
      shutdown.abort();
      await sessionPromise;
    }
  });

  it('registers set_dispatch_hold and records hold transitions without saved session state', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const events: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => events.push(event));
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementationOnce(async () => {
      await conductorTools!.set_dispatch_hold!.execute({ hold: true });
      await conductorTools!.set_dispatch_hold!.execute({ hold: false });
      return {
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      };
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(conductorTools?.set_dispatch_hold).toBeDefined();
    expect(events).toEqual(
      expect.arrayContaining([
        {
          type: 'conductor.dispatch_hold',
          status: 'enabled',
          hold: true,
          heldEventCount: 0,
        },
        {
          type: 'conductor.dispatch_hold',
          status: 'released',
          hold: false,
          heldEventCount: 0,
          flushedEventCount: 0,
        },
      ]),
    );
  });

  it('emits a dispatch hold reminder as operator telemetry without another conductor send', async () => {
    vi.useFakeTimers();
    try {
      let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      const events: SessionLogEvent[] = [];
      sessionLogger.subscribe((event) => events.push(event));
      mockCreate.mockImplementationOnce(async (agentOptions) => {
        conductorTools = agentOptions.customTools;
        return {
          agentId: 'agent-test',
          send: mockSend,
          close: mockClose,
          getUsage: createMockConductorGetUsage(),
        };
      });
      mockSend.mockImplementationOnce(async () => {
        await conductorTools!.set_dispatch_hold!.execute({ hold: true });
        await vi.advanceTimersByTimeAsync(30_000);
        return {
          runId: 'run-1',
          status: 'finished',
          result: 'done',
        };
      });

      await runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        sessionLogger,
        dispatchHoldReminderMs: 30_000,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: false,
      });

      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(events).toContainEqual({
        type: 'harness.warning',
        message: expect.stringContaining('現在 0 件あります'),
      });
      expect(events.filter((event) => event.type === 'conductor.dispatch_hold')).toEqual([
        {
          type: 'conductor.dispatch_hold',
          status: 'enabled',
          hold: true,
          heldEventCount: 0,
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records GitHub monitor recovery summaries in the session log', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-github-recovery',
      status: 'finished',
      result: 'done',
    });
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const events: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => events.push(event));
    mockCreateGitHubMonitor.mockImplementationOnce((monitorOptions) => ({
      start: () => {
        monitorOptions.onPollError?.(
          new GitHubMonitorError({
            phase: 'issue_comments',
            cause: 'network',
            retryable: true,
            message: 'fetch failed',
          }),
        );
        monitorOptions.onPollRecovered?.(11, false);
      },
      stop: vi.fn().mockResolvedValue(undefined),
      flush: vi.fn(),
      getCursor: vi.fn().mockReturnValue({ pullRequests: {} }),
      unregisterPullRequest: vi.fn(),
    }));

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(events).toContainEqual({
      type: 'harness.github.monitor_error',
      message: 'fetch failed',
      phase: 'issue_comments',
      prNumber: undefined,
      cause: 'network',
      retryable: true,
    });
    expect(events).toContainEqual({
      type: 'harness.github.monitor_recovered',
      suppressedErrorCount: 11,
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[1]?.[0]).toContain('## 接続復旧');
    expect(mockSend.mock.calls[1]?.[0]).toContain('suppressedErrorCount: 11');
  });

  it('coalesces GitHub monitor recovery with updates from the same poll', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-github-recovery-update',
      status: 'finished',
      result: 'done',
    });
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const events: SessionLogEvent[] = [];
    sessionLogger.subscribe((event) => events.push(event));
    mockCreateGitHubMonitor.mockImplementationOnce((monitorOptions) => ({
      start: () => {
        monitorOptions.onPollRecovered?.(4, true);
        monitorOptions.onUpdate(issueCommentUpdate('recovered comment'));
      },
      stop: vi.fn().mockResolvedValue(undefined),
      flush: vi.fn(),
      getCursor: vi.fn().mockReturnValue({ pullRequests: {} }),
      unregisterPullRequest: vi.fn(),
    }));

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    const recoveryDispatch = String(mockSend.mock.calls[1]?.[0]);
    expect(recoveryDispatch).toContain('## GitHub 更新・接続復旧（2 件）');
    expect(recoveryDispatch).toContain('suppressedErrorCount: 4');
    expect(recoveryDispatch).toContain('recovered comment');
    expect(events).toContainEqual({
      type: 'conductor.inbound',
      triggers: 1,
      sources: ['github'],
    });
  });

  it('delivers a runtime-registered PR update through the live monitor', async () => {
    vi.useFakeTimers();
    const shutdown = new AbortController();
    const firstSearch = createDeferred<GitHubPullRequestRef[]>();
    const firstSearchStarted = createDeferred<void>();
    const registrationCompleted = createDeferred<void>();
    const firstPollCompleted = createDeferred<void>();
    const bootstrapPollCompleted = createDeferred<void>();
    const githubUpdateMessage = createDeferred<string>();
    let searchPolls = 0;
    let cursorChanges = 0;
    let firstSearchResolved = false;
    let registeredDuringFirstPoll = false;
    const monitorUpdates: GitHubUpdatePayload[] = [];
    let liveMonitor: ReturnType<
      typeof import('../github/github-monitor.js').createGitHubMonitor
    > | undefined;

    const baselineReview = {
      id: 1,
      body: 'baseline review',
      html_url: 'https://github.com/org/repo/pull/354#review-1',
      user: { login: 'reviewer' },
      state: 'APPROVED',
      submitted_at: '2026-09-07T05:00:00Z',
    };
    const newReview = {
      ...baselineReview,
      id: 2,
      body: 'new review',
      html_url: 'https://github.com/org/repo/pull/354#review-2',
      submitted_at: '2026-09-07T05:01:00Z',
    };
    const baselineReviewComment = {
      id: 1,
      body: 'baseline comment',
      html_url: 'https://github.com/org/repo/pull/354#discussion_r1',
      user: { login: 'reviewer' },
      path: 'src/example.ts',
      created_at: '2026-09-07T05:00:00Z',
    };
    const newReviewComment = {
      ...baselineReviewComment,
      id: 2,
      body: 'new comment',
      html_url: 'https://github.com/org/repo/pull/354#discussion_r2',
      created_at: '2026-09-07T05:01:00Z',
    };
    const listPullRequestReviews = vi.fn(async () =>
      searchPolls <= 2 ? [baselineReview] : [baselineReview, newReview],
    );
    const listPullRequestReviewComments = vi.fn(async () =>
      searchPolls <= 2
        ? [baselineReviewComment]
        : [baselineReviewComment, newReviewComment],
    );
    const getStatusCheckRollup = vi.fn(async () =>
      searchPolls <= 2
        ? [{ name: 'build', status: 'IN_PROGRESS', conclusion: null, headSha: 'sha-1' }]
        : [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', headSha: 'sha-1' }],
    );
    const githubClient: GitHubClient = {
      getAuthenticatedUser: vi.fn().mockResolvedValue({ login: 'alice' }),
      getIssue: vi.fn(),
      listIssueComments: vi.fn().mockResolvedValue([]),
      searchLinkedPullRequests: vi.fn(async () => {
        searchPolls += 1;
        if (searchPolls === 1) {
          firstSearchStarted.resolve();
          return firstSearch.promise;
        }
        return [];
      }),
      listPullRequestReviews,
      listPullRequestReviewComments,
      getStatusCheckRollup,
    };

    const { createGitHubMonitor: createRealGitHubMonitor } =
      await vi.importActual<typeof import('../github/github-monitor.js')>(
        '../github/github-monitor.js',
      );
    mockCreateGitHubMonitor.mockImplementation((monitorOptions) => {
      const originalOnCursorChange = monitorOptions.onCursorChange;
      const originalOnUpdate = monitorOptions.onUpdate;
      const monitor = createRealGitHubMonitor({
        ...monitorOptions,
        githubClient,
        onUpdate: (payload) => {
          monitorUpdates.push(payload);
          originalOnUpdate(payload);
        },
        onCursorChange: (cursor) => {
          originalOnCursorChange?.(cursor);
          cursorChanges += 1;
          if (cursorChanges === 2) {
            firstPollCompleted.resolve();
          }
          if (cursorChanges === 3) {
            bootstrapPollCompleted.resolve();
          }
        },
      });
      const originalRegisterPullRequest = monitor.registerPullRequest.bind(monitor);
      monitor.registerPullRequest = vi.fn((registration) => {
        registeredDuringFirstPoll ||= !firstSearchResolved;
        originalRegisterPullRequest(registration);
        registrationCompleted.resolve();
      });
      liveMonitor = monitor;
      return monitor;
    });

    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    let sendCount = 0;
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (sendCount === 1) {
        await conductorTools!.register_github_watch!.execute({ prNumber: 354 });
        return {
          runId: 'run-1',
          status: 'finished',
          result: 'registered',
        };
      }
      if (sendCount === 2) {
        githubUpdateMessage.resolve(message);
      }
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'handled',
      };
    });

    let sessionPromise: ReturnType<typeof runConductorSession> | undefined;
    try {
      sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        ensembleConfig: {
          ...DEFAULT_ENSEMBLE_CONFIG,
          github: {
            ...DEFAULT_ENSEMBLE_CONFIG.github,
            monitor: {
              ...DEFAULT_ENSEMBLE_CONFIG.github.monitor,
              debounceMs: 0,
              pollIntervalMs: 1000,
              activePollIntervalMs: 1000,
            },
          },
        },
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        shutdownSignal: shutdown.signal,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
      });

      await firstSearchStarted.promise;
      await drainAsync();
      await registrationCompleted.promise;
      expect(registeredDuringFirstPoll).toBe(true);
      expect(liveMonitor?.registerPullRequest).toHaveBeenCalledWith(
        expect.objectContaining({ prNumber: 354 }),
      );

      firstSearchResolved = true;
      firstSearch.resolve([]);
      await firstPollCompleted.promise;
      await drainAsync();

      // Registration requests an immediate poll after the in-flight poll;
      // the following Search-empty poll delivers only new updates.
      await vi.advanceTimersByTimeAsync(1000);
      await drainAsync();
      await bootstrapPollCompleted.promise;
      await drainAsync();
      await vi.advanceTimersByTimeAsync(1000);
      await drainAsync();
      await vi.advanceTimersByTimeAsync(1);
      await drainAsync();
      const updateMessage = await githubUpdateMessage.promise;

      expect(searchPolls).toBe(4);
      expect(githubClient.searchLinkedPullRequests).toHaveBeenCalledTimes(4);
      expect(listPullRequestReviews).toHaveBeenLastCalledWith('org', 'repo', 354);
      expect(listPullRequestReviewComments).toHaveBeenLastCalledWith(
        'org',
        'repo',
        354,
      );
      expect(getStatusCheckRollup).toHaveBeenLastCalledWith('org', 'repo', 354);
      expect(monitorUpdates).toHaveLength(1);
      expect(monitorUpdates[0]?.items.map((item) => item.kind)).toEqual(
        expect.arrayContaining(['pr.review', 'pr.review_comment', 'ci.completed']),
      );
      expect(updateMessage).toContain('## GitHub 更新');
      expect(updateMessage).toContain('kind: pr.review');
      expect(updateMessage).toContain('kind: pr.review_comment');
      expect(updateMessage).toContain('kind: ci.completed');

      const cursor = liveMonitor!.getCursor();
      expect(cursor.explicitPullRequests?.['354']).toMatchObject({
        registeredAt: expect.any(String),
        kinds: ['pr.review', 'pr.review_comment', 'ci.completed'],
      });
      expect(cursor.pullRequests?.['354']).toMatchObject({
        lastReviewId: '2',
        lastReviewCommentId: '2',
        lastAggregateBySha: {
          'sha-1': 'completed',
        },
      });

      shutdown.abort();
      await sessionPromise;

      const resumeStore = await loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
      );
      expect(resumeStore?.githubMonitor?.explicitPullRequests?.['354']).toMatchObject({
        registeredAt: expect.any(String),
        kinds: ['pr.review', 'pr.review_comment', 'ci.completed'],
      });
      expect(resumeStore?.githubMonitor?.pullRequests?.['354']).toMatchObject({
        lastReviewId: '2',
        lastReviewCommentId: '2',
        lastAggregateBySha: {
          'sha-1': 'completed',
        },
      });
    } finally {
      firstSearchResolved = true;
      firstSearch.resolve([]);
      shutdown.abort();
      if (sessionPromise) {
        await sessionPromise.catch(() => undefined);
      }
      vi.useRealTimers();
    }
  });

  it('emits auth recovery hint when conductor send returns auth error', async () => {
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => {
      emitted.push(event);
    });

    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'error',
      error: {
        message: 'Authentication error If you are logged in, try logging out and back in.',
      },
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
    });

    expect(result.stopReason).toBe('error');
    expect(mockClose).toHaveBeenCalled();
    expect(
      emitted.some(
        (event) => event.type === 'conductor.auth.reconnect',
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'conductor.auth.recovery' &&
          event.hint.includes('ensemble auth logout'),
      ),
    ).toBe(true);
  });

  it('escapes backend status controls in the Issue recovery warning', async () => {
    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const shutdown = new AbortController();
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => {
      emitted.push(event);
      if (
        event.type === 'harness.warning' &&
        event.message.includes('conductor send が未完了です')
      ) {
        shutdown.abort();
      }
    });
    mockSend.mockResolvedValue({
      runId: 'run-untrusted-status',
      status: 'error\u001b[2J\u202e\u2066\nspoof',
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
      operatorCanInspectRecovery: true,
    });

    expect(result.stopReason).toBe('interrupted');
    const warning = emitted.find(
      (event): event is Extract<SessionLogEvent, { type: 'harness.warning' }> =>
        event.type === 'harness.warning' &&
        event.message.includes('conductor send が未完了です'),
    );
    expect(warning?.message).toContain(
      'status=error\\u001b[2J\\u202e\\u2066\\u000aspoof',
    );
    expect(warning?.message).not.toContain('\u001b');
    expect(warning?.message).not.toContain('\u202e');
    expect(warning?.message).not.toContain('\u2066');
    expect(warning?.message).not.toContain('\n');
  });

  it('resumes after an auth failure without replaying the initial prompt', async () => {
    setProjectTrust(repoRoot, true);
    const projectMcpRoot = join(repoRoot, '.agents');
    await mkdir(projectMcpRoot, { recursive: true });
    await writeFile(
      join(projectMcpRoot, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          projectDocs: {
            type: 'http',
            url: 'https://example.test/mcp',
          },
        },
      }),
    );
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => {
      emitted.push(event);
    });
    const shutdown = new AbortController();
    const mockSendAfterResume = vi.fn();

    mockSend.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'error',
      error: { message: 'Authentication error' },
    });
    mockCreate.mockImplementationOnce(async () => ({
      agentId: 'agent-test',
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockResume.mockImplementation(async () => ({
      agentId: 'agent-test',
      send: mockSendAfterResume,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      ensembleConfig: { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, mcp: { servers: ['projectDocs'] } } },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
    });

    expect(result.stopReason).toBe('error');
    expect(mockResume).toHaveBeenCalledOnce();
    expect(mockSendAfterResume).not.toHaveBeenCalled();

    expect(emitted.some((event) => event.type === 'conductor.auth.recovery')).toBe(true);
    expect(
      emitted.some(
        (event) => event.type === 'conductor.auth.reconnect',
      ),
    ).toBe(true);
    expect(mockResume).toHaveBeenCalledWith(
      'agent-test',
      expect.objectContaining({
        mcpServers: {
          projectDocs: {
            type: 'http',
            url: 'https://example.test/mcp',
          },
        },
      }),
    );
  });

  it('resumes after a Pi API-key resolution failure without replay and emits a provider-specific hint', async () => {
    setProjectTrust(repoRoot, true);
    await mkdir(join(repoRoot, '.ensemble', 'pi'), { recursive: true });
    await writeFile(
      join(repoRoot, '.ensemble', 'pi', 'settings.json'),
      JSON.stringify({
        defaultProvider: 'anthropic',
        defaultModel: 'model-1',
      }),
    );
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    mockSend.mockResolvedValue({
      runId: 'run-pi-auth',
      status: 'error',
      error: {
        code: 'auth',
        message:
          'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
      },
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'pi' },
      },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.stopReason).toBe('error');
    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledOnce();

    const recovery = emitted.find(
      (event): event is Extract<SessionLogEvent, { type: 'conductor.auth.recovery' }> =>
        event.type === 'conductor.auth.recovery',
    );
    expect(recovery?.hint).toContain('provider=anthropic');
    expect(recovery?.hint).toContain('ensemble auth login --provider anthropic');
    expect(recovery?.hint).toContain('~/.ensemble/pi/auth.json');
    expect(recovery?.hint).not.toContain('ensemble auth logout');
  });

  it('keeps Pi command failure details out of harness logs, recovery, and the session result', async () => {
    setProjectTrust(repoRoot, true);
    const agentDir = join(userEnsembleRoot, '.ensemble', 'pi');
    const projectDir = join(repoRoot, '.ensemble', 'pi');
    const commandSentinel = 'SESSION_COMMAND_SENTINEL_683';
    const causeSentinel = 'SESSION_CAUSE_SENTINEL_683';
    const credentialSentinel = 'SESSION_CREDENTIAL_SENTINEL_683';
    const stdoutSentinel = 'SESSION_STDOUT_SENTINEL_683';
    const stderrSentinel = 'SESSION_STDERR_SENTINEL_683';
    await Promise.all([
      mkdir(agentDir, { recursive: true }),
      mkdir(projectDir, { recursive: true }),
    ]);
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'anthropic',
        defaultModel: 'claude-test',
        apiKeys: { anthropic: `!printf ${commandSentinel}` },
      }),
    );

    const resources = await loadPiResources({
      cwd: repoRoot,
      pi: { agentDir, projectDir },
      env: {},
    });
    const authContext = await createPiConductorAuthContext(
      { cwd: repoRoot, pi: { agentDir, projectDir }, env: {} },
      resources,
    );
    const rawCommandError = Object.assign(new Error(causeSentinel), {
      cause: new Error('SESSION_NESTED_CAUSE_SENTINEL_683'),
      credential: credentialSentinel,
      stdout: Buffer.from(stdoutSentinel),
      stderr: Buffer.from(stderrSentinel),
    });
    vi.spyOn(authContext.modelRuntime, 'getAuth').mockRejectedValue(rawCommandError);
    const safeError = await resolvePiConductorApiKey({
      modelRuntime: authContext.modelRuntime,
      resources,
      provider: 'anthropic',
      env: {},
    }).catch((error: unknown) => error);
    expect(safeError).toBeInstanceOf(Error);

    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    mockSend.mockResolvedValue({
      runId: 'run-pi-command-resolution-failure',
      status: 'error',
      error: {
        code: 'auth',
        message: (safeError as Error).message,
      },
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'pi' },
      },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.lastError?.message).toBe(
      'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
    );
    expect(
      emitted.some((event) => event.type === 'conductor.auth.recovery'),
    ).toBe(true);
    const serializedOutput = JSON.stringify({ result, emitted });
    for (const sentinel of [
      commandSentinel,
      causeSentinel,
      credentialSentinel,
      'SESSION_NESTED_CAUSE_SENTINEL_683',
      stdoutSentinel,
      stderrSentinel,
    ]) {
      expect(serializedOutput).not.toContain(sentinel);
    }
  });

  it('keeps only operator-authored failed input in the TTY inbox and drops it on /close', async () => {
    await mkdir(join(repoRoot, '.ensemble', 'pi'), { recursive: true });
    await writeFile(
      join(repoRoot, '.ensemble', 'pi', 'settings.json'),
      JSON.stringify({
        defaultProvider: 'anthropic',
        defaultModel: 'model-1',
      }),
    );
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const onPostLoopWait = vi.fn();
    let finishRetry!: (result: { runId: string; status: 'finished'; result: string }) => void;
    const retryResult = new Promise<{ runId: string; status: 'finished'; result: string }>(resolve => { finishRetry = resolve; });
    const retrySend = vi.fn().mockReturnValue(retryResult);
    let operatorApi: OperatorInputBindingApi | undefined;

    stubUnusedControlServer();
    mockSend
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished',
        result: 'ready',
      })
      .mockResolvedValue({
        runId: 'run-pi-auth',
        status: 'error',
        error: {
          code: 'auth',
          message:
            'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
        },
      });
    mockResume.mockResolvedValue({
      agentId: 'agent-test',
      send: retrySend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [] },
      ensembleConfig: {
        ...DEFAULT_ENSEMBLE_CONFIG,
        conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'pi' },
      },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      continueOnConductorError: true,
      operatorCanInspectRecovery: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    const privateInstruction = 'private operator recovery instruction';
    expect(operatorApi!.submit(privateInstruction)).toBe(true);
    await vi.waitFor(() =>
      expect(operatorApi!.listRecoverySnapshots?.()).toHaveLength(1),
    );

    const summary = operatorApi!.listRecoverySnapshots?.()[0];
    const retained = operatorApi!.getRecoverySnapshot?.(
      summary!.recoveryId,
    );
    expect(retained?.inputTexts).toEqual([privateInstruction]);
    expect(retained?.failureClass).toBe('auth');
    expect(JSON.stringify(retained)).not.toContain('COMMAND_SENTINEL_683');
    await vi.waitFor(() => expect(retrySend).toHaveBeenCalledOnce());
    expect(String(retrySend.mock.calls[0]![0])).toContain(privateInstruction);
    const listed = executeRecoveryInboxCommand(operatorApi, '/recovery list');
    expect(listed.inspection?.text).toContain(summary!.recoveryId);
    expect(listed.inspection?.text).not.toContain(privateInstruction);
    const hidden = executeRecoveryInboxCommand(operatorApi, `/recovery show ${summary!.recoveryId}`);
    expect(hidden.inspection?.text).not.toContain(privateInstruction);
    const shown = executeRecoveryInboxCommand(operatorApi, `/recovery show ${summary!.recoveryId}`, { canDisplaySensitiveContent: true });
    expect(shown.inspection?.text).toContain(privateInstruction);
    expect(shown.inspection?.sensitive).toBe(true);
    expect(executeRecoveryInboxCommand(operatorApi, `/recovery clear ${summary!.recoveryId}`).handled).toBe(true);
    expect(operatorApi!.getRecoverySnapshot?.(summary!.recoveryId)).toBeUndefined();
    expect(retrySend).toHaveBeenCalledOnce();
    finishRetry({ runId: 'recovered', status: 'finished', result: 'recovered' });

    expect(operatorApi!.submit('/close')).toBe(false);
    const result = await sessionPromise;
    expect(
      JSON.stringify({ emitted, result }),
    ).not.toContain('COMMAND_SENTINEL_683');
    expect(operatorApi!.listRecoverySnapshots?.()).toEqual([]);
    expect(
      operatorApi!.getRecoverySnapshot?.(summary!.recoveryId),
    ).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(privateInstruction);
  });

  it('reconnects after a transport stall without replaying the ambiguous prompt', async () => {
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const resumedSend = vi.fn().mockResolvedValue({
      runId: 'run-2',
      status: 'finished',
      result: 'transport recovered',
    });

    mockSend.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'error',
      error: { message: 'Connection stalled repeatedly' },
    });
    mockResume.mockResolvedValue({
      agentId: 'agent-test',
      send: resumedSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
    });

    expect(result.stopReason).toBe('error');
    expect(mockSend).toHaveBeenCalledOnce();
    expect(resumedSend).not.toHaveBeenCalled();
    expect(
      emitted
        .filter((event) => event.type === 'conductor.transport.reconnect')
        .map((event) => (event.type === 'conductor.transport.reconnect' ? event.status : '')),
    ).toEqual(['attempt', 'succeeded']);
    expect(emitted.some((event) => event.type === 'conductor.auth.reconnect')).toBe(false);
    expect(emitted.some((event) => event.type === 'conductor.auth.recovery')).toBe(false);
  });

  it('handles /reconnect without sending a conductor message or touching workers', async () => {
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const onPostLoopWait = vi.fn();
    const resumedSend = vi.fn();
    const oldClose = vi.fn().mockRejectedValue(new Error('close cleanup failed'));
    let operatorApi: OperatorInputBindingApi | undefined;

    mockCreate.mockResolvedValueOnce({
      agentId: 'agent-test',
      send: mockSend,
      close: oldClose,
      getUsage: createMockConductorGetUsage(),
    });
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    mockResume.mockResolvedValue({
      agentId: 'agent-test',
      send: resumedSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    expect(operatorApi!.submit('/reconnect')).toBe(true);
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(
        emitted.some(
          (event) =>
            event.type === 'harness.warning' &&
            event.message.includes('リソース解放は確認できません'),
        ),
      ).toBe(true),
    );
    expect(mockSend).toHaveBeenCalledOnce();
    expect(oldClose).toHaveBeenCalledOnce();
    expect(resumedSend).not.toHaveBeenCalled();

    expect(operatorApi!.submit('/exit')).toBe(false);
    await sessionPromise;

    expect(
      emitted
        .filter((event) => event.type === 'conductor.transport.reconnect')
        .map((event) => (event.type === 'conductor.transport.reconnect' ? event.status : '')),
    ).toEqual(['attempt', 'succeeded']);
    expect(emitted.some((event) => event.type === 'operator.input')).toBe(false);
  });

  it('flushes SessionResumeStore on shutdown signal while waiting for events', async () => {
    const shutdown = new AbortController();

    mockSend.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'running',
      result: 'still working',
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      shutdownSignal: shutdown.signal,
      registerProcessSignalHandlers: false,
    });

    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledOnce());
    shutdown.abort();

    const result = await sessionPromise;
    expect(result.stopReason).toBe('interrupted');

    const resumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
    );
    expect(resumeStore).toMatchObject({
      conductorAgentId: 'agent-test',
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      sequence: 0,
    });
    expect(resumeStore?.updatedAt).toBeGreaterThan(0);
    expect(resumeStore?.lifecycle).toBe('interrupted');
    expect(resumeStore?.harnessPhase).toBe('abort');
    expect(resumeStore?.modifiedAt).toBe(resumeStore?.updatedAt);
  });

  it('persists running during conductor send and idle after all in-flight work settles', async () => {
    let resolveSend: ((result: {
      runId: string;
      status: 'finished';
      result: string;
    }) => void) | undefined;
    mockSend.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
    );
    const onPostLoopWait = vi.fn();
    let operatorApi: OperatorInputBindingApi | undefined;
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });

    await vi.waitFor(async () => {
      expect((await loadSessionResumeStore(resumeStorePath))?.harnessPhase).toBe(
        'running',
      );
    });
    resolveSend!({
      runId: 'run-phase',
      status: 'finished',
      result: 'waiting for operator',
    });
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    await vi.waitFor(
      async () =>
        expect((await loadSessionResumeStore(resumeStorePath))?.harnessPhase).toBe(
          'idle',
        ),
      { timeout: 2_000 },
    );
    const idleStore = await loadSessionResumeStore(resumeStorePath);
    expect(idleStore?.modifiedAt).toBe(idleStore?.updatedAt);

    operatorApi!.submit('/close');
    await sessionPromise;
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      harnessPhase: 'close',
      lifecycle: 'closed',
      modifiedAt: expect.any(Number),
    });
  });

  it.each([
    ['/close', 'closed'],
    ['/exit', 'exited'],
  ] as const)(
    'records %s lifecycle in the final SessionResumeStore flush',
    async (command, lifecycle) => {
      mockSend.mockResolvedValue({
        runId: `run-${lifecycle}`,
        status: 'finished',
        result: 'done',
      });
      const onPostLoopWait = vi.fn();
      let operatorApi: OperatorInputBindingApi | undefined;
      const sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
        onPostLoopWait,
        bindOperatorInput: (api) => {
          operatorApi = api;
        },
      });

      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      operatorApi!.submit(command);
      await sessionPromise;

      const resumeStore = await loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
      );
      expect(resumeStore?.lifecycle).toBe(lifecycle);
      expect(resumeStore?.harnessPhase).toBe(
        lifecycle === 'closed' ? 'close' : 'exit',
      );
      expect(resumeStore?.modifiedAt).toBe(resumeStore?.updatedAt);
      expect(resumeStore?.updatedAt).toBeGreaterThan(0);
    },
  );

  it('records unknown lifecycle for ordinary completion without an operator exit command', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-completed',
      status: 'finished',
      result: 'done',
    });

    await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    const resumeStore = await loadSessionResumeStore(
      sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
    );
    expect(resumeStore?.lifecycle).toBe('unknown');
    expect(resumeStore).not.toHaveProperty('harnessPhase');
    expect(resumeStore).not.toHaveProperty('modifiedAt');
  });

  it.each([
    ['normal completion', 'completed'],
    ['/close', 'completed'],
    ['/exit', 'completed'],
    ['shutdown signal', 'interrupted'],
    ['conductor error', 'error'],
  ] as const)(
    'reports open question persistence failure on %s teardown',
    async (route, expectedStopReason) => {
      const openQuestionsPath = openQuestionsStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      // Make the final YAML rename fail after the temporary file is written.
      await mkdir(openQuestionsPath, { recursive: true });
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await saveSessionResumeStore(resumeStorePath, {
        version: SESSION_RESUME_STORE_VERSION,
        conductorAgentId: 'agent-test',
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        openQuestions: [
          {
            id: 'inq-1',
            question: 'Previously saved question',
            responseType: 'text',
            source: 'conductor',
            status: 'open',
            askedAt: 1,
          },
        ],
        sequence: 1,
        workers: {},
        updatedAt: 1,
      });
      const resumeStoreBeforeFlush = await loadSessionResumeStore(resumeStorePath);

      mockSend.mockResolvedValue({
        runId: 'run-1',
        status:
          route === 'shutdown signal'
            ? 'running'
            : route === 'conductor error'
              ? 'error'
              : 'finished',
        ...(route === 'conductor error'
          ? { error: { message: 'test conductor failure' } }
          : { result: 'done' }),
      });

      const emitted: SessionLogEvent[] = [];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      sessionLogger.subscribe((event) => emitted.push(event));
      const shutdown = new AbortController();
      const onPostLoopWait = vi.fn();
      let operatorApi: OperatorInputBindingApi | undefined;
      const waitsForOperator = route === '/close' || route === '/exit';

      const sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        permissionPipeline: new PermissionPipeline({}),
        sessionLogger,
        registerProcessSignalHandlers: false,
        waitForOperatorExit: waitsForOperator,
        onPostLoopWait,
        shutdownSignal: shutdown.signal,
        bindOperatorInput: (api) => {
          operatorApi = api;
        },
      });

      if (waitsForOperator) {
        await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
        expect(operatorApi).toBeDefined();
        operatorApi!.submit(route);
      } else if (route === 'shutdown signal') {
        await vi.waitFor(() =>
          expect(
            emitted.some((event) => event.type === 'conductor.send'),
          ).toBe(true),
        );
        shutdown.abort();
      }

      const result = await sessionPromise;

      expect(result.stopReason).toBe(expectedStopReason);
      const persistenceWarnings = emitted.filter(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes(
            'Open Question YAML / SessionResumeStore を保存できませんでした',
          ),
      );
      // recordSendComplete schedules one flush and teardown performs another.
      expect(persistenceWarnings.length).toBeGreaterThanOrEqual(2);
      const resumeStoreAfterFlush = await loadSessionResumeStore(resumeStorePath);
      expect(resumeStoreAfterFlush).toMatchObject({
        openQuestions: resumeStoreBeforeFlush?.openQuestions,
        sequence: resumeStoreBeforeFlush?.sequence,
      });
      expect(resumeStoreAfterFlush?.updatedAt).toBe(resumeStoreBeforeFlush?.updatedAt);
    },
  );

  it('exits immediately after autonomous loop when waitForOperatorExit is false', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const result = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(result.stopReason).toBe('completed');
    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockClose).toHaveBeenCalled();
  });

  it('rejects permissions that arrive after teardown starts', async () => {
    const pipeline = new PermissionPipeline({});
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let workerPermissionHandler: PermissionHandler | undefined;
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });

    const activePrompt = createDeferred<{ stopReason: string }>();
    const activePromptStarted = vi.fn();
    const lifecycle: string[] = [];
    const cancelSession = vi.fn(() => {
      lifecycle.push('cancel');
      activePrompt.resolve({ stopReason: 'cancelled' });
    });
    const workerClose = vi.fn().mockImplementation(async () => {
      lifecycle.push('close');
    });
    const promptSession = vi.fn(
      async (
        _sessionId: string,
        prompt: string,
        promptOptions?: { permissionHandler?: PermissionHandler },
      ) => {
        workerPermissionHandler = promptOptions?.permissionHandler;
        if (prompt === 'active teardown prompt') {
          activePromptStarted();
          return activePrompt.promise;
        }
        return { stopReason: 'end_turn' };
      },
    );
    const connectAcp = vi.fn(async () =>
      ({
        newSession: vi.fn().mockResolvedValue('worker-session'),
        loadSession: vi.fn().mockResolvedValue(undefined),
        promptSession,
        cancelSession,
        close: workerClose,
      }) as unknown as AcpBridge,
    );

    const monitorStopStarted = vi.fn();
    let releaseMonitorStop!: () => void;
    const monitorStop = new Promise<void>((resolve) => {
      releaseMonitorStop = resolve;
    });
    mockCreateGitHubMonitor.mockImplementation(() => ({
      start: vi.fn(),
      stop: vi.fn().mockImplementation(async () => {
        monitorStopStarted();
        await conductorTools!.prompt_worker!.execute({
          worker: 'implementer',
          instruction: 'active teardown prompt',
        });
        await monitorStop;
      }),
      flush: vi.fn(),
      getCursor: vi.fn().mockReturnValue({
        lastIssueCommentId: undefined,
        pullRequests: {},
      }),
    }));

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      defaultAcp: {
        defaultAcpCommand: process.execPath,
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'main',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      connectAcp,
      permissionPipeline: pipeline,
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    await vi.waitFor(() => expect(monitorStopStarted).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(activePromptStarted).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(workerPermissionHandler).toBeDefined());

    const lateDecision = workerPermissionHandler!({
      sessionId: 'worker-session',
      toolName: 'Shell',
      command: 'tmux kill-session -t issue1',
      options: [{ optionId: 'backend-reject', kind: 'reject_once' }],
    });
    await expect(lateDecision).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'backend-reject' },
    });
    const lateUnknown = workerPermissionHandler!({
      toolCall: { rawInput: { method: 'select', title: 'Unknown' } },
      options: [{ optionId: 'only', name: 'Unknown', kind: 'allow_once' }],
    });
    await expect(lateUnknown).resolves.toEqual({ outcome: { outcome: 'cancelled' } });

    releaseMonitorStop();
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(workerClose).toHaveBeenCalledOnce();
    expect(cancelSession).toHaveBeenCalledOnce();
    expect(lifecycle.indexOf('cancel')).toBeGreaterThanOrEqual(0);
    expect(lifecycle.indexOf('close')).toBeGreaterThanOrEqual(0);
    expect(lifecycle.indexOf('cancel')).toBeLessThan(lifecycle.indexOf('close'));
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('permission.rejected reason=teardown'),
      ),
    ).toBe(true);
  });

  it('dispatches a worker permission that arrives immediately after a permission-only turn', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });

    let workerPermissionHandler: PermissionHandler | undefined;
    const promptSession = vi.fn(
      async (
        _sessionId: string,
        _prompt: string,
        promptOptions?: { permissionHandler?: PermissionHandler },
      ) => {
        workerPermissionHandler = promptOptions?.permissionHandler;
        return { stopReason: 'end_turn' };
      },
    );
    const connectAcp = vi.fn(async () =>
      ({
        newSession: vi.fn().mockResolvedValue('worker-session'),
        loadSession: vi.fn().mockResolvedValue(undefined),
        promptSession,
        cancelSession: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
      }) as unknown as AcpBridge,
    );

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let operatorApi: OperatorInputBindingApi | undefined;
    const permissionIds: string[] = [];
    const permissionDecisions: Array<Promise<PermissionDecision>> = [];
    const requestPermission = () => {
      const decision = workerPermissionHandler!({
        sessionId: 'worker-session',
        toolName: 'Shell',
        command: 'tmux kill-session -t issue320-static',
        options: [
          { optionId: 'fixture-allow', kind: 'allow_once' },
          { optionId: 'fixture-reject', kind: 'reject_once' },
        ],
      });
      permissionDecisions.push(Promise.resolve(decision));
    };
    const onPostLoopWait = vi.fn(requestPermission);

    sessionLogger.subscribe((event) => {
      if (event.type === 'permission.pending') {
        permissionIds.push(event.permission.id);
      }
    });

    let sendCount = 0;
    let permissionSendCount = 0;
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (sendCount > 1 && message.includes('permission.pending')) {
        expect(message).toContain(
          'operatorSummary: permission.pending worker=implementer tool=Shell cmd=',
        );
        const permissionIndex = permissionSendCount;
        permissionSendCount += 1;
        expect(permissionIds[permissionIndex]).toBeDefined();
        await conductorTools!.resolve_permission!.execute({
          requestId: permissionIds[permissionIndex],
          decision: permissionIndex === 0 ? 'allow' : 'deny',
        });
        await permissionDecisions[permissionIndex];

        if (permissionIndex === 0) {
          // The worker can request the next permission before this conductor
          // turn has returned, so the stop gate must observe its waiter.
          requestPermission();
        } else {
          operatorApi!.submit('/exit');
        }
      }
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'permission handled',
      };
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      defaultAcp: {
        defaultAcpCommand: process.execPath,
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'main',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      connectAcp,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      disableGitHubMonitor: true,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(permissionSendCount).toBe(2);
    expect(onPostLoopWait).toHaveBeenCalledOnce();
    expect(permissionIds).toHaveLength(2);
    expect(permissionDecisions).toHaveLength(2);
    await expect(permissionDecisions[0]).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'fixture-allow' },
    });
    await expect(permissionDecisions[1]).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'fixture-reject' },
    });
    const postLoopWaitIndex = emitted.findIndex(
      (event) => event.type === 'session.post_loop_wait',
    );
    const stopIndex = emitted.findIndex(
      (event) => event.type === 'session.stop',
    );
    expect(postLoopWaitIndex).toBeGreaterThanOrEqual(0);
    expect(stopIndex).toBeGreaterThan(postLoopWaitIndex);
  });

  it('registers get_permission_input and executes it against the current worker pending', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    let handler: PermissionHandler | undefined;
    const connectAcp = vi.fn(async () => ({
      newSession: vi.fn().mockResolvedValue('worker-session'), loadSession: vi.fn(),
      promptSession: vi.fn(async (_id: string, _prompt: string, options: { permissionHandler?: PermissionHandler }) => {
        handler = options.permissionHandler;
        return { stopReason: 'end_turn' };
      }),
      close: vi.fn().mockResolvedValue(undefined), cancelSession: vi.fn(),
    }) as unknown as AcpBridge);
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    const pipeline = new PermissionPipeline({});
    let pendingId: string | undefined;
    let workerId: string | undefined;
    const title = 'Permission Required\nshort';
    const encoded = JSON.stringify(gateMetadataBody);
    const raw = { sessionId: 'worker-session',
      toolCall: { toolCallId: 'pi-ui', title, rawInput: { method: 'select', title, options: selectOptions } },
      options: selectOptions.map((name, i) => ({ name, optionId: `choice-${i}`, kind: 'allow_once' })),
      _meta: { [metadataNamespace]: gateMetadataBody, 'other.namespace': { value: 'preserved' } } };
    logger.subscribe((event) => {
      if (event.type === 'permission.pending') {
        pendingId = event.permission.id;
        workerId = event.permission.workerId;
        expect(event.rawIsInputRedacted).toBe(true);
        expect(JSON.stringify(event)).toContain('other.namespace');
        expect(event.inputRetrieval).toEqual({ tool: 'get_permission_input', pendingId, statusAtNotification: 'available' });
        expect(JSON.stringify(event)).not.toContain(encoded);
        expect(JSON.stringify(event)).not.toContain('本物末尾');
        expect(pipeline.pending.get(pendingId)?.request.raw).toBe(raw);
        expect((pipeline.pending.get(pendingId)?.request.raw as typeof raw).toolCall.title).toBe(title);
      }
    });
    let operator: OperatorInputBindingApi | undefined;
    let decision: Promise<PermissionDecision> | undefined;
    let checked = false;
    const onPostLoopWait = () => {
      decision = Promise.resolve(handler!(raw));
    };
    mockSend.mockImplementation(async (message: string) => {
      if (message.includes('permission.pending') && pendingId && !checked) {
        checked = true;
        expect(message).not.toContain(encoded);
        expect(message).not.toContain('本物末尾');
        expect(message).toContain('rawIsInputRedacted: true');
        expect(message).toContain('rawIsFiltered: true');
        expect(message).toContain('statusAtNotification: available');
        expect(message).toContain('get_permission_input');
        const result = await conductorTools!.get_permission_input!.execute({ pendingId });
        expect(result.structuredContent).toEqual({ status: 'available', pendingId, workerId,
          sessionId: 'worker-session', gateRequestId: gateFrameBody.requestId, executionId: gateFrameBody.executionId,
          toolName: 'codemode', parent: { status: 'root' }, input: gateInput });
        await conductorTools!.resolve_permission!.execute({ requestId: pendingId, decision: 'cancelled' });
        expect((await conductorTools!.get_permission_input!.execute({ pendingId })).structuredContent?.reason).toBe('pending_not_found');
        operator!.submit('/exit');
      }
      return { runId: 'run-1', status: 'finished', result: 'done' };
    });
    const result = await runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      connectAcp, permissionPipeline: pipeline, sessionLogger: logger,
      registerProcessSignalHandlers: false, disableGitHubMonitor: true, waitForOperatorExit: true,
      onPostLoopWait, bindOperatorInput: (api) => { operator = api; },
    });
    expect(result.stopReason).toBe('completed');
    expect(conductorTools?.get_permission_input).toBeDefined();
    expect(checked).toBe(true);
    await expect(decision).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('redacts broken, unknown and mismatched frames at the actual logger and conductor event boundary', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return { agentId: 'agent-test', send: mockSend, close: mockClose, getUsage: createMockConductorGetUsage() };
    });
    let handler: PermissionHandler | undefined;
    const connectAcp = vi.fn(async () => ({
      newSession: vi.fn().mockResolvedValue('worker-session'), loadSession: vi.fn(),
      promptSession: vi.fn(async (_id: string, _prompt: string, opts: { permissionHandler?: PermissionHandler }) => {
        handler = opts.permissionHandler;
        return { stopReason: 'end_turn' };
      }),
      close: vi.fn().mockResolvedValue(undefined), cancelSession: vi.fn(),
    }) as unknown as AcpBridge);
    const pipeline = new PermissionPipeline({});
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    const title = encode(gateDisplay, gateFrameBody);
    const unknown = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u, '@@ENS-END v=2 bytes=$1@@');
    const raws = [[title.slice(0, -1), title.slice(0, -1)], [unknown, unknown], [title, 'ordinary']].map(([outer, inner]) => ({
      sessionId: 'worker-session', toolCall: { toolCallId: 'pi-ui', title: outer,
        rawInput: { method: 'select', title: inner, options: selectOptions } },
      options: selectOptions.map((name, i) => ({ name, optionId: `choice-${i}`, kind: 'allow_once' })) }));
    const encoded = Buffer.from(JSON.stringify(gateFrameBody), 'utf8').toString('base64');
    let pendingId = '';
    let index = 0;
    const decisions: Promise<PermissionDecision>[] = [];
    let operator: OperatorInputBindingApi | undefined;
    logger.subscribe((event) => {
      if (event.type !== 'permission.pending') return;
      pendingId = event.permission.id;
      expect(event.rawIsFrameRedacted).toBe(true);
      expect(event.inputRetrieval).toEqual({ tool: 'get_permission_input', pendingId, statusAtNotification: 'unavailable' });
      expect(JSON.stringify(event)).not.toContain(encoded);
      expect(pipeline.pending.get(pendingId)?.request.raw).toBe(raws[index]);
    });
    const request = () => { decisions.push(Promise.resolve(handler!(raws[index]))); };
    mockSend.mockImplementation(async (message: string) => {
      if (message.includes('permission.pending') && pendingId) {
        expect(message).not.toContain(encoded);
        expect(message).toContain('rawIsFrameRedacted: true');
        expect(message).toContain('statusAtNotification: unavailable');
        expect(message).toContain('Permission input frame unavailable');
        expect((await conductorTools!.get_permission_input!.execute({ pendingId })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
        await conductorTools!.resolve_permission!.execute({ requestId: pendingId, decision: 'cancelled' });
        pendingId = '';
        index += 1;
        if (index < raws.length) request();
        else operator!.submit('/exit');
      }
      return { runId: 'run-1', status: 'finished', result: 'done' };
    });
    const result = await runConductorSession({ issueUrl: TEST_ISSUE.url, repoRoot,
      profile: { workers: [{ name: 'implementer', kind: 'implementer' }] },
      defaultAcp: { defaultAcpCommand: process.execPath },
      workerWorktree: { path: repoRoot, branch: 'main', issue: TEST_ISSUE, inRepo: true },
      connectAcp, permissionPipeline: pipeline, sessionLogger: logger,
      registerProcessSignalHandlers: false, disableGitHubMonitor: true, waitForOperatorExit: true,
      onPostLoopWait: request, bindOperatorInput: (api) => { operator = api; },
    });
    expect(result.stopReason).toBe('completed');
    expect(index).toBe(raws.length);
    for (const decision of decisions) await expect(decision).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('waits for /exit after autonomous loop when waitForOperatorExit is true', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      sessionLogger,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    expect(mockClose).not.toHaveBeenCalled();
    expect(emitted.map((event) => event.type)).toContain(
      'session.post_loop_wait',
    );
    expect(emitted.map((event) => event.type)).not.toContain('session.stop');

    operatorApi!.submit('/exit');
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockClose).toHaveBeenCalled();
    const postLoopWaitIndex = emitted.findIndex(
      (event) => event.type === 'session.post_loop_wait',
    );
    const stopIndex = emitted.findIndex(
      (event) => event.type === 'session.stop',
    );
    expect(postLoopWaitIndex).toBeGreaterThanOrEqual(0);
    expect(stopIndex).toBeGreaterThan(postLoopWaitIndex);
  });

  it('resumes autonomous loop when operator sends input during post-loop wait', async () => {
    mockSend
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'more',
      });

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    operatorApi!.submit('continue please');
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledTimes(2));

    operatorApi!.submit('/exit');
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('keeps a UDS /close message in the ordinary queue', async () => {
    const initial = createDeferred<{ runId: string; status: string; result: string }>();
    mockSend.mockReturnValueOnce(initial.promise).mockResolvedValue({
      runId: 'operator-run', status: 'finished', result: 'done',
    });
    let api: OperatorInputBindingApi | undefined;
    const events: SessionLogEvent[] = [];
    const snapshots: Array<ReturnType<OperatorInputBindingApi['getContext']>> = [];
    const logger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    logger.subscribe((event) => {
      events.push(event);
      if (api && (event.type === 'operator.input' || event.type === 'operator.dispatched')) {
        snapshots.push(api.getContext());
      }
    });
    const session = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] },
      maxTurns: 5, permissionPipeline: new PermissionPipeline({}),
      sessionLogger: logger, registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; },
    });
    try {
      const storePath = sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' });
      await vi.waitFor(async () => {
        expect((await loadSessionResumeStore(storePath))?.harnessSocketPath).toBeTruthy();
        expect(mockSend).toHaveBeenCalledTimes(1);
      });
      const socketPath = (await loadSessionResumeStore(storePath))!.harnessSocketPath!;
      await sendOpenQuestionControlRequest(socketPath, {
        method: OPEN_QUESTION_CONTROL_METHODS.sendMessage,
        params: { text: 'queued over UDS', delivery: 'idle' },
      });
      expect(api!.getContext().queuedMessages).toEqual([
        { text: 'queued over UDS', delivery: 'idle', openQuestionAnswer: false },
      ]);
      expect(events.some((event) => event.type === 'operator.dispatched')).toBe(false);
      initial.resolve({ runId: 'initial', status: 'finished', result: 'done' });
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
      expect(events.filter((event) => event.type === 'operator.dispatched')).toEqual([
        { type: 'operator.dispatched', text: 'queued over UDS' },
      ]);
      expect(snapshots.at(-1)?.queuedMessages).toEqual([]);
    } finally {
      initial.resolve({ runId: 'initial', status: 'finished', result: 'done' });
      api?.submit('/exit');
      await session;
    }
  });

  it('sends one operator.message over the live session UDS with its delivery mode', async () => {
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    const onPostLoopWait = vi.fn();
    let operatorApi: OperatorInputBindingApi | undefined;
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    try {
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        const resumeStore = await loadSessionResumeStore(resumeStorePath);
        expect(resumeStore?.harnessSocketPath).toBeTruthy();
      });
      await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
      const socketPath = (await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath;

      await expect(
        sendOpenQuestionControlRequest<{ queued: true; delivery: string }>(
          socketPath!,
          {
            method: OPEN_QUESTION_CONTROL_METHODS.sendMessage,
            params: {
              text: '/close',
              delivery: 'idle',
            },
          },
        ),
      ).resolves.toEqual({ queued: true, delivery: 'idle' });
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
      expect(mockSend.mock.calls[1]?.[0]).toBe('/close');
      expect(
        emitted.find(
          (event) =>
            event.type === 'operator.input' &&
            event.text === '/close',
        ),
      ).toMatchObject({ delivery: 'idle' });
      expect(operatorApi!.submit('/exit')).toBe(false);
      await sessionPromise;
    } finally {
      if (operatorApi) operatorApi.submit('/exit');
      await sessionPromise.catch(() => {});
    }
  });

  it.each([
    ['close', 'session.operator_close', 'closed', 'close'],
    ['exit', 'session.operator_exit', 'exited', 'exit'],
  ] as const)(
    'uses the TTY %s lifecycle when UDS shutdown arrives during post-loop wait',
    async (mode, eventType, lifecycle, harnessPhase) => {
      mockSend.mockResolvedValue({
        runId: `run-post-loop-${mode}`,
        status: 'finished',
        result: 'done',
      });
      const emitted: SessionLogEvent[] = [];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      sessionLogger.subscribe((event) => emitted.push(event));
      const onPostLoopWait = vi.fn();
      let operatorApi: OperatorInputBindingApi | undefined;
      const sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        waitForOperatorExit: true,
        onPostLoopWait,
        sessionLogger,
        bindOperatorInput: (api) => {
          operatorApi = api;
        },
      });
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      let completed = false;

      try {
        await vi.waitFor(async () => {
          expect(onPostLoopWait).toHaveBeenCalledOnce();
          expect((await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath)
            .toBeTruthy();
        });
        const socketPath = (await loadSessionResumeStore(resumeStorePath))
          ?.harnessSocketPath;
        const response = await sendOpenQuestionControlRequest<{
          accepted: true;
          mode: 'close' | 'exit';
        }>(socketPath!, {
          method: OPEN_QUESTION_CONTROL_METHODS.shutdownSession,
          params: { mode },
        });
        expect(response).toEqual({ accepted: true, mode });

        const result = await sessionPromise;
        completed = true;
        expect(result.stopReason).toBe('completed');
        expect(mockSend).toHaveBeenCalledOnce();
        expect(emitted.filter((event) => event.type === eventType)).toHaveLength(1);
        expect(
          emitted.some(
            (event) =>
              event.type === 'harness.teardown' && event.force === true,
          ),
        ).toBe(true);
        expect(await loadSessionResumeStore(resumeStorePath)).toMatchObject({
          harnessPhase,
          lifecycle,
        });
      } finally {
        if (!completed) operatorApi?.submit('/exit');
        await sessionPromise.catch(() => {});
      }
    },
  );

  it.each([
    ['close', 'session.operator_close', 'closed', 'close'],
    ['exit', 'session.operator_exit', 'exited', 'exit'],
  ] as const)(
    'accepts UDS %s during the autonomous loop and tears down',
    async (mode, eventType, lifecycle, harnessPhase) => {
      mockSend.mockResolvedValueOnce({
        runId: 'run-autonomous',
        status: 'running',
        result: 'still active',
      });
      const emitted: SessionLogEvent[] = [];
      const sessionLogger = new SessionLogger({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
      });
      sessionLogger.subscribe((event) => emitted.push(event));
      let operatorApi: OperatorInputBindingApi | undefined;
      const sessionPromise = runConductorSession({
        issueUrl: TEST_ISSUE.url,
        repoRoot,
        profile: { workers: [] },
        maxTurns: 5,
        permissionPipeline: new PermissionPipeline({}),
        registerProcessSignalHandlers: false,
        sessionLogger,
        bindOperatorInput: (api) => {
          operatorApi = api;
        },
      });
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      let completed = false;

      try {
        await vi.waitFor(async () => {
          expect(mockSend).toHaveBeenCalledOnce();
          expect((await loadSessionResumeStore(resumeStorePath))?.harnessPhase)
            .toBe('running');
          expect((await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath)
            .toBeTruthy();
        });
        const socketPath = (await loadSessionResumeStore(resumeStorePath))
          ?.harnessSocketPath;
        await expect(
          sendOpenQuestionControlRequest(socketPath!, {
            method: OPEN_QUESTION_CONTROL_METHODS.shutdownSession,
            params: { mode },
          }),
        ).resolves.toEqual({ accepted: true, mode });

        const result = await sessionPromise;
        completed = true;
        expect(result.stopReason).toBe('completed');
        expect(mockClose).toHaveBeenCalled();
        expect(emitted.filter((event) => event.type === eventType))
          .toHaveLength(1);
        expect(
          emitted.some(
            (event) =>
              event.type === 'harness.teardown' && event.force === true,
          ),
        ).toBe(true);
        expect(await loadSessionResumeStore(resumeStorePath)).toMatchObject({
          harnessPhase,
          lifecycle,
        });
      } finally {
        if (!completed) operatorApi?.submit('/exit');
        await sessionPromise.catch(() => {});
      }
    },
  );

  it('keeps generic UDS messages separate from a single Open Question answer path', async () => {
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    let operatorApi: OperatorInputBindingApi | undefined;
    let sendCount = 0;
    const genericMessageDispatched = createDeferred<string>();
    const answerMessageDispatched = createDeferred<string>();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    const permissionPipeline = new PermissionPipeline({});
    expect(
      permissionPipeline.evaluate('perm-1', 'worker-1', {
        toolName: 'Shell',
        raw: { command: 'touch protected-file' },
      }),
    ).toEqual({ status: 'deferred' });
    const pendingPermissionsBefore = permissionPipeline.pending.list();
    sessionLogger.subscribe((event) => emitted.push(event));
    const onPostLoopWait = vi.fn();

    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    mockSend.mockImplementation(async (message: string) => {
      sendCount += 1;
      if (sendCount === 1) {
        await conductorTools!.ask_human!.execute({
          question: 'Approve this permission?',
          responseType: 'yes_no',
          relatedPermissionId: 'perm-1',
        });
      } else if (sendCount === 2) {
        genericMessageDispatched.resolve(message);
      } else {
        answerMessageDispatched.resolve(message);
      }
      return {
        runId: `run-${sendCount}`,
        status: 'finished',
        result: 'done',
      };
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline,
      sessionLogger,
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    try {
      const resumeStorePath = sessionResumeStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        expect((await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath).toBeTruthy();
      });
      const socketPath = (await loadSessionResumeStore(resumeStorePath))?.harnessSocketPath;
      expect(socketPath).toBeTruthy();

      const questionsPath = openQuestionsStorePath({
        repoRoot,
        conductorAgentId: 'agent-test',
      });
      await vi.waitFor(async () => {
        expect((await loadOpenQuestionsStore(questionsPath))?.openQuestions).toHaveLength(1);
      });
      const beforeGenericMessage = await loadOpenQuestionsStore(questionsPath);
      const question = beforeGenericMessage!.openQuestions[0]!;
      expect(question).toMatchObject({
        id: 'inq-1',
        status: 'open',
        relatedPermissionId: 'perm-1',
      });
      expect(question.answer).toBeUndefined();
      expect(question.approved).toBeUndefined();
      expect(pendingPermissionsBefore).toHaveLength(1);

      await expect(
        sendOpenQuestionControlRequest<{ queued: true; delivery: string }>(
          socketPath!,
          {
            method: OPEN_QUESTION_CONTROL_METHODS.sendMessage,
            params: {
              text: 'Please inspect the permission flow.',
              delivery: 'next',
            },
          },
        ),
      ).resolves.toEqual({ queued: true, delivery: 'next' });
      await expect(genericMessageDispatched.promise).resolves.toBe(
        'Please inspect the permission flow.',
      );

      const afterGenericMessage = await loadOpenQuestionsStore(questionsPath);
      expect(afterGenericMessage?.openQuestions).toEqual(
        beforeGenericMessage?.openQuestions,
      );
      expect(afterGenericMessage?.openQuestions[0]).toMatchObject({
        id: question.id,
        status: 'open',
        relatedPermissionId: 'perm-1',
      });
      expect(afterGenericMessage?.openQuestions[0]?.answer).toBeUndefined();
      expect(afterGenericMessage?.openQuestions[0]?.approved).toBeUndefined();
      expect(permissionPipeline.pending.list()).toEqual(
        pendingPermissionsBefore,
      );
      expect(
        emitted.filter((event) => event.type === 'escalation.recorded'),
      ).toHaveLength(0);

      await expect(
        sendOpenQuestionControlRequest<{
          question: {
            id: string;
            status: string;
            answeredBy: string;
            approved?: boolean;
          };
        }>(socketPath!, {
          method: OPEN_QUESTION_CONTROL_METHODS.answer,
          params: { questionId: question.id, answer: 'yes' },
        }),
      ).resolves.toMatchObject({
        question: {
          id: question.id,
          status: 'answered',
          answeredBy: 'operator',
          approved: true,
        },
      });
      await expect(answerMessageDispatched.promise).resolves.toContain(
        '【open question 回答】inq-1: Approve this permission? → yes (by operator)',
      );

      const afterExplicitAnswer = await loadOpenQuestionsStore(questionsPath);
      expect(afterExplicitAnswer?.openQuestions[0]).toMatchObject({
        id: question.id,
        status: 'answered',
        answer: 'yes',
        assent: 'yes',
        approved: true,
        relatedPermissionId: 'perm-1',
      });
      expect(
        emitted.filter((event) => event.type === 'escalation.recorded'),
      ).toHaveLength(1);
      operatorApi!.submit('/close');
      await sessionPromise;
    } finally {
      operatorApi?.submit('/close');
      await sessionPromise.catch(() => {});
    }
  });

  it('removes isolated worktree after post-loop /exit', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const removeSpy = vi
      .spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({ status: 'not_found' });

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      workerWorktree: {
        path: join(repoRoot, '.ensemble', 'worktrees', 'issue-1'),
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    operatorApi!.submit('/exit');
    await sessionPromise;

    expect(removeSpy).toHaveBeenCalledOnce();
    expect(removeSpy).toHaveBeenCalledWith(
      repoRoot, join(repoRoot, '.ensemble', 'worktrees', 'issue-1'),
    );
  });

  it('tears down and flushes on /close when usage collection never resolves', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const unresolvedUsage = createDeferred<{
      cost?: { rawCostCents: number; chargedCents: number };
    }>();
    const getUsage = vi.fn(() => unresolvedUsage.promise);
    mockCreate.mockImplementationOnce(async () => ({
      agentId: 'agent-test',
      send: mockSend,
      close: mockClose,
      getUsage,
    }));

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));
    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      sessionLogger,
      disableGitHubMonitor: true,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    expect(operatorApi!.submit('/close')).toBe(false);
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    // Per-round charged-cost snapshot (#1374): fetched once at round
    // completion, but teardown must not wait for it to resolve, and the
    // /close path itself must not fetch it again.
    expect(getUsage).toHaveBeenCalledTimes(1);
    expect(mockClose).toHaveBeenCalledOnce();
    expect(emitted).toContainEqual({
      type: 'harness.teardown.phase',
      phase: 'flushSessionResumeStore',
    });
    expect(emitted).toContainEqual({
      type: 'harness.teardown.phase',
      phase: 'conductor',
    });
    await expect(
      loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
      ),
    ).resolves.toMatchObject({
      conductorAgentId: 'agent-test',
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
  });

  it('closes with resumable session state and leaves the isolated worktree intact', async () => {
    const secretMarker = 'WORKER_ACP_SECRET_MARKER';
    const ensembleConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        env: { API_TOKEN: secretMarker },
      },
    };
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    let conductorTools: Parameters<typeof mockCreate>[0]['customTools'];
    mockCreate.mockImplementationOnce(async (agentOptions) => {
      conductorTools = agentOptions.customTools;
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
    const firstBridge = {
      newSession: vi.fn().mockResolvedValue('worker-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      cancelSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const resumedBridge = {
      newSession: vi.fn().mockResolvedValue('unexpected-new-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'ready',
      }),
      cancelSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(firstBridge)
      .mockResolvedValueOnce(resumedBridge);
    mockSend.mockImplementationOnce(async () => {
      await conductorTools!.prompt_worker!.execute({
        worker: 'implementer',
        instruction: 'persist the worker ACP session',
      });
      return {
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      };
    });

    const path = join(repoRoot, '.ensemble', 'worktrees', 'issue-1');
    await mkdir(path, { recursive: true });
    const removeSpy = vi
      .spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({ status: 'not_found' });
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      ensembleConfig,
      defaultAcp: {
        defaultAcpCommand: process.execPath,
        config: ensembleConfig,
      },
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      sessionLogger,
      workerWorktree: {
        path,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      connectAcp,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    expect(operatorApi!.submit('/close')).toBe(false);
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(removeSpy).not.toHaveBeenCalled();
    await expect(access(path)).resolves.toBeUndefined();
    await expect(
      loadSessionResumeStore(
        sessionResumeStorePath({ repoRoot, conductorAgentId: 'agent-test' }),
      ),
    ).resolves.toMatchObject({
      conductorAgentId: 'agent-test',
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      workers: {
        implementer: {
          acpSessionId: 'worker-session',
          acpCwd: path,
        },
      },
    });
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });
    const resumeStore = await loadSessionResumeStore(resumeStorePath);
    expect(resumeStore?.workers.implementer?.acpSpawn).toMatchObject({
      preset: 'custom',
      command: process.execPath,
      args: [],
      envDigest: computeAcpSpawnEnvDigest({ API_TOKEN: secretMarker }),
    });
    expect(await readFile(resumeStorePath, 'utf8')).not.toContain(secretMarker);
    expect(JSON.stringify(emitted)).not.toContain(secretMarker);
    expect(emitted).toContainEqual({ type: 'session.operator_close' });
    expect(emitted).not.toContainEqual({ type: 'session.operator_exit' });
    expect(
      emitted.some(
        (event) => event.type === 'harness.teardown' && event.force === true,
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.teardown.phase' && event.phase === 'conductor',
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.teardown.phase' && event.phase === 'worktree',
      ),
    ).toBe(false);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.worktree.removed' ||
          event.type === 'harness.worktree.remove_skipped' ||
          event.type === 'harness.worktree.remove_failed',
      ),
    ).toBe(false);

    expect(firstBridge.close).toHaveBeenCalledOnce();
    expect(connectAcp).toHaveBeenCalledOnce();

    const sendsBeforeContinue = mockSend.mock.calls.length;
    let continuedOperatorApi: OperatorInputBindingApi | undefined;
    const continuedPostLoopWait = vi.fn();
    const continuePromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      resumeAgentId: 'agent-test',
      ensembleConfig,
      defaultAcp: {
        defaultAcpCommand: process.execPath,
        config: ensembleConfig,
      },
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait: continuedPostLoopWait,
      workerWorktree: {
        path,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      connectAcp,
      bindOperatorInput: (api) => {
        continuedOperatorApi = api;
      },
    });

    await vi.waitFor(() =>
      expect(continuedPostLoopWait).toHaveBeenCalledOnce(),
    );
    expect(connectAcp).toHaveBeenCalledTimes(2);
    expect(connectAcp.mock.calls[1]?.[0].cwd).toBe(path);
    expect(resumedBridge.loadSession).toHaveBeenCalledWith(
      'worker-session',
      path,
      expect.any(Function),
    );
    expect(resumedBridge.newSession).not.toHaveBeenCalled();
    expect(continuedOperatorApi!.submit('/close')).toBe(false);
    const continuedResult = await continuePromise;

    expect(continuedResult.stopReason).toBe('completed');
    expect(resumedBridge.close).toHaveBeenCalledOnce();
    expect(removeSpy).not.toHaveBeenCalled();
    await expect(access(path)).resolves.toBeUndefined();
    expect(mockSend).toHaveBeenCalledTimes(sendsBeforeContinue + 1);
    const resumedWorkerResult = String(
      mockSend.mock.calls[sendsBeforeContinue]?.[0],
    );
    expect(resumedWorkerResult).toContain('## worker ラウンド完了');
    expect(resumedWorkerResult).toContain('ready');
  });

  it('persists an attached worker session when /close interrupts its first prompt', async () => {
    const saveResumeStore = vi.spyOn(sessionResumeStoreModule, 'saveSessionResumeStore');
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const firstPrompt = createDeferred<{
      stopReason: string;
      responseText: string;
    }>();
    const firstBridge = {
      newSession: vi.fn().mockResolvedValue('worker-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn(() => firstPrompt.promise),
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const resumedBridge = {
      newSession: vi.fn().mockResolvedValue('unexpected-new-session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn().mockResolvedValue({
        stopReason: 'end_turn',
        responseText: 'resumed worker result',
      }),
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(firstBridge)
      .mockResolvedValueOnce(resumedBridge);
    const path = join(repoRoot, '.ensemble', 'worktrees', 'issue-1');
    await mkdir(path, { recursive: true });
    const removeSpy = vi
      .spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({ status: 'not_found' });
    let operatorApi: OperatorInputBindingApi | undefined;
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      defaultAcp: { defaultAcpCommand: process.execPath },
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      workerWorktree: {
        path,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      connectAcp,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });
    await vi.waitFor(() => expect(firstBridge.promptSession).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(operatorApi).toBeDefined());
    await vi.waitFor(async () =>
      expect((await loadSessionResumeStore(resumeStorePath))?.harnessPhase).toBe(
        'running',
      ),
    );
    expect(operatorApi!.submit('/close')).toBe(false);
    const closeResult = await sessionPromise;

    expect(closeResult.stopReason).toBe('completed');
    expect(firstBridge.cancelSession).toHaveBeenCalledWith('worker-session');
    expect(firstBridge.close).toHaveBeenCalledOnce();
    expect(removeSpy).not.toHaveBeenCalled();
    await expect(access(path)).resolves.toBeUndefined();
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      harnessPhase: 'close',
      workers: {
        implementer: {
          acpSessionId: 'worker-session',
          acpCwd: path,
        },
      },
    });
    const sendsBeforeContinue = mockSend.mock.calls.length;
    let continuedOperatorApi: OperatorInputBindingApi | undefined;
    const continuedPostLoopWait = vi.fn();
    const continuePromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      resumeAgentId: 'agent-test',
      defaultAcp: { defaultAcpCommand: process.execPath },
      disableGitHubMonitor: true,
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait: continuedPostLoopWait,
      workerWorktree: {
        path,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      connectAcp,
      bindOperatorInput: (api) => {
        continuedOperatorApi = api;
      },
    });

    await vi.waitFor(() =>
      expect(continuedPostLoopWait).toHaveBeenCalledOnce(),
    );
    const resumedStore = await loadSessionResumeStore(resumeStorePath);
    const oldOwner = saveResumeStore.mock.calls.find(([, store]) => store.harnessPhase === 'close')?.[2];
    expect(oldOwner).toBeDefined();
    expect(saveResumeStore.mock.calls.some(([, store, owner]) => store.harnessPhase === 'running' && owner !== oldOwner)).toBe(true);
    const savesBeforeOldResult = saveResumeStore.mock.calls.length;
    // The old prompt finishes only after a new owner has resumed the session.
    firstPrompt.resolve({ stopReason: 'cancelled', responseText: '' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    // The new owner may still flush running state, which updates both timestamps.
    // Check the owner of each write instead of mistaking that flush for a stale write.
    expect(saveResumeStore.mock.calls.slice(savesBeforeOldResult).filter(([, , owner]) => owner === oldOwner)).toEqual([]);
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      harnessPhase: resumedStore?.harnessPhase,
      workers: resumedStore?.workers,
    });
    expect(connectAcp).toHaveBeenCalledTimes(2);
    expect(connectAcp.mock.calls[1]?.[0].cwd).toBe(path);
    expect(resumedBridge.loadSession).toHaveBeenCalledWith(
      'worker-session',
      path,
      expect.any(Function),
    );
    expect(resumedBridge.newSession).not.toHaveBeenCalled();
    expect(resumedBridge.promptSession).toHaveBeenCalledWith(
      'worker-session',
      expect.stringContaining('前回の続きです'),
      expect.any(Object),
    );
    expect(mockSend).toHaveBeenCalledTimes(sendsBeforeContinue + 1);
    expect(
      String(mockSend.mock.calls[sendsBeforeContinue]?.[0]),
    ).toContain('resumed worker result');

    expect(continuedOperatorApi!.submit('/close')).toBe(false);
    const continueResult = await continuePromise;
    expect(continueResult.stopReason).toBe('completed');
    expect(resumedBridge.close).toHaveBeenCalledOnce();
    expect(removeSpy).not.toHaveBeenCalled();
    await expect(access(path)).resolves.toBeUndefined();
  });

  it('keeps the prior worker session when /close interrupts recovery bootstrap and resumes it after restart', async () => {
    const agentId = 'resume-worker-close-during-bootstrap';
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: agentId,
    });
    await saveSessionResumeStore(resumeStorePath, {
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: agentId,
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      openQuestions: [],
      sequence: 0,
      workers: {
        implementer: {
          acpSessionId: 'saved-worker-session',
          acpCwd: repoRoot,
        },
      },
      updatedAt: 1,
    });

    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const resumedBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn(),
      promptSession: vi.fn().mockRejectedValue(historyError),
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const bootstrapPrompt = createDeferred<{
      stopReason: string;
      responseText: string;
    }>();
    const recoveryBridge = {
      loadSession: vi.fn(),
      newSession: vi.fn().mockResolvedValue('uninitialized-worker-session'),
      promptSession: vi.fn(() => bootstrapPrompt.promise),
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const firstConnectAcp = vi
      .fn()
      .mockResolvedValueOnce(resumedBridge)
      .mockResolvedValueOnce(recoveryBridge);
    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    mockSend.mockResolvedValue({
      runId: 'close-during-recovery',
      status: 'finished',
      result: 'done',
    });
    stubUnusedControlServer();
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let operatorApi: OperatorInputBindingApi | undefined;
    const firstSession = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp: firstConnectAcp,
      maxTurns: 10,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      sessionLogger,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() =>
      expect(recoveryBridge.promptSession).toHaveBeenCalledOnce(),
    );
    await vi.waitFor(() => expect(operatorApi).toBeDefined());
    expect(recoveryBridge.promptSession.mock.calls[0]?.[0]).toBe(
      'uninitialized-worker-session',
    );
    expect(operatorApi!.submit('/close')).toBe(false);
    const closeResult = await firstSession;

    expect(closeResult.stopReason).toBe('completed');
    expect(resumedBridge.loadSession).toHaveBeenCalledWith(
      'saved-worker-session',
      repoRoot,
      expect.any(Function),
    );
    expect(recoveryBridge.newSession).toHaveBeenCalledOnce();
    expect(recoveryBridge.cancelSession).toHaveBeenCalledWith(
      'uninitialized-worker-session',
    );
    expect(resumedBridge.close).toHaveBeenCalledOnce();
    expect(recoveryBridge.close).toHaveBeenCalledOnce();
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      harnessPhase: 'close',
      workers: {
        implementer: {
          acpSessionId: 'saved-worker-session',
          acpCwd: repoRoot,
        },
      },
    });
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('worker.session.recovered'),
      ),
    ).toBe(false);
    const closedStore = await loadSessionResumeStore(resumeStorePath);

    bootstrapPrompt.resolve({
      stopReason: 'cancelled',
      responseText: '',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      harnessPhase: closedStore?.harnessPhase,
      modifiedAt: closedStore?.modifiedAt,
      updatedAt: closedStore?.updatedAt,
      workers: {
        implementer: { acpSessionId: 'saved-worker-session' },
      },
    });
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.warning' &&
          event.message.includes('worker.session.recovered'),
      ),
    ).toBe(false);

    mockResume.mockImplementationOnce(async () => ({
      agentId,
      send: mockSend,
      close: mockClose,
      getUsage: createMockConductorGetUsage(),
    }));
    const restartedPrompt = vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'resumed from the saved thread',
    });
    const restartedBridge = {
      loadSession: vi.fn().mockResolvedValue(undefined),
      newSession: vi.fn(),
      promptSession: restartedPrompt,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const restartedConnectAcp = vi.fn().mockResolvedValue(restartedBridge);

    const restartResult = await runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: {
        workers: [{ name: 'implementer', kind: 'implementer' }],
      },
      workerWorktree: {
        path: repoRoot,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
        inRepo: true,
      },
      resumeAgentId: agentId,
      defaultAcp: { defaultAcpCommand: process.execPath },
      connectAcp: restartedConnectAcp,
      maxTurns: 10,
      disableGitHubMonitor: true,
      disablePermissionDeadlockMonitor: true,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: false,
    });

    expect(restartResult.stopReason).toBe('completed');
    expect(restartedConnectAcp).toHaveBeenCalledOnce();
    expect(restartedBridge.loadSession).toHaveBeenCalledWith(
      'saved-worker-session',
      repoRoot,
      expect.any(Function),
    );
    expect(restartedBridge.newSession).not.toHaveBeenCalled();
    expect(restartedPrompt).toHaveBeenCalledWith(
      'saved-worker-session',
      expect.stringContaining('前回の続きです'),
      expect.any(Object),
    );
  });

  it('keeps a GitHub update pending when its send finishes during /close', async () => {
    const payload = issueCommentUpdate('redeliver after close');
    let cursor: GitHubMonitorCursor = {
      lastIssueCommentId: '99',
      pullRequests: {},
    };
    let emitUpdate: ((update: GitHubUpdatePayload) => void) | undefined;
    let changeCursor:
      | ((nextCursor: GitHubMonitorCursor) => void)
      | undefined;
    const acknowledgeUpdates = vi.fn((ids: readonly string[]) => {
      const acknowledged = new Set(ids);
      const pendingUpdates = (cursor.pendingUpdates ?? []).filter(
        (item) => !acknowledged.has(item.id),
      );
      cursor = {
        ...cursor,
        ...(pendingUpdates.length > 0 ? { pendingUpdates } : {}),
      };
      if (pendingUpdates.length === 0) delete cursor.pendingUpdates;
      changeCursor?.(cursor);
    });
    mockCreateGitHubMonitor.mockImplementationOnce((options) => {
      emitUpdate = options.onUpdate;
      changeCursor = options.onCursorChange;
      return {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        flush: vi.fn(),
        getCursor: vi.fn(() => cursor),
        acknowledgeUpdates,
        unregisterPullRequest: vi.fn(),
      };
    });

    const completingSend = createDeferred<{
      runId: string;
      status: string;
      result: string;
    }>();
    const sendReturned = createDeferred<void>();
    mockSend
      .mockResolvedValueOnce({
        runId: 'initial-run',
        status: 'finished',
        result: 'ready',
      })
      .mockImplementationOnce(async () => {
        const result = await completingSend.promise;
        sendReturned.resolve();
        return result;
      });
    const closeGate = createDeferred<void>();
    mockClose.mockImplementationOnce(() => closeGate.promise);

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn(() => {
      cursor = {
        ...cursor,
        pendingUpdates: payload.items,
      };
      changeCursor?.(cursor);
      emitUpdate?.(payload);
    });
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() =>
      expect(mockSend).toHaveBeenCalledTimes(2),
    );
    expect(operatorApi).toBeDefined();
    expect(operatorApi!.submit('/close')).toBe(false);
    const resumeStorePath = sessionResumeStorePath({
      repoRoot,
      conductorAgentId: 'agent-test',
    });
    await vi.waitFor(async () => {
      await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
        githubMonitor: {
          pendingUpdates: payload.items,
        },
      });
    });

    completingSend.resolve({
      runId: 'github-update-run',
      status: 'finished',
      result: 'handled',
    });
    await sendReturned.promise;
    await drainAsync();
    expect(acknowledgeUpdates).not.toHaveBeenCalled();

    closeGate.resolve();
    const result = await sessionPromise;
    expect(result.stopReason).toBe('completed');
    await expect(loadSessionResumeStore(resumeStorePath)).resolves.toMatchObject({
      githubMonitor: {
        pendingUpdates: payload.items,
      },
    });
  });

  it('emits the worktree removal error after post-loop /exit', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const removeSpy = vi
      .spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({
        status: 'failed',
        path: join(repoRoot, '.ensemble', 'worktrees', 'issue-1'),
        branch: 'ensemble/issue-1',
        error: 'git worktree remove failed: lock held',
      });
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      sessionLogger,
      workerWorktree: {
        path: join(repoRoot, '.ensemble', 'worktrees', 'issue-1'),
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    operatorApi!.submit('/exit');
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(removeSpy).toHaveBeenCalledOnce();
    expect(emitted).toContainEqual({
      type: 'harness.worktree.remove_failed',
      path: join(repoRoot, '.ensemble', 'worktrees', 'issue-1'),
      branch: 'ensemble/issue-1',
      error: 'git worktree remove failed: lock held',
    });
  });

  it('removes the actual resume worktree on /exit and preserves the other session', async () => {
    const { runGit } = await import('../git/run-git.js');
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await runGit(['commit', '--allow-empty', '-m', 'init'], repoRoot);
    const original = await worktreeModule.createWorkerWorktree(repoRoot, TEST_ISSUE);
    const recoveryPath = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'other-session', recoveryPath, 'HEAD'], repoRoot);
    const recovery = await worktreeModule.resolveWorkerWorkspace(repoRoot, TEST_ISSUE, 'isolated', {
      resume: true, savedWorkerCwds: [recoveryPath],
    });
    expect(recovery.path).toBe(recoveryPath);
    mockSend.mockResolvedValue({ runId: 'run-1', status: 'finished', result: 'done' });
    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: true, onPostLoopWait, workerWorktree: recovery,
      bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    operatorApi!.submit('/exit');
    expect((await sessionPromise).stopReason).toBe('completed');
    expect(await worktreeModule.resolveWorkerWorktree(repoRoot, TEST_ISSUE)).toBeDefined();
    expect((await worktreeModule.listWorktrees(repoRoot)).some(
      (entry) => entry.path.endsWith(recovery.path.split('/').at(-1)!),
    )).toBe(false);
  });

  it('reports a missing session worktree after /exit', async () => {
    mockSend.mockResolvedValue({ runId: 'run-1', status: 'finished', result: 'done' });
    const path = join(repoRoot, '.ensemble', 'worktrees', 'issue-1-resume-test');
    const removeSpy = vi.spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({ status: 'not_found' });
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({ issueUrl: TEST_ISSUE.url, repoRoot });
    sessionLogger.subscribe((event) => emitted.push(event));
    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url, repoRoot, profile: { workers: [] }, maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: true, onPostLoopWait, sessionLogger,
      workerWorktree: { path, branch: 'ensemble/issue-1-resume-test', issue: TEST_ISSUE },
      bindOperatorInput: (api) => { operatorApi = api; },
    });
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    operatorApi!.submit('/exit');
    expect((await sessionPromise).stopReason).toBe('completed');
    expect(removeSpy).toHaveBeenCalledWith(repoRoot, path);
    expect(emitted).toContainEqual({
      type: 'harness.worktree.remove_failed', path,
      branch: 'ensemble/issue-1-resume-test', error: 'worktree not found in git worktree list',
    });
  });

  it('keeps a completed result and reports dirty worktree after post-loop /exit', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const path = join(repoRoot, '.ensemble', 'worktrees', 'issue-1');
    const removeSpy = vi
      .spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({
        status: 'skipped_dirty',
        path,
        branch: 'ensemble/issue-1',
      });
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      sessionLogger,
      workerWorktree: {
        path,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    operatorApi!.submit('/exit');
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(removeSpy).toHaveBeenCalledOnce();
    expect(emitted).toContainEqual({
      type: 'harness.worktree.remove_skipped',
      path,
      branch: 'ensemble/issue-1',
      reason: 'dirty',
    });
  });

  it('keeps a completed result and reports an unexpected worktree cleanup throw', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const path = join(repoRoot, '.ensemble', 'worktrees', 'issue-1');
    vi.spyOn(worktreeModule, 'removeWorkerWorktree').mockRejectedValue(
      new Error('worktree metadata unavailable'),
    );
    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => emitted.push(event));

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();
    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      sessionLogger,
      workerWorktree: {
        path,
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    operatorApi!.submit('/exit');
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(emitted).toContainEqual({
      type: 'harness.worktree.remove_failed',
      path,
      branch: 'ensemble/issue-1',
      error: 'cleanup threw unexpectedly: worktree metadata unavailable',
    });
  });

  it('does not remove worktree when post-loop wait is interrupted', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const removeSpy = vi
      .spyOn(worktreeModule, 'removeWorkerWorktree')
      .mockResolvedValue({ status: 'not_found' });

    const shutdown = new AbortController();
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      shutdownSignal: shutdown.signal,
      onPostLoopWait,
      workerWorktree: {
        path: join(repoRoot, '.ensemble', 'worktrees', 'issue-1'),
        branch: 'ensemble/issue-1',
        issue: TEST_ISSUE,
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalled());
    shutdown.abort();

    const result = await sessionPromise;
    expect(result.stopReason).toBe('interrupted');
    expect(removeSpy).not.toHaveBeenCalled();
  });

  it('dispatches issue.comment during post-loop wait', async () => {
    mockSend
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'from github',
      });

    let githubOnUpdate: ((payload: GitHubUpdatePayload) => void) | undefined;
    mockCreateGitHubMonitor.mockImplementation((options) => {
      githubOnUpdate = options.onUpdate;
      return {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        flush: vi.fn(),
        getCursor: vi.fn().mockReturnValue({ lastIssueCommentId: undefined, pullRequests: {} }),
      };
    });

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    expect(githubOnUpdate).toBeDefined();
    githubOnUpdate!(issueCommentUpdate('operator question on issue'));

    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledTimes(2));

    operatorApi!.submit('/exit');
    const result = await sessionPromise;

    expect(result.stopReason).toBe('completed');
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it.each<Exclude<GitHubUpdateKind, 'issue.comment'>>([
    'ci.completed',
    'pr.review',
    'pr.review_comment',
  ])('dispatches post-loop %s updates to the conductor', async (kind) => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    let githubOnUpdate: ((payload: GitHubUpdatePayload) => void) | undefined;
    mockCreateGitHubMonitor.mockImplementation((options) => {
      githubOnUpdate = options.onUpdate;
      return {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        flush: vi.fn(),
        getCursor: vi.fn().mockReturnValue({ lastIssueCommentId: undefined, pullRequests: {} }),
      };
    });

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    githubOnUpdate!(githubUpdate(kind));

    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledTimes(2));
    expect(String(mockSend.mock.calls[1]![0])).toContain('## GitHub 更新');
    expect(String(mockSend.mock.calls[1]![0])).toContain(`${kind} update`);

    operatorApi!.submit('/exit');
    const result = await sessionPromise;
    expect(result.stopReason).toBe('completed');
  });

  it.each<GitHubUpdateKind>([
    'issue.comment',
    'ci.completed',
    'pr.review',
    'pr.review_comment',
  ])('does not dispatch post-loop %s updates after max-turns', async (kind) => {
    mockSend
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'from github',
      });

    let githubOnUpdate: ((payload: GitHubUpdatePayload) => void) | undefined;
    mockCreateGitHubMonitor.mockImplementation((options) => {
      githubOnUpdate = options.onUpdate;
      return {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
        flush: vi.fn(),
        getCursor: vi.fn().mockReturnValue({ lastIssueCommentId: undefined, pullRequests: {} }),
      };
    });

    let operatorApi: OperatorInputBindingApi | undefined;
    const onPostLoopWait = vi.fn();

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 2,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      onPostLoopWait,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledOnce());
    githubOnUpdate!(githubUpdate(kind));
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledTimes(2));

    githubOnUpdate!(githubUpdate(kind));
    await vi.waitFor(() => expect(onPostLoopWait).toHaveBeenCalledTimes(2));
    expect(mockSend).toHaveBeenCalledTimes(2);

    operatorApi!.submit('/exit');
    await sessionPromise;
  });

  it('emits session.operator_exit and force teardown on post-loop /exit', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    sessionLogger.subscribe((event) => {
      emitted.push(event);
    });

    let operatorApi: OperatorInputBindingApi | undefined;

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      sessionLogger,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(operatorApi).toBeDefined());
    operatorApi!.submit('/exit');
    await sessionPromise;

    expect(
      emitted.some((event) => event.type === 'session.operator_exit'),
    ).toBe(true);
    expect(
      emitted.some(
        (event) => event.type === 'harness.teardown' && event.force === true,
      ),
    ).toBe(true);
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.teardown.phase' && event.phase === 'conductor',
      ),
    ).toBe(true);
    expect(resultStopReason(emitted)).toBe('completed');
  });

  it('emits harness.teardown after post-loop /exit when github monitor stop is slow', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    let releaseMonitorStop: (() => void) | undefined;
    const monitorStopStarted = vi.fn();
    mockCreateGitHubMonitor.mockImplementation(() => ({
      start: vi.fn(),
      stop: vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            monitorStopStarted();
            releaseMonitorStop = resolve;
          }),
      ),
      flush: vi.fn(),
      getCursor: vi.fn().mockReturnValue({
        lastIssueCommentId: undefined,
        pullRequests: {},
      }),
    }));

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    let operatorApi: OperatorInputBindingApi | undefined;

    sessionLogger.subscribe((event) => {
      emitted.push(event);
      if (event.type === 'session.post_loop_wait') {
        operatorApi!.submit('/exit');
      }
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      sessionLogger,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await vi.waitFor(() => expect(monitorStopStarted).toHaveBeenCalledOnce());
    expect(
      emitted.some(
        (event) =>
          event.type === 'harness.teardown.phase' && event.phase === 'githubMonitor',
      ),
    ).toBe(true);
    expect(emitted.some((event) => event.type === 'harness.teardown')).toBe(
      false,
    );

    releaseMonitorStop!();
    await sessionPromise;

    expect(
      emitted.some((event) => event.type === 'session.operator_exit'),
    ).toBe(true);
    expect(
      emitted.some(
        (event) => event.type === 'harness.teardown' && event.force === true,
      ),
    ).toBe(true);
    expect(resultStopReason(emitted)).toBe('completed');
  });

  it('exits when /exit arrives synchronously on session.post_loop_wait emit', async () => {
    mockSend.mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });

    const emitted: SessionLogEvent[] = [];
    const sessionLogger = new SessionLogger({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
    });
    let operatorApi: OperatorInputBindingApi | undefined;

    sessionLogger.subscribe((event) => {
      emitted.push(event);
      if (event.type === 'session.post_loop_wait') {
        operatorApi!.submit('/exit');
      }
    });

    const sessionPromise = runConductorSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false,
      waitForOperatorExit: true,
      sessionLogger,
      bindOperatorInput: (api) => {
        operatorApi = api;
      },
    });

    await sessionPromise;

    expect(
      emitted.some((event) => event.type === 'session.operator_exit'),
    ).toBe(true);
    expect(
      emitted.some(
        (event) => event.type === 'harness.teardown' && event.force === true,
      ),
    ).toBe(true);
    expect(resultStopReason(emitted)).toBe('completed');
  });
});

function resultStopReason(events: SessionLogEvent[]): string | undefined {
  return events.find((event) => event.type === 'session.stop')?.stopReason;
}
