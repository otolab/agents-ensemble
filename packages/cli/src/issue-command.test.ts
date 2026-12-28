import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionLogEvent } from '@agents-ensemble/core';

const mockTuiHost = vi.hoisted(() => {
  const bindOperatorInput = vi.fn(() => () => {});
  const displayBackend = { render: vi.fn() };
  const telemetrySink = vi.fn();
  const notifyReprompt = vi.fn();
  const dispose = vi.fn();
  const createIssueSessionTuiHost = vi.fn(
    (_issueUrl: string, options?: { initialOperatorMessage?: string }) => ({
      bindOperatorInput: options?.initialOperatorMessage
        ? (api: { submit: (message: string) => boolean }) => {
            api.submit(options.initialOperatorMessage!);
            return () => {};
          }
        : bindOperatorInput,
      displayBackend,
      telemetrySink,
      notifyReprompt,
      dispose,
    }),
  );
  return {
    bindOperatorInput,
    displayBackend,
    telemetrySink,
    notifyReprompt,
    dispose,
    createIssueSessionTuiHost,
  };
});

vi.mock('@agents-ensemble/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@agents-ensemble/core')>();
  return {
    ...actual,
    loadEnsembleConfig: vi.fn(async () => actual.DEFAULT_ENSEMBLE_CONFIG),
    loadProfile: vi.fn(),
    runIssueSession: vi.fn(),
    SessionLogger: vi.fn(),
  };
});

vi.mock('./tui/create-issue-session-tui-host.js', () => ({
  createIssueSessionTuiHost: mockTuiHost.createIssueSessionTuiHost,
}));

import {
  executeIssueCommand,
  issueCommandExitCode,
  resolveIssueSessionMaxTurns,
  resolveResumeAgentIdFromOptions,
} from './issue-command.js';
import { readCliPackageVersion } from './cli-version.js';

const fixtureRepoRoot = mkdtempSync(join(tmpdir(), 'ensemble-issue-command-'));
afterAll(() => rmSync(fixtureRepoRoot, { recursive: true, force: true }));

const baseOptions = {
  repoRoot: fixtureRepoRoot,
  conductorCwd: '/tmp/cwd',
  worktree: 'isolated',
};

const issueUrl = 'https://github.com/org/repo/issues/1';

type FakeConductorRunOptions = {
  continueOnConductorError?: boolean;
  stopOnUnansweredInput?: boolean;
  bindOperatorInput?: (api: {
    submit: (message: string) => boolean;
    getContext: () => {
      conductorTurn: number;
      autonomousTurns: number;
      maxTurns: number | null;
      openQuestions: never[];
    };
  }) => unknown;
};

function createFakeConductorRunIssueSession(
  submit: (message: string) => boolean,
) {
  return vi.fn().mockImplementation(async (options: FakeConductorRunOptions) => {
    options.bindOperatorInput?.({
      submit,
      getContext: () => ({
        conductorTurn: 1,
        autonomousTurns: 0,
        maxTurns: 0,
        openQuestions: [],
      }),
    });
    return { stopReason: 'completed' };
  });
}

describe('executeIssueCommand CLI version wiring', () => {
  it.each([[false, false, false], [true, false, false], [false, true, false], [true, true, true]])(
    'passes actual TUI selection for interactive=%s tty=%s', async (interactive, tty, useTui) => {
      const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
      await executeIssueCommand(issueUrl, baseOptions, {
        isOperatorInputInteractive: () => interactive,
        isOperatorInputTty: () => tty,
        runIssueSession,
        loadProfile: vi.fn().mockResolvedValue({ profile: { workers: [] }, profilePath: '/tmp/profile.yaml' }),
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn() })),
      });
      expect(runIssueSession).toHaveBeenCalledWith(expect.objectContaining({ useTui }));
    },
  );

  it('passes the CLI package version to a new core session', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(issueUrl, baseOptions, {
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({
        cliPackageVersion: readCliPackageVersion(),
      }),
    );
  });
});

describe('profile modes compatibility', () => {
  it.each([undefined, ['run']])('does not restrict issue for modes %j', async (modes) => {
    const profile = { workers: [], ...(modes ? { meta: { modes } } : {}) };
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    await executeIssueCommand(issueUrl, baseOptions, {
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      runIssueSession,
      loadProfile: vi.fn().mockResolvedValue({ profile, profilePath: '/tmp/profile.yaml' }),
      SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn() })),
    });
    expect(runIssueSession).toHaveBeenCalledWith(expect.objectContaining({ profile }));
  });
});

