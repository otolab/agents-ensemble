import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runGit } from '../git/run-git.js';
import { parseIssueUrl } from '../issue/issue-ref.js';
import { removeWorkerWorktree } from '../workspace/index.js';
import {
  createWorkerWorktree,
  listWorktrees,
  resolveInRepoWorkspace,
  resolveWorkerWorkspace,
  resolveWorkerWorktree,
  workerBranchName,
  workerWorktreePath,
} from './worktree.js';

describe('worktree naming', () => {
  const issue = parseIssueUrl('https://github.com/org/repo/issues/42');

  it('derives branch and path', () => {
    expect(workerBranchName(issue)).toBe('ensemble/issue-42');
    expect(workerWorktreePath('/repo', issue)).toBe(
      '/repo/.ensemble/worktrees/issue-42',
    );
  });
});

describe('createWorkerWorktree', () => {
  let repoRoot = '';

  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-worktree-'));
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await runGit(['commit', '--allow-empty', '-m', 'init'], repoRoot);
  });

  afterEach(async () => {
    if (repoRoot) await rm(repoRoot, { recursive: true, force: true });
  });

  it('creates a worktree for an issue', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/7');
    const worktree = await createWorkerWorktree(repoRoot, issue);

    expect(worktree.branch).toBe('ensemble/issue-7');
    expect(worktree.path).toBe(resolve(workerWorktreePath(repoRoot, issue)));

    const again = await createWorkerWorktree(repoRoot, issue);
    expect(again.path).toBe(worktree.path);
  });

  it('resolves an existing worktree', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/8');
    await createWorkerWorktree(repoRoot, issue);
    const resolved = await resolveWorkerWorktree(repoRoot, issue);
    expect(resolved?.path).toBe(resolve(workerWorktreePath(repoRoot, issue)));
  });

  it('attaches worktree when branch already exists', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/10');
    await runGit(['branch', workerBranchName(issue)], repoRoot);
    const worktree = await createWorkerWorktree(repoRoot, issue);
    expect(worktree.path).toBe(resolve(workerWorktreePath(repoRoot, issue)));
  });

  it('uses repo root in in_repo mode', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/11');
    const { stdout } = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
    const worktree = await resolveInRepoWorkspace(repoRoot, issue);
    expect(worktree.path).toBe(await realpath(repoRoot));
    expect(worktree.inRepo).toBe(true);
    expect(worktree.branch).toBe(stdout.trim());
  });

  it('bases a new branch on fetched origin/main when local HEAD differs', async () => {
    const bareRoot = await mkdtemp(join(tmpdir(), 'ensemble-worktree-bare-'));
    await runGit(['init', '--bare'], bareRoot);

    const originMain = join(repoRoot, 'main.txt');
    await writeFile(originMain, 'origin-main\n');
    await runGit(['add', 'main.txt'], repoRoot);
    await runGit(['commit', '-m', 'origin main'], repoRoot);
    await runGit(['branch', '-M', 'main'], repoRoot);
    await runGit(['remote', 'add', 'origin', bareRoot], repoRoot);
    await runGit(['push', '-u', 'origin', 'main'], repoRoot);

    await writeFile(originMain, 'local-only\n');
    await runGit(['commit', '-am', 'local only'], repoRoot);

    const { stdout: originMainSha } = await runGit(
      ['rev-parse', 'origin/main'],
      repoRoot,
    );
    const { stdout: localHeadSha } = await runGit(
      ['rev-parse', 'HEAD'],
      repoRoot,
    );
    expect(localHeadSha.trim()).not.toBe(originMainSha.trim());

    const issue = parseIssueUrl('https://github.com/org/repo/issues/12');
    const worktree = await createWorkerWorktree(repoRoot, issue);
    const { stdout: worktreeHeadSha } = await runGit(
      ['rev-parse', 'HEAD'],
      worktree.path,
    );
    expect(worktreeHeadSha.trim()).toBe(originMainSha.trim());
    expect(await readFile(join(worktree.path, 'main.txt'), 'utf8')).toBe(
      'origin-main\n',
    );

    await rm(bareRoot, { recursive: true, force: true });
  });

  it('falls back to local HEAD when origin remote is missing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const issue = parseIssueUrl('https://github.com/org/repo/issues/13');
    const worktree = await createWorkerWorktree(repoRoot, issue);
    const { stdout: localHeadSha } = await runGit(['rev-parse', 'HEAD'], repoRoot);
    const { stdout: worktreeHeadSha } = await runGit(
      ['rev-parse', 'HEAD'],
      worktree.path,
    );

    expect(worktreeHeadSha.trim()).toBe(localHeadSha.trim());
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('falls back to local HEAD when fetch fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runGit(['remote', 'add', 'origin', '/nonexistent/remote.git'], repoRoot);

    const issue = parseIssueUrl('https://github.com/org/repo/issues/14');
    const worktree = await createWorkerWorktree(repoRoot, issue);
    const { stdout: localHeadSha } = await runGit(['rev-parse', 'HEAD'], repoRoot);
    const { stdout: worktreeHeadSha } = await runGit(
      ['rev-parse', 'HEAD'],
      worktree.path,
    );

    expect(worktreeHeadSha.trim()).toBe(localHeadSha.trim());
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[worktree] origin/main の同期に失敗しました'),
    );

    warnSpy.mockRestore();
  });

  it('reuses a switched or detached worktree repeatedly without creating paths or branches', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/47');
    const original = await createWorkerWorktree(repoRoot, issue);
    await writeFile(join(original.path, 'keep.txt'), 'local changes\n');
    await runGit(['switch', '-c', 'issue-47-followup'], original.path);
    const worktreesBefore = await listWorktrees(repoRoot);
    const branchesBefore = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot);
    const notices: string[] = [];
    for (let i = 0; i < 2; i++) {
      expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
        resume: true, onNotice: (message) => notices.push(message),
      })).toMatchObject({ path: original.path, branch: 'issue-47-followup' });
    }
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain('branch issue-47-followup');
    expect(notices[0]).toContain('変わった可能性');
    expect(await listWorktrees(repoRoot)).toEqual(worktreesBefore);
    expect(await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot)).toEqual(branchesBefore);
    expect(await readFile(join(original.path, 'keep.txt'), 'utf8')).toBe('local changes\n');

    await runGit(['switch', '--detach'], original.path);
    const detachedWorktrees = await listWorktrees(repoRoot);
    notices.length = 0;
    for (let i = 0; i < 2; i++) {
      expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
        resume: true, onNotice: (message) => notices.push(message),
      })).toMatchObject({ path: original.path, branch: 'detached' });
    }
    expect(notices).toHaveLength(2);
    expect(notices.every((message) => message.includes('detached HEAD'))).toBe(true);
    expect(await listWorktrees(repoRoot)).toEqual(detachedWorktrees);
    expect(await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot)).toEqual(branchesBefore);
    expect(await readFile(join(original.path, 'keep.txt'), 'utf8')).toBe('local changes\n');
  });

  it('prefers the unique saved recovery cwd over an existing fixed worktree', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/48');
    const original = await createWorkerWorktree(repoRoot, issue);
    const recovery = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'recovery-48', recovery, 'HEAD'], repoRoot);
    const notices: string[] = [];
    const before = await listWorktrees(repoRoot);
    const branches = await runGit(['branch', '--list'], repoRoot);
    for (let i = 0; i < 2; i++) {
      expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
        resume: true, savedWorkerCwds: [recovery, recovery],
        onNotice: (message) => notices.push(message),
      })).toMatchObject({ path: recovery, branch: 'recovery-48' });
    }
    expect(notices.every((message) => message.includes('branch recovery-48'))).toBe(true);
    expect(await listWorktrees(repoRoot)).toEqual(before);
    expect(await runGit(['branch', '--list'], repoRoot)).toEqual(branches);
  });

  it('ignores saved paths for other Issues, unregistered or missing directories, and repo root', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/49');
    const original = await createWorkerWorktree(repoRoot, issue);
    const other = await createWorkerWorktree(repoRoot, parseIssueUrl('https://github.com/org/repo/issues/50'));
    const unregistered = `${original.path}-resume-0123abcd`;
    await mkdir(unregistered);
    const missing = `${original.path}-resume-deadbeef`;
    const outside = join(repoRoot, 'issue-49-resume-abcdef12');
    await runGit(['worktree', 'add', '-b', 'outside-49', outside, 'HEAD'], repoRoot);
    const before = await listWorktrees(repoRoot);
    expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true,
      savedWorkerCwds: [repoRoot, other.path, unregistered, missing, outside, 'relative'],
    })).toMatchObject({ path: original.path, branch: original.branch });
    expect(await listWorktrees(repoRoot)).toEqual(before);
  });

  it('rejects conflicting saved worktree candidates without altering either worktree', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/51');
    const original = await createWorkerWorktree(repoRoot, issue);
    const recovery = `${original.path}-resume-deadbeef`;
    await runGit(['worktree', 'add', '-b', 'recovery-51', recovery, 'HEAD'], repoRoot);
    const before = await listWorktrees(repoRoot);
    const branches = await runGit(['branch', '--list'], repoRoot);
    const notices: string[] = [];
    await expect(resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [original.path, recovery],
      onNotice: (message) => notices.push(message),
    })).rejects.toThrow('保存済み worktree 候補が複数');
    expect(notices[0]).toContain('候補が複数');
    expect(await listWorktrees(repoRoot)).toEqual(before);
    expect(await runGit(['branch', '--list'], repoRoot)).toEqual(branches);
  });

  it('does not normalize a saved recovery cwd into a different Pi load identity', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/56');
    const original = await createWorkerWorktree(repoRoot, issue);
    const recovery = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'recovery-56', recovery, 'HEAD'], repoRoot);
    const before = await listWorktrees(repoRoot);
    expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [`${recovery}/`],
    })).toMatchObject({ path: original.path, branch: workerBranchName(issue) });
    expect(await listWorktrees(repoRoot)).toEqual(before);
  });

  it('keeps the legacy fixed-path reuse when a saved recovery candidate fails Git validation', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/52');
    const original = await createWorkerWorktree(repoRoot, issue);
    const recovery = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'recovery-52', recovery, 'HEAD'], repoRoot);
    await writeFile(join(recovery, 'keep.txt'), 'saved data\n');
    await writeFile(join(recovery, '.git'), 'gitdir: /nonexistent/invalid-git-dir\n');
    const before = await listWorktrees(repoRoot);
    const branches = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot);
    expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [recovery],
    })).toMatchObject({ path: original.path, branch: workerBranchName(issue) });
    expect(await readFile(join(recovery, 'keep.txt'), 'utf8')).toBe('saved data\n');
    expect(await listWorktrees(repoRoot)).toEqual(before);
    expect(await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot)).toEqual(branches);
  });

  it.each([false, true])('preserves the old fixed-path and matching-branch decision even if Git validation fails (saved cwd=%s)', async (saved) => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/53');
    const original = await createWorkerWorktree(repoRoot, issue);
    await writeFile(join(original.path, '.git'), 'gitdir: /nonexistent/invalid-git-dir\n');
    const before = await listWorktrees(repoRoot);
    const branches = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot);
    expect(await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, ...(saved ? { savedWorkerCwds: [original.path] } : {}),
    })).toMatchObject({ path: original.path, branch: original.branch });
    expect(await listWorktrees(repoRoot)).toEqual(before);
    expect(await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads'], repoRoot)).toEqual(branches);
  });

  it('does not newly reuse a switched path whose .git points at another worktree in the same clone', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/54');
    const original = await createWorkerWorktree(repoRoot, issue);
    await runGit(['switch', '-c', 'followup-54'], original.path);
    await writeFile(join(original.path, 'keep.txt'), 'do not modify\n');
    const other = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'other-54', other, 'HEAD'], repoRoot);
    await writeFile(join(original.path, '.git'), await readFile(join(other, '.git'), 'utf8'));
    const notices: string[] = [];
    const recovered = await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [original.path], onNotice: (message) => notices.push(message),
    });
    // Before this change, an occupied fixed path on a different branch went to
    // the existing recovery fallback. That behavior remains intentionally unchanged.
    expect(recovered.path).not.toBe(original.path);
    expect(recovered.path).not.toBe(other);
    expect(recovered.branch).toBe(workerBranchName(issue));
    expect(await readFile(join(original.path, 'keep.txt'), 'utf8')).toBe('do not modify\n');
    expect(await readFile(join(original.path, '.git'), 'utf8')).toBe(await readFile(join(other, '.git'), 'utf8'));
    expect(notices).toEqual(expect.arrayContaining([expect.stringContaining('従来の復旧経路')]));
  });

  it('does not newly reuse a switched path backed by a different Git common directory', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/55');
    const original = await createWorkerWorktree(repoRoot, issue);
    await runGit(['switch', '-c', 'followup-55'], original.path);
    await writeFile(join(original.path, 'keep.txt'), 'local data\n');
    const foreignRepo = join(repoRoot, 'foreign-repo');
    const foreignWorktree = join(repoRoot, 'foreign-worktree');
    await mkdir(foreignRepo);
    await runGit(['init'], foreignRepo);
    await runGit(['config', 'user.name', 'test'], foreignRepo);
    await runGit(['config', 'user.email', 'test@example.com'], foreignRepo);
    await runGit(['commit', '--allow-empty', '-m', 'foreign'], foreignRepo);
    await runGit(['worktree', 'add', '-b', 'foreign', foreignWorktree, 'HEAD'], foreignRepo);
    await writeFile(join(original.path, '.git'), await readFile(join(foreignWorktree, '.git'), 'utf8'));
    const recovered = await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [original.path],
    });
    expect(recovered.path).not.toBe(original.path);
    expect(recovered.branch).toBe(workerBranchName(issue));
    expect(await readFile(join(original.path, 'keep.txt'), 'utf8')).toBe('local data\n');
    expect(await readFile(join(original.path, '.git'), 'utf8')).toBe(await readFile(join(foreignWorktree, '.git'), 'utf8'));
  });

  it('warns and recreates a missing resume worktree from the current clone base', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/43');
    const notices: string[] = [];

    const worktree = await resolveWorkerWorkspace(
      repoRoot,
      issue,
      'isolated',
      {
        resume: true,
        onNotice: (message) => notices.push(message),
      },
    );

    expect(worktree).toMatchObject({
      path: resolve(workerWorktreePath(repoRoot, issue)),
      branch: workerBranchName(issue),
    });
    expect(notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('この clone に Issue #43'),
        expect.stringContaining('再生成しました'),
      ]),
    );
    await expect(resolveWorkerWorktree(repoRoot, issue)).resolves.toMatchObject({
      branch: workerBranchName(issue),
    });
  });

  it('preserves an occupied resume path and uses a separate recovery path', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/44');
    const occupiedPath = workerWorktreePath(repoRoot, issue);
    await mkdir(occupiedPath, { recursive: true });
    const marker = join(occupiedPath, 'keep.txt');
    await writeFile(marker, 'keep this directory\n');
    const notices: string[] = [];

    const worktree = await resolveWorkerWorkspace(
      repoRoot,
      issue,
      'isolated',
      {
        resume: true,
        onNotice: (message) => notices.push(message),
      },
    );

    expect(worktree.path).not.toBe(resolve(occupiedPath));
    expect(worktree.branch).toBe(workerBranchName(issue));
    expect(await readFile(marker, 'utf8')).toBe('keep this directory\n');
    expect(notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('この clone に Issue #44'),
        expect.stringContaining('再生成しました'),
      ]),
    );
  });

  it('keeps an Issue branch attached elsewhere and resumes on a fresh branch', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/46');
    const occupiedBranch = workerBranchName(issue);
    const otherPath = join(
      repoRoot,
      '.ensemble',
      'worktrees',
      'issue-46-already-open',
    );
    await mkdir(dirname(otherPath), { recursive: true });
    await runGit(
      ['worktree', 'add', '-b', occupiedBranch, otherPath, 'HEAD'],
      repoRoot,
    );
    const marker = join(otherPath, 'keep.txt');
    await writeFile(marker, 'keep this worktree\n');
    const originalHead = await runGit(['rev-parse', 'HEAD'], otherPath);
    const notices: string[] = [];

    const recovered = await resolveWorkerWorkspace(
      repoRoot,
      issue,
      'isolated',
      {
        resume: true,
        onNotice: (message) => notices.push(message),
      },
    );

    expect(recovered.path).toBe(resolve(workerWorktreePath(repoRoot, issue)));
    expect(recovered.branch).not.toBe(occupiedBranch);
    expect(recovered.branch).toMatch(
      /^ensemble\/issue-46-resume-[0-9a-f]{8}$/u,
    );
    expect(await readFile(marker, 'utf8')).toBe('keep this worktree\n');
    await expect(
      runGit(['branch', '--show-current'], otherPath),
    ).resolves.toMatchObject({ stdout: `${occupiedBranch}\n` });
    await expect(runGit(['rev-parse', 'HEAD'], otherPath)).resolves.toMatchObject({
      stdout: originalHead.stdout,
    });
    expect(notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('この clone に Issue #46'),
        expect.stringContaining('再生成しました'),
      ]),
    );
  });

  it('fails with a reason when an occupied path has no valid base and leaves it intact', async () => {
    const emptyRepo = await mkdtemp(join(tmpdir(), 'ensemble-worktree-empty-'));
    try {
      await runGit(['init', '-b', 'ensemble/issue-45'], emptyRepo);
      await runGit(['config', 'user.email', 'test@example.com'], emptyRepo);
      await runGit(['config', 'user.name', 'test'], emptyRepo);
      const issue = parseIssueUrl('https://github.com/org/repo/issues/45');
      const occupiedPath = workerWorktreePath(emptyRepo, issue);
      await mkdir(occupiedPath, { recursive: true });
      const marker = join(occupiedPath, 'keep.txt');
      await writeFile(marker, 'unmodified\n');
      const branchesBefore = await runGit(
        ['for-each-ref', '--format=%(refname:short)', 'refs/heads'],
        emptyRepo,
      );

      await expect(
        resolveWorkerWorkspace(emptyRepo, issue, 'isolated', {
          resume: true,
        }),
      ).rejects.toThrow(
        /could not safely|安全な worktree base|安全に復旧できません/iu,
      );

      expect(await readFile(marker, 'utf8')).toBe('unmodified\n');
      await expect(
        runGit(
          ['for-each-ref', '--format=%(refname:short)', 'refs/heads'],
          emptyRepo,
        ),
      ).resolves.toMatchObject({ stdout: branchesBefore.stdout });
    } finally {
      await rm(emptyRepo, { recursive: true, force: true });
    }
  });
});

