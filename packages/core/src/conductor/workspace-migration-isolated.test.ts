import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { clearTimeout, setTimeout } from 'node:timers';
import { afterEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const eventPrefix = 'WORKSPACE_MIGRATION_EVENT ';
const executionDeadlineMs = 20_000;
const exitDeadlineMs = 2_000;
const cleanupDeadlineMs = 3_000;
const parentTimeoutMs = 40_000;

type Event = { type: string; detail?: string; rootExists?: boolean };
type Exit = { code: number | null; signal: NodeJS.Signals | null; startError?: string };
type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;
type Active = { child: ChildProcess; root: string; finished: Promise<void> };
const active = new Set<Active>();

async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: number | NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, ms);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// If Vitest itself interrupts a parent test, do not leave its child behind.
afterEach(async () => {
  const running = [...active];
  for (const item of running) {
    try { item.child.kill('SIGKILL'); } catch { /* wait for the existing exit notification */ }
  }
  if (running.length && !await within(Promise.all(running.map((item) => item.finished)), 5_000)) {
    throw new Error(`Workspace migration child could not be recovered; roots retained: ${running.map((item) => item.root).join(', ')}`);
  }
}, 6_000);

interface RunOptions {
  scenario: 'false' | 'true';
  mode?: string;
  executionMs?: number;
  exitMs?: number;
  spawnChild?: Spawn;
  removeRoot?: (path: string) => Promise<void>;
}