describe('resolveResumeAgentIdFromOptions', () => {
  it('returns explicit --resume agent id', async () => {
    const result = await resolveResumeAgentIdFromOptions(
      { resume: 'agent-explicit' },
      { issueUrl, repoRoot: '/tmp/repo' },
    );
    expect(result).toEqual({ resumeAgentId: 'agent-explicit' });
  });

  it('throws when --continue and --resume are both set', async () => {
    await expect(
      resolveResumeAgentIdFromOptions(
        { resume: 'agent-a', continue: true },
        { issueUrl, repoRoot: '/tmp/repo' },
      ),
    ).rejects.toThrow('Cannot use --continue and --resume together');
  });

  it('throws when --continue finds no saved session resume store', async () => {
    const findLatestSessionResumeStoreForIssue = vi.fn().mockResolvedValue(undefined);

    await expect(
      resolveResumeAgentIdFromOptions(
        { continue: true },
        { issueUrl, repoRoot: '/tmp/repo' },
        { findLatestSessionResumeStoreForIssue },
      ),
    ).rejects.toThrow(
      `No saved session resume store found for issue ${issueUrl}. Start a new session without --continue.`,
    );

    expect(findLatestSessionResumeStoreForIssue).toHaveBeenCalledWith({
      repoRoot: '/tmp/repo',
      issueUrl,
    });
  });

  it('returns conductorAgentId from the latest session resume store when --continue is set', async () => {
    const findLatestSessionResumeStoreForIssue = vi.fn().mockResolvedValue({
      conductorAgentId: 'agent-latest',
    });

    const result = await resolveResumeAgentIdFromOptions(
      { continue: true },
      { issueUrl, repoRoot: '/tmp/repo' },
      { findLatestSessionResumeStoreForIssue },
    );

    expect(result).toEqual({
      resumeAgentId: 'agent-latest',
      continuedFromResumeStore: 'agent-latest',
    });
    expect(findLatestSessionResumeStoreForIssue).toHaveBeenCalledWith({
      repoRoot: '/tmp/repo',
      issueUrl,
    });
  });

  it('returns undefined when neither --resume nor --continue is set', async () => {
    const result = await resolveResumeAgentIdFromOptions(
      {},
      { issueUrl, repoRoot: '/tmp/repo' },
    );
    expect(result).toEqual({});
  });
});

describe('issueCommandExitCode', () => {
  it('keeps cleanup-only failures successful and preserves error exit code 2', () => {
    expect(issueCommandExitCode({ stopReason: 'completed' })).toBe(0);
    expect(issueCommandExitCode({ stopReason: 'error' })).toBe(2);
  });

  it('returns exit code 0 for a completed issue command with a cleanup warning', async () => {
    const worktreePath = '/tmp/repo/.ensemble/worktrees/issue-1';
    const stderr: string[] = [];
    const runIssueSession = vi.fn().mockImplementation(
      async (options: {
        sessionLogger: { emit: (event: SessionLogEvent) => void };
      }) => {
        options.sessionLogger.emit({
          type: 'harness.worktree.remove_failed',
          path: worktreePath,
          branch: 'ensemble/issue-1',
          error: 'cleanup threw unexpectedly: metadata unavailable',
        });
        return { stopReason: 'completed' };
      },
    );
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => {
      const sinks = new Set<(event: SessionLogEvent) => void>();
      return {
        subscribe: (sink: (event: SessionLogEvent) => void) => {
          sinks.add(sink);
        },
        emit: (event: SessionLogEvent) => {
          for (const sink of sinks) sink(event);
        },
      };
    });

    const result = await executeIssueCommand(issueUrl, baseOptions, {
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
      writeStderr: (message) => stderr.push(message),
    });

    expect(result.stopReason).toBe('completed');
    expect(issueCommandExitCode(result)).toBe(0);
    expect(stderr.some((line) => line.includes('[worktree] ⚠️'))).toBe(true);
    expect(stderr.some((line) => line.includes(worktreePath))).toBe(true);
    expect(
      stderr.some((line) =>
        line.includes(`git worktree remove ${worktreePath}`),
      ),
    ).toBe(true);
  });
});

describe('executeIssueCommand --continue wiring', () => {
  it('passes resolved resumeAgentId from --continue to runIssueSession', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const emit = vi.fn();
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
      emit,
    }));
    const findLatestSessionResumeStoreForIssue = vi.fn().mockResolvedValue({
      conductorAgentId: 'agent-from-continue',
    });

    await executeIssueCommand(
      issueUrl,
      { ...baseOptions, continue: true },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
        findLatestSessionResumeStoreForIssue,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ resumeAgentId: 'agent-from-continue' }),
    );
    expect(emit).toHaveBeenCalledWith({
      type: 'session.continue',
      conductorAgentId: 'agent-from-continue',
    });
  });
});

