import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { loadEnsembleConfig } from '../../src/config/load-ensemble-config.js';
import * as issueContextModule from '../../src/github/issue-context.js';
import * as resolveGitHubAuthTokenModule from '../../src/github/resolve-github-auth-token.js';
import type { GitHubMonitor, GitHubMonitorOptions } from '../../src/github/github-monitor.js';
import type { GitHubMonitorCursor } from '../../src/github/github-monitor-cursor.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { acquireSessionMigrationLock } from '../../src/session/session-owner-lock.js';
import { createMockConductorGetUsage } from '../../src/testing/mock-conductor-get-usage.js';
import { runConductorSession } from '../../src/conductor/conductor-session.js';

const root = process.env.ENSEMBLE_WORKSPACE_MIGRATION_ROOT!;
const repoRoot = join(root, 'repo');
const userEnsembleRoot = join(root, 'home');
const scenario = process.env.ENSEMBLE_WORKSPACE_MIGRATION_SCENARIO!;
const mode = process.env.ENSEMBLE_WORKSPACE_MIGRATION_MODE ?? 'normal';
let markSaveStarted!: () => void;
const saveStarted = new Promise<void>((resolve) => { markSaveStarted = resolve; });
let delayedSaveStarted = false;
let markCloseStarted!: () => void;
const closeStarted = new Promise<void>((resolve) => { markCloseStarted = resolve; });

// This is the only child-to-parent notification channel. It is separate from
// Vitest's final report, which might not exist if the child must be killed.
function notify(type: string, detail?: string): void {
  process.stderr.write(`WORKSPACE_MIGRATION_EVENT ${JSON.stringify({ type, detail })}\n`);
}

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  close: vi.fn(),
  create: vi.fn(),
  resume: vi.fn(),
  cursorFactory: vi.fn(),
  piFactory: vi.fn(),
  rangeContext: vi.fn(),
  monitor: vi.fn(),
}));

vi.mock('../../src/conductor/cursor-sdk-conductor-agent.js', () => ({
  createCursorSdkConductorAgentFactory: mocks.cursorFactory,
}));
vi.mock('../../src/conductor/pi-conductor-agent.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/conductor/pi-conductor-agent.js')>(),
  createPiConductorAgentFactory: mocks.piFactory,
}));
vi.mock('../../src/conductor/pi-range-extraction-model.js', () => ({
  createPiRangeExtractionContext: mocks.rangeContext,
}));
vi.mock('../../src/github/github-monitor.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/github/github-monitor.js')>(),
  createGitHubMonitor: mocks.monitor,
}));
vi.mock('../../src/session/open-question-control.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/session/open-question-control.js')>(),
  startOpenQuestionControlServer: async () => ({
    socketPath: join(repoRoot, 'unused-control.sock'),
    hasInFlightRequests: () => false,
    quiesce: async () => {},
    close: async () => {},
  }),
}));
vi.mock('../../src/session/session-resume-store.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/session/session-resume-store.js')>();
  return {
    ...original,
    saveSessionResumeStore: async (...args: Parameters<typeof original.saveSessionResumeStore>) => {
      if ((mode === 'delayed-final-save' && mocks.close.mock.calls.length > 0) ||
          (mode === 'assertion-during-save' && !delayedSaveStarted)) {
        delayedSaveStarted = true;
        notify('save-start');
        markSaveStarted();
        await new Promise((resolve) => setTimeout(resolve, 300));
        await original.saveSessionResumeStore(...args);
        notify('save-end');
        return;
      }
      return original.saveSessionResumeStore(...args);
    },
  };
});

const controller = new AbortController();
let session: Promise<unknown> | undefined;
let body: Promise<void> | undefined;

afterEach(async () => {
  controller.abort();
  await Promise.allSettled([...(session ? [session] : []), ...(body ? [body] : [])]);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  notify('cleanup-complete');
  if (mode === 'assertion-cleanup-fail' || mode === 'timeout-cleanup-fail') {
    notify('cleanup-failed', 'fixture cleanup failure');
    throw new Error('fixture cleanup failure');
  }
});

