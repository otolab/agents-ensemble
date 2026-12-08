import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDefaultSdkAuthPath } from '@cursor/sdk';
import { resolveUserEnsembleRoot } from '../../src/resolve-user-ensemble-root.js';

const probe = process.env.HOME_FIXTURE_PROBE === '1';
const homeAtImport = process.env.HOME;
const rootAtImport = process.env.ENSEMBLE_USER_ROOT;

describe.skipIf(!probe)('fixture probe', () => {
  beforeAll(() => {
    expect(homeAtImport).not.toBe(process.env.SOURCE_HOME);
    expect(rootAtImport).toBeUndefined();
    expect(resolveUserEnsembleRoot()).toBe(join(homeAtImport!, '.ensemble'));
    const copiedAuth = getDefaultSdkAuthPath();
    if (process.env.EXPECT_COPY === '1') expect(readFileSync(copiedAuth, 'utf8')).toBe('synthetic auth');
    else expect(existsSync(copiedAuth)).toBe(false);
    expect(Boolean(process.env.ENSEMBLE_CURSOR_SDK_INTEGRATION_SKIP)).toBe(process.env.EXPECT_SKIP === '1');
    writeFileSync(process.env.FIXTURE_REPORT!, JSON.stringify({ home: homeAtImport }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    expect(process.env.ENSEMBLE_USER_ROOT).toBeUndefined();
  });
  it('keeps explicit roots distinct from the HOME default', () => {
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(homeAtImport!, 'explicit'));
    expect(resolveUserEnsembleRoot()).toBe(join(homeAtImport!, 'explicit'));
    expect(resolveUserEnsembleRoot({ home: '/explicit-home' })).toBe(join('/explicit-home', '.ensemble'));
  });
});

describe.skipIf(probe)('integration HOME isolation', () => {
  const require = createRequire(import.meta.url);
  const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  let fixture = '';
  afterEach(() => { if (fixture) rmSync(fixture, { recursive: true, force: true }); fixture = ''; });

  for (const mode of ['noauth', 'skip', 'auth', 'all-skipped', 'failure'] as const) {
    it(`isolates a nested Vitest invocation: ${mode}`, () => {
      fixture = mkdtempSync(join(tmpdir(), 'integration-home-test-'));
      const source = join(fixture, 'source');
      const sentinel = join(fixture, 'sentinel');
      const temp = join(fixture, 'tmp');
      for (const dir of [source, sentinel, temp]) mkdirSync(dir);
      writeFileSync(join(sentinel, 'marker'), 'untouched');
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        HOME: source, USERPROFILE: source, TMPDIR: temp, TEMP: temp, TMP: temp,
        SOURCE_HOME: source, HOME_FIXTURE_PROBE: '1', FIXTURE_REPORT: join(fixture, 'report'),
        ENSEMBLE_USER_ROOT: sentinel, ENSEMBLE_INTEGRATION_HOME: sentinel, FORCE_COLOR: '0',
        EXPECT_SKIP: mode === 'noauth' || mode === 'skip' ? '1' : '0',
      };
      if (mode === 'skip') env.ENSEMBLE_CURSOR_SDK_INTEGRATION_SKIP = 'explicit fixture skip';
      if (mode !== 'noauth') {
        const path = spawnSync(process.execPath, ['-e', "console.log(require('@cursor/sdk').getDefaultSdkAuthPath())"], { cwd: process.cwd(), env, encoding: 'utf8' });
        expect(path.status).toBe(0);
        const auth = path.stdout.trim();
        mkdirSync(dirname(auth), { recursive: true });
        if (mode === 'failure') mkdirSync(auth);
        else writeFileSync(auth, 'synthetic auth');
        if (mode === 'auth') env.EXPECT_COPY = '1';
      }
      const child = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.config.integration.ts', 'test/integration/integration-home.integration.test.ts', '-t', mode === 'all-skipped' ? 'no matching test' : 'fixture probe'], {
        cwd: process.cwd(), env, encoding: 'utf8', timeout: 30000,
      });
      expect(child.error).toBeUndefined();
      if (mode === 'failure') {
        expect(child.status).not.toBe(0);
        expect(child.stdout + child.stderr).toContain('integration HOME setup failed');
        expect(existsSync(env.FIXTURE_REPORT!)).toBe(false);
      } else {
        expect(child.status, child.stdout + child.stderr).toBe(0);
        if (mode === 'all-skipped') expect(existsSync(env.FIXTURE_REPORT!)).toBe(false);
        else {
          const report = JSON.parse(readFileSync(env.FIXTURE_REPORT!, 'utf8')) as { home: string };
          expect(existsSync(report.home)).toBe(false);
        }
      }
      expect(readdirSync(temp).filter((name) => name.startsWith('agents-ensemble-integration-'))).toEqual([]);
      expect(readdirSync(sentinel)).toEqual(['marker']);
      expect(readFileSync(join(sentinel, 'marker'), 'utf8')).toBe('untouched');
    }, 40000);
  }
});
