import { describe, expect, it } from 'vitest';
import { DEFAULT_ENSEMBLE_CONFIG } from '@agents-ensemble/core';
import type { EnsembleConfig } from '@agents-ensemble/core';
import { checkConfigWarnings } from './config-warnings-check.js';
import { checkAgentDirs } from './agent-dir-check.js';
import { checkEnvironment, resolveEngineRequirements, satisfiesMinVersion } from './environment-check.js';
import { mkdtemp, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { createPiCommandResolver } from './command-exec-check.js';
import { checkCachedAuthPermissions, resolveCachedAuthDir } from './cached-auth-check.js';
import { checkCommandExec, collectCommandReferences } from './command-exec-check.js';

const config = (): EnsembleConfig => structuredClone(DEFAULT_ENSEMBLE_CONFIG);

describe('config warnings check', () => {
  it('常時 ok で分類と件数を集約する', () => {
    const result = checkConfigWarnings([
      { kind: 'invalid_auto_review', message: 'x' },
      { kind: 'project_auto_review_ignored', message: 'y' },
      { kind: 'project_auto_review_ignored', message: 'z' },
    ]);
    expect(result.status).toBe('ok');
    expect(result.details.total).toBe(3);
    expect(result.details.counts).toEqual({ invalid_auto_review: 1, project_auto_review_ignored: 2 });
  });

  it('警告が無ければ total 0', () => {
    expect(checkConfigWarnings([]).details.total).toBe(0);
  });
});

describe('agentDir check', () => {
  it('既定では conductor と builtin worker が一致する', () => {
    const result = checkAgentDirs({ repoRoot: '/repo', config: config(), env: { HOME: '/home/u' } });
    expect(result.status).toBe('ok');
    expect(result.details.conductor.source).toBe('default');
  });

  it('ENSEMBLE_USER_ROOT 差異で builtin worker が食い違う場合は fail', () => {
    const result = checkAgentDirs({
      repoRoot: '/repo',
      config: config(),
      env: { HOME: '/home/u', ENSEMBLE_USER_ROOT: '/custom/root' },
    });
    expect(result.status).toBe('fail');
    expect(result.details.mismatch).toBe('builtin_worker');
  });

  it('config 指定時は両経路が一致する', () => {
    const c = config();
    c.conductor = { ...c.conductor, pi: { agentDir: '/custom/agent' } };
    const result = checkAgentDirs({ repoRoot: '/repo', config: c, env: { HOME: '/home/u' } });
    expect(result.status).toBe('ok');
    expect(result.details.conductor.source).toBe('config');
    expect(result.details.builtinWorker?.path).toBe('/custom/agent');
  });
});

describe('environment check requirements source (B1)', () => {
  it('正本は CLI 自身の engines であり、repo 側 package.json の engines に引きずられない', () => {
    // CLI の package.json 相当（現行の要件）と、ユーザープロジェクト側に
    // あり得る異常な engines を並べても、正本は CLI 側でなければならない。
    const cliPkg = { engines: { node: '>=22.19.0', pnpm: '>=10.12.1' } };
    const repoPkg = { engines: { node: '>=99.0.0' } };
    expect(resolveEngineRequirements(cliPkg)).toEqual({ requiredNode: '>=22.19.0', requiredPnpm: '>=10.12.1' });
    expect(resolveEngineRequirements(repoPkg).requiredNode).toBe('>=99.0.0');
    // doctor は CLI 側（cliPkg）を読むため、repo の >=99 は判定に入らない。
    const req = resolveEngineRequirements(cliPkg);
    expect(satisfiesMinVersion('v22.20.0', req.requiredNode)).toBe(true);
  });

  it('CLI 自身の要件と不一致なら fail になる', async () => {
    const req = resolveEngineRequirements({ engines: { node: '>=99.0.0' } });
    const result = await checkEnvironment({
      nodeVersion: 'v22.20.0',
      pnpmVersion: null,
      requiredNode: req.requiredNode,
      requiredPnpm: req.requiredPnpm,
      directories: [],
    });
    expect(result.status).toBe('fail');
    expect(result.action).toContain('ensemble CLI の要件');
  });
});

describe('command resolver side effects (B2)', () => {
  it('空の agentDir で解決しても models-store.json を作成しない', async () => {
    const dir = await mkdtemp(pathJoin(tmpdir(), 'doctor-cmd-resolver-'));
    const resolve = createPiCommandResolver(dir);
    await expect(resolve('!echo doctor-resolver-probe')).resolves.toBe('doctor-resolver-probe');
    await expect(access(pathJoin(dir, 'models-store.json'))).rejects.toThrow();
  }, 60_000);
});

describe('command collection includes projectDir (B4)', () => {
  it('projectDir の参照も projectDir: 接頭辞で集める', async () => {
    const readFileFn = async (p: string) => {
      if (p.startsWith('/proj/')) return JSON.stringify({ apiKeys: { demo: '!echo hi' } });
      throw new Error('ENOENT');
    };
    const refs = await collectCommandReferences({ agentDir: '/agent', projectDir: '/proj', readFileFn });
    expect(refs).toEqual([{ source: 'projectDir:settings.json:apiKeys.demo', command: '!echo hi' }]);
  });

  it('--no-exec では agentDir / projectDir 両方とも実行しない', async () => {
    let called = false;
    const result = await checkCommandExec({
      agentDir: '/agent',
      projectDir: '/proj',
      noExec: true,
      readFileFn: async (p: string) => {
        if (p.startsWith('/proj/')) return JSON.stringify({ apiKeys: { demo: '!echo hi' } });
        throw new Error('ENOENT');
      },
      resolveCommand: async () => { called = true; return 'x'; },
    });
    expect(called).toBe(false);
    expect(result.status).toBe('skipped');
    expect(result.details.references[0]?.source).toBe('projectDir:settings.json:apiKeys.demo');
  });
});

describe('environment check', () => {
  it('バージョン比較', () => {
    expect(satisfiesMinVersion('v22.19.0', '>=22.19.0')).toBe(true);
    expect(satisfiesMinVersion('v20.0.0', '>=22.19.0')).toBe(false);
    expect(satisfiesMinVersion('x', '>=22.19.0')).toBeNull();
  });

  it('stat の owner 不一致で fail、書込みはしない', async () => {
    const result = await checkEnvironment({
      nodeVersion: 'v22.20.0',
      pnpmVersion: '10.33.4',
      requiredNode: '>=22.19.0',
      requiredPnpm: '>=10.12.1',
      directories: [{ label: 'userRoot', path: '/root' }],
      statFn: async () => ({ mode: 0o40755, uid: 999 }),
      uid: 501,
    });
    expect(result.status).toBe('fail');
  });

  it('満たせば ok', async () => {
    const result = await checkEnvironment({
      nodeVersion: 'v22.20.0',
      pnpmVersion: '10.33.4',
      requiredNode: '>=22.19.0',
      requiredPnpm: '>=10.12.1',
      directories: [{ label: 'userRoot', path: '/root' }],
      statFn: async () => ({ mode: 0o40755, uid: 501 }),
      uid: 501,
    });
    expect(result.status).toBe('ok');
  });
});

describe('cached auth permissions', () => {
  it('パス正本は env 優先、既定は ~/.ensemble/pi/cache/auth', () => {
    expect(resolveCachedAuthDir({ ENSEMBLE_PI_AUTH_CACHE_DIR: '/c' }, '/home/u')).toBe('/c');
    expect(resolveCachedAuthDir({}, '/home/u')).toBe('/home/u/.ensemble/pi/cache/auth');
  });

  it('逸脱は fail、本文は読まない', async () => {
    const result = await checkCachedAuthPermissions({
      cacheDir: '/cache/auth',
      statFn: async (p) => ({
        mode: p === '/cache/auth' ? 0o40755 : 0o100644,
        isDirectory: () => p === '/cache/auth',
      }),
      readdirFn: async () => ['default.token'],
    });
    expect(result.status).toBe('fail');
    expect(result.details.deviations).toHaveLength(2);
  });

  it('ディレクトリ不在は skipped', async () => {
    const result = await checkCachedAuthPermissions({
      cacheDir: '/none',
      statFn: async () => { throw new Error('ENOENT'); },
      readdirFn: async () => [],
    });
    expect(result.status).toBe('skipped');
  });
});

describe('command exec check', () => {
  const readFileFn = async (p: string) => {
    if (p.endsWith('settings.json')) return JSON.stringify({ apiKeys: { demo: '!echo SENTINEL_SECRET' } });
    if (p.endsWith('models.json')) return JSON.stringify({ providers: { p2: { apiKey: '!true' } } });
    if (p.endsWith('auth.json')) return JSON.stringify({ p3: { type: 'api_key', key: '!false-cmd' } });
    throw new Error('ENOENT');
  };

  it('参照を収集し、値を含めずに分類だけ返す', async () => {
    const refs = await collectCommandReferences({ agentDir: '/a', readFileFn });
    expect(refs.map((r) => r.source)).toEqual([
      'agentDir:settings.json:apiKeys.demo',
      'agentDir:models.json:apiKey.p2',
      'agentDir:auth.json:p3',
    ]);
    const result = await checkCommandExec({
      agentDir: '/a',
      readFileFn,
      resolveCommand: async (cmd) => {
        if (cmd.includes('SENTINEL')) return 'SENTINEL_SECRET';
        throw new Error('failed SENTINEL_SECRET');
      },
    });
    expect(result.status).toBe('fail');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SENTINEL_SECRET');
    expect(serialized).not.toContain('echo');
    expect(result.details.references.find((r) => r.source === 'agentDir:auth.json:p3')?.failureKind).toBe('resolution_error');
  });

  it('--no-exec では実行せず skipped', async () => {
    let called = false;
    const result = await checkCommandExec({
      agentDir: '/a',
      readFileFn,
      noExec: true,
      resolveCommand: async () => { called = true; return 'x'; },
    });
    expect(called).toBe(false);
    expect(result.status).toBe('skipped');
    expect(result.details.executed).toBe(false);
  });

  it('タイムアウトは timeout に分類する', async () => {
    const result = await checkCommandExec({
      agentDir: '/a',
      readFileFn,
      timeoutMs: 10,
      resolveCommand: () => new Promise<string>(() => {}),
    });
    expect(result.status).toBe('fail');
    expect(result.details.references[0]?.failureKind).toBe('timeout');
  });
});
