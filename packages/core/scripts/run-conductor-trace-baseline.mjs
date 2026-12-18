import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const files = [
  'packages/core/src/conductor/transition-core/conductor-transition-core.ts',
  'packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts',
  'packages/core/src/conductor/transition-core/boundary-value.ts',
  'packages/core/src/conductor/transition-core/index.ts',
  'packages/core/test/conductor-trace/trace-replay.ts',
  'packages/core/test/conductor-trace/trace-identities.ts',
  'packages/core/test/conductor-trace/trace-inbox-budget.ts',
];

/** Check before loading any frozen TS, including syntactically broken changes. */
function checkFrozenSource() {
  const manifest = JSON.parse(readFileSync(join(root, 'formal/lean/fixtures/conductor/manifest.json'), 'utf8'));
  if (manifest.version !== 1 || manifest.sourceCommit !== '266ff40a30b9e667baf3a7c6e3e961ff0050d66f' ||
      manifest.contractCommit !== 'd9dd044626654e0b6f85aa8cf69b6c2b8926db7b' ||
      !manifest.sha256 || Object.keys(manifest.sha256).length !== files.length) throw new Error('invalid manifest');
  for (const path of files) {
    const hash = createHash('sha256').update(readFileSync(join(root, path))).digest('hex');
    if (manifest.sha256[path] !== hash) throw new Error(`source drift: ${path}`);
  }
}

export function runTrace(env = process.env, cwd = process.cwd()) {
  checkFrozenSource();
  const leanBin = env.CONDUCTOR_TRACE_LEAN_BIN || join(homedir(), '.elan/toolchains/leanprover--lean4---v4.36.0/bin');
  const lake = join(leanBin, process.platform === 'win32' ? 'lake.exe' : 'lake');
  const lean = join(leanBin, process.platform === 'win32' ? 'lean.exe' : 'lean');
  if (!existsSync(lake) || !existsSync(lean)) throw new Error(`Lean / Lake not installed in ${leanBin}`);
  const vitest = join(root, 'packages/core/node_modules/vitest/vitest.mjs');
  if (!existsSync(vitest)) throw new Error('Vitest is not installed in packages/core/node_modules');
  const tmpRoot = join(root, '.tmp');
  mkdirSync(tmpRoot, { recursive: true });
  const scratch = mkdtempSync(join(tmpRoot, 'conductor-trace-'));
  try {
    const report = join(scratch, 'trace.json');
    const tests = join(scratch, 'tests.json');
    const childEnv = { ...env, HOME: scratch, XDG_CACHE_HOME: scratch, XDG_CONFIG_HOME: scratch,
      TMPDIR: scratch, TEMP: scratch, TMP: scratch, PATH: [leanBin, dirname(process.execPath), env.PATH || ''].join(delimiter),
      CONDUCTOR_TRACE_REPORT: report };
    const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'test/conductor-trace/vitest.config.ts',
      '--configLoader=runner', '--reporter=default', '--reporter=json', `--outputFile.json=${tests}`],
    { cwd: join(root, 'packages/core'), env: childEnv, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error || result.status !== 0) throw new Error(`trace suite failed: ${result.error?.message ?? result.status}`);
    const summary = JSON.parse(readFileSync(tests, 'utf8'));
    const trace = JSON.parse(readFileSync(report, 'utf8'));
    const fixture = JSON.parse(readFileSync(join(root, 'formal/lean/fixtures/conductor/traces.json'), 'utf8'));
    const expected = fixture.cases.reduce((total, c) => total + c.steps.length, 0);
    if (!summary.success || summary.numPendingTests !== 0 || summary.numPassedTests !== summary.numTotalTests ||
        summary.numTotalTests < 1 || trace.version !== 1 || !Array.isArray(trace.rows) || trace.rows.length !== expected ||
        trace.rows.some(row => !['equal', 'different', 'unsupported', 'unmapped'].includes(row.comparison))) {
      throw new Error('trace suite or Lean comparison incomplete / skipped');
    }
    if (env.CONDUCTOR_TRACE_REPORT) {
      const destination = isAbsolute(env.CONDUCTOR_TRACE_REPORT) ? env.CONDUCTOR_TRACE_REPORT : resolve(cwd, env.CONDUCTOR_TRACE_REPORT);
      writeFileSync(destination, readFileSync(report));
      console.log(`Trace report: ${destination}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { runTrace(); }
  catch (error) { console.error(`conductor-trace: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
}
