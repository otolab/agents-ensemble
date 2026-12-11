import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createOperatorDispatchQueue, DEFAULT_OPERATOR_DISPATCH_SCHEDULING, type OperatorDispatchBatch, type OperatorDispatchQueue } from './operator-dispatch.js';
import { createOperatorWatchPool } from '../watch/operator-watch-pool.js';
import { resolveEnsemblePaths } from '@agents-ensemble/core';
import { retryOperatorWatchAcknowledgement } from '../watch/operator-watch-ack.js';
import { withWatchStateLock } from '../watch/watch-state-store.js';
import { createSchedulingEventWriter } from './operator-scheduling-events.js';
import { DatabaseSync } from 'node:sqlite';

type LifecycleDiagnostic = {
  waiting: string;
  lastCompleted: string;
  testEventLockHeld: boolean;
  queueCommit: 'not-reached' | 'entered' | 'returned-true' | 'returned-false' | 'threw';
  lastSchedulingEventWarning?: string;
};

function observeQueueCommit(queue: OperatorDispatchQueue, diagnostic: LifecycleDiagnostic, target: () => OperatorDispatchBatch | undefined) {
  const original = queue.commitBatch;
  return vi.spyOn(queue, 'commitBatch').mockImplementation(function (this: OperatorDispatchQueue, batch, finalize) {
    if (batch !== target()) return original.call(this, batch, finalize);
    diagnostic.queueCommit = 'entered';
    try {
      const result = original.call(this, batch, finalize);
      // Returning before the timer callback does not rule out delay in this synchronous call.
      diagnostic.queueCommit = result ? 'returned-true' : 'returned-false';
      return result;
    } catch (error) {
      diagnostic.queueCommit = 'threw';
      throw error;
    }
  });
}

function recordSchedulingWarning(diagnostic: LifecycleDiagnostic, message: string) {
  if (message.startsWith('scheduling event ')) {
    diagnostic.lastSchedulingEventWarning = message.slice(0, 200).replace(/[\x00-\x1f\x7f]/g, ' ');
  }
}

function createLifecycleWatchdog(diagnostic: LifecycleDiagnostic) {
  let timer!: ReturnType<typeof setTimeout>;
  const started = performance.now();
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const elapsed = Math.round(performance.now() - started);
      // No notification received does not establish that the writer is alive or healthy.
      reject(new Error(`state lifecycle did not complete before 400ms watchdog; diagnostic: elapsed=${elapsed}ms, waiting=${diagnostic.waiting}, lastCompleted=${diagnostic.lastCompleted}, testEventLock=${diagnostic.testEventLockHeld ? 'held' : 'not held'}, queueCommit=${diagnostic.queueCommit}, lastSchedulingEventWarning=${diagnostic.lastSchedulingEventWarning ?? 'none received'}`));
    }, 400);
  });
  return { timeout, clear: () => clearTimeout(timer) };
}

