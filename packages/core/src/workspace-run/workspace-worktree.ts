import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { resolveEnsemblePaths } from '../ensemble-paths.js';
import { runGit } from '../git/run-git.js';
import type { IssueRef } from '../issue/issue-ref.js';
import { listWorktrees, resolveNewBranchStartPoint, type WorktreeRef } from '../worktree/worktree.js';
import { assertValidSlugKey } from './slug-key.js';

interface WorkspaceWorktreeRecord {
  repoRoot: string;
  path: string;
  branch: string;
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Resolve only a worktree owned by this workspace. Never adopt an unrecorded path. */
export async function resolveWorkspaceWorktree(input: {
  repoRoot: string;
  slugKey: string;
  issue: IssueRef;
  resume: boolean;
}): Promise<WorktreeRef> {
  assertValidSlugKey(input.slugKey);
  const repoRoot = await realpath(input.repoRoot);
  // Fail explicitly for non-repositories, including on reuse.
  await runGit(['rev-parse', '--git-dir'], repoRoot);
  const paths = resolveEnsemblePaths({ repoRoot });
  const recordPath = join(paths.workspaceSlugDir(input.slugKey), 'worktree', 'isolated.json');
  let record: WorkspaceWorktreeRecord | undefined;
  try {
    const value: unknown = JSON.parse(await readFile(recordPath, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    const candidate = value as Record<string, unknown>;
    if (Object.keys(candidate).sort().join(',') !== 'branch,path,repoRoot' ||
      typeof candidate.repoRoot !== 'string' || !isAbsolute(candidate.repoRoot) ||
      typeof candidate.path !== 'string' || !isAbsolute(candidate.path) ||
      typeof candidate.branch !== 'string' || !/^ensemble\/run-[a-z0-9][a-z0-9_-]{0,63}$/iu.test(candidate.branch) ||
      dirname(candidate.path) !== join(candidate.repoRoot, '.ensemble', 'worktrees') ||
      basename(candidate.path) !== candidate.branch.slice('ensemble/'.length)) {
      throw new Error('invalid worktree record');
    }
    record = candidate as unknown as WorkspaceWorktreeRecord;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Cannot read workspace worktree record ${recordPath}: ${String(error)}`, { cause: error });
    }
  }

  if (record) {
    if (record.repoRoot !== repoRoot) {
      throw new Error(`Workspace worktree belongs to ${record.repoRoot}, not ${repoRoot}.`);
    }
    const listed = await listWorktrees(repoRoot);
    const registered = listed.find((entry) => resolve(entry.path) === record!.path);
    if (!registered || registered.branch !== record.branch || !(await exists(record.path))) {
      throw new Error(`Workspace worktree ${record.path} / ${record.branch} is missing or mismatched; existing data was not changed.`);
    }
    return { path: record.path, branch: record.branch, issue: input.issue };
  }
  if (input.resume) {
    throw new Error(`Workspace worktree record is missing at ${recordPath}; cannot safely resume.`);
  }

  const path = resolve(paths.worktreesDir, `run-${input.slugKey}`);
  const branch = `ensemble/run-${input.slugKey}`;
  const listed = await listWorktrees(repoRoot);
  const refs = await runGit(['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`], repoRoot);
  if (await exists(path) || listed.some((entry) => resolve(entry.path) === path || entry.branch === branch) ||
      refs.stdout.split('\n').includes(`refs/heads/${branch}`)) {
    throw new Error(`Workspace worktree path or branch is already in use: ${path} / ${branch}; no unrecorded worktree was adopted.`);
  }
  const startPoint = await resolveNewBranchStartPoint(repoRoot);
  await runGit(['rev-parse', '--verify', `${startPoint ?? 'HEAD'}^{commit}`], repoRoot);
  await mkdir(paths.worktreesDir, { recursive: true });
  // Do not recover by adopting another creator's result if this command fails.
  await runGit(['worktree', 'add', '-b', branch, path, ...(startPoint ? [startPoint] : [])], repoRoot);
  const created: WorkspaceWorktreeRecord = { repoRoot, path, branch };
  const temporary = `${recordPath}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(recordPath), { recursive: true, mode: 0o700 });
    await writeFile(temporary, `${JSON.stringify(created, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await link(temporary, recordPath);
  } catch (error) {
    throw new Error(`Could not record workspace worktree ${path}; it was retained: ${String(error)}`, { cause: error });
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
  return { path, branch, issue: input.issue };
}
