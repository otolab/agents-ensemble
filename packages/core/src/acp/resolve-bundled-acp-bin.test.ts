import { accessSync, constants, readFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { finalizeResolvedAcpSpawn, resolveAcpSpawnExecutable } from './validate-acp-preset-prerequisites.js';
import { ACP_PRESET_ADAPTER_PACKAGES } from './acp-preset-bins.js';
import * as bundledModule from './resolve-bundled-acp-bin.js';
import {
  resolveAcpBin,
  resolveBundledAcpBin,
} from './resolve-bundled-acp-bin.js';

const { missingClaudeManifestLookups } = vi.hoisted(() => ({
  missingClaudeManifestLookups: [] as string[],
}));

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();

  return {
    ...actual,
    createRequire: (url: string | URL) => {
      const require = actual.createRequire(url);
      const originalResolve = require.resolve;
      const resolve = ((specifier, options) => {
        if (
          String(url).includes('acp-bundled-bin-absent-') &&
          specifier ===
            `${ACP_PRESET_ADAPTER_PACKAGES.claude.packageName}/package.json`
        ) {
          missingClaudeManifestLookups.push(String(url));
          const error = new Error(`Cannot find module '${specifier}'`);
          Object.assign(error, { code: 'MODULE_NOT_FOUND' });
          throw error;
        }

        return originalResolve.call(require, specifier, options);
      }) as typeof require.resolve;
      resolve.paths = originalResolve.paths;
      require.resolve = resolve;
      return require;
    },
  };
});

const packageRequire = createRequire(import.meta.url);
const optionalPresets = [
  {
    preset: 'codex',
    packageName: '@agentclientprotocol/codex-acp',
    binName: 'codex-acp',
  },
  {
    preset: 'claude',
    packageName: '@agentclientprotocol/claude-agent-acp',
    binName: 'claude-agent-acp',
  },
] as const;

function canResolvePackage(packageName: string): boolean {
  try {
    packageRequire.resolve(`${packageName}/package.json`);
    return true;
  } catch {
    return false;
  }
}

async function createCorePackageFixture() {
  const fixtureRoot = await mkdtemp(
    join(tmpdir(), 'acp-bundled-bin-absent-'),
  );
  const callerDirectory = join(fixtureRoot, 'caller');
  const coreDirectory = join(
    fixtureRoot,
    'node_modules',
    '@agents-ensemble',
    'core',
  );
  const callerModulePath = join(callerDirectory, 'entry.mjs');

  await mkdir(callerDirectory, { recursive: true });
  await mkdir(coreDirectory, { recursive: true });
  await writeFile(callerModulePath, '');
  await writeFile(
    join(coreDirectory, 'package.json'),
    JSON.stringify({
      name: '@agents-ensemble/core',
      exports: { '.': { import: './index.js' } },
    }),
  );
  await writeFile(join(coreDirectory, 'index.js'), '');

  return {
    fixtureRoot,
    coreDirectory,
    callerModuleUrl: pathToFileURL(callerModulePath),
  };
}

for (const { preset, packageName, binName } of optionalPresets) {
  describe.skipIf(!canResolvePackage(packageName))(
    `resolveBundledAcpBin(${preset})`,
    () => {
      it(`returns the executable ${binName} path when its package is installed`, () => {
        const bundled = resolveBundledAcpBin(preset);

        expect(bundled).toBeDefined();
        expect(isAbsolute(bundled!)).toBe(true);
        expect(bundled).toContain(binName);
        accessSync(bundled!, constants.X_OK);
      });
    },
  );
}

describe('resolveBundledAcpBin(pi)', () => {
  it('resolves the npm alias adapter as a bundled executable', () => {
    const bundled = resolveBundledAcpBin('pi');

    expect(bundled).toBeDefined();
    expect(isAbsolute(bundled!)).toBe(true);
    expect(bundled).toContain('pi-acp');
    accessSync(bundled!, constants.X_OK);
  });

  it('resolves the default BYO alias to the pinned usage fork', () => {
    const manifestPath = packageRequire.resolve('pi-acp/package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name: string;
      version: string;
    };

    expect(manifest).toMatchObject({ name: '@otolab/pi-acp', version: '0.0.35-otolab.3' });
  });

  it.skipIf(process.platform === 'win32')(
    'prefers the bundled dependency when another pi-acp is on PATH',
    async () => {
      const binDirectory = await mkdtemp(join(tmpdir(), 'pi-acp-path-'));
      const pathAdapter = join(binDirectory, 'pi-acp');
      const oldPath = process.env.PATH ?? '';
      try {
        await writeFile(pathAdapter, '#!/bin/sh\nexit 0\n');
        await chmod(pathAdapter, 0o755);
        vi.stubEnv('PATH', `${binDirectory}${delimiter}${oldPath}`);

        const bundled = resolveBundledAcpBin('pi');
        expect(bundled).toBeDefined();
        expect(bundledModule.resolveAcpBinFromPath('pi-acp')).toBe(pathAdapter);
        expect(resolveAcpBin('pi')).toBe(bundled);
      } finally {
        vi.unstubAllEnvs();
        await rm(binDirectory, { recursive: true, force: true });
      }
    },
  );
});