describe('executeIssueCommand initial operator message wiring', () => {
  afterEach(() => {
    delete process.env.ENSEMBLE_OPERATOR_MESSAGE;
  });

  it('injects the CLI message through the non-TTY binding once', async () => {
    const submit = vi.fn(() => true);
    const runIssueSession = createFakeConductorRunIssueSession(submit);
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      issueUrl,
      { ...baseOptions, initialOperatorMessage: '  start the task  ' },
      {
        isOperatorInputInteractive: () => true,
        isOperatorInputTty: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith('start the task');
    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({
        continueOnConductorError: false,
        stopOnUnansweredInput: true,
      }),
    );
  });

  it('warns once and does not inject the CLI message when continuing', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const isOperatorInputInteractive = vi.fn((message?: string) => Boolean(message));
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
      emit: vi.fn(),
    }));
    const findLatestSessionResumeStoreForIssue = vi.fn().mockResolvedValue({
      conductorAgentId: 'agent-from-continue',
    });
    const writeStderr = vi.fn();

    await executeIssueCommand(
      issueUrl,
      {
        ...baseOptions,
        continue: true,
        initialOperatorMessage: 'ignored on continue',
      },
      {
        isOperatorInputInteractive,
        isOperatorInputTty: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
        findLatestSessionResumeStoreForIssue,
        writeStderr,
      },
    );

    expect(writeStderr).toHaveBeenCalledTimes(1);
    expect(writeStderr).toHaveBeenCalledWith(
      'Warning: the initial CLI operator message is ignored with --continue or --resume.',
    );

    const runOptions = runIssueSession.mock.calls[0]?.[0] as {
      maxTurns?: number;
      bindOperatorInput?: unknown;
    };

    expect(isOperatorInputInteractive).toHaveBeenCalledWith(undefined);
    expect(runOptions.maxTurns).toBe(5);
    expect(runOptions.bindOperatorInput).toBeUndefined();
  });

  it('warns once and does not inject the CLI message when resuming an agent', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const isOperatorInputInteractive = vi.fn((message?: string) => Boolean(message));
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));
    const writeStderr = vi.fn();

    await executeIssueCommand(
      issueUrl,
      {
        ...baseOptions,
        resume: 'agent-existing',
        initialOperatorMessage: 'ignored on resume',
      },
      {
        isOperatorInputInteractive,
        isOperatorInputTty: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
        writeStderr,
      },
    );

    expect(writeStderr).toHaveBeenCalledTimes(1);
    expect(writeStderr).toHaveBeenCalledWith(
      'Warning: the initial CLI operator message is ignored with --continue or --resume.',
    );

    const runOptions = runIssueSession.mock.calls[0]?.[0] as {
      maxTurns?: number;
      bindOperatorInput?: unknown;
    };

    expect(isOperatorInputInteractive).toHaveBeenCalledWith(undefined);
    expect(runOptions.maxTurns).toBe(5);
    expect(runOptions.bindOperatorInput).toBeUndefined();
  });

  it('rejects CLI and environment messages before loading the session', async () => {
    const previous = process.env.ENSEMBLE_OPERATOR_MESSAGE;
    process.env.ENSEMBLE_OPERATOR_MESSAGE = 'from env';
    const loadEnsembleConfig = vi.fn();

    try {
      await expect(
        executeIssueCommand(
          issueUrl,
          { ...baseOptions, initialOperatorMessage: 'from cli' },
          { loadEnsembleConfig },
        ),
      ).rejects.toThrow(
        'Cannot use a CLI operator message together with ENSEMBLE_OPERATOR_MESSAGE; provide only one.',
      );
      expect(loadEnsembleConfig).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.ENSEMBLE_OPERATOR_MESSAGE;
      } else {
        process.env.ENSEMBLE_OPERATOR_MESSAGE = previous;
      }
    }
  });

  it('injects the CLI message through the TTY binding once and enables post-loop wait', async () => {
    mockTuiHost.createIssueSessionTuiHost.mockClear();
    const submit = vi.fn(() => true);
    const runIssueSession = createFakeConductorRunIssueSession(submit);
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      issueUrl,
      { ...baseOptions, initialOperatorMessage: 'from cli', verbose: true },
      {
        isOperatorInputInteractive: () => true,
        isOperatorInputTty: () => true,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(mockTuiHost.createIssueSessionTuiHost).toHaveBeenCalledWith(
      issueUrl,
      expect.objectContaining({
        initialOperatorMessage: 'from cli',
        verbose: true,
      }),
    );
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith('from cli');
    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({
        continueOnConductorError: true,
        waitForOperatorExit: true,
      }),
    );
    expect(runIssueSession).toHaveBeenCalledWith(
      expect.not.objectContaining({
        stopOnUnansweredInput: true,
      }),
    );
  });

  it('enables post-loop wait for an environment one-shot on a TTY', async () => {
    const previous = process.env.ENSEMBLE_OPERATOR_MESSAGE;
    process.env.ENSEMBLE_OPERATOR_MESSAGE = 'from env';
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    try {
      await executeIssueCommand(issueUrl, baseOptions, {
        isOperatorInputInteractive: () => true,
        isOperatorInputTty: () => true,
        runIssueSession,
        loadProfile,
        SessionLogger,
      });

      expect(runIssueSession).toHaveBeenCalledWith(
        expect.objectContaining({
          continueOnConductorError: true,
          waitForOperatorExit: true,
        }),
      );
      expect(runIssueSession).toHaveBeenCalledWith(
        expect.not.objectContaining({
          stopOnUnansweredInput: true,
        }),
      );
    } finally {
      if (previous === undefined) {
        delete process.env.ENSEMBLE_OPERATOR_MESSAGE;
      } else {
        process.env.ENSEMBLE_OPERATOR_MESSAGE = previous;
      }
    }
  });

  it('keeps explicit --no-wait immediate for a TTY initial message', async () => {
    const submit = vi.fn(() => true);
    const runIssueSession = createFakeConductorRunIssueSession(submit);
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      issueUrl,
      { ...baseOptions, initialOperatorMessage: 'from cli', noWait: true },
      {
        isOperatorInputInteractive: () => true,
        isOperatorInputTty: () => true,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({
        continueOnConductorError: true,
      }),
    );
    expect(runIssueSession).toHaveBeenCalledWith(
      expect.not.objectContaining({
        waitForOperatorExit: true,
        stopOnUnansweredInput: true,
      }),
    );
  });
});