async function runCase(options: RunOptions) {
  const started = performance.now();
  const deadline = options.executionMs ?? executionDeadlineMs;
  let allocated: string | undefined;
  const prepare = (async () => {
    allocated = await mkdtemp(join(tmpdir(), 'ensemble-workspace-migration-'));
    await Promise.all([mkdir(join(allocated, 'repo')), mkdir(join(allocated, 'home'))]);
    return allocated;
  })();
  let root: string | undefined;
  let setupError: string | undefined;
  try {
    root = await within(prepare, deadline);
  } catch (error) {
    setupError = String(error);
  }
  if (!root) {
    // Preparation cannot spawn a child. If it settles late, remove only the
    // directory it created, without ever starting the session.
    void prepare.then((path) => rm(path, { recursive: true, force: true }), () =>
      allocated ? rm(allocated, { recursive: true, force: true }) : undefined).catch((error: unknown) => {
      console.error(`Workspace migration fixture root cleanup failed: ${allocated ?? '(not allocated)'}: ${String(error)}`);
    });
    return {
      root: allocated ?? '(not allocated)', events: [] as Event[], lifecycle: [] as string[], output: '',
      spawnError: setupError ?? 'fixture preparation deadline exceeded', cleanupError: undefined,
      exit: undefined, deadlineExceeded: !setupError, exitConfirmed: true, rootExistsAtExit: undefined,
    };
  }
  const events: Event[] = [];
  const lifecycle: string[] = [];
  let output = '';
  let lineBuffer = '';
  let child: ChildProcess;
  const env = { ...process.env };
  delete env.PI_CODING_AGENT_DIR;
  delete env.ENSEMBLE_PI_LEGACY_WORKER_HOME;
  delete env.ENSEMBLE_PI_WORKER_STORAGE_ROOT;
  delete env.ENSEMBLE_PI_WORKER_STORAGE_PARENT;
  Object.assign(env, {
    HOME: join(root, 'home'),
    ENSEMBLE_USER_ROOT: join(root, 'home', '.ensemble'),
    ENSEMBLE_WORKSPACE_MIGRATION_CHILD: '1',
    ENSEMBLE_WORKSPACE_MIGRATION_ROOT: root,
    ENSEMBLE_WORKSPACE_MIGRATION_SCENARIO: options.scenario,
    ENSEMBLE_WORKSPACE_MIGRATION_MODE: options.mode ?? 'normal',
    FORCE_COLOR: '0',
  });
  let spawnError: string | undefined;
  try {
    child = (options.spawnChild ?? spawn)(process.execPath, [
      vitest, 'run', '--pool=threads', '--maxWorkers=1',
      'test/fixtures/workspace-migration-child.test.ts',
    ], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    spawnError = String(error);
    const cleanup = (options.removeRoot ?? ((path) => rm(path, { recursive: true, force: true })))(root)
      .then(() => 'removed', (error: unknown) => String(error));
    const removed = await within(cleanup, cleanupDeadlineMs);
    const cleanupError = removed === 'removed' ? undefined : removed ?? 'root removal deadline exceeded';
    return { root, events, lifecycle, output, spawnError, cleanupError, exit: undefined, deadlineExceeded: false, exitConfirmed: true, rootExistsAtExit: undefined };
  }

  let finish!: () => void;
  const item: Active = { child, root, finished: new Promise<void>((resolve) => { finish = resolve; }) };
  active.add(item);
  let rootExistsAtExit: boolean | undefined;
  const exited = new Promise<Exit>((resolve) => {
    child.once('exit', (code, signal) => {
      rootExistsAtExit = existsSync(root);
      resolve({ code, signal });
    });
    child.once('error', (error) => {
      spawnError = String(error);
      if (child.pid === undefined) resolve({ code: null, signal: null, startError: spawnError });
    });
  });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    output += text;
    lineBuffer += text;
    const lines = lineBuffer.split('\n');
    lineBuffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith(eventPrefix)) continue;
      try { events.push({ ...JSON.parse(line.slice(eventPrefix.length)) as Event, rootExists: existsSync(root) }); } catch { /* keep raw output */ }
    }
  });
  let deadlineExceeded = false;
  let exit: Exit | undefined;
  let cleanupError: string | undefined;
  try {
    exit = await within(exited, Math.max(1, deadline - (performance.now() - started)));
    if (!exit) {
      deadlineExceeded = true;
      lifecycle.push('deadline');
      try { child.kill('SIGKILL'); } catch (error) { cleanupError = `child kill failed: ${String(error)}`; }
      exit = await within(exited, options.exitMs ?? exitDeadlineMs);
    }
    if (exit) {
      lifecycle.push('exit');
      await within(closed, 1_000);
      lifecycle.push('remove');
      const removal = (options.removeRoot ?? ((path) => rm(path, { recursive: true, force: true })))(root)
        .then(() => 'removed', (error: unknown) => `failed: ${String(error)}`);
      const result = await within(removal, cleanupDeadlineMs);
      if (result !== 'removed') cleanupError = [cleanupError, result ?? 'root removal deadline exceeded'].filter(Boolean).join('; ');
    }
    return { root, events, lifecycle, output, spawnError, cleanupError, exit, deadlineExceeded, exitConfirmed: Boolean(exit), rootExistsAtExit };
  } finally {
    active.delete(item);
    finish();
  }
}

function diagnostics(result: Awaited<ReturnType<typeof runCase>>): string {
  const first = result.events.find((event) => event.type === 'assertion-failed' || event.type === 'timeout');
  const cleanup = result.events.filter((event) => event.type === 'cleanup-failed');
  return [
    `first failure: ${first ? `${first.type}: ${first.detail}` : 'notification not received'}`,
    `execution deadline exceeded: ${result.deadlineExceeded}`,
    `exit confirmed: ${result.exitConfirmed}; exit: ${JSON.stringify(result.exit)}`,
    `spawn error: ${result.spawnError ?? 'none'}`,
    `cleanup errors: ${[...cleanup.map((event) => event.detail), result.cleanupError].filter(Boolean).join('; ') || 'none'}`,
    `root: ${result.root}`,
    `child output:\n${result.output}`,
  ].join('\n');
}

