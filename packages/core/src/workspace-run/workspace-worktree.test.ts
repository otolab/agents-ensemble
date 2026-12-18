import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runGit } from '../git/run-git.js';
import { resolveWorkspaceIssueRef } from './issue-ref.js';
import { renameWorkspaceSlug, writeWorkspaceAnchor } from './slug-key.js';
import { resolveWorkspaceWorktree } from './workspace-worktree.js';

const tmp = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));

describe('workspace isolated worktree', () => {
  let root: string;
  let repo: string;
  let user: string;
  const input = (slugKey = 'first', resume = false) => ({
    repoRoot: repo, slugKey, issue: resolveWorkspaceIssueRef(slugKey), resume,
  });
  beforeEach(async () => {
    await mkdir(tmp, { recursive: true });
    root = await mkdtemp(join(tmp, 'run-worktree-'));
    repo = await realpath(root);
    user = join(root, 'user');
    vi.stubEnv('ENSEMBLE_USER_ROOT', user);
    await runGit(['init'], repo);
    await runGit(['config', 'user.email', 'test@example.com'], repo);
    await runGit(['config', 'user.name', 'test'], repo);
    await writeFile(join(repo, 'tracked'), 'initial\n');
    await runGit(['add', 'tracked'], repo);
    await runGit(['commit', '-m', 'initial'], repo);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('uses the Issue base resolver, excludes dirty files, and does not fetch on reuse', async () => {
    const bare = join(root, 'remote.git');
    await mkdir(bare);
    await runGit(['init', '--bare'], bare);
    await runGit(['branch', '-M', 'trunk'], repo);
    await runGit(['remote', 'add', 'origin', bare], repo);
    await runGit(['push', '-u', 'origin', 'trunk'], repo);
    await runGit(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk'], repo);
    const remoteHead = (await runGit(['rev-parse', 'HEAD'], repo)).stdout.trim();
    await writeFile(join(repo, 'tracked'), 'local commit\n');
    await runGit(['commit', '-am', 'local'], repo);
    await writeFile(join(repo, 'tracked'), 'uncommitted\n');
    await writeFile(join(repo, 'untracked'), 'private\n');

    const result = await resolveWorkspaceWorktree(input());
    expect((await runGit(['rev-parse', 'HEAD'], result.path)).stdout.trim()).toBe(remoteHead);
    expect(await readFile(join(result.path, 'tracked'), 'utf8')).toBe('initial\n');
    await expect(readFile(join(result.path, 'untracked'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(repo, 'tracked'), 'utf8')).toBe('uncommitted\n');
    await runGit(['remote', 'set-url', 'origin', join(root, 'missing')], repo);
    const warning = vi.spyOn(console, 'warn');
    expect((await resolveWorkspaceWorktree(input('first', true))).path).toBe(result.path);
    expect((await resolveWorkspaceWorktree(input())).path).toBe(result.path);
    expect(warning).not.toHaveBeenCalled();
  });

  it('warns and falls back to HEAD if fetch fails', async () => {
    await runGit(['remote', 'add', 'origin', join(root, 'missing')], repo);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const expected = (await runGit(['rev-parse', 'HEAD'], repo)).stdout.trim();
    const result = await resolveWorkspaceWorktree(input());
    expect((await runGit(['rev-parse', 'HEAD'], result.path)).stdout.trim()).toBe(expected);
    expect(warning).toHaveBeenCalled();
  });

  it('keeps the old worktree after rename and refuses its unrecorded reuse by the old slug', async () => {
    await writeWorkspaceAnchor(repo, 'first');
    const result = await resolveWorkspaceWorktree(input());
    await renameWorkspaceSlug({ repoRoot: repo, cwd: repo, fromSlug: 'first', toSlug: 'renamed' });
    expect((await resolveWorkspaceWorktree(input('renamed'))).path).toBe(result.path);
    expect((await resolveWorkspaceWorktree(input('renamed', true))).path).toBe(result.path);
    await expect(resolveWorkspaceWorktree(input())).rejects.toThrow(/already in use/);
  });

  it('refuses unrecorded paths and branches, mismatched registrations, and missing resume records', async () => {
    await expect(resolveWorkspaceWorktree(input('missing', true))).rejects.toThrow(/record is missing/);
    await runGit(['branch', 'ensemble/run-occupied'], repo);
    await expect(resolveWorkspaceWorktree(input('occupied'))).rejects.toThrow(/already in use/);
    const path = join(repo, '.ensemble', 'worktrees', 'run-directory');
    await mkdir(path, { recursive: true });
    await expect(resolveWorkspaceWorktree(input('directory'))).rejects.toThrow(/already in use/);
    const result = await resolveWorkspaceWorktree(input());
    await runGit(['checkout', '-b', 'different'], result.path);
    await expect(resolveWorkspaceWorktree(input('first', true))).rejects.toThrow(/missing or mismatched/);
    expect(await readFile(join(result.path, 'tracked'), 'utf8')).toBe('initial\n');
  });

  it('rejects a recorded worktree from a different repo without changing it', async () => {
    const result = await resolveWorkspaceWorktree(input());
    const other = join(root, 'other-repo');
    await mkdir(other);
    await runGit(['init'], other);
    await expect(resolveWorkspaceWorktree({ ...input(), repoRoot: other })).rejects.toThrow(/belongs to/);
    expect(await readFile(join(result.path, 'tracked'), 'utf8')).toBe('initial\n');
  });

  it('fails when the recorded worktree is removed, without creating another', async () => {
    const result = await resolveWorkspaceWorktree(input());
    await runGit(['worktree', 'remove', result.path], repo);
    await expect(resolveWorkspaceWorktree(input('first', true))).rejects.toThrow(/missing or mismatched/);
    await expect(resolveWorkspaceWorktree(input())).rejects.toThrow(/missing or mismatched/);
  });

  it('rejects non-git and repositories without commits', async () => {
    const empty = join(root, 'empty');
    await mkdir(empty);
    vi.stubEnv('GIT_CEILING_DIRECTORIES', repo);
    await expect(resolveWorkspaceWorktree({ ...input('notgit'), repoRoot: empty })).rejects.toThrow(/git .* failed/);
    await runGit(['init'], empty);
    await expect(resolveWorkspaceWorktree({ ...input('empty'), repoRoot: empty })).rejects.toThrow(/HEAD/);
  });

  it('does not adopt a competing creation after a failed git operation', async () => {
    const results = await Promise.allSettled([resolveWorkspaceWorktree(input()), resolveWorkspaceWorktree(input())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect((await resolveWorkspaceWorktree(input('first', true))).branch).toBe('ensemble/run-first');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('preserves the created worktree if recording fails', async () => {
    const recordDir = join(user, 'workspaces', 'first', 'worktree');
    await mkdir(recordDir, { recursive: true });
    await chmod(recordDir, 0o500);
    try {
      await expect(resolveWorkspaceWorktree(input())).rejects.toThrow(/retained/);
    } finally {
      await chmod(recordDir, 0o700);
    }
    const path = join(repo, '.ensemble', 'worktrees', 'run-first');
    expect(await readFile(join(path, 'tracked'), 'utf8')).toBe('initial\n');
    await expect(resolveWorkspaceWorktree(input())).rejects.toThrow(/already in use/);
  });
});