describe('resolveIssueSessionMaxTurns', () => {
  it('returns 0 for interactive default', () => {
    expect(resolveIssueSessionMaxTurns({}, true)).toBe(0);
  });

  it('returns 5 for non-interactive default', () => {
    expect(resolveIssueSessionMaxTurns({}, false)).toBe(5);
  });
});

describe('executeIssueCommand maxTurns wiring', () => {
  it('passes maxTurns 0 to runIssueSession when interactive without flags', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => true,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ maxTurns: 0 }),
    );
  });

  it('passes maxTurns 0 to runIssueSession when --no-max-turns is set', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      'https://github.com/org/repo/issues/1',
      { ...baseOptions, noMaxTurns: true },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ maxTurns: 0 }),
    );
  });

  it('passes maxTurns 5 to runIssueSession when non-interactive without flags', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ maxTurns: 5 }),
    );
  });

  it('passes explicit --max-turns to runIssueSession', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      'https://github.com/org/repo/issues/1',
      { ...baseOptions, maxTurns: 10 },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ maxTurns: 10 }),
    );
  });

  it('passes explicit permission deadlock stall threshold to runIssueSession', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      'https://github.com/org/repo/issues/1',
      { ...baseOptions, permissionDeadlockStallMs: 420_000 },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ permissionDeadlockStallMs: 420_000 }),
    );
  });

  it('passes explicit dispatch hold reminder interval to runIssueSession', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      'https://github.com/org/repo/issues/1',
      { ...baseOptions, dispatchHoldReminderMs: 900_000 },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ dispatchHoldReminderMs: 900_000 }),
    );
  });

  it('enables waitForOperatorExit when interactive TTY without --no-wait', async () => {
    mockTuiHost.createIssueSessionTuiHost.mockClear();
    mockTuiHost.dispose.mockClear();
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
      emit: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => true,
      isOperatorInputTty: () => true,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({
        waitForOperatorExit: true,
        bindOperatorInput: mockTuiHost.bindOperatorInput,
      }),
    );
    expect(mockTuiHost.createIssueSessionTuiHost).toHaveBeenCalledTimes(1);
    expect(mockTuiHost.createIssueSessionTuiHost).toHaveBeenCalledWith(
      'https://github.com/org/repo/issues/1',
      expect.objectContaining({ config: expect.objectContaining({ tui: expect.any(Object) }) }),
    );
    expect(mockTuiHost.dispose).toHaveBeenCalledTimes(1);
    expect(runIssueSession).toHaveBeenCalledWith(
      expect.not.objectContaining({
        onPostLoopWait: expect.any(Function),
      }),
    );
  });

  it('subscribes TUI telemetry sink instead of stderr harness/observation when TTY', async () => {
    mockTuiHost.createIssueSessionTuiHost.mockClear();
    const subscribe = vi.fn();
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe,
      emit: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => true,
      isOperatorInputTty: () => true,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(subscribe).toHaveBeenCalledWith(mockTuiHost.telemetrySink);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(
      subscribe.mock.calls.every(
        (call) =>
          call[0] === mockTuiHost.telemetrySink || typeof call[0] === 'function',
      ),
    ).toBe(true);
  });

  it('subscribes stderr harness and observation sinks when non-TTY interactive', async () => {
    mockTuiHost.createIssueSessionTuiHost.mockClear();
    const subscribe = vi.fn();
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe,
      emit: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => true,
      isOperatorInputTty: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(mockTuiHost.createIssueSessionTuiHost).not.toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalledTimes(3);
    expect(subscribe.mock.calls.some((call) => call[0] === mockTuiHost.telemetrySink)).toBe(
      false,
    );
  });

  it('does not enable waitForOperatorExit when interactive via env but non-TTY', async () => {
    mockTuiHost.createIssueSessionTuiHost.mockClear();
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => true,
      isOperatorInputTty: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({
        bindOperatorInput: expect.any(Function),
        continueOnConductorError: true,
      }),
    );
    expect(runIssueSession).toHaveBeenCalledWith(
      expect.not.objectContaining({
        waitForOperatorExit: true,
      }),
    );
    expect(mockTuiHost.createIssueSessionTuiHost).not.toHaveBeenCalled();
  });

  it('disables waitForOperatorExit when interactive TTY with --no-wait', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      'https://github.com/org/repo/issues/1',
      { ...baseOptions, noWait: true },
      {
        isOperatorInputInteractive: () => true,
        isOperatorInputTty: () => true,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.not.objectContaining({
        waitForOperatorExit: true,
      }),
    );
  });

  it('does not pass waitForOperatorExit when non-interactive', async () => {
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand('https://github.com/org/repo/issues/1', baseOptions, {
      isOperatorInputInteractive: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.not.objectContaining({
        waitForOperatorExit: true,
      }),
    );
  });
});

