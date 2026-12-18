import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AcpBridge } from '../acp/acp-bridge.js';
import type { PermissionHandler } from '../acp/types.js';
import { ConductorInbox } from './conductor-inbox.js';
import { WorkerRuntime } from './worker-runtime.js';

const issue = { owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1' };
const worktree = { path: '/tmp/wt', branch: 'test', issue };
const params = (name: string) => ({ name, kind: 'test', issueUrl: issue.url, worktree,
  sessionState: { workers: [{ name, kind: 'test' }], kinds: ['test'] } });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
};
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const cancelled = { stopReason: 'cancelled' };
const ended = { stopReason: 'end_turn' };

function setup() {
  const old = deferred<{ stopReason: string }>();
  const stop = deferred<{ stopReason: string }>();
  let stopPermission: PermissionHandler | undefined;
  const bridge = {
    newSession: vi.fn().mockResolvedValue('session'),
    promptSession: vi.fn((_id: string, prompt: string, options: { permissionHandler?: PermissionHandler }) => {
      if (prompt === 'work') return old.promise;
      if (prompt.includes('新しい業務を開始せず')) { stopPermission = options.permissionHandler; return stop.promise; }
      return Promise.resolve(ended);
    }),
    cancelSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
  };
  const inbox = new ConductorInbox();
  const runtime = new WorkerRuntime({ inbox, connectAcp: async () => bridge as unknown as AcpBridge });
  return { runtime, inbox, bridge, old, stop, stopPermission: () => stopPermission };
}

afterEach(() => { vi.useRealTimers(); });