function expectSuccess(result: Awaited<ReturnType<typeof runCase>>): void {
  const passed = result.events.some((event) => event.type === 'case-passed');
  const cleanup = result.events.some((event) => event.type === 'cleanup-complete');
  const failed = result.events.some((event) => ['assertion-failed', 'timeout', 'cleanup-failed'].includes(event.type));
  expect(passed && cleanup && !failed && !result.deadlineExceeded && result.exitConfirmed && result.exit?.code === 0 && !result.cleanupError, diagnostics(result)).toBe(true);
}

it.each(['false', 'true'] as const)('protects workspace migration when cleanup fails: %s', async (scenario) => {
  expectSuccess(await runCase({ scenario }));
}, parentTimeoutMs);

it('waits for final save after close rejection and removes only after exit', async () => {
  const result = await runCase({ scenario: 'true', mode: 'delayed-final-save' });
  expectSuccess(result);
  const types = result.events.map((event) => event.type);
  expect(types.indexOf('save-start')).toBeGreaterThanOrEqual(0);
  expect(types.indexOf('save-end')).toBeGreaterThan(types.indexOf('save-start'));
  expect(types.indexOf('case-passed')).toBeGreaterThan(types.indexOf('save-end'));
  expect(result.events.filter((event) => event.type === 'save-start' || event.type === 'save-end').every((event) => event.rootExists)).toBe(true);
  expect(result.rootExistsAtExit).toBe(true);
  expect(result.lifecycle).toEqual(['exit', 'remove']);
}, parentTimeoutMs);

it('waits for a delayed save after an assertion fails', async () => {
  const result = await runCase({ scenario: 'false', mode: 'assertion-during-save' });
  const types = result.events.map((event) => event.type);
  expect(result.exitConfirmed, diagnostics(result)).toBe(true);
  expect(result.exit?.code).not.toBe(0);
  expect(types.indexOf('assertion-failed')).toBeGreaterThan(types.indexOf('save-start'));
  expect(types.indexOf('save-end')).toBeGreaterThan(types.indexOf('assertion-failed'));
  expect(types.indexOf('cleanup-complete')).toBeGreaterThan(types.indexOf('save-end'));
  expect(result.events.filter((event) => event.type === 'save-start' || event.type === 'save-end').every((event) => event.rootExists)).toBe(true);
  expect(result.rootExistsAtExit).toBe(true);
  expect(result.lifecycle).toEqual(['exit', 'remove']);
}, parentTimeoutMs);

it('reports assertion and cleanup errors without replacing either', async () => {
  const result = await runCase({
    scenario: 'false', mode: 'assertion-cleanup-fail',
    removeRoot: async () => { throw new Error('parent root removal failure'); },
  });
  expect(result.exitConfirmed).toBe(true);
  expect(result.exit?.code).not.toBe(0);
  expect(diagnostics(result)).toContain('fixture actual');
  expect(diagnostics(result)).toContain('fixture cleanup failure');
  expect(diagnostics(result)).toContain('parent root removal failure');
  expect(result.lifecycle).toEqual(['exit', 'remove']);
  await rm(result.root, { recursive: true, force: true });
}, parentTimeoutMs);

it('reports a child timeout and cleanup failure separately', async () => {
  const result = await runCase({ scenario: 'false', mode: 'timeout-cleanup-fail' });
  expect(result.exitConfirmed, diagnostics(result)).toBe(true);
  expect(result.exit?.code).not.toBe(0);
  expect(diagnostics(result)).toContain('timeout: child test timed out');
  expect(diagnostics(result)).toContain('fixture cleanup failure');
  expect(result.lifecycle).toEqual(['exit', 'remove']);
}, parentTimeoutMs);

it('preserves an assertion reported before forced termination', async () => {
  const result = await runCase({ scenario: 'false', mode: 'assertion-hang-teardown', executionMs: 10_000 });
  expect(result.deadlineExceeded).toBe(true);
  expect(result.exitConfirmed, diagnostics(result)).toBe(true);
  expect(diagnostics(result)).toContain('fixture actual');
  expect(diagnostics(result)).toContain('execution deadline exceeded: true');
  expect(result.rootExistsAtExit).toBe(true);
  expect(result.lifecycle).toEqual(['deadline', 'exit', 'remove']);
}, parentTimeoutMs);

