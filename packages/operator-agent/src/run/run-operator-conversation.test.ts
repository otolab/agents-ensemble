import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConductorDispatchLifecycle, ConductorRecoveryInbox } from '@agents-ensemble/core/operator-runtime';
import { getUnsentAttentionReferences, listUnsentAttention } from '@agents-ensemble/core/unsent-attention';
import { createInteractiveInput } from '../../test/support/interactive-input.js';
import { createFakeAgent, createOutput } from '../../test/support/operator-fixtures.js';
import { resolveOperatorAgentScheduling } from '../config/operator-agent-config.js';
import { createOperatorDispatchQueue, type OperatorDispatchBatch } from '../dispatch/operator-dispatch.js';
import { createOperatorWatchPool } from '../watch/operator-watch-pool.js';
import { runTtyConversation } from './run-operator-conversation.js';
import type { OperatorAgentDispatchPayload } from './run-operator-agent-types.js';

describe('runTtyConversation reservation', () => {
  it('settles failed, matching reconnect and unknown before retrying the original user batch', async () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueUser('original');
    const original = queue.selectBatch({ continuationConsumed: false })!.events[0];
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const beginSend = vi.spyOn(lifecycle, 'beginSend');
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const root = await mkdtemp(join(tmpdir(), 'operator-reconnect-retry-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot: root, dispatchQueue: queue, autoDiscoverSessions: false });
    let releaseReconnect!: () => void;
    const reconnectGate = new Promise<void>(resolve => { releaseReconnect = resolve; });
    const first = vi.fn(async (_prompt: string) => ({ runId: 'failed', status: 'error' as const, error: { code: 'auth', message: 'auth failed' } }));
    const retried = vi.fn(async (_prompt: string) => ({ runId: 'ok', status: 'completed' as const, result: 'done' }));
    const resume = vi.fn(async () => { await reconnectGate; return createFakeAgent({ send: retried }); });
    const settleReconnect = lifecycle.settleReconnect.bind(lifecycle);
    const reconnect = vi.spyOn(lifecycle, 'settleReconnect').mockImplementation((lease, success) => {
      expect(lifecycle.agentStatus).toBe('failed');
      const result = settleReconnect(lease, success);
      expect(lifecycle.agentStatus).toBe('unknown');
      return result;
    });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send: first }), factory: { create: vi.fn(), resume }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce());
      expect(queue.enqueueUser('later')).toBe(true);
      releaseReconnect();
      await vi.waitFor(() => expect(retried).toHaveBeenCalledTimes(2));
      expect(reconnect).toHaveBeenCalledOnce();
      expect(retried.mock.calls[0]![0]).toContain('## 再接続後の復旧（harness）');
      expect(retried.mock.calls[0]![0]).toContain('送信結果は不明');
      expect(retried.mock.calls[0]![0]).toContain(first.mock.calls[0]![0]);
      expect(retried.mock.calls[1]![0]).toContain('later');
      expect(retried.mock.calls[1]![0]).not.toContain('original');
      expect(beginSend.mock.calls[0]![0].batch.events[0]).toBe(original);
      expect(beginSend.mock.calls[1]![0].batch.events[0]).toBe(original);
      input.write('/exit\n'); await conversation;
    } finally { releaseReconnect(); watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(root, { recursive: true, force: true }); }
  });

  it('uses only the latest failed or unknown result as a prefix on repeated retries', async () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueUser('original retry text');
    const original = queue.selectBatch({ continuationConsumed: false })!.events[0];
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const beginSend = vi.spyOn(lifecycle, 'beginSend');
    const inbox = new ConductorRecoveryInbox();
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const root = await mkdtemp(join(tmpdir(), 'operator-retry-notice-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot: root, dispatchQueue: queue, autoDiscoverSessions: false });
    const first = vi.fn(async (_prompt: string) => ({ runId: 'first', status: 'error' as const, failureOutcome: 'failed' as const, error: { code: 'auth', message: 'auth failed' } }));
    const second = vi.fn(async (_prompt: string) => { throw new Error('provider outcome unknown'); });
    const third = vi.fn(async (_prompt: string) => ({ runId: 'done', status: 'completed' as const, result: 'done' }));
    const resume = vi.fn()
      .mockResolvedValueOnce(createFakeAgent({ send: second }))
      .mockResolvedValueOnce(createFakeAgent({ send: third }));
    const previousExitCode = process.exitCode;
    const conversation = runTtyConversation({
      agentHandle: { conductor: createFakeAgent({ send: first }), factory: { create: vi.fn(), resume }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
      backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
      ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
      piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
      operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
    });
    try {
      await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
      expect(queue.enqueueUser('later retry input')).toBe(true);
      await vi.waitFor(() => expect(lifecycle.agentStatus).toBe('failed'));
      input.write('/reconnect\n');
      await vi.waitFor(() => expect(third).toHaveBeenCalledTimes(2));
      const firstPrompt = first.mock.calls[0]![0];
      const secondPrompt = second.mock.calls[0]![0];
      const thirdPrompt = third.mock.calls[0]![0];
      expect(secondPrompt).toContain('先行 attempt 1 の送信結果は失敗');
      expect(secondPrompt.endsWith(firstPrompt)).toBe(true);
      expect(thirdPrompt).toContain('先行 attempt 3 の送信結果は不明');
      expect(thirdPrompt.endsWith(firstPrompt)).toBe(true);
      expect(thirdPrompt.match(/## 再接続後の復旧（harness）/gu)).toHaveLength(1);
      expect(thirdPrompt).not.toContain('送信結果は失敗');
      expect(third.mock.calls[1]![0]).toContain('later retry input');
      expect(third.mock.calls[1]![0]).not.toContain('original retry text');
      for (const index of [0, 1, 2]) expect(beginSend.mock.calls[index]![0].batch.events[0]).toBe(original);
    } finally {
      input.write('\u0003');
      try { await conversation; }
      finally {
        process.exitCode = previousExitCode;
        watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('marks every committed user occurrence before entering send and ignores a late result after stop', async () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueUser('first'); queue.enqueueUser('second');
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-start-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    const order: string[] = [];
    const mark = lifecycle.markOperatorSendStarted.bind(lifecycle);
    const marker = vi.spyOn(lifecycle, 'markOperatorSendStarted').mockImplementation((...args) => {
      expect(queue.pendingUserCount).toBe(0);
      order.push('marker');
      return mark(...args);
    });
    let entered!: () => void; let release!: (value: { runId: string; status: string }) => void;
    const called = new Promise<void>(resolve => { entered = resolve; });
    const delayed = new Promise<{ runId: string; status: string }>(resolve => { release = resolve; });
    const send = vi.fn(() => {
      order.push('send');
      expect((lifecycle as unknown as { coreState: { sendStartedAttemptId?: string } }).coreState.sendStartedAttemptId).toBe(marker.mock.calls[0]![0].attemptId);
      entered();
      return delayed;
    });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await called;
      expect(order).toEqual(['marker', 'send']);
      expect(marker.mock.results[0]!.value.observation.members).toEqual([{ kind: 'user', position: 0 }, { kind: 'user', position: 1 }]);
      input.write('\u0003');
      await conversation;
      expect(lifecycle.agentStatus).toBe('failed');
      release({ runId: 'late', status: 'finished' });
      await Promise.resolve(); await Promise.resolve();
      expect(lifecycle.agentStatus).toBe('failed');
      expect(send).toHaveBeenCalledOnce();
    } finally { release({ runId: 'late', status: 'finished' }); watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(userEnsembleRoot, { recursive: true, force: true }); }
  });

  it.each(['throw', 'reject'] as const)('keeps a marked %s send outcome unknown', async (failure) => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('uncertain');
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const marker = vi.spyOn(lifecycle, 'markOperatorSendStarted');
    const settle = vi.spyOn(lifecycle, 'settleSend');
    const send = vi.fn(() => {
      expect((lifecycle as unknown as { coreState: { sendStartedAttemptId?: string } }).coreState.sendStartedAttemptId).toBe(marker.mock.calls[0]![0].attemptId);
      if (failure === 'throw') throw new Error('private provider error');
      return Promise.reject(new Error('private provider error'));
    });
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-start-rejected-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(lifecycle.state).toBe('unavailable'));
      expect(marker).toHaveBeenCalledOnce(); expect(send).toHaveBeenCalledOnce();
      expect(settle).not.toHaveBeenCalled(); // settleConductorDispatch claims the lease internally
      expect(lifecycle.agentStatus).toBe('failed');
      expect(inbox.list()).toHaveLength(1);
      input.write('\u0003'); await conversation;
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(userEnsembleRoot, { recursive: true, force: true }); }
  });

  it('treats a send method getter failure as unknown without a marker', async () => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('getter failure');
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const marker = vi.spyOn(lifecycle, 'markOperatorSendStarted');
    const send = vi.fn();
    const agent = createFakeAgent({ send });
    Object.defineProperty(agent, 'send', { get() { throw new Error('getter error'); } });
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-getter-rejected-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: agent, factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(lifecycle.state).toBe('unavailable'));
      expect(marker).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
      expect(lifecycle.agentStatus).toBe('failed'); expect(inbox.list()).toHaveLength(1);
      input.write('\u0003'); await conversation;
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(userEnsembleRoot, { recursive: true, force: true }); }
  });

  it('aborts a pre-prompt rejection without recording a send or losing the selected input', async () => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('not invoked');
    const selected = queue.selectBatch({ continuationConsumed: false })!.events[0]!;
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const abort = vi.spyOn(lifecycle, 'abortUnsent');
    const inbox = new ConductorRecoveryInbox();
    const send = vi.fn().mockResolvedValueOnce({ runId: 'closed', status: 'error', invocation: 'not-invoked' })
      .mockResolvedValueOnce({ runId: 'later', status: 'finished' });
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-pi-unsent-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(abort).toHaveBeenCalledOnce());
      expect(lifecycle.agentStatus).toBe('unknown');
      expect(inbox.list()).toEqual([]);
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.attemptId).toBe('1');
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(selected);
      input.write('later independent input\r');
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(String(send.mock.calls[1]![0])).toContain('later independent input');
      expect(String(send.mock.calls[1]![0])).not.toContain('not invoked');
      input.write('\u0003'); await conversation;
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(userEnsembleRoot, { recursive: true, force: true }); }
  });

  it('isolates the finished user selection if the marker fails before send', async () => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('not sent');
    const selected = queue.selectBatch({ continuationConsumed: false })!.events[0]!;
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const release = vi.spyOn(inbox, 'release');
    const settle = vi.spyOn(lifecycle, 'settleSend');
    const abort = vi.spyOn(lifecycle, 'abortUnsent');
    vi.spyOn(lifecycle, 'markOperatorSendStarted').mockImplementation(() => { throw new Error('marker failed'); });
    const send = vi.fn();
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-marker-failure-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(abort).toHaveBeenCalledOnce());
      expect(lifecycle.state).toBe('ready');
      expect(send).not.toHaveBeenCalled();
      expect(queue.pendingUserCount).toBe(0);
      expect(release).toHaveBeenCalledOnce(); expect(settle).not.toHaveBeenCalled();
      expect(getUnsentAttentionReferences(listUnsentAttention().at(-1)!.id)?.[0]).toBe(selected);
      input.write('\u0003'); await conversation;
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); await rm(userEnsembleRoot, { recursive: true, force: true }); }
  });
  it.each(['finished', 'error'] as const)('settles the actual %s result even if the shared input mutates', async (status) => {
    const queue = createOperatorDispatchQueue();
    expect(queue.enqueueUser('preserve recovery input')).toBe(true);
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const recoveryInbox = new ConductorRecoveryInbox();
    let selected: OperatorDispatchBatch | undefined;
    const select = queue.selectBatch.bind(queue);
    vi.spyOn(queue, 'selectBatch').mockImplementation((state, now) => {
      selected = select(state, now);
      return selected;
    });
    const result = { runId: 'known', status, result: 'actual' };
    let unsubscribe = () => {};
    const send = vi.fn(async () => {
      Object.assign(selected!.events[0]!, { invalid: Infinity });
      unsubscribe = recoveryInbox.subscribe(() => { throw new Error('notification after reservation effect'); });
      return result;
    });
    const agent = createFakeAgent({ send });
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-mutated-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    const release = vi.spyOn(recoveryInbox, 'release');
    const commit = vi.spyOn(recoveryInbox, 'commit');
    try {
      let error: (Error & { sendResult?: unknown }) | undefined;
      try {
        await runTtyConversation({
          agentHandle: { conductor: agent, factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
          backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
          ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
          piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox, dispatchLifecycle: lifecycle,
          operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
        });
      } catch (caught) { error = caught as typeof error; }
      expect(error?.sendResult).toBe(result);
      expect(send).toHaveBeenCalledOnce();
      expect(lifecycle.state).toBe(status === 'finished' ? 'ready' : 'unavailable');
      if (status === 'finished') {
        expect(release).toHaveBeenCalledOnce();
        expect(commit).not.toHaveBeenCalled();
      } else {
        expect(commit).toHaveBeenCalledOnce();
        expect(recoveryInbox.list()).toHaveLength(1);
      }
    } finally { unsubscribe(); watchPool.close(); recoveryInbox.dispose(); input.destroy(); output.end(); }
  });

  it.each(['eof', 'interrupt'] as const)('retains selected and later user input when %s arrives during commit', async (kind) => {
    const queue = createOperatorDispatchQueue();
    expect(queue.enqueueUser('selected before stop')).toBe(true);
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const send = vi.fn();
    const input = createInteractiveInput();
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-stop-commit-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    const commit = watchPool.commitBatch.bind(watchPool);
    let entered!: () => void;
    let release!: () => void;
    const commitEntered = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(watchPool, 'commitBatch').mockImplementation(async (batch, state) => {
      entered();
      await gate;
      return commit(batch, state);
    });
    const previousExitCode = process.exitCode;
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await commitEntered;
      expect(lifecycle.state).toBe('in_flight');
      if (kind === 'eof') {
        const ended = new Promise<void>(resolve => input.once('end', resolve));
        input.endWhenReady();
        await ended;
      } else {
        await new Promise<void>(resolve => input.write('\u0003', () => resolve()));
        expect(process.exitCode).toBe(130);
      }
      // A separate producer can still add work; EOF is not a synthetic input.
      expect(queue.enqueueUser('arrived during commit')).toBe(true);
      release();
      expect(await conversation).toBe(false);
      expect(send).not.toHaveBeenCalled();
      expect(lifecycle.state).toBe('ready');
      expect(inbox.list()).toEqual([]);
      expect(queue.pendingUserCount).toBe(2);
      expect(queue.selectBatch({ continuationConsumed: false })?.events.map(event => event.text)).toEqual([
        'selected before stop', 'arrived during commit',
      ]);
    } finally {
      release();
      process.exitCode = previousExitCode;
      try {
        watchPool.close(); inbox.dispose(); input.destroy(); output.end();
      } finally {
        await rm(userEnsembleRoot, { recursive: true, force: true });
      }
    }
  });

  it.each([
    ['success', 'eof'], ['success', 'interrupt'],
    ['failure', 'eof'], ['failure', 'interrupt'],
  ] as const)('retains selected and later input when commit %s precedes %s before send', async (commitOutcome, stopKind) => {
    const queue = createOperatorDispatchQueue();
    expect(queue.enqueueUser('selected before commit')).toBe(true);
    const selected = queue.selectBatch({ continuationConsumed: false })!.events[0]!;
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const reserve = vi.spyOn(inbox, 'reserve');
    const releaseReservation = vi.spyOn(inbox, 'release');
    const commitReservation = vi.spyOn(inbox, 'commit');
    const send = vi.fn();
    const input = createInteractiveInput();
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-commit-result-stop-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    if (commitOutcome === 'failure') vi.spyOn(queue, 'commitBatch').mockReturnValueOnce(false);
    const actualCommit = watchPool.commitBatch.bind(watchPool);
    let observedCommit!: (result: boolean) => void;
    let releaseBarrier!: () => void;
    const commitResult = new Promise<boolean>(resolve => { observedCommit = resolve; });
    const barrier = new Promise<void>(resolve => { releaseBarrier = resolve; });
    vi.spyOn(watchPool, 'commitBatch').mockImplementation(async (batch, state) => {
      const result = await actualCommit(batch, state);
      observedCommit(result);
      // Test-only barrier after the real watchPool promise has produced its result.
      await barrier;
      return result;
    });
    const previousExitCode = process.exitCode;
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      expect(await commitResult).toBe(commitOutcome === 'success');
      expect(lifecycle.state).toBe('in_flight');
      expect(send).not.toHaveBeenCalled();
      expect(queue.pendingUserCount).toBe(commitOutcome === 'success' ? 0 : 1);
      expect(queue.enqueueUser('arrived after commit result')).toBe(true);
      const later = queue.selectBatch({ continuationConsumed: false })!.events.find(event => event.text === 'arrived after commit result')!;
      if (stopKind === 'eof') {
        const ended = new Promise<void>(resolve => input.once('end', resolve));
        input.endWhenReady();
        await ended;
      } else {
        await new Promise<void>(resolve => input.write('\u0003', () => resolve()));
        expect(process.exitCode).toBe(130);
      }
      releaseBarrier();
      expect(await conversation).toBe(false);
      const admission = reserve.mock.results[0]?.value;
      expect(admission).toMatchObject({ ok: true, reservation: expect.anything() });
      expect(releaseReservation).toHaveBeenCalledExactlyOnceWith(admission.reservation);
      expect(releaseReservation.mock.results[0]?.value).toBe(true);
      expect(commitReservation).not.toHaveBeenCalled();
      expect(inbox.list()).toEqual([]);
      expect(lifecycle.state).toBe('ready');
      expect(lifecycle.agentStatus).toBe('unknown');
      expect(send).not.toHaveBeenCalled();
      expect(queue.pendingUserCount).toBe(2);
      const remaining = queue.selectBatch({ continuationConsumed: false })!.events;
      expect(remaining.map(event => event.text)).toEqual(['selected before commit', 'arrived after commit result']);
      expect(remaining[0]).toBe(selected);
      expect(remaining[1]).toBe(later);
    } finally {
      releaseBarrier();
      process.exitCode = previousExitCode;
      try {
        watchPool.close(); inbox.dispose(); input.destroy(); output.end();
      } finally {
        await rm(userEnsembleRoot, { recursive: true, force: true });
      }
    }
  });

  it('retains a rejected input and permits a later user input without confirmation', async () => {
    const queue = createOperatorDispatchQueue();
    expect(queue.enqueueUser('must remain recoverable')).toBe(true);
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const recoveryInbox = new ConductorRecoveryInbox();
    const send = vi.fn((_message: string) => new Promise<never>(() => {}));
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-presend-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    const commitBatch = watchPool.commitBatch.bind(watchPool);
    const release = vi.spyOn(recoveryInbox, 'release');
    let unsubscribe = () => {};
    let batch: OperatorDispatchBatch | undefined;
    vi.spyOn(watchPool, 'commitBatch').mockImplementation(async (selected, state) => {
      const committed = await commitBatch(selected, state);
      if (!batch) {
        batch = selected;
        expect(queue.enqueueUser('arrived while commit was pending')).toBe(true);
        Object.assign(selected.events[0]!, { invalid: Infinity });
        unsubscribe = recoveryInbox.subscribe(() => { unsubscribe(); throw new Error('release notification failed'); });
      }
      return committed;
    });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.reason).toBe('invalid-boundary-before-send');
      expect(retained).toMatchObject({ attemptId: '1', outcome: 'not-sent', location: 'process-memory' });
      expect(retained.frozenBatchId).toBeUndefined();
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(batch!.events[0]);
      expect(release).toHaveBeenCalledOnce();
      expect(lifecycle.state).toBe('in_flight');
      expect(queue.pendingUserCount).toBe(0);
      expect(String(send.mock.calls[0]?.[0])).toContain('arrived while commit was pending');
      expect(String(send.mock.calls[0]?.[0])).not.toContain('must remain recoverable');
      input.write(`/recovery held-show ${retained.id}\n`);
      await vi.waitFor(() => expect(output.capturedText()).toContain('must remain recoverable'));
      expect(send).toHaveBeenCalledOnce();
      input.write('\u0003');
      await conversation;
    } finally { unsubscribe(); watchPool.close(); recoveryInbox.dispose(); input.destroy(); output.end(); }
  });

  it('isolates an invalid user selection when an unsuccessful commit would roll it back', async () => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('failed commit input');
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const input = createInteractiveInput();
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-invalid-rollback-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    let event: object | undefined;
    vi.spyOn(watchPool, 'commitBatch').mockImplementation(async batch => {
      event = batch.events[0]!;
      Object.assign(event, { invalid: Infinity });
      return false;
    });
    const send = vi.fn();
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(getUnsentAttentionReferences(listUnsentAttention().at(-1)!.id)?.[0]).toBe(event));
      const retained = listUnsentAttention().at(-1)!;
      expect(lifecycle.state).toBe('ready');
      expect(retained.reason).toBe('invalid-boundary-before-send');
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(event);
      expect(queue.pendingUserCount).toBe(0);
      expect(send).not.toHaveBeenCalled();
      input.write('/exit\n');
      await conversation;
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); }
  });

  it('sends a valid metadata mutation without changing commit visibility', async () => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('valid unchanged input');
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const inbox = new ConductorRecoveryInbox();
    const input = createInteractiveInput();
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-valid-mutation-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    const commit = watchPool.commitBatch.bind(watchPool);
    vi.spyOn(watchPool, 'commitBatch').mockImplementation(async (batch, state) => {
      const result = await commit(batch, state);
      expect(queue.pendingUserCount).toBe(0);
      Object.assign(batch.events[0]!, { metadata: 'valid' });
      return result;
    });
    const send = vi.fn(async () => {
      setImmediate(() => input.write('\u0003'));
      return { runId: 'valid', status: 'finished' as const };
    });
    const before = listUnsentAttention().length;
    try {
      await runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      expect(send).toHaveBeenCalledOnce();
      expect(listUnsentAttention()).toHaveLength(before);
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); }
  });

  it('does not commit a user selection whose source changes during reservation', async () => {
    const queue = createOperatorDispatchQueue(); queue.enqueueUser('retain input');
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const select = queue.selectBatch.bind(queue);
    let selected: OperatorDispatchBatch | undefined;
    vi.spyOn(queue, 'selectBatch').mockImplementation((state, now) => { selected = select(state, now); return selected; });
    const reserve = inbox.reserve.bind(inbox);
    const release = vi.spyOn(inbox, 'release');
    vi.spyOn(inbox, 'reserve').mockImplementation(texts => {
      const result = reserve(texts);
      selected!.sourceKey = 'session:changed';
      return result;
    });
    const send = vi.fn();
    const input = createInteractiveInput(); input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-source-change-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    try {
      const conversation = runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      });
      await vi.waitFor(() => expect(getUnsentAttentionReferences(listUnsentAttention().at(-1)!.id)?.[0]).toBe(selected!.events[0]));
      expect(send).not.toHaveBeenCalled();
      expect(queue.pendingUserCount).toBe(0);
      expect(lifecycle.state).toBe('ready');
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.reason).toBe('pre-send-check-or-callback-failed');
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(selected!.events[0]);
      expect(release).toHaveBeenCalledOnce();
      input.write('\u0003');
      await conversation;
    } finally { watchPool.close(); inbox.dispose(); input.destroy(); output.end(); }
  });

  it('releases the reservation and leaves the selected user event queued when beginSend rejects', async () => {
    const queue = createOperatorDispatchQueue();
    expect(queue.enqueueUser('retain this input')).toBe(true);
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const recoveryInbox = new ConductorRecoveryInbox();
    const reserve = recoveryInbox.reserve.bind(recoveryInbox);
    let selected: OperatorDispatchBatch | undefined;
    const select = queue.selectBatch.bind(queue);
    vi.spyOn(queue, 'selectBatch').mockImplementation((state, now) => {
      selected = select(state, now);
      return selected;
    });
    const reserveSpy = vi.spyOn(recoveryInbox, 'reserve').mockImplementation((texts) => {
      const result = reserve(texts);
      if (!selected) throw new Error('expected selected batch');
      Object.assign(selected.events[0]!, { invalid: () => undefined });
      return result;
    });
    const releaseSpy = vi.spyOn(recoveryInbox, 'release');
    const send = vi.fn();
    const agent = createFakeAgent({ send });
    const input = createInteractiveInput();
    input.isTTY = true;
    const output = createOutput();
    const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'operator-reservation-'));
    const watchPool = await createOperatorWatchPool({ userEnsembleRoot, dispatchQueue: queue, autoDiscoverSessions: false });
    const options: Parameters<typeof runTtyConversation>[0] = {
      agentHandle: {
        conductor: agent,
        factory: { create: vi.fn(), resume: vi.fn() },
        agentOptions: { cwd: '/unused', systemPrompt: '' },
      },
      backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
      ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
      piActivity: {}, dispatchQueue: queue,
      watchPool,
      recoveryInbox, dispatchLifecycle: lifecycle, operatorCanInspectRecovery: true,
      scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
    };
    try {
      const conversation = runTtyConversation(options);
      await vi.waitFor(() => expect(getUnsentAttentionReferences(listUnsentAttention().at(-1)!.id)?.[0]).toBe(selected?.events[0]));
      const result = reserveSpy.mock.results[0]?.value;
      if (!result?.ok || !result.reservation || !selected) throw new Error('expected reserved selection');
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(result.reservation);
      expect(releaseSpy.mock.results[0]?.value).toBe(true);
      expect(queue.pendingUserCount).toBe(0);
      const retained = listUnsentAttention().at(-1)!;
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(selected.events[0]);
      expect(retained.reason).toBe('invalid-boundary-before-send');
      expect(retained.attemptId).toBeUndefined();
      expect(lifecycle.state).toBe('ready');
      expect(send).not.toHaveBeenCalled();
      input.write('\u0003');
      await conversation;
    } finally {
      watchPool.close();
      recoveryInbox.dispose();
      input.destroy();
      output.end();
    }
  });
});
