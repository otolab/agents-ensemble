import { constants } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionOwnership } from './session-ownership.js';
import { loadSessionUsageHistory, saveSessionUsageRun, summarizeRecordedUsage, type RecordedUsageRun } from './session-usage-history.js';

const controls = vi.hoisted(() => ({
  renameFailure: false,
  openPath: '',
  simulateNoFollow: false,
  beforeOpen: undefined as (() => Promise<void>) | undefined,
  openCalls: 0,
}));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (controls.renameFailure) throw new Error('disk failure');
      return actual.rename(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[0] === controls.openPath) {
        controls.openCalls++;
        if (controls.simulateNoFollow && typeof args[1] === 'number') args[1] &= ~(constants.O_NOFOLLOW ?? 0);
        await controls.beforeOpen?.();
      }
      return actual.open(...args);
    },
  };
});

const run: RecordedUsageRun = {
  runId: 'run-1', startedAt: 1, snapshotAt: 2,
  models: { conductor: { backend: 'cursor', configuredModelId: 'default' }, workers: [] },
  groups: [{ agentKind: 'conductor', source: 'sdk', modelId: 'model-a', tokens: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } }],
};

describe('usage history', () => {
  let root = '';
  afterEach(async () => {
    controls.renameFailure = false;
    controls.openPath = '';
    controls.simulateNoFollow = false;
    controls.beforeOpen = undefined;
    controls.openCalls = 0;
    vi.restoreAllMocks();
    if (root) await rm(root, { recursive: true, force: true });
  });
  async function setup() {
    root = await mkdtemp(join(tmpdir(), 'usage-history-'));
    const store = join(root, 'agent.json');
    const path = join(root, 'agent', 'usage.json');
    await mkdir(dirname(path));
    const owner = await SessionOwnership.acquireProvider(store);
    const save = (value: RecordedUsageRun) => owner.runWrite((lease) => saveSessionUsageRun(path, value, owner, lease));
    return { owner, save, path };
  }
  it('keeps one copy per fixed run ID and distinguishes missing from recorded zero', async () => {
    const { owner, save, path } = await setup();
    try {
      expect(summarizeRecordedUsage(await loadSessionUsageHistory(path))).toMatchObject({ status: 'not-recorded', totals: null });
      await save(run);
      await save({ ...run, groups: [] });
      await save({ ...run, runId: 'run-2', groups: [{ ...run.groups[0]!, tokens: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }] });
      const history = await loadSessionUsageHistory(path);
      expect(history?.runs).toHaveLength(2);
      expect(summarizeRecordedUsage(history)).toMatchObject({ status: 'recorded', recordedRunCount: 2, totals: { inputTokens: 3, outputTokens: 2 } });
      expect(summarizeRecordedUsage({ version: 1, runs: [history!.runs[1]!] }).totals).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    } finally { await owner.closeWritesAndDrain(); owner.release(); }
  });
  it('reads a regular history without O_NOFOLLOW and rejects a changed path before open', async () => {
    const { owner, save, path } = await setup();
    try {
      await save(run);
      controls.openPath = path;
      controls.simulateNoFollow = true;
      expect((await loadSessionUsageHistory(path))?.runs).toEqual([run]);
      controls.beforeOpen = async () => {
        await rename(path, `${path}.original`);
        await writeFile(path, JSON.stringify({ version: 1, runs: [{ ...run, runId: 'replacement' }] }));
      };
      await expect(loadSessionUsageHistory(path)).rejects.toThrow('Unsafe usage history file');
      expect(controls.openCalls).toBe(2);
    } finally { await owner.closeWritesAndDrain(); owner.release(); }
  });

  it('rejects a final-component symlink even without O_NOFOLLOW', async (context) => {
    const { owner, save, path } = await setup();
    try {
      await save(run);
      const target = `${path}.target`;
      await rename(path, target);
      try {
        await symlink(target, path, 'file');
      } catch (error) {
        if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          context.skip();
          return;
        }
        throw error;
      }
      controls.openPath = path;
      controls.simulateNoFollow = true;
      await expect(loadSessionUsageHistory(path)).rejects.toThrow('Unsafe usage history file');
      expect(controls.openCalls).toBe(0);

      // Replace a regular file with a symlink between lstat and open. With
      // no-follow disabled, opened-file identity must still reject the target.
      await rm(path);
      await rename(target, path);
      await writeFile(target, JSON.stringify({ version: 1, runs: [{ ...run, runId: 'link-target' }] }));
      controls.beforeOpen = async () => {
        await rename(path, `${path}.original`);
        await symlink(target, path, 'file');
      };
      await expect(loadSessionUsageHistory(path)).rejects.toThrow('Unsafe usage history file');
      expect(controls.openCalls).toBe(1);

      // Even a symlink back to the original inode must fail the post-read lstat.
      await rm(path);
      await rename(`${path}.original`, path);
      controls.beforeOpen = async () => {
        await rename(path, `${path}.original`);
        await symlink(`${path}.original`, path, 'file');
      };
      await expect(loadSessionUsageHistory(path)).rejects.toThrow('Unsafe usage history file');
      expect(controls.openCalls).toBe(2);
    } finally { await owner.closeWritesAndDrain(); owner.release(); }
  });

  it('derives agent totals while retaining estimated source and requested model', async () => {
    const { owner, save, path } = await setup();
    try {
      await save({ ...run, models: { ...run.models, workers: [{ name: 'reviewer', kind: 'reviewer', requestedModel: 'requested-only' }] }, groups: [
        ...run.groups,
        { agentKind: 'worker', agentName: 'reviewer', workerKind: 'reviewer', source: 'estimated', tokens: { inputTokens: 10, outputTokens: 4, totalTokens: 14 } },
        { agentKind: 'worker', agentName: 'reviewer', workerKind: 'reviewer', source: 'acp', tokens: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
      ] });
      const summary = summarizeRecordedUsage(await loadSessionUsageHistory(path));
      expect(summary.totals).toMatchObject({ inputTokens: 16, outputTokens: 8, includesEstimated: true });
      expect(summary.byAgent).toContainEqual({ agentKind: 'worker', agentName: 'reviewer', inputTokens: 13, outputTokens: 6, includesEstimated: true });
      expect(summary.runs[0]?.models.workers[0]).toMatchObject({ requestedModel: 'requested-only' });
      expect(summary.runs[0]?.groups.slice(1).map((group) => group.source)).toEqual(['estimated', 'acp']);
    } finally { await owner.closeWritesAndDrain(); owner.release(); }
  });

  it('preserves readable previous history when replacement fails', async () => {
    const { owner, save, path } = await setup();
    try {
      await save(run);
      const before = await readFile(path, 'utf8');
      controls.renameFailure = true;
      await expect(save({ ...run, runId: 'run-2' })).rejects.toThrow('disk failure');
      expect(await readFile(path, 'utf8')).toBe(before);
      expect((await loadSessionUsageHistory(path))?.runs).toHaveLength(1);
    } finally { await owner.closeWritesAndDrain(); owner.release(); }
  });
});