it('workspace migration case', async ({ signal }) => {
  signal.addEventListener('abort', () => notify('timeout', 'child test timed out'), { once: true });
  vi.spyOn(issueContextModule, 'fetchIssueContext').mockResolvedValue({
    issue: { owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1' },
    title: 'Test', body: 'body', state: 'OPEN', labels: [], comments: [],
  });
  vi.spyOn(resolveGitHubAuthTokenModule, 'resolveGitHubAuthToken').mockResolvedValue({
    token: 'test-github-token', source: 'GITHUB_TOKEN',
  });
  mocks.cursorFactory.mockReturnValue({ create: mocks.create, resume: mocks.resume });
  mocks.piFactory.mockReturnValue({ create: mocks.create, resume: mocks.resume });
  mocks.monitor.mockImplementation((options: GitHubMonitorOptions) => {
    const cursor: GitHubMonitorCursor = options.cursor ?? { pullRequests: {} };
    return {
      start: vi.fn(), stop: vi.fn().mockResolvedValue(undefined), flush: vi.fn(),
      getCursor: vi.fn().mockReturnValue(cursor), acknowledgeUpdates: vi.fn(),
      registerPullRequest: vi.fn((registration: Parameters<GitHubMonitor['registerPullRequest']>[0]) => {
        cursor.explicitPullRequests ??= {};
        cursor.explicitPullRequests[String(registration.prNumber)] = {
          registeredAt: registration.registeredAt,
          ...(registration.kinds ? { kinds: [...registration.kinds] } : {}),
        };
        options.onCursorChange?.(cursor);
      }),
      unregisterPullRequest: vi.fn((prNumber: number) => {
        delete cursor.explicitPullRequests?.[String(prNumber)];
        options.onCursorChange?.(cursor);
      }),
      onUpdate: options.onUpdate,
    };
  });
  mocks.send.mockResolvedValue({ runId: 'workspace-lock', status: 'finished', result: 'done' });
  mocks.close.mockResolvedValue(undefined);
  if (mode === 'hang-teardown' || mode === 'assertion-hang-teardown') {
    mocks.close.mockImplementationOnce(async () => {
      notify('hang-teardown');
      markCloseStarted();
      return new Promise<void>(() => {});
    });
  } else if (scenario === 'true') {
    mocks.close.mockRejectedValueOnce(new Error('simulated close failure'));
  }
  mocks.create.mockImplementation(async () => {
    if (mode === 'hang-startup') {
      notify('hang-startup');
      return new Promise<never>(() => {});
    }
    return { agentId: 'agent-test', send: mocks.send, close: mocks.close, getUsage: createMockConductorGetUsage() };
  });
  mocks.resume.mockImplementation(async () => ({
    agentId: 'agent-test', send: mocks.send, close: mocks.close, getUsage: createMockConductorGetUsage(),
  }));
  body = (async () => {
    const config = await loadEnsembleConfig(repoRoot, { userEnsembleRoot });
    session = runConductorSession({
      issueUrl: 'workspace://research', repoRoot,
      profile: { workers: [], conductor: { backend: 'cursor' } },
      ensembleConfig: { ...config, conductor: { ...config.conductor, backend: 'cursor' } },
      mcpConfigOptions: { userEnsembleRoot },
      permissionPipeline: new PermissionPipeline({}), registerProcessSignalHandlers: false,
      waitForOperatorExit: false, shutdownSignal: controller.signal,
    });
    // Register a rejection handler even when the intentional assertion below
    // fails before the session has settled.
    void session.catch(() => {});
    if (mode === 'assertion-during-save') {
      await saveStarted;
      expect('fixture actual').toBe('fixture expected');
    }
    if (mode === 'assertion-hang-teardown') {
      await closeStarted;
      expect('fixture actual').toBe('fixture expected');
    }
    if (scenario === 'true') {
      await expect(session).rejects.toThrow(/shutdown failed/);
      await expect(acquireSessionMigrationLock()).rejects.toThrow(/Cannot migrate/);
    } else {
      await expect(session).resolves.toMatchObject({ stopReason: 'completed' });
      const release = await acquireSessionMigrationLock();
      release();
    }
    if (mode === 'assertion-cleanup-fail') expect('fixture actual').toBe('fixture expected');
    if (mode === 'timeout-cleanup-fail') await new Promise((resolve) => setTimeout(resolve, 300));
  })();
  try {
    await body;
    notify('case-passed');
  } catch (error) {
    notify('assertion-failed', error instanceof Error ? error.stack ?? `${error.name}: ${error.message}` : String(error));
    throw error;
  }
}, mode === 'timeout-cleanup-fail' ? 100 : 10_000);