describe('worker closing', () => {
  it('cancels only active work, then confirms the separate end_turn and rejects its permission', async () => {
    const { runtime, bridge, old, stop, stopPermission } = setup();
    runtime.start(params('one'));
    await runtime.waitForIdle();
    expect(runtime.sendWorkerMessage('one', 'work').status).toBe('sent');
    expect(runtime.sendWorkerMessage('one', 'queued').status).toBe('queued');
    runtime.beginClosing(performance.now() + 10_000);
    expect(bridge.cancelSession).not.toHaveBeenCalled();
    const done = runtime.startClosingWork();
    expect(bridge.cancelSession).toHaveBeenCalledOnce();
    expect(bridge.promptSession).toHaveBeenCalledTimes(2);
    old.resolve(cancelled);
    await tick();
    expect(bridge.promptSession).toHaveBeenCalledTimes(3);
    expect(bridge.promptSession.mock.calls[2]![1]).toContain('未完了事項');
    expect(await stopPermission()!({ toolName: 'Shell', options: [{ kind: 'reject_once', optionId: 'no' }] })).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
    expect(await stopPermission()!({ toolName: 'Shell', options: [{ kind: 'allow_once', optionId: 'yes' }] })).toEqual({ outcome: { outcome: 'cancelled' } });
    stop.resolve(ended);
    expect(await done).toEqual({ targeted: 1, confirmed: 1, unconfirmed: 0, timedOut: false, initializationConfirmed: true });
    expect(bridge.promptSession).toHaveBeenCalledTimes(3);
    expect(runtime.pendingInstructionCounts().resident).toBe(1);
    await runtime.shutdown();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it('does not cancel an old prompt that settled between the gate and asynchronous stop', async () => {
    const { runtime, bridge, old, stop } = setup();
    runtime.start(params('one'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('one', 'work');
    runtime.beginClosing(performance.now() + 10_000);
    old.resolve(ended);
    await tick();
    const closing = runtime.startClosingWork();
    await tick();
    expect(bridge.cancelSession).not.toHaveBeenCalled();
    expect(bridge.promptSession).toHaveBeenCalledTimes(3);
    stop.resolve(ended);
    expect(await closing).toMatchObject({ targeted: 1, confirmed: 1, unconfirmed: 0 });
    await runtime.shutdown();
  });

  it.each(['cancelled', 'max_tokens', 'error'] as const)('does not confirm stop outcome %s', async outcome => {
    const { runtime, bridge, old, stop } = setup();
    runtime.start(params('one'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('one', 'work');
    runtime.beginClosing(performance.now() + 10_000);
    const result = runtime.startClosingWork();
    old.resolve(cancelled);
    await tick();
    if (outcome === 'error') stop.reject(new Error('prompt failed'));
    else stop.resolve({ stopReason: outcome });
    expect(await result).toMatchObject({ targeted: 1, confirmed: 0, unconfirmed: 1, timedOut: false });
    await runtime.shutdown({ force: true });
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it('freezes timeout and never starts a late stop or queued instruction', async () => {
    const { runtime, bridge, old } = setup();
    runtime.start(params('one'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('one', 'work');
    runtime.sendWorkerMessage('one', 'queued');
    runtime.beginClosing(performance.now() + 30);
    const summary = await runtime.startClosingWork();
    expect(summary).toMatchObject({ timedOut: true, confirmed: 0, unconfirmed: 1 });
    old.resolve(cancelled);
    await tick();
    expect(bridge.promptSession).toHaveBeenCalledTimes(2);
    expect(summary).toMatchObject({ timedOut: true, confirmed: 0 });
    await runtime.shutdown({ force: true });
  });

  it('does not run a previously accepted preempt after closing', async () => {
    const { runtime, bridge, old, stop } = setup();
    runtime.start(params('one'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('one', 'work');
    expect(runtime.sendWorkerMessage('one', 'old preempt', { preempt: true }).status).toBe('preempted');
    runtime.beginClosing(performance.now() + 10_000);
    const closing = runtime.startClosingWork();
    expect(bridge.cancelSession).toHaveBeenCalledOnce();
    old.resolve(cancelled);
    await tick();
    stop.resolve(ended);
    expect(await closing).toMatchObject({ confirmed: 1, unconfirmed: 0 });
    expect(bridge.promptSession).toHaveBeenCalledTimes(3);
    expect(runtime.pendingInstructionCounts().resident).toBe(1);
    await runtime.shutdown();
  });

  it('freezes a stop prompt timeout even if the prompt ends later', async () => {
    const { runtime, old, stop, bridge } = setup();
    runtime.start(params('one'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('one', 'work');
    runtime.beginClosing(performance.now() + 30);
    const closing = runtime.startClosingWork();
    old.resolve(cancelled);
    await tick();
    expect(bridge.promptSession).toHaveBeenCalledTimes(3);
    const summary = await closing;
    expect(summary).toMatchObject({ timedOut: true, confirmed: 0, unconfirmed: 1, initializationConfirmed: true });
    stop.resolve(ended);
    await tick();
    expect(summary).toMatchObject({ timedOut: true, confirmed: 0, unconfirmed: 1 });
    await runtime.shutdown({ force: true });
  });

  it('uses one common deadline for parallel workers and preserves earlier confirmations', async () => {
    const a = setup();
    const b = setup();
    let connections = 0;
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: async () => (++connections === 1 ? a.bridge : b.bridge) as unknown as AcpBridge });
    runtime.start(params('a'));
    runtime.start(params('b'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('a', 'work');
    runtime.sendWorkerMessage('b', 'work');
    runtime.beginClosing(performance.now() + 50);
    const closing = runtime.startClosingWork();
    expect(a.bridge.cancelSession).toHaveBeenCalledOnce();
    expect(b.bridge.cancelSession).toHaveBeenCalledOnce();
    a.old.resolve(cancelled);
    b.old.resolve(cancelled);
    await tick();
    a.stop.resolve(ended);
    await tick();
    const result = await closing;
    expect(result).toMatchObject({ targeted: 2, confirmed: 1, unconfirmed: 1, timedOut: true });
    b.stop.resolve(ended);
    await tick();
    expect(result).toMatchObject({ confirmed: 1, unconfirmed: 1, timedOut: true });
    await runtime.shutdown({ force: true });
  });

  it('marks an unresponsive started attach unconfirmed without starting a late session', async () => {
    const connected = deferred<AcpBridge>();
    const bridge = { newSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: () => connected.promise });
    runtime.start(params('attaching'));
    runtime.beginClosing(performance.now() + 30);
    const result = await runtime.startClosingWork();
    expect(result).toMatchObject({ timedOut: true, initializationConfirmed: false });
    const forced = expect(runtime.shutdown({ force: true })).rejects.toThrow('Worker ACP shutdown failed');
    connected.resolve(bridge as unknown as AcpBridge);
    await forced;
    await runtime.waitForIdle();
    expect(bridge.newSession).not.toHaveBeenCalled();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it('does not create a replacement session when closing interrupts recovery', async () => {
    const close = deferred<void>();
    const historyError = new Error("The current provider can't read this thread's earlier reasoning, which another provider encrypted.");
    const bridge = {
      loadSession: vi.fn().mockResolvedValue(undefined), newSession: vi.fn(),
      promptSession: vi.fn().mockResolvedValueOnce(ended).mockRejectedValueOnce(historyError),
      cancelSession: vi.fn(), close: vi.fn(() => close.promise),
    };
    const connectAcp = vi.fn().mockResolvedValue(bridge);
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp });
    runtime.start({ ...params('recovering'), resumeAcpSessionId: 'old-session' });
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('recovering', 'work');
    await tick();
    expect(bridge.close).toHaveBeenCalledOnce();
    runtime.beginClosing(performance.now() + 10_000);
    const closing = runtime.startClosingWork();
    close.resolve();
    expect(await closing).toMatchObject({ targeted: 1, confirmed: 0, unconfirmed: 1, initializationConfirmed: true });
    expect(connectAcp).toHaveBeenCalledOnce();
    expect(bridge.newSession).not.toHaveBeenCalled();
    expect(bridge.promptSession).toHaveBeenCalledTimes(2);
    await runtime.shutdown({ force: true });
  });

  it('waits separately for close even after the common stopping deadline', async () => {
    const { runtime, bridge, old, stop } = setup();
    const close = deferred<void>();
    bridge.close.mockReturnValue(close.promise);
    runtime.start(params('one'));
    await runtime.waitForIdle();
    runtime.sendWorkerMessage('one', 'work');
    runtime.beginClosing(performance.now() + 100);
    const stopping = runtime.startClosingWork();
    old.resolve(cancelled);
    await tick();
    stop.resolve(ended);
    expect(await stopping).toMatchObject({ timedOut: false, targeted: 1, confirmed: 1 });
    let finished = false;
    const shutdown = runtime.shutdown().then(() => { finished = true; });
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(finished).toBe(false);
    close.resolve();
    await shutdown;
    expect(finished).toBe(true);
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it('does not send stop to idle or attach sleeping workers', async () => {
    const { runtime, bridge } = setup();
    runtime.start(params('idle'));
    await runtime.waitForIdle();
    runtime.start(params('sleeping'), { lazy: true });
    runtime.beginClosing(performance.now() + 10_000);
    expect(await runtime.startClosingWork()).toMatchObject({ targeted: 0, unconfirmed: 0, initializationConfirmed: true });
    expect(bridge.newSession).toHaveBeenCalledOnce();
    expect(bridge.promptSession).toHaveBeenCalledOnce();
    await runtime.shutdown();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it('lets an in-flight init settle without sending accepted queued work or a stop prompt', async () => {
    const init = deferred<{ stopReason: string }>();
    const bridge = {
      newSession: vi.fn().mockResolvedValue('session'),
      promptSession: vi.fn(() => init.promise), cancelSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: async () => bridge as unknown as AcpBridge });
    runtime.start(params('one'));
    await tick();
    expect(bridge.promptSession).toHaveBeenCalledOnce();
    expect(runtime.sendWorkerMessage('one', 'accepted').status).toBe('queued');
    runtime.beginClosing(performance.now() + 10_000);
    const closing = runtime.startClosingWork();
    expect(runtime.sendWorkerMessage('one', 'late').status).toBe('error');
    init.resolve(ended);
    expect(await closing).toMatchObject({ targeted: 0, timedOut: false, initializationConfirmed: true });
    expect(runtime.pendingInstructionCounts().resident).toBe(1);
    expect(bridge.promptSession).toHaveBeenCalledOnce();
    expect(bridge.cancelSession).not.toHaveBeenCalled();
    await runtime.shutdown();
  });

  it('converges an already-started attach without starting a session after closing', async () => {
    const connected = deferred<AcpBridge>();
    const bridge = { newSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: () => connected.promise });
    runtime.start(params('attaching'));
    runtime.beginClosing(performance.now() + 10_000);
    const closing = runtime.startClosingWork();
    connected.resolve(bridge as unknown as AcpBridge);
    expect(await closing).toMatchObject({ targeted: 0, initializationConfirmed: true, timedOut: false });
    expect(bridge.newSession).not.toHaveBeenCalled();
    expect(bridge.close).toHaveBeenCalledOnce();
    await runtime.shutdown();
  });
});
