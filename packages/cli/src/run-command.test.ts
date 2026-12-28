import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENSEMBLE_CONFIG, loadProfile, setProjectTrust } from '@agents-ensemble/core';
import { executeRunCommand, readBriefFile, resolveRunResumeAgentId, runCommandExitCode } from './run-command.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('run-command', () => {
  it('holds the migration gate from slug resolution through session startup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-run-gate-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', root);
    let gateWasHeld = false;
    try {
      await executeRunCommand({ repoRoot: root, conductorCwd: root, briefPath: 'brief.md' }, {
        resolveWorkspaceSlugKey: vi.fn().mockImplementation(async () => {
          const database = new DatabaseSync(join(root, 'session-locks', 'migration.sqlite'));
          try {
            database.exec('PRAGMA busy_timeout = 0');
            expect(() => database.exec('BEGIN EXCLUSIVE')).toThrow();
            gateWasHeld = true;
          } finally {
            database.close();
          }
          return 'old';
        }),
        readBriefFile: vi.fn().mockResolvedValue('brief'),
        loadEnsembleConfig: vi.fn().mockResolvedValue(DEFAULT_ENSEMBLE_CONFIG),
        loadProfile: vi.fn().mockResolvedValue({ profile: { workers: [] }, profilePath: '/tmp/profile.yaml' }),
        isOperatorInputInteractive: () => false,
        isOperatorInputTty: () => false,
        isOperatorRecoveryInspectionTty: () => false,
        runConductorSession: vi.fn().mockResolvedValue({ stopReason: 'complete' }),
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
      });
      expect(gateWasHeld).toBe(true);
      const database = new DatabaseSync(join(root, 'session-locks', 'migration.sqlite'));
      try {
        database.exec('BEGIN EXCLUSIVE');
        database.exec('ROLLBACK');
      } finally {
        database.close();
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('passes the selected bundled profile to the workspace session', async () => {
    const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'complete' });
    const SessionLogger = vi.fn().mockImplementation(() => ({
      subscribe: vi.fn(),
      emit: vi.fn(),
    }));
    await executeRunCommand({
      repoRoot: '/tmp', conductorCwd: '/tmp', briefPath: 'brief.md',
      profile: 'workspace-research',
    }, {
      resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
      readBriefFile: vi.fn().mockResolvedValue('調査する'),
      loadEnsembleConfig: vi.fn().mockResolvedValue(DEFAULT_ENSEMBLE_CONFIG),
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      isOperatorRecoveryInspectionTty: () => false,
      runConductorSession,
      SessionLogger,
    });
    expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({
      issueUrl: 'workspace://smoke',
      workerWorktreeMode: 'in_repo',
      disableGitHubMonitor: true,
      useTui: false,
      profile: expect.objectContaining({
        workers: expect.arrayContaining([
          expect.objectContaining({ kind: 'explore' }),
          expect.objectContaining({ kind: 'librarian' }),
        ]),
      }),
      profilePath: expect.stringContaining('workspace-research'),
    }));
  });

  it.each([undefined, ['issue']])('does not restrict run for modes %j', async (modes) => {
    const profile = { workers: [], ...(modes ? { meta: { modes } } : {}) };
    const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'complete' });
    const SessionLogger = vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() }));
    await executeRunCommand({ repoRoot: '/tmp', conductorCwd: '/tmp', briefPath: 'brief.md' }, {
      resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
      readBriefFile: vi.fn().mockResolvedValue('brief'),
      loadEnsembleConfig: vi.fn().mockResolvedValue(DEFAULT_ENSEMBLE_CONFIG),
      loadProfile: vi.fn().mockResolvedValue({ profile, profilePath: '/tmp/profile.yaml' }),
      isOperatorInputInteractive: () => false,
      isOperatorInputTty: () => false,
      isOperatorRecoveryInspectionTty: () => false,
      runConductorSession,
      SessionLogger,
    });
    expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({ profile }));
  });

  it.each([['isolated', 'isolated'], ['in-repo', 'in_repo']] as const)(
    'passes an explicit worktree mode %s', async (worktree, expected) => {
      const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'complete' });
      await executeRunCommand({ repoRoot: '/tmp', conductorCwd: '/tmp', briefPath: 'brief.md', worktree }, {
        resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
        readBriefFile: vi.fn().mockResolvedValue('brief'),
        loadEnsembleConfig: vi.fn().mockResolvedValue(DEFAULT_ENSEMBLE_CONFIG),
        loadProfile: vi.fn().mockResolvedValue({ profile: { workers: [] }, profilePath: '' }),
        isOperatorInputInteractive: () => false,
        isOperatorInputTty: () => false,
        isOperatorRecoveryInspectionTty: () => false,
        runConductorSession,
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
      });
      expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({ workspaceWorktreeOverride: expected }));
    },
  );

  it.each([
    { cli: 'implementer-and-reviewer-v2', env: 'implementer-and-reviewer', run: 'workspace-research', general: 'with-architect', expected: 'implementer-and-reviewer-v2' },
    { env: 'implementer-and-reviewer', run: 'workspace-research', general: 'with-architect', expected: 'implementer-and-reviewer' },
    { run: 'workspace-research', general: 'with-architect', expected: 'workspace-research' },
    { general: 'with-architect', expected: 'with-architect' },
    { expected: 'implementer-and-reviewer-v2' },
  ])('resolves run profile precedence: $expected', async ({ cli, env, run, general, expected }) => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-run-profile-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', root);
    vi.stubEnv('ENSEMBLE_DEFAULT_PROFILE', env ?? '');
    try {
      const config = { ...DEFAULT_ENSEMBLE_CONFIG, profile: { default: general, runDefault: run } };
      const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
      await executeRunCommand({ repoRoot: root, conductorCwd: root, profile: cli }, {
        resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
        loadEnsembleConfig: vi.fn().mockResolvedValue(config),
        isOperatorInputInteractive: () => false,
        isOperatorInputTty: () => false,
        isOperatorRecoveryInspectionTty: () => false,
        runConductorSession,
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
      });
      expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({
        profilePath: expect.stringContaining(`/${expected}/profile.yaml`),
        briefText: '(empty)',
        waitForOperatorInstruction: true,
      }));
      if (run && general && !cli && !env) {
        const nonRun = await loadProfile({ cwd: root, env: {}, config });
        expect(nonRun.profilePath).toContain(`/${general}/profile.yaml`);
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('loads runDefault from config without changing the general default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-run-config-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
    vi.stubEnv('ENSEMBLE_DEFAULT_PROFILE', '');
    vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
    try {
      setProjectTrust(root, true);
      await mkdir(join(root, '.ensemble'));
      await writeFile(join(root, '.ensemble', 'config.yaml'),
        'profile:\n  default: with-architect\n  runDefault: workspace-research\n');
      const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
      await executeRunCommand({ repoRoot: root, conductorCwd: root }, {
        resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
        isOperatorInputInteractive: () => false,
        isOperatorInputTty: () => false,
        isOperatorRecoveryInspectionTty: () => false,
        runConductorSession,
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
      });
      expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({
        profilePath: expect.stringContaining('/workspace-research/profile.yaml'),
        ensembleConfig: expect.objectContaining({
          profile: { default: 'with-architect', runDefault: 'workspace-research' },
        }),
      }));
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads a real brief file and rejects an empty file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-run-brief-'));
    try {
      const path = join(root, 'brief.md');
      await writeFile(path, '実際の brief\n');
      expect(await readBriefFile(path)).toBe('実際の brief\n');
      await writeFile(path, ' \n');
      await expect(readBriefFile(path)).rejects.toThrow('Brief file is empty');
      await expect(readBriefFile(join(root, 'missing.md'))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([undefined, 'start the task'])('passes omitted brief and initial message %s through the existing binding', async (message) => {
    vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
    const submit = vi.fn();
    const runConductorSession = vi.fn().mockImplementation(async (options) => {
      options.bindOperatorInput?.({ submit });
      return { stopReason: 'completed' };
    });
    try {
      await executeRunCommand({ repoRoot: '/tmp', conductorCwd: '/tmp', initialOperatorMessage: message }, {
        resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
        loadEnsembleConfig: vi.fn().mockResolvedValue(DEFAULT_ENSEMBLE_CONFIG),
        loadProfile: vi.fn().mockResolvedValue({ profile: { workers: [] }, profilePath: '' }),
        isOperatorInputInteractive: () => Boolean(message),
        isOperatorInputTty: () => false,
        isOperatorRecoveryInspectionTty: () => false,
        runConductorSession,
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
      });
      expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({
        briefText: '(empty)', waitForOperatorInstruction: true,
      }));
      if (message) expect(submit).toHaveBeenCalledExactlyOnceWith(message);
      else expect(submit).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps resume without a brief and ignores the CLI message', async () => {
    vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
    const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
    const writeStderr = vi.fn();
    try {
      await executeRunCommand({ repoRoot: '/tmp', conductorCwd: '/tmp', resume: 'saved', initialOperatorMessage: 'ignored' }, {
        resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('smoke'),
        loadEnsembleConfig: vi.fn().mockResolvedValue(DEFAULT_ENSEMBLE_CONFIG),
        loadProfile: vi.fn().mockResolvedValue({ profile: { workers: [] }, profilePath: '' }),
        isOperatorInputInteractive: () => false,
        isOperatorInputTty: () => false,
        isOperatorRecoveryInspectionTty: () => false,
        runConductorSession, writeStderr,
        SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
      });
      expect(runConductorSession).toHaveBeenCalledWith(expect.objectContaining({
        resumeAgentId: 'saved', briefText: undefined,
      }));
      expect(runConductorSession).toHaveBeenCalledWith(expect.not.objectContaining({ waitForOperatorInstruction: true }));
      expect(writeStderr).toHaveBeenCalledWith(expect.stringContaining('ignored with --continue or --resume'));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('maps stopReason to exit code', () => {
    expect(runCommandExitCode({ stopReason: 'complete' })).toBe(0);
    expect(runCommandExitCode({ stopReason: 'error' })).toBe(2);
  });

  it('resolves --continue via workspace slug', async () => {
    const findLatestSessionResumeStoreForWorkspace = vi.fn().mockResolvedValue({
      conductorAgentId: 'agent-ws-1',
      issueUrl: 'workspace://abc',
    });
    const result = await resolveRunResumeAgentId(
      { continue: true },
      { slugKey: 'abc', repoRoot: '/tmp/repo' },
      { findLatestSessionResumeStoreForWorkspace },
    );
    expect(result.resumeAgentId).toBe('agent-ws-1');
    expect(findLatestSessionResumeStoreForWorkspace).toHaveBeenCalledWith({
      repoRoot: '/tmp/repo',
      slugKey: 'abc',
    });
  });

  it('reports a missing session and rejects conflicting resume options', async () => {
    const context = { slugKey: 'abc', repoRoot: '/tmp/repo' };
    await expect(resolveRunResumeAgentId(
      { continue: true }, context,
      { findLatestSessionResumeStoreForWorkspace: vi.fn().mockResolvedValue(undefined) },
    )).rejects.toThrow('No saved session resume store');
    await expect(resolveRunResumeAgentId({ continue: true, resume: 'id' }, context))
      .rejects.toThrow('Cannot use --continue and --resume together');
  });
});