describe('scheduling event persistence', () => {
  it('captures watchdog diagnostics at timeout and clears its timer', async () => {
    const diagnostic: LifecycleDiagnostic = { waiting: 'enqueue', lastCompleted: 'none', testEventLockHeld: true, queueCommit: 'not-reached' };
    const setTimer = vi.spyOn(globalThis, 'setTimeout');
    const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
    const log = vi.spyOn(console, 'log');
    const errorLog = vi.spyOn(console, 'error');
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const race = async (lifecycle: Promise<void>) => {
      const watchdog = createLifecycleWatchdog(diagnostic);
      try { await Promise.race([lifecycle, watchdog.timeout]); }
      finally { watchdog.clear(); }
    };
    try {
      const success = race(Promise.resolve());
      const successTimer = setTimer.mock.results.at(-1)?.value;
      await success;
      expect(clearTimer).toHaveBeenCalledWith(successTimer);
      expect(log).not.toHaveBeenCalled();
      expect(errorLog).not.toHaveBeenCalled();

      const timeout = race(pending);
      const timeoutTimer = setTimer.mock.results.at(-1)?.value;
      diagnostic.waiting = 'commit';
      diagnostic.lastCompleted = 'select';
      const failure = await timeout.catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      const message = (failure as Error).message;
      expect(message).toMatch(/elapsed=\d+ms, waiting=commit, lastCompleted=select, testEventLock=held, queueCommit=not-reached/);
      expect(message).toContain('lastSchedulingEventWarning=none received');
      expect(clearTimer).toHaveBeenCalledWith(timeoutTimer);
      diagnostic.queueCommit = 'returned-true';
      diagnostic.waiting = 'none';
      diagnostic.testEventLockHeld = false;
      recordSchedulingWarning(diagnostic, 'scheduling event writer failed: old');
      recordSchedulingWarning(diagnostic, `scheduling event writer failed: new\n${'x'.repeat(300)}`);
      expect((failure as Error).message).toBe(message);

      const warningTimeout = race(pending);
      const warningTimer = setTimer.mock.results.at(-1)?.value;
      const warningFailure = await warningTimeout.catch((error: unknown) => error);
      expect(warningFailure).toBeInstanceOf(Error);
      expect((warningFailure as Error).message).toContain('queueCommit=returned-true');
      expect((warningFailure as Error).message).toContain('lastSchedulingEventWarning=scheduling event writer failed: new ');
      expect((warningFailure as Error).message).not.toContain('old');
      expect((warningFailure as Error).message).not.toContain('\n');
      expect(diagnostic.lastSchedulingEventWarning).toHaveLength(200);
      expect(clearTimer).toHaveBeenCalledWith(warningTimer);
    } finally {
      finish();
      await pending;
      setTimer.mockRestore(); clearTimer.mockRestore(); log.mockRestore(); errorLog.mockRestore();
    }
  });
  it('observes only the selected batch without changing queue calls', () => {
    const diagnostic: LifecycleDiagnostic = { waiting: 'commit', lastCompleted: 'select', testEventLockHeld: true, queueCommit: 'not-reached' };
    const fixture = createOperatorDispatchQueue();
    fixture.enqueueUser('target');
    const target = fixture.selectBatch({ continuationConsumed: false })!;
    const other = { ...target };
    const finalize = vi.fn();
    let result = true;
    let failure: Error | undefined;
    const calls: { context: OperatorDispatchQueue; batch: OperatorDispatchBatch; callback?: () => void }[] = [];
    const original = function (this: OperatorDispatchQueue, batch: OperatorDispatchBatch, callback?: () => void) {
      calls.push({ context: this, batch, callback });
      if (failure) throw failure;
      callback?.();
      return result;
    };
    const queue = { commitBatch: original } as unknown as OperatorDispatchQueue;
    const spy = observeQueueCommit(queue, diagnostic, () => target);
    try {
      expect(queue.commitBatch(other, finalize)).toBe(true);
      expect(diagnostic.queueCommit).toBe('not-reached');
      expect(queue.commitBatch(target, finalize)).toBe(true);
      expect(diagnostic.queueCommit).toBe('returned-true');
      result = false;
      expect(queue.commitBatch(target, finalize)).toBe(false);
      expect(diagnostic.queueCommit).toBe('returned-false');
      failure = new Error('original failure');
      let caught: unknown;
      try { queue.commitBatch(target, finalize); } catch (error) { caught = error; }
      expect(caught).toBe(failure);
      expect(diagnostic.queueCommit).toBe('threw');
      expect(spy).toHaveBeenCalledTimes(4);
      expect(calls.map((call) => call.context)).toEqual([queue, queue, queue, queue]);
      expect(calls[0]!.batch).toBe(other);
      for (const call of calls.slice(1)) expect(call.batch).toBe(target);
      for (const call of calls) expect(call.callback).toBe(finalize);
      expect(finalize).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
    expect(queue.commitBatch).toBe(original);
    failure = undefined;
    diagnostic.queueCommit = 'not-reached';
    expect(queue.commitBatch(target, finalize)).toBe(false);
    expect(diagnostic.queueCommit).toBe('not-reached');

    const realOriginal = fixture.commitBatch;
    const realSpy = observeQueueCommit(fixture, diagnostic, () => target);
    try {
      expect(fixture.commitBatch(target)).toBe(true);
      expect(diagnostic.queueCommit).toBe('returned-true');
      expect(realSpy).toHaveBeenCalledTimes(1);
    } finally { realSpy.mockRestore(); }
    expect(fixture.commitBatch).toBe(realOriginal);
    fixture.enqueueUser('after restore');
    expect(fixture.commitBatch(fixture.selectBatch({ continuationConsumed: false })!)).toBe(true);
  });
  it('writes the same profile to separate config event and lock files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-config-scope-'));
    const configScope = 'b'.repeat(64);
    const defaultWriter = createSchedulingEventWriter(root, 'work');
    const alternateWriter = createSchedulingEventWriter(
      root,
      'work',
      undefined,
      configScope,
    );
    try {
      defaultWriter.record({
        type: 'report.queued',
        ts: 1,
        reportId: 'default',
      });
      alternateWriter.record({
        type: 'report.queued',
        ts: 2,
        reportId: 'alternate',
      });
      await Promise.all([defaultWriter.flush(), alternateWriter.flush()]);

      const defaultDirectory = join(root, 'operator-agents', 'work');
      const alternateDirectory = join(
        root,
        'operator-agents',
        '.config-scopes',
        configScope,
        'work',
      );
      await expect(
        readFile(join(defaultDirectory, 'scheduling-events.jsonl'), 'utf8'),
      ).resolves.toContain('"reportId":"default"');
      await expect(
        readFile(join(alternateDirectory, 'scheduling-events.jsonl'), 'utf8'),
      ).resolves.toContain('"reportId":"alternate"');
      await expect(
        readFile(join(defaultDirectory, 'scheduling-events-lock.sqlite')),
      ).resolves.toBeInstanceOf(Buffer);
      await expect(
        readFile(join(alternateDirectory, 'scheduling-events-lock.sqlite')),
      ).resolves.toBeInstanceOf(Buffer);
    } finally {
      defaultWriter.close();
      alternateWriter.close();
      await Promise.all([defaultWriter.flush(), alternateWriter.flush()]);
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists events independently of a held profile lock', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-lock-delay-'));
    let pool: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    let release: () => void = () => {};
    try {
      const queue = createOperatorDispatchQueue();
      pool = await createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: queue });
      let signalEntered: () => void = () => {};
      const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const lock = withWatchStateLock(root, 'default', async () => { signalEntered(); await gate; });
      await entered;
      pool.recordSchedulingEvent!({ type: 'focus.set', ts: Date.now(), conductorAgentId: 'one' });
      queue.enqueueUser('hello');
      expect(queue.selectBatch({ continuationConsumed: false })?.sourceKey).toBe('user');
      const flush = pool.flushSchedulingEvents!();
      await flush;
      expect(await readFile(join(root, 'operator-agents', 'default', 'scheduling-events.jsonl'), 'utf8')).toContain('focus.set');
      release();
      await lock;
    } finally { release(); pool?.close(); await pool?.flushSchedulingEvents?.(); await rm(root, { recursive: true, force: true }); }
  });

  it('serializes concurrent process writers without losing or interleaving events', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-process-'));
    const fixture = fileURLToPath(new URL('../../test/fixtures/scheduling-events-child.mjs', import.meta.url));
    try {
      const run = (id: string) => new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [fixture, root, id], { stdio: ['ignore', 'ignore', 'pipe'] });
        let errors = '';
        child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString(); });
        child.on('error', reject);
        child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`child ${id} exited ${code}: ${errors}`)));
      });
      const directory = join(root, 'operator-agents', 'default');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'scheduling-events.jsonl'), JSON.stringify({ type: 'padding', data: 'x'.repeat(5 * 1024 * 1024 - 100) }) + '\n');
      await Promise.all([run('a'), run('b')]);
      const files = await Promise.all(['scheduling-events.jsonl.1', 'scheduling-events.jsonl'].map((name) => readFile(join(directory, name), 'utf8')));
      const events = files.flatMap((text) => text.trim().split('\n').map((line) => JSON.parse(line) as { type: string; conductorAgentId: string })).filter((event) => event.type !== 'padding');
      expect(events).toHaveLength(48);
      expect(new Set(events.map((event) => event.conductorAgentId)).size).toBe(48);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps enqueue, durable commit and acknowledgement moving while the event lock is held', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-event-stall-'));
    let pool: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    let database: DatabaseSync | undefined;
    const diagnostic: LifecycleDiagnostic = { waiting: 'enqueue', lastCompleted: 'none', testEventLockHeld: false, queueCommit: 'not-reached' };
    let targetBatch: OperatorDispatchBatch | undefined;
    let restoreCommitSpy: (() => void) | undefined;
    try {
      const issueUrl = 'https://github.com/example/repo/issues/1';
      const path = resolveEnsemblePaths({ repoRoot: root, userEnsembleRoot: root }).canonicalSessionResumeStorePath(issueUrl, 'one');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ version: 1, conductorAgentId: 'one', issueUrl, repoRoot: root, profile: { workers: [], agents: {} }, openQuestions: [], sequence: 0, workers: {}, updatedAt: Date.now() }));
      const directory = join(root, 'operator-agents', 'default');
      await mkdir(directory, { recursive: true });
      database = new DatabaseSync(join(directory, 'scheduling-events-lock.sqlite'));
      database.exec('BEGIN IMMEDIATE');
      diagnostic.testEventLockHeld = true;
      const queue = createOperatorDispatchQueue();
      const commitSpy = observeQueueCommit(queue, diagnostic, () => targetBatch);
      restoreCommitSpy = () => commitSpy.mockRestore();
      pool = await createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: queue, onError: (message) => recordSchedulingWarning(diagnostic, message) });
      const lifecycle = (async () => {
        await pool!.enqueueIdleCandidate!({ conductorAgentId: 'one', text: 'candidate', kind: 'idle_phase', fingerprint: 'fp', eligibleAt: Date.now() });
        diagnostic.lastCompleted = 'enqueue'; diagnostic.waiting = 'select';
        const batch = queue.selectBatch({ continuationConsumed: false })!;
        targetBatch = batch;
        diagnostic.lastCompleted = 'select'; diagnostic.waiting = 'commit';
        expect(await pool!.commitBatch(batch, { continuationConsumed: false })).toBe(true);
        diagnostic.lastCompleted = 'commit'; diagnostic.waiting = 'ack';
        await pool!.acknowledge(batch.events);
        diagnostic.lastCompleted = 'ack'; diagnostic.waiting = 'none';
      })();
      const watchdog = createLifecycleWatchdog(diagnostic);
      try { await Promise.race([lifecycle, watchdog.timeout]); }
      finally { watchdog.clear(); }
      expect(diagnostic.queueCommit).toBe('returned-true');
      pool.close();
      const start = Date.now();
      await pool.flushSchedulingEvents?.();
      expect(Date.now() - start).toBeLessThan(1200);
    } finally { restoreCommitSpy?.(); database?.exec('ROLLBACK'); diagnostic.testEventLockHeld = false; database?.close(); pool?.close(); await pool?.flushSchedulingEvents?.(); await rm(root, { recursive: true, force: true }); }
  });

  it('uses one fresh scheduling instance ID per pool for focus and send events', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-instance-'));
    let first: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    let second: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    try {
      const makePool = () => createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: createOperatorDispatchQueue() });
      first = await makePool();
      second = await makePool();
      first.recordSchedulingEvent!({ type: 'report.deferred_by_focus', ts: 1, reportId: 'shared', evidence: 'selection_counterfactual' });
      first.recordSchedulingEvent!({ type: 'batch.sent', ts: 2, batchId: 'a' });
      second.recordSchedulingEvent!({ type: 'batch.sent', ts: 3, batchId: 'b' });
      await Promise.all([first.flushSchedulingEvents!(), second.flushSchedulingEvents!()]);
      const events = (await readFile(join(root, 'operator-agents', 'default', 'scheduling-events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { type: string; batchId?: string; schedulingInstanceId?: string });
      const deferred = events.find((event) => event.type === 'report.deferred_by_focus')!;
      const a = events.find((event) => event.batchId === 'a')!;
      const b = events.find((event) => event.batchId === 'b')!;
      expect(deferred.schedulingInstanceId).toEqual(expect.any(String));
      expect(a.schedulingInstanceId).toBe(deferred.schedulingInstanceId);
      expect(b.schedulingInstanceId).toEqual(expect.any(String));
      expect(b.schedulingInstanceId).not.toBe(a.schedulingInstanceId);
    } finally {
      first?.close(); second?.close();
      await Promise.all([first?.flushSchedulingEvents?.(), second?.flushSchedulingEvents?.()]);
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains frozen report identity and first queue time after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-restart-'));
    let pool: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    try {
      const issueUrl = 'https://github.com/example/repo/issues/1';
      const path = resolveEnsemblePaths({ repoRoot: root, userEnsembleRoot: root }).canonicalSessionResumeStorePath(issueUrl, 'one');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ version: 1, conductorAgentId: 'one', issueUrl, repoRoot: root, profile: { workers: [], agents: {} }, openQuestions: [], sequence: 0, workers: {}, updatedAt: Date.now() }));
      const queue = createOperatorDispatchQueue();
      pool = await createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: queue });
      const id = await pool.enqueueIdleCandidate!({ conductorAgentId: 'one', text: 'candidate', kind: 'idle_phase', fingerprint: 'fingerprint', eligibleAt: Date.now() });
      const batch = queue.selectBatch({ continuationConsumed: false })!;
      expect(await pool.commitBatch(batch, { continuationConsumed: false })).toBe(true);
      const firstQueuedAt = batch.events[0]?.type === 'report' ? batch.events[0].firstQueuedAt : undefined;
      pool.close();
      await pool.flushSchedulingEvents?.();
      const replayQueue = createOperatorDispatchQueue();
      pool = await createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: replayQueue });
      const replay = replayQueue.selectBatch({ continuationConsumed: false })!;
      expect(replay.batchId).toBe(batch.batchId);
      expect(replay.events[0]).toMatchObject({ reportId: id, firstQueuedAt });
      await pool.acknowledge(replay.events);
    } finally { pool?.close(); await pool?.flushSchedulingEvents?.(); await rm(root, { recursive: true, force: true }); }
  });

  it.each([false, true])('records queue, commit and ack without changing delivery when writing fails=%s', async (fail) => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-lifecycle-'));
    let pool: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    try {
      const issueUrl = 'https://github.com/example/repo/issues/1';
      const path = resolveEnsemblePaths({ repoRoot: root, userEnsembleRoot: root }).canonicalSessionResumeStorePath(issueUrl, 'one');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ version: 1, conductorAgentId: 'one', issueUrl, repoRoot: root, profile: { workers: [], agents: {} }, openQuestions: [], sequence: 0, workers: {}, updatedAt: Date.now() }));
      if (fail) await mkdir(join(root, 'operator-agents', 'default', 'scheduling-events.jsonl'), { recursive: true });
      const queue = createOperatorDispatchQueue();
      const errors: string[] = [];
      pool = await createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: queue, onError: (message) => errors.push(message) });
      const id = await pool.enqueueIdleCandidate!({ conductorAgentId: 'one', text: 'secret', kind: 'idle_phase', fingerprint: 'fingerprint', eligibleAt: Date.now(), evidence: { phase: 'idle', ageMs: 100, thresholdMs: 50 } });
      expect(id).toBeDefined();
      const batch = queue.selectBatch({ continuationConsumed: false });
      expect(batch).toBeDefined();
      expect(await pool.commitBatch(batch!, { continuationConsumed: false })).toBe(true);
      let attempts = 0;
      const acknowledgement = await retryOperatorWatchAcknowledgement(async () => {
        attempts++;
        if (attempts === 1) throw new Error('transient ack failure');
        await pool!.acknowledge(batch!.events);
      }, async () => false);
      expect(acknowledgement).toMatchObject({ status: 'acknowledged', attempts: 2, retries: 1 });
      expect(queue.selectBatch({ continuationConsumed: false })).toBeUndefined();
      await pool.flushSchedulingEvents?.();
      if (fail) expect(errors.some((message) => message.includes('scheduling event write failed'))).toBe(true);
      else {
        const text = await readFile(join(root, 'operator-agents', 'default', 'scheduling-events.jsonl'), 'utf8');
        const events = text.trim().split('\n').map((line) => JSON.parse(line));
        expect(events.map((event) => event.type)).toEqual(['report.queued', 'batch.committed', 'report.acked']);
        expect(events[0]).toMatchObject({ reportId: id, evidence: { phase: 'idle', ageMs: 100, thresholdMs: 50 } });
        expect(events[2].reportId).toBe(id);
        expect(text).not.toContain('secret');
      }
    } finally { pool?.close(); await pool?.flushSchedulingEvents?.(); await rm(root, { recursive: true, force: true }); }
  });

  it.each([false, true])('flushes focus events without changing scheduling when writing fails=%s', async (fail) => {
    const root = await mkdtemp(join(tmpdir(), 'scheduling-events-'));
    let pool: Awaited<ReturnType<typeof createOperatorWatchPool>> | undefined;
    const errors: string[] = [];
    try {
      if (fail) await mkdir(join(root, 'operator-agents', 'default', 'scheduling-events.jsonl'), { recursive: true });
      const queue = createOperatorDispatchQueue(DEFAULT_OPERATOR_DISPATCH_SCHEDULING, undefined, (event) => pool?.recordSchedulingEvent?.(event));
      pool = await createOperatorWatchPool({ userEnsembleRoot: root, profile: 'default', autoDiscoverSessions: false, dispatchQueue: queue, onError: (message) => errors.push(message) });
      const now = Date.now();
      queue.setFocus('one', now);
      queue.enqueueReport({ type: 'report', reportId: 'r', reportType: 'session_state', conductorAgentId: 'one', issueUrl: 'https://github.com/a/b/issues/1', text: 'x' }, 0);
      expect(queue.selectBatch({ continuationConsumed: false })?.sourceKey).toBe('session:one');
      queue.setFocus(undefined, now + 1);
      await pool.flushSchedulingEvents?.();
      expect(queue.selectBatch({ continuationConsumed: false })?.sourceKey).toBe('session:one');
      if (fail) expect(errors.some((message) => message.includes('scheduling event write failed'))).toBe(true);
      else {
        const events = (await readFile(join(root, 'operator-agents', 'default', 'scheduling-events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
        expect(events).toMatchObject([{ type: 'focus.set', ts: now }, { type: 'focus.clear', ts: now + 1, reason: 'manual' }]);
      }
    } finally { pool?.close(); await pool?.flushSchedulingEvents?.(); await rm(root, { recursive: true, force: true }); }
  });
});
