import { execFileSync } from 'node:child_process';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBaseline } from './run-conductor-trace-baseline.mjs';

const repo = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'conductor-trace-wrapper-tests-'));
const lock = execFileSync('git', ['show', '1cbbd89745f1051a1f947d5f209773c87f7d4396:pnpm-lock.yaml'], { cwd: repo });
const coreManifest = execFileSync('git', ['show', '1cbbd89745f1051a1f947d5f209773c87f7d4396:packages/core/package.json'], { cwd: repo });
const plainEnv = { ...process.env, HOME: root, XDG_CACHE_HOME: join(root, 'cache'), XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data') };
delete plainEnv.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT;
const dependencies = process.env.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT ?? repo;
const env = { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: dependencies };
after(() => rmSync(root, { recursive: true, force: true }));

function quietRun(options) {
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  let output = '';
  process.stdout.write = (chunk) => { output += String(chunk); return true; };
  process.stderr.write = (chunk) => { output += String(chunk); return true; };
  try { runBaseline(options); return output; }
  finally { process.stdout.write = stdout; process.stderr.write = stderr; }
}

function emptyRepo() {
  const dir = mkdtempSync(join(root, 'empty-repo-'));
  execFileSync('git', ['init', '--quiet', dir], { env, stdio: 'pipe' });
  return dir;
}

function cloneRepo() {
  const parent = mkdtempSync(join(root, 'repo-'));
  const dir = join(parent, 'clone');
  execFileSync('git', ['clone', '--shared', '--no-checkout', '--quiet', repo, dir], { env, stdio: 'pipe' });
  return dir;
}

function installLocks(dir, installed = lock) {
  mkdirSync(join(dir, 'node_modules/.pnpm'), { recursive: true });
  writeFileSync(join(dir, 'pnpm-lock.yaml'), lock);
  if (installed !== undefined) writeFileSync(join(dir, 'node_modules/.pnpm/lock.yaml'), installed);
}

function installCoreManifest(dir) {
  mkdirSync(join(dir, 'packages/core'), { recursive: true });
  writeFileSync(join(dir, 'packages/core/package.json'), coreManifest);
}

function linkCorePackages(dir) {
  installCoreManifest(dir);
  const manifest = JSON.parse(coreManifest);
  const modules = join(dir, 'packages/core/node_modules');
  mkdirSync(modules, { recursive: true });
  for (const alias of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies })) {
    const source = join(dependencies, 'packages/core/node_modules', alias);
    let target;
    try { target = realpathSync(source); } catch {
      if (alias in manifest.optionalDependencies) continue;
      throw new Error(`Test requires a prepared historical dependency root: ${source}`);
    }
    const destination = join(modules, alias);
    mkdirSync(dirname(destination), { recursive: true });
    symlinkSync(target, destination, 'dir');
  }
}

test('fails explicitly if the baseline commit is absent', () => {
  const dir = emptyRepo();
  assert.throws(() => quietRun({ repo: dir, env }), /Baseline commit .* unavailable.*shallow clone/);
});

test('rejects workspace and installed lock mismatch and missing installed lock', () => {
  const workspace = cloneRepo();
  installLocks(workspace);
  writeFileSync(join(workspace, 'pnpm-lock.yaml'), 'not the baseline');
  assert.throws(() => quietRun({ repo: workspace, env: plainEnv }), /workspace lockfile does not match baseline/);
  assert.throws(() => quietRun({ repo, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: workspace } }), /workspace lockfile does not match baseline/);
  const installed = cloneRepo();
  installLocks(installed, Buffer.from('not the baseline'));
  assert.throws(() => quietRun({ repo: installed, env: plainEnv }), /installed pnpm lockfile does not match baseline/);
  assert.throws(() => quietRun({ repo, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: installed } }), /installed pnpm lockfile does not match baseline/);
  const missing = cloneRepo();
  mkdirSync(join(missing, 'node_modules/.pnpm'), { recursive: true });
  writeFileSync(join(missing, 'pnpm-lock.yaml'), lock);
  assert.throws(() => quietRun({ repo: missing, env: plainEnv }), /installed pnpm lockfile missing/);
  assert.throws(() => quietRun({ repo, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: join(root, 'missing-root') } }), /dependency root is missing/);
});