describe('removeWorkerWorktree', () => {
  let repoRoot = '';

  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-worktree-remove-'));
    await runGit(['init'], repoRoot);
    await runGit(['config', 'user.email', 'test@example.com'], repoRoot);
    await runGit(['config', 'user.name', 'test'], repoRoot);
    await runGit(['commit', '--allow-empty', '-m', 'init'], repoRoot);
  });

  afterEach(async () => {
    if (repoRoot) await rm(repoRoot, { recursive: true, force: true });
  });

  it('removes an existing isolated worktree', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/20');
    const worktree = await createWorkerWorktree(repoRoot, issue);

    const result = await removeWorkerWorktree(repoRoot, worktree.path);
    expect(result).toEqual({
      status: 'removed',
      path: worktree.path,
      branch: worktree.branch,
    });

    const listed = await listWorktrees(repoRoot);
    expect(listed.some((entry) => entry.path === worktree.path)).toBe(false);
    expect(await resolveWorkerWorktree(repoRoot, issue)).toBeUndefined();
  });

  it('preserves the public IssueRef call for clean, dirty, and missing worktrees', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/27');
    expect(await removeWorkerWorktree(repoRoot, issue)).toEqual({ status: 'not_found' });
    const worktree = await createWorkerWorktree(repoRoot, issue);
    await writeFile(join(worktree.path, 'dirty.txt'), 'dirty\n');
    expect(await removeWorkerWorktree(repoRoot, issue)).toEqual({
      status: 'skipped_dirty', path: worktree.path, branch: worktree.branch,
    });
    await rm(join(worktree.path, 'dirty.txt'));
    expect(await removeWorkerWorktree(repoRoot, issue)).toEqual({
      status: 'removed', path: worktree.path, branch: worktree.branch,
    });
    expect(await resolveWorkerWorktree(repoRoot, issue)).toBeUndefined();
  });

  it('removes the resume worktree while preserving the default worktree', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/24');
    const original = await createWorkerWorktree(repoRoot, issue);
    const recoveryPath = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'other-session', recoveryPath, 'HEAD'], repoRoot);
    const recovery = await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [recoveryPath],
    });
    expect(recovery.path).toBe(recoveryPath);
    expect(await removeWorkerWorktree(repoRoot, recovery.path)).toMatchObject({ status: 'removed' });
    const listed = await listWorktrees(repoRoot);
    expect(await resolveWorkerWorktree(repoRoot, issue)).toBeDefined();
    expect(listed.some((entry) => entry.path === recovery.path)).toBe(false);
  });

  it('is a no-op when worktree does not exist', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/21');
    const result = await removeWorkerWorktree(repoRoot, workerWorktreePath(repoRoot, issue));
    expect(result).toEqual({ status: 'not_found' });
  });

  it('does not remove another worktree when the requested path is unregistered', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/25');
    const original = await createWorkerWorktree(repoRoot, issue);
    expect(await removeWorkerWorktree(repoRoot, `${original.path}-resume-missing`)).toEqual({ status: 'not_found' });
    expect(await resolveWorkerWorktree(repoRoot, issue)).toBeDefined();
  });

  it('preserves a dirty resume worktree', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/26');
    const original = await createWorkerWorktree(repoRoot, issue);
    const recoveryPath = `${original.path}-resume-0123abcd`;
    await runGit(['worktree', 'add', '-b', 'other-session', recoveryPath, 'HEAD'], repoRoot);
    const recovery = await resolveWorkerWorkspace(repoRoot, issue, 'isolated', {
      resume: true, savedWorkerCwds: [recoveryPath],
    });
    await writeFile(join(recovery.path, 'dirty.txt'), 'dirty\n');
    expect(await removeWorkerWorktree(repoRoot, recovery.path)).toMatchObject({ status: 'skipped_dirty', path: recovery.path });
    expect(await readFile(join(recovery.path, 'dirty.txt'), 'utf8')).toBe('dirty\n');
  });

  it('skips removal when worktree has uncommitted changes', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/22');
    const worktree = await createWorkerWorktree(repoRoot, issue);
    await writeFile(join(worktree.path, 'dirty.txt'), 'dirty\n');

    const result = await removeWorkerWorktree(repoRoot, worktree.path);
    expect(result).toEqual({
      status: 'skipped_dirty',
      path: worktree.path,
      branch: worktree.branch,
    });
    expect(await resolveWorkerWorktree(repoRoot, issue)).toBeDefined();
  });

  it('round-trips create and remove', async () => {
    const issue = parseIssueUrl('https://github.com/org/repo/issues/23');
    const worktree = await createWorkerWorktree(repoRoot, issue);
    await removeWorkerWorktree(repoRoot, worktree.path);

    const recreated = await createWorkerWorktree(repoRoot, issue);
    expect(recreated.path).toBe(resolve(workerWorktreePath(repoRoot, issue)));
    expect(await resolveWorkerWorktree(repoRoot, issue)).toBeDefined();
  });
});
