import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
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

function sameFile(expected, actual, label, reference = 'baseline pnpm-lock.yaml') {
  let contents;
  try { contents = readFileSync(actual); } catch { throw new Error(`${label} missing: ${actual}`); }
  if (!expected.equals(contents)) throw new Error(`${label} does not match ${reference}: ${actual}`);
}

function within(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function requireLocalDirectory(root, path, label, repo, dependencyRoot) {
  let actual;
  try {
    rejectWorkspaceHops(path, repo, dependencyRoot);
    actual = realpathSync(path);
  } catch (error) {
    if (error instanceof Error && error.message === 'workspace link') {
      throw new Error(`${label} resolves through the current workspace: ${path}`);
    }
    throw new Error(`${label} dependencies are missing or invalid: ${path}`);
  }
  if (!within(root, actual)) throw new Error(`${label} resolves outside the historical dependency root: ${actual}`);
  return actual;
}

// Follow package links component by component so an intermediate link through
// the current workspace cannot be hidden by a final target in a shared store.
function rejectWorkspaceHops(path, repo, dependencyRoot) {
  let pending = resolve(path);
  for (let hops = 0; hops < 64; hops++) {
    let cursor = parse(pending).root;
    const parts = relative(cursor, pending).split(sep).filter(Boolean);
    let followed = false;
    for (let i = 0; i < parts.length; i++) {
      cursor = join(cursor, parts[i]);
      if (!lstatSync(cursor).isSymbolicLink()) continue;
      const target = resolve(dirname(cursor), readlinkSync(cursor));
      if (within(repo, target) && !within(dependencyRoot, target)) throw new Error('workspace link');
      pending = resolve(target, ...parts.slice(i + 1));
      followed = true;
      break;
    }
    if (!followed) return;
  }
  throw new Error('too many symbolic links');
}

// Check the baseline core importer, not arbitrary transitive packages. Package
// links may resolve to pnpm's shared store, but not through the current tree.
function checkCoreImporter(snapshot, repo, dependencyRoot, coreModules, baselineLock) {
  const manifestPath = 'packages/core/package.json';
  const manifestBytes = readFileSync(join(snapshot, manifestPath));
  sameFile(manifestBytes, join(dependencyRoot, manifestPath), 'core importer manifest', 'baseline core package.json');
  const manifest = JSON.parse(manifestBytes);
  const required = { ...manifest.dependencies, ...manifest.devDependencies };
  for (const [alias, specifier] of Object.entries({ ...required, ...manifest.optionalDependencies })) {
    const path = join(coreModules, alias);
    if (!(alias in required) && !existsSync(path)) continue;
    // Scoped parent directories are part of the importer, not package links.
    requireLocalDirectory(coreModules, dirname(path), `${alias} importer directory`, repo, dependencyRoot);
    let actual, metadata;
    try {
      rejectWorkspaceHops(path, repo, dependencyRoot);
      actual = realpathSync(path);
      if (within(repo, actual) && !within(dependencyRoot, actual)) throw new Error('workspace target');
      metadata = JSON.parse(readFileSync(join(actual, 'package.json'), 'utf8'));
    } catch (error) {
      throw new Error(`Baseline core dependency ${alias} is missing, invalid, or resolves via the current workspace: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = /^(?:npm:((?:@[^/]+\/)?[^@]+)@)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(specifier);
    if (!parsed) throw new Error(`Unsupported baseline dependency specifier for ${alias}: ${specifier}`);
    const name = parsed[1] || alias;
    if (metadata.name !== name || metadata.version !== parsed[2]) {
      throw new Error(`Baseline core dependency ${alias} resolves to ${metadata.name}@${metadata.version}, expected ${name}@${parsed[2]}.`);
    }
  }

  // Vitest is the only external direct import of the historical suite. Its
  // lock importer includes a peer context: another 3.2.4 installation can
  // have the same package version but resolve a different toolchain.
  const lock = baselineLock.toString('utf8');
  const importer = /\n  packages\/core:\n([\s\S]*?)(?=\n  [^ \n]|$)/.exec(lock)?.[1];
  const vitestKey = importer && /\n      vitest:\n        specifier: [^\n]+\n        version: ([^\n]+)/.exec(importer)?.[1];
  const snapshotBlock = vitestKey && lock.split(`\n  vitest@${vitestKey}:\n`)[1]?.split(/\n  (?=\S)/)[0];
  const viteVersion = snapshotBlock && /\n      vite: ([^\s(]+)/.exec(snapshotBlock)?.[1];
  const peers = Object.fromEntries(['@types/node', 'jiti', 'tsx', 'yaml'].map(name => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [name, vitestKey && new RegExp(`\\(${escaped}@([^()]+)\\)`).exec(vitestKey)?.[1]];
  }));
  if (!vitestKey || !viteVersion || Object.values(peers).some(version => !version)) {
    throw new Error('Baseline lock is missing the expected core Vitest importer and peer context.');
  }
  try {
    const vitestRequire = createRequire(realpathSync(join(coreModules, 'vitest/vitest.mjs')));
    const viteManifest = vitestRequire.resolve('vite/package.json');
    const vite = JSON.parse(readFileSync(viteManifest, 'utf8'));
    if (vite.name !== 'vite' || vite.version !== viteVersion) throw new Error(`vite resolves to ${vite.name}@${vite.version}, expected vite@${viteVersion}`);
    const viteRequire = createRequire(viteManifest);
    for (const [name, expected] of Object.entries(peers)) {
      const resolvers = name === '@types/node' ? [vitestRequire, viteRequire] : [viteRequire];
      for (const resolver of resolvers) {
        const actual = JSON.parse(readFileSync(resolver.resolve(`${name}/package.json`), 'utf8'));
        if (actual.name !== name || actual.version !== expected) throw new Error(`${name} resolves to ${actual.name}@${actual.version}, expected ${name}@${expected}`);
      }
    }
  } catch (error) {
    throw new Error(`Baseline Vitest peer context does not match the core importer: ${error instanceof Error ? error.message : String(error)}`);
  }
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
    const modules = requireLocalDirectory(dependencyRoot, join(dependencyRoot, 'node_modules'), 'workspace node_modules', repo, dependencyRoot);
    requireLocalDirectory(dependencyRoot, join(modules, '.pnpm'), 'pnpm virtual store', repo, dependencyRoot);
    sameFile(baselineLock, join(modules, '.pnpm/lock.yaml'), 'installed pnpm lockfile');
    const coreModules = requireLocalDirectory(dependencyRoot, join(dependencyRoot, 'packages/core/node_modules'), 'core node_modules', repo, dependencyRoot);
    checkCoreImporter(snapshot, repo, dependencyRoot, coreModules, baselineLock);
    const vitest = join(coreModules, 'vitest/vitest.mjs');
    if (!existsSync(vitest)) throw new Error('Installed baseline dependencies are missing, including core Vitest; prepare them separately.');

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