test('rejects missing installed dependencies and missing Lean rather than skipping', () => {
  const missing = cloneRepo();
  installLocks(missing);
  assert.throws(() => quietRun({ repo: missing, env: plainEnv }), /dependencies are missing/);
  assert.throws(() => quietRun({ repo, env: { ...env, CONDUCTOR_TRACE_LEAN_BIN: join(root, 'missing-lean') } }), /Lean 4\.36\.0 dependency missing/);
});

test('rejects copied baseline locks that point the whole core importer into the current workspace', () => {
  const fake = cloneRepo();
  installLocks(fake);
  installCoreManifest(fake);
  symlinkSync(join(repo, 'packages/core/node_modules'), join(fake, 'packages/core/node_modules'), 'junction');
  assert.throws(() => quietRun({ repo, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: fake } }), /core node_modules resolves through the current workspace/);
});

test('rejects workspace node_modules and virtual store escapes', () => {
  const modules = cloneRepo();
  writeFileSync(join(modules, 'pnpm-lock.yaml'), lock);
  symlinkSync(join(repo, 'node_modules'), join(modules, 'node_modules'), 'junction');
  assert.throws(() => quietRun({ repo, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: modules } }), /workspace node_modules resolves through the current workspace/);
  const virtual = cloneRepo();
  mkdirSync(join(virtual, 'node_modules'), { recursive: true });
  writeFileSync(join(virtual, 'pnpm-lock.yaml'), lock);
  symlinkSync(join(repo, 'node_modules/.pnpm'), join(virtual, 'node_modules/.pnpm'), 'junction');
  assert.throws(() => quietRun({ repo, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: virtual } }), /pnpm virtual store resolves through the current workspace/);
});

test('rejects importer directory hops through the workspace even when they return to the historical root', () => {
  const workspace = cloneRepo();
  const paths = [
    ['node_modules', 'workspace node_modules'],
    ['node_modules/.pnpm', 'pnpm virtual store'],
    ['packages/core/node_modules', 'core node_modules'],
    ['packages/core/node_modules/@cursor', '@cursor/sdk importer directory'],
  ];
  for (const [i, [path, label]] of paths.entries()) {
    const fake = cloneRepo();
    installLocks(fake);
    linkCorePackages(fake);
    const original = join(fake, path);
    const actual = `${original}-actual`;
    renameSync(original, actual);
    const hop = join(workspace, `hop-${i}`);
    symlinkSync(actual, hop, 'junction');
    symlinkSync(hop, original, 'junction');
    assert.throws(
      () => quietRun({ repo: workspace, env: { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: fake } }),
      error => error instanceof Error && error.message.startsWith(`${label} resolves through the current workspace:`),
    );
  }
});

test('accepts importer directory links that remain within the historical root', () => {
  const workspace = cloneRepo();
  const fake = cloneRepo();
  installLocks(fake);
  linkCorePackages(fake);
  for (const path of ['node_modules/.pnpm', 'packages/core/node_modules', 'packages/core/node_modules/@cursor']) {
    const original = join(fake, path);
    const actual = `${original}-actual`;
    renameSync(original, actual);
    symlinkSync(actual, original, 'junction');
  }
  assert.throws(
    () => quietRun({ repo: workspace, env: { ...env, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: fake },
      beforeSuite: () => { throw new Error('preflight accepted local directory links'); } }),
    /preflight accepted local directory links/,
  );
});