describe('executeIssueCommand conductor model wiring', () => {
  const originalConductorModelId = process.env.CONDUCTOR_MODEL_ID;
  const originalConductorReasoning = process.env.CONDUCTOR_REASONING;

  afterEach(() => {
    if (originalConductorModelId === undefined) {
      delete process.env.CONDUCTOR_MODEL_ID;
    } else {
      process.env.CONDUCTOR_MODEL_ID = originalConductorModelId;
    }
    if (originalConductorReasoning === undefined) {
      delete process.env.CONDUCTOR_REASONING;
    } else {
      process.env.CONDUCTOR_REASONING = originalConductorReasoning;
    }
  });

  it('passes CONDUCTOR_MODEL_ID to runIssueSession when --model is omitted', async () => {
    process.env.CONDUCTOR_MODEL_ID = 'legacy-model';
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(issueUrl, baseOptions, {
      isOperatorInputInteractive: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: 'legacy-model' }),
    );
  });

  it('prefers CLI --model over CONDUCTOR_MODEL_ID', async () => {
    process.env.CONDUCTOR_MODEL_ID = 'legacy-model';
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      issueUrl,
      { ...baseOptions, model: 'cli-model' },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: 'cli-model' }),
    );
  });

  it('passes CONDUCTOR_REASONING to runIssueSession when --reasoning is omitted', async () => {
    process.env.CONDUCTOR_REASONING = 'env-level';
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(issueUrl, baseOptions, {
      isOperatorInputInteractive: () => false,
      runIssueSession,
      loadProfile,
      SessionLogger,
    });

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ reasoning: 'env-level' }),
    );
  });

  it('prefers CLI --reasoning over CONDUCTOR_REASONING', async () => {
    process.env.CONDUCTOR_REASONING = 'env-level';
    const runIssueSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const loadProfile = vi.fn().mockResolvedValue({
      profile: { workers: [] },
      profilePath: '/tmp/profile.yaml',
    });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
    }));

    await executeIssueCommand(
      issueUrl,
      { ...baseOptions, reasoning: 'cli-level' },
      {
        isOperatorInputInteractive: () => false,
        runIssueSession,
        loadProfile,
        SessionLogger,
      },
    );

    expect(runIssueSession).toHaveBeenCalledWith(
      expect.objectContaining({ reasoning: 'cli-level' }),
    );
  });
});