it.each(['hang-startup', 'hang-teardown'])('bounds %s and confirms exit before removal', async (mode) => {
  const result = await runCase({ scenario: 'false', mode, executionMs: 10_000 });
  expect(result.events.some((event) => event.type === mode), diagnostics(result)).toBe(true);
  expect(result.deadlineExceeded).toBe(true);
  expect(result.exitConfirmed, diagnostics(result)).toBe(true);
  expect(result.rootExistsAtExit).toBe(true);
  expect(result.lifecycle).toEqual(['deadline', 'exit', 'remove']);
  expect(diagnostics(result)).toContain('notification not received');
}, parentTimeoutMs);

it('reports a spawn failure and removes the root without claiming a child ran', async () => {
  const result = await runCase({ scenario: 'false', spawnChild: () => { throw new Error('fixture spawn failure'); } });
  expect(result.spawnError).toContain('fixture spawn failure');
  expect(result.exit).toBeUndefined();
  expect(result.exitConfirmed).toBe(true);
  await expect(access(result.root)).rejects.toMatchObject({ code: 'ENOENT' });
}, parentTimeoutMs);

it('retains the root if exit cannot be confirmed without leaking a real child', async () => {
  const fake = Object.assign(new EventEmitter(), {
    pid: 12345, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true,
  }) as unknown as ChildProcess;
  const result = await runCase({ scenario: 'false', executionMs: 500, exitMs: 50, spawnChild: () => fake });
  expect(result.exitConfirmed).toBe(false);
  expect(result.deadlineExceeded).toBe(true);
  expect(result.lifecycle).toEqual(['deadline']);
  await expect(access(result.root)).resolves.toBeUndefined();
  fake.stdout?.destroy();
  fake.stderr?.destroy();
  await rm(result.root, { recursive: true, force: true });
  expectSuccess(await runCase({ scenario: 'false' }));
}, parentTimeoutMs);

it('isolates the next case even while an unconfirmed child is still running', async () => {
  let real: ChildProcess | undefined;
  let realExit: Promise<Exit> | undefined;
  let root: string | undefined;
  try {
    const result = await runCase({
      scenario: 'false', mode: 'hang-startup', executionMs: 8_000, exitMs: 50,
      spawnChild: (command, args, options) => {
        real = spawn(command, args, options);
        realExit = new Promise((resolve) => {
          real!.once('exit', (code, signal) => resolve({ code, signal }));
          real!.once('error', (error) => {
            if (real!.pid === undefined) resolve({ code: null, signal: null, startError: String(error) });
          });
        });
        // Withhold exit and ignore kill to exercise the unconfirmed branch. The
        // real process is explicitly killed and reaped in the finally block.
        return Object.assign(new EventEmitter(), {
          pid: real.pid, stdout: real.stdout, stderr: real.stderr, kill: () => true,
        }) as unknown as ChildProcess;
      },
    });
    root = result.root;
    expect(result.events.some((event) => event.type === 'hang-startup'), diagnostics(result)).toBe(true);
    expect(result.exitConfirmed).toBe(false);
    await expect(access(root)).resolves.toBeUndefined();
    expect(real?.exitCode).toBeNull();
    const next = await runCase({ scenario: 'false' });
    expect(next.root).not.toBe(root);
    expectSuccess(next);
  } finally {
    if (real && realExit) {
      real.kill('SIGKILL');
      const exited = await within(realExit, exitDeadlineMs);
      if (!exited) throw new Error(`Probe child exit unconfirmed; root retained: ${root}`);
      if (root) await rm(root, { recursive: true, force: true });
    }
  }
}, 55_000);
