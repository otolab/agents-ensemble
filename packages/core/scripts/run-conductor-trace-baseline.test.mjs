import { execFileSync } from 'node:child_process';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBaseline } from './run-conductor-trace-baseline.mjs';

const repo = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'conductor-trace-wrapper-tests-'));
const lock = execFileSync('git', ['show', '1cbbd89745f1051a1f947d5f209773c87f7d4396:pnpm-lock.yaml'], { cwd: repo });
const plainEnv = { ...process.env, HOME: root, XDG_CACHE_HOME: join(root, 'cache'), XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data') };
delete plainEnv.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT;
const dependencies = process.env.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT ?? join(root, 'baseline-dependencies');
if (!process.env.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT) {
  mkdirSync(join(dependencies, 'packages/core'), { recursive: true });
  writeFileSync(join(dependencies, 'pnpm-lock.yaml'), lock);
  symlinkSync(join(repo, 'node_modules'), join(dependencies, 'node_modules'), 'junction');
  symlinkSync(join(repo, 'packages/core/node_modules'), join(dependencies, 'packages/core/node_modules'), 'junction');
}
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