it.skipIf(process.platform === 'win32')(
  'resolves a renamed npm alias for BYO while leaving an explicit external adapter custom',
  async () => {
    const { fixtureRoot, coreDirectory, callerModuleUrl } = await createCorePackageFixture();
    const alias = join(coreDirectory, 'node_modules', 'pi-acp');
    const binDirectory = join(fixtureRoot, 'path-bin');
    const externalAdapter = join(binDirectory, 'pi-acp');
    try {
      await mkdir(alias, { recursive: true });
      await mkdir(binDirectory, { recursive: true });
      await writeFile(join(alias, 'package.json'), JSON.stringify({
        name: '@otolab/pi-acp', bin: { 'pi-acp': 'index.js' },
      }));
      await writeFile(join(alias, 'index.js'), '#!/bin/sh\n');
      await writeFile(externalAdapter, '#!/bin/sh\n');
      await writeFile(join(binDirectory, 'pi'), '#!/bin/sh\n');
      await Promise.all([
        chmod(join(alias, 'index.js'), 0o755),
        chmod(externalAdapter, 0o755),
        chmod(join(binDirectory, 'pi'), 0o755),
      ]);
      vi.stubEnv('PATH', `${binDirectory}${delimiter}${process.env.PATH ?? ''}`);
      const options = { fromModuleUrl: callerModuleUrl };
      expect(finalizeResolvedAcpSpawn(
        { preset: 'pi', command: 'pi-acp', args: [] }, options,
      ).command).toBe(realpathSync(join(alias, 'index.js')));
      expect(finalizeResolvedAcpSpawn(
        { preset: 'custom', command: 'pi-acp', args: ['--external'] }, options,
      )).toMatchObject({ preset: 'custom', command: externalAdapter, args: ['--external'] });
    } finally {
      vi.unstubAllEnvs();
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  },
);

describe('resolve-bundled-acp-bin when the optional package is absent', () => {
  it('returns undefined when the optional package cannot be resolved', async () => {
    const fixture = await createCorePackageFixture();

    try {
      missingClaudeManifestLookups.length = 0;
      expect(
        resolveBundledAcpBin('claude', fixture.callerModuleUrl),
      ).toBeUndefined();
      expect(missingClaudeManifestLookups).toEqual([
        fixture.callerModuleUrl.href,
      ]);
    } finally {
      await rm(fixture.fixtureRoot, { recursive: true, force: true });
    }
  });
});

describe('resolve-bundled-acp-bin with an installed package that declares no bin', () => {
  it('returns undefined when the installed optional package declares no bin', async () => {
    const { fixtureRoot, callerModuleUrl } = await createCorePackageFixture();
    const optionalPackage =
      ACP_PRESET_ADAPTER_PACKAGES.codex.packageName;
    const optionalPackageDirectory = join(
      fixtureRoot,
      'node_modules',
      ...optionalPackage.split('/'),
    );

    try {
      await mkdir(optionalPackageDirectory, { recursive: true });
      await writeFile(
        join(optionalPackageDirectory, 'package.json'),
        JSON.stringify({ name: optionalPackage, bin: {} }),
      );

      expect(
        resolveBundledAcpBin('codex', callerModuleUrl),
      ).toBeUndefined();
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });
});

it('resolves an executable name from PATH to an absolute executable path', () => {
  const fromPath = bundledModule.resolveAcpBinFromPath('node');

  expect(fromPath).toBeDefined();
  expect(isAbsolute(fromPath!)).toBe(true);
  accessSync(fromPath!, constants.X_OK);
});


describe('core package location and PATH isolation', () => {
  for (const preset of ['claude', 'codex', 'pi'] as const) {
    it(`resolves ${preset} from the executing core package before another installed core`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'acp-core-layout-'));
      const core = join(root, 'packages', 'core');
      const installedCore = join(root, 'node_modules', '@agents-ensemble', 'core');
      const { packageName, binName } = ACP_PRESET_ADAPTER_PACKAGES[preset];
      const addAdapter = async (base: string) => {
        const dir = join(base, 'node_modules', ...packageName.split('/'));
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'package.json'), JSON.stringify({ name: packageName, bin: { [binName]: 'bin.js' } }));
        await writeFile(join(dir, 'bin.js'), '#!/bin/sh\n');
        await chmod(join(dir, 'bin.js'), 0o755);
        return join(dir, 'bin.js');
      };
      try {
        await mkdir(join(core, 'dist', 'acp'), { recursive: true });
        await mkdir(installedCore, { recursive: true });
        await writeFile(join(core, 'package.json'), JSON.stringify({ name: '@agents-ensemble/core' }));
        await writeFile(join(installedCore, 'package.json'), JSON.stringify({ name: '@agents-ensemble/core' }));
        const expected = await addAdapter(core);
        await addAdapter(installedCore);
        const url = pathToFileURL(join(core, 'dist', 'acp', 'entry.js'));
        expect(resolveAcpBin(preset, url)).toBe(realpathSync(expected));
        await rm(expected);
        expect(resolveAcpBin(preset, url)).toBeUndefined();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});

it('resolves an adapter from an npm-installed core dependency', async () => {
  const { fixtureRoot, coreDirectory, callerModuleUrl } = await createCorePackageFixture();
  const { packageName, binName } = ACP_PRESET_ADAPTER_PACKAGES.codex;
  const adapter = join(coreDirectory, 'node_modules', ...packageName.split('/'));
  try {
    await mkdir(adapter, { recursive: true });
    await writeFile(join(adapter, 'package.json'), JSON.stringify({ bin: { [binName]: 'index.js' } }));
    await writeFile(join(adapter, 'index.js'), '');
    await chmod(join(adapter, 'index.js'), 0o755);
    expect(resolveAcpBin('codex', callerModuleUrl)).toBe(realpathSync(join(adapter, 'index.js')));
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});


describe('bundled adapter failure diagnostics', () => {
  it('reports the actual package resolution failure', async () => {
    const { fixtureRoot, callerModuleUrl } = await createCorePackageFixture();
    try {
      expect(() => finalizeResolvedAcpSpawn(
        { preset: 'claude', command: 'claude-agent-acp', args: [] },
        { fromModuleUrl: callerModuleUrl },
      )).toThrow(/adapter package @agentclientprotocol\/claude-agent-acp の解決[\s\S]*Cannot find module/);
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('reports a missing bin declaration', async () => {
    const { fixtureRoot, coreDirectory, callerModuleUrl } = await createCorePackageFixture();
    const { packageName, binName } = ACP_PRESET_ADAPTER_PACKAGES.codex;
    const adapter = join(coreDirectory, 'node_modules', ...packageName.split('/'));
    const spawn = { preset: 'codex' as const, command: binName, args: [] };
    const options = { fromModuleUrl: callerModuleUrl };
    try {
      await mkdir(adapter, { recursive: true });
      await writeFile(join(adapter, 'package.json'), JSON.stringify({ bin: {} }));
      expect(() => finalizeResolvedAcpSpawn(spawn, options)).toThrow(/bin 定義に codex-acp がありません/);
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it.each(process.platform === 'win32' ? ['missing'] : ['missing', 'inaccessible'])(
    'reports the bin file error (%s) at validation and executable resolution', async (failure) => {
      const { fixtureRoot, coreDirectory, callerModuleUrl } = await createCorePackageFixture();
      const { packageName, binName } = ACP_PRESET_ADAPTER_PACKAGES.codex;
      const adapter = join(coreDirectory, 'node_modules', ...packageName.split('/'));
      const bin = join(adapter, 'bin.js');
      const spawn = { preset: 'codex' as const, command: binName, args: [] };
      const options = { fromModuleUrl: callerModuleUrl };
      try {
        await mkdir(adapter, { recursive: true });
        await writeFile(join(adapter, 'package.json'), JSON.stringify({ bin: { [binName]: 'bin.js' } }));
        if (failure === 'inaccessible') {
          await writeFile(bin, '');
          await chmod(bin, 0o644);
        }
        const expected = failure === 'missing' ? /実行可能性の確認[\s\S]*ENOENT/ : /実行可能性の確認[\s\S]*EACCES/;
        expect(() => finalizeResolvedAcpSpawn(spawn, options)).toThrow(expected);
        expect(() => resolveAcpSpawnExecutable(spawn, options)).toThrow(expected);
      } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
      }
    },
  );
});
