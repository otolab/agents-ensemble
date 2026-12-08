import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OperatorLockTimeoutError, sqliteLockPath, withOperatorWorkspaceLock } from './operator-workspace-lock.js';

describe('operator workspace lock', () => {
  it('uses Windows long-path syntax without changing the selected path', () => {
    expect(sqliteLockPath('C:\\workspace\\lock.sqlite', 'win32')).toBe('\\\\?\\C:\\workspace\\lock.sqlite');
    expect(sqliteLockPath('\\\\?\\C:\\workspace\\lock.sqlite', 'win32')).toBe('\\\\?\\C:\\workspace\\lock.sqlite');
    expect(sqliteLockPath('\\\\server\\share\\lock.sqlite', 'win32')).toBe('\\\\?\\UNC\\server\\share\\lock.sqlite');
    expect(sqliteLockPath('\\\\?\\UNC\\server\\share\\lock.sqlite', 'win32')).toBe('\\\\?\\UNC\\server\\share\\lock.sqlite');
    expect(sqliteLockPath('/workspace/lock.sqlite', 'linux')).toBe('/workspace/lock.sqlite');
    expect(sqliteLockPath('/workspace/lock.sqlite', 'darwin')).toBe('/workspace/lock.sqlite');
  });

  it('serializes separate callers in the same process', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'workspace-lock-'));
    const root = join(parent, 'profile');
    await mkdir(root);
    try {
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => { entered = resolve; });
      const barrier = new Promise<void>((resolve) => { release = resolve; });
      const first = withOperatorWorkspaceLock(root, async () => { entered(); await barrier; });
      await held;
      let secondEntered = false;
      const second = withOperatorWorkspaceLock(root, async () => { secondEntered = true; });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(secondEntered).toBe(false);
      release();
      await Promise.all([first, second]);
      expect(secondEntered).toBe(true);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
  it('shares the lock with an old process using the ordinary database path', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'workspace-lock-process-'));
    const workspace = join(parent, 'profile');
    await mkdir(workspace);
    const root = await realpath(workspace);
    const id = createHash('sha256').update(root).digest('hex');
    const dbPath = join(await realpath(parent), `.ensemble-workspace-lock-${id}.sqlite`);
    // The child deliberately uses the old, non-namespaced database path.
    const child = spawn(process.execPath, ['-e', `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec('BEGIN IMMEDIATE'); process.stdout.write('locked'); setInterval(() => {}, 1000);`, dbPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await once(child.stdout, 'data');
      let acquired = false;
      const pending = withOperatorWorkspaceLock(root, async () => { acquired = true; });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(acquired).toBe(false);
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      await pending;
      expect(acquired).toBe(true);
    } finally {
      child.kill('SIGKILL');
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('times out without running the operation while an old process holds the lock', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'workspace-lock-timeout-'));
    const workspace = join(parent, 'profile');
    await mkdir(workspace);
    const root = await realpath(workspace);
    const id = createHash('sha256').update(root).digest('hex');
    const dbPath = join(await realpath(parent), `.ensemble-workspace-lock-${id}.sqlite`);
    const child = spawn(process.execPath, ['-e', `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec('BEGIN IMMEDIATE'); process.stdout.write('locked'); setInterval(() => {}, 1000);`, dbPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await once(child.stdout, 'data');
      let called = false;
      await expect(withOperatorWorkspaceLock(root, async () => { called = true; })).rejects.toBeInstanceOf(OperatorLockTimeoutError);
      expect(called).toBe(false);
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      await withOperatorWorkspaceLock(root, async () => { called = true; });
      expect(called).toBe(true);
    } finally {
      child.kill('SIGKILL');
      await rm(parent, { recursive: true, force: true });
    }
  });
});