test('rejects wrong importer manifest, missing direct dependency, wrong alias and workspace package hop', () => {
  const fake = cloneRepo();
  installLocks(fake);
  linkCorePackages(fake);
  const fakeEnv = { ...plainEnv, CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT: fake };
  const manifest = join(fake, 'packages/core/package.json');
  appendFileSync(manifest, '\n');
  assert.throws(() => quietRun({ repo, env: fakeEnv }), /core importer manifest does not match/);
  writeFileSync(manifest, coreManifest);
  const modules = join(fake, 'packages/core/node_modules');
  const yaml = join(modules, 'js-yaml');
  const yamlTarget = realpathSync(yaml);
  rmSync(yaml);
  assert.throws(() => quietRun({ repo, env: fakeEnv }), /dependency js-yaml is missing/);
  symlinkSync(yamlTarget, yaml);
  const builtin = join(modules, 'pi-acp-builtin');
  const builtinTarget = realpathSync(builtin);
  rmSync(builtin);
  symlinkSync(realpathSync(join(modules, 'pi-acp')), builtin);
  assert.throws(() => quietRun({ repo, env: fakeEnv }), /pi-acp-builtin resolves to pi-acp@0\.0\.33, expected pi-acp@0\.0\.35/);
  rmSync(builtin); symlinkSync(builtinTarget, builtin);
  const vitest = join(modules, 'vitest');
  rmSync(vitest); symlinkSync(join(repo, 'packages/core/node_modules/vitest'), vitest);
  assert.throws(() => quietRun({ repo, env: fakeEnv }), /dependency vitest .*resolves via the current workspace/);
  const intermediate = join(fake, 'indirect-vitest');
  symlinkSync(join(repo, 'packages/core/node_modules/vitest'), intermediate);
  rmSync(vitest); symlinkSync(intermediate, vitest);
  assert.throws(() => quietRun({ repo, env: fakeEnv }), /dependency vitest .*resolves via the current workspace/);
  // A different Vitest 3.2.4 is not enough: its actual tool peer context
  // must agree with the core importer in the baseline lock.
  rmSync(vitest);
  const stubModules = join(fake, 'other-tool/node_modules');
  for (const [name, version] of [['vitest', '3.2.4'], ['vite', '7.3.6'], ['@types/node', '0.0.0']]) {
    const dir = join(stubModules, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
  }
  writeFileSync(join(stubModules, 'vitest/vitest.mjs'), '');
  symlinkSync(join(stubModules, 'vitest'), vitest);
  assert.throws(() => quietRun({ repo, env: fakeEnv }), /Vitest peer context does not match.*@types\/node resolves to @types\/node@0\.0\.0, expected @types\/node@26\.6\.4/);
});

test('runs the historical suite and resolves relative report paths from invocation cwd', () => {
  const invocation = mkdtempSync(join(root, 'invocation-'));
  const output = quietRun({ repo, env: { ...env, INIT_CWD: invocation, CONDUCTOR_TRACE_REPORT: 'trace.json' } });
  const report = JSON.parse(readFileSync(join(invocation, 'trace.json'), 'utf8'));
  assert.equal(report.rows.length, 29);
  assert.ok(report.rows.every(row => row.comparison !== 'lean-unavailable'));
  assert.match(output, /4 tests/);
  assert.match(output, /does not validate the current tree or #956 wire/);
});

test('propagates the original manifest guard failure without treating drift as success', () => {
  assert.throws(() => quietRun({ repo, env, beforeSuite: ({ snapshot }) => {
    appendFileSync(join(snapshot, 'lakefile.toml'), '\n-- altered only in test scratch\n');
  } }), /source drift: lakefile\.toml/);
});

test('propagates a real lake build failure', () => {
  assert.throws(() => quietRun({ repo, env, beforeSuite: ({ snapshot }) => {
    // Leave every guarded source untouched but make Lake's build directory unusable.
    writeFileSync(join(snapshot, '.lake'), 'not a directory');
  } }), /lake build --wfail conductorTrace failed/);
});

test('rejects the baseline suite skip if lake disappears after preflight', () => {
  const emptyPath = mkdtempSync(join(root, 'empty-path-'));
  assert.throws(() => quietRun({ repo, env, beforeSuite: ({ childEnv }) => { childEnv.PATH = emptyPath; } }), /skipped tests are not success|comparison was incomplete or skipped/);
});
