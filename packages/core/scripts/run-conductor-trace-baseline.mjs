import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINE = '1cbbd89745f1051a1f947d5f209773c87f7d4396';
const LEAN_VERSION = '4.36.0';
const defaultRepo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function run(command, args, options) {
  const result = spawnSync(command, args, { ...options, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed (${result.status ?? 'not started'}): ${result.error?.message ?? result.stderr ?? ''}`);
  }
  return result.stdout;
}

function sameFile(expected, actual, label) {
  let contents;
  try { contents = readFileSync(actual); } catch { throw new Error(`${label} missing: ${actual}`); }
  if (!expected.equals(contents)) throw new Error(`${label} does not match baseline pnpm-lock.yaml: ${actual}`);
}

/** Test-only hooks are passed directly, never read from the environment or CLI. */
export function runBaseline({ repo = defaultRepo, env = process.env, cwd = env.INIT_CWD || process.cwd(), beforeSuite } = {}) {
  repo = realpathSync(repo);
  const scratch = mkdtempSync(join(tmpdir(), 'conductor-trace-baseline-'));
  const snapshot = join(scratch, 'snapshot');
  const archive = join(scratch, 'baseline.tar');
  mkdirSync(snapshot);
  try {
    try { run('git', ['cat-file', '-e', `${BASELINE}^{commit}`], { cwd: repo, env }); }
    catch { throw new Error(`Baseline commit ${BASELINE} is unavailable in this repository (possibly a shallow clone); obtain that history before running.`); }
    run('git', ['archive', `--output=${archive}`, BASELINE], { cwd: repo, env });
    run('tar', ['-xf', archive, '-C', snapshot], { cwd: repo, env });

    // The current workspace may have moved past #899's lockfile. An explicitly
    // prepared dependency root can supply the historical install, but both of
    // its locks must still match the archived baseline byte-for-byte.
    let dependencyRoot = repo;
    if (env.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT) {
      try { dependencyRoot = realpathSync(resolve(cwd, env.CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT)); }
      catch { throw new Error('Historical baseline dependency root is missing or inaccessible.'); }
    }
    const baselineLock = readFileSync(join(snapshot, 'pnpm-lock.yaml'));
    sameFile(baselineLock, join(dependencyRoot, 'pnpm-lock.yaml'), 'workspace lockfile');
    sameFile(baselineLock, join(dependencyRoot, 'node_modules/.pnpm/lock.yaml'), 'installed pnpm lockfile');
    const modules = join(dependencyRoot, 'node_modules');
    const coreModules = join(dependencyRoot, 'packages/core/node_modules');
    const vitest = join(coreModules, 'vitest/vitest.mjs');
    if (!existsSync(modules) || !existsSync(coreModules) || !existsSync(vitest)) {
      throw new Error('Installed baseline dependencies are missing, including core Vitest; install them separately without running this command.');
    }
    let version;
    try { version = JSON.parse(readFileSync(join(coreModules, 'vitest/package.json'), 'utf8')).version; }
    catch { throw new Error('Installed core Vitest package metadata is missing or invalid.'); }
    const pinnedVersion = JSON.parse(readFileSync(join(snapshot, 'packages/core/package.json'), 'utf8')).devDependencies.vitest;
    if (version !== pinnedVersion) throw new Error(`Installed Vitest ${version} does not match baseline ${pinnedVersion}.`);

    // Run the installed toolchain binaries directly: never invoke elan's auto-installing proxy.
    const elanHome = env.ELAN_HOME || join(env.HOME || homedir(), '.elan');
    const leanBin = resolve(env.CONDUCTOR_TRACE_LEAN_BIN || join(elanHome, 'toolchains', `leanprover--lean4---v${LEAN_VERSION}`, 'bin'));
    const exe = process.platform === 'win32' ? '.exe' : '';
    for (const name of ['lake', 'lean']) {
      const path = join(leanBin, name + exe);
      if (!existsSync(path)) throw new Error(`Baseline Lean ${LEAN_VERSION} dependency missing: ${path}; set CONDUCTOR_TRACE_LEAN_BIN to its installed bin directory.`);
      if (/^elan(?:-init)?(?:\.exe)?$/i.test(realpathSync(path).split(/[\\/]/).at(-1))) {
        throw new Error(`Refusing elan proxy ${path}; provide installed toolchain binaries, not an auto-installing proxy.`);
      }
    }
    const home = join(scratch, 'home');
    const cache = join(scratch, 'cache');
    const config = join(scratch, 'config');
    const data = join(scratch, 'data');
    const temp = join(scratch, 'tmp');
    for (const dir of [home, cache, config, data, temp]) mkdirSync(dir);
    const childEnv = { ...env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data,
      TMPDIR: temp, TMP: temp, TEMP: temp, PATH: `${leanBin}${delimiter}${env.PATH || ''}` };
    for (const name of ['ELAN_HOME', 'ELAN_TOOLCHAIN', 'LEAN_PATH', 'LEAN_SRC_PATH', 'LEAN_SYSROOT', 'NODE_OPTIONS']) delete childEnv[name];
    const versionOutput = run(join(leanBin, 'lake' + exe), ['--version'], { cwd: snapshot, env: childEnv });
    if (!versionOutput.includes(`Lean version ${LEAN_VERSION}`)) throw new Error(`Installed Lake is not the baseline Lean ${LEAN_VERSION} toolchain: ${versionOutput.trim()}`);
    const leanOutput = run(join(leanBin, 'lean' + exe), ['--version'], { cwd: snapshot, env: childEnv });
    if (!leanOutput.includes(`version ${LEAN_VERSION}`)) throw new Error(`Installed Lean is not baseline ${LEAN_VERSION}: ${leanOutput.trim()}`);

    symlinkSync(modules, join(snapshot, 'node_modules'), 'junction');
    symlinkSync(coreModules, join(snapshot, 'packages/core/node_modules'), 'junction');
    const report = join(scratch, 'trace-report.json');
    const testResults = join(scratch, 'vitest-report.json');
    childEnv.CONDUCTOR_TRACE_REPORT = report;
    beforeSuite?.({ snapshot, scratch, childEnv });
    const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'test/conductor-trace/vitest.config.ts', '--configLoader=runner', '--reporter=default', '--reporter=json', `--outputFile.json=${testResults}`], {
      cwd: join(snapshot, 'packages/core'), env: childEnv, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error || result.status !== 0) {
      const details = result.error?.message ?? `${result.stdout || ''}\n${result.stderr || ''}`.slice(-12000);
      throw new Error(`Baseline trace suite failed (${result.status ?? 'not started'}): ${details}`);
    }
    let tests, trace;
    try { tests = JSON.parse(readFileSync(testResults, 'utf8')); trace = JSON.parse(readFileSync(report, 'utf8')); }
    catch { throw new Error('Baseline suite did not produce its test and Lean comparison reports.'); }
    if (tests.numTotalTests !== 4 || tests.numPassedTests !== 4 || tests.numPendingTests !== 0 || tests.numFailedTests !== 0 || !tests.success) {
      throw new Error('Baseline suite did not execute and pass all four tests; skipped tests are not success.');
    }
    const fixture = JSON.parse(readFileSync(join(snapshot, 'formal/lean/fixtures/conductor/traces.json'), 'utf8'));
    const expectedRows = fixture.cases.reduce((total, item) => total + item.steps.length, 0);
    if (trace.version !== 1 || !Array.isArray(trace.rows) || trace.rows.length !== expectedRows ||
        trace.rows.some(row => !['equal', 'different', 'unsupported', 'unmapped'].includes(row.comparison))) {
      throw new Error('Baseline Lean comparison was incomplete or skipped; that is not success.');
    }
    const requested = env.CONDUCTOR_TRACE_REPORT;
    if (requested) {
      const destination = isAbsolute(requested) ? requested : resolve(cwd, requested);
      writeFileSync(destination, readFileSync(report));
      console.log(`Historical baseline report: ${destination}`);
    }
    console.log('Historical #899 fixed-point suite passed; this does not validate the current tree or #956 wire.');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { runBaseline(); }
  catch (error) { console.error(`conductor-trace baseline: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
}
