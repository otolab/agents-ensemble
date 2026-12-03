import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupPiPermissionResources, removePiPermissionRoot } from './helpers/pi-permission-cleanup.js';

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`fixture ${code}`), { code });
}

describe('Pi permission test cleanup', () => {
  it('tries every cleanup in order and retains each failure', async () => {
    const calls: string[] = [];
    const clientError = new Error('client failed');
    const serverError = new Error('server failed');
    const rootError = new Error('root failed');
    const client = { close: async () => { calls.push('client'); throw clientError; } };
    const server = {
      listening: true,
      close: (callback: (error?: Error) => void) => { calls.push('server'); callback(serverError); },
    } as unknown as Server;
    const removeRoot = async () => { calls.push('root'); throw rootError; };

    const error = await cleanupPiPermissionResources({ client, server, root: '/fixture' }, removeRoot).catch((caught) => caught);
    expect(calls).toEqual(['client', 'server', 'root']);
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors).toEqual([clientError, serverError, rootError]);
    expect(error.message).toContain('client failed');
    expect(error.message).toContain('server failed');
    expect(error.message).toContain('root failed');
  });

  it('retries ENOTEMPTY and succeeds within the bound', async () => {
    const remove = vi.fn().mockRejectedValueOnce(fsError('ENOTEMPTY')).mockRejectedValueOnce(fsError('ENOTEMPTY')).mockRejectedValueOnce(fsError('ENOTEMPTY')).mockResolvedValue(undefined);
    const remaining = vi.fn();
    const delay = vi.fn().mockResolvedValue(undefined);
    await removePiPermissionRoot('/fixture', { remove, remaining, delay });
    expect(remove).toHaveBeenCalledTimes(4);
    expect(delay.mock.calls).toEqual([[100], [200], [300]]);
    expect(remaining).not.toHaveBeenCalled();
  });

  it('reports root and remaining paths after retry exhaustion, preserving the last error', async () => {
    const original = fsError('ENOTEMPTY');
    const remove = vi.fn().mockRejectedValue(original);
    const remaining = vi.fn().mockResolvedValue(['agent', 'agent/extension.log']);
    const delay = vi.fn().mockResolvedValue(undefined);
    const error = await removePiPermissionRoot('/fixture', { remove, remaining, delay }).catch((caught) => caught);
    expect(remove).toHaveBeenCalledTimes(4);
    expect(delay.mock.calls).toEqual([[100], [200], [300]]);
    expect(error.message).toContain('/fixture/agent/extension.log');
    expect(error.cause).toBe(original);
  });

  it('does not retry other errors and keeps the original error when diagnostics fail', async () => {
    const original = fsError('EACCES');
    const remove = vi.fn().mockRejectedValue(original);
    const remaining = vi.fn().mockRejectedValue(new Error('diagnostic failed'));
    const delay = vi.fn();
    const error = await removePiPermissionRoot('/fixture', { remove, remaining, delay }).catch((caught) => caught);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(delay).not.toHaveBeenCalled();
    expect(error.message).toContain('/fixture');
    expect(error.message).toContain('diagnostic failed');
    expect(error.cause).toBe(original);
  });

  it('lists real nested remaining paths and removes a root with the default operations', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-pi-cleanup-test-'));
    try {
      await mkdir(join(root, 'agent'));
      await writeFile(join(root, 'agent', 'log'), 'fixture');
      const original = fsError('EACCES');
      const error = await removePiPermissionRoot(root, {
        remove: async () => { throw original; },
        remaining: (path) => readdir(path, { recursive: true }),
        delay: async () => {},
      }).catch((caught) => caught);
      expect(error.message).toContain(join(root, 'agent', 'log'));
      expect(error.cause).toBe(original);
      await removePiPermissionRoot(root);
      await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports assertion and cleanup failures together through Vitest', () => {
    const require = createRequire(import.meta.url);
    const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
    const child = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.config.integration.ts', 'test/integration/pi-permission-cleanup.integration.test.ts', '-t', 'intentional failure probe'], {
      cwd: process.cwd(),
      env: { ...process.env, ENSEMBLE_PI_CLEANUP_FAILURE_PROBE: '1', FORCE_COLOR: '0' },
      encoding: 'utf8',
      timeout: 30000,
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    const output = child.stdout + child.stderr;
    expect(output).toContain('fixture-assertion-actual');
    expect(output).toContain('fixture-assertion-expected');
    expect(output).toContain('fixture-client-failed');
    expect(output).toContain(join('/fixture', 'agent', 'log'));
    expect(output).toContain('fixture ENOTEMPTY');
  }, 40000);
});

describe.skipIf(process.env.ENSEMBLE_PI_CLEANUP_FAILURE_PROBE !== '1')('intentional failure probe', () => {
  afterEach(async () => {
    await cleanupPiPermissionResources({
      root: '/fixture',
      client: { close: async () => { throw new Error('fixture-client-failed'); } },
    }, (root) => removePiPermissionRoot(root, {
      remove: async () => { throw fsError('ENOTEMPTY'); },
      remaining: async () => [join('agent', 'log')],
      delay: async () => {},
    }));
  });
  it('retains the assertion', () => {
    expect('fixture-assertion-actual').toBe('fixture-assertion-expected');
  });
});
