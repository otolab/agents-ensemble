import { describe, expect, it, vi } from 'vitest';
import type { AcpBridge } from '../acp/acp-bridge.js';
import { JsonRpcResponseError } from '../acp/json-rpc-peer.js';
import type { AcpSpawnFingerprint } from '../acp/resolve-acp-spawn.js';
import { ConductorInbox } from './conductor-inbox.js';
import { WorkerRuntime } from './worker-runtime.js';
import type { InboxMessage } from './types.js';

const worktree = {
  path: '/tmp/wt', branch: 'ensemble/issue-1',
  issue: { owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1' },
};
const builtinPi: AcpSpawnFingerprint = { preset: 'pi', piRuntime: 'builtin', command: 'pi-acp', args: [] };
const byoPi: AcpSpawnFingerprint = { preset: 'pi', piRuntime: 'byo', command: 'pi-acp', args: [] };
const external: AcpSpawnFingerprint = { preset: 'custom', command: 'agent', args: [] };
const marker = { piAcp: { kind: 'prompt_failure' } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function markedError(data: unknown = marker) {
  return new JsonRpcResponseError({ code: -32603, message: 'fixture diagnostic', data });
}

function params(acpFingerprint: AcpSpawnFingerprint) {
  return {
    name: 'worker', kind: 'test', issueUrl: worktree.issue.url, worktree, acpFingerprint,
    sessionState: { workers: [{ name: 'worker', kind: 'test' }], kinds: ['test'] },
  };
}

describe('builtin Pi prompt failures', () => {
  it.each([
    { label: 'marked builtin failure', fingerprint: builtinPi, error: markedError(), report: true },
    { label: 'ordinary builtin failure', fingerprint: builtinPi, error: new Error('fixture diagnostic'), report: false },
    { label: 'unmarked JSON-RPC failure', fingerprint: builtinPi, error: markedError({}), report: false },
    { label: 'different Pi marker', fingerprint: builtinPi, error: markedError({ piAcp: { kind: 'other' } }), report: false },
    { label: 'marked BYO Pi failure', fingerprint: byoPi, error: markedError(), report: false },
    { label: 'marked external failure', fingerprint: external, error: markedError(), report: false },
  ])('handles $label during preempt', async ({ fingerprint, error, report }) => {
    const inbox = new ConductorInbox();
    const messages: InboxMessage[] = [];
    inbox.subscribe(message => { messages.push(message); });
    const interrupted = deferred<{ stopReason: string; responseText?: string }>();
    const promptSession = vi.fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn', responseText: 'initialized' })
      .mockReturnValueOnce(interrupted.promise)
      .mockResolvedValueOnce({ stopReason: 'end_turn', responseText: 'urgent done' });
    const cancelSession = vi.fn();
    const bridge = {
      newSession: vi.fn().mockResolvedValue('sess-1'), promptSession, cancelSession,
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const runtime = new WorkerRuntime({ inbox, connectAcp: async () => bridge });
    runtime.start(params(fingerprint));
    await runtime.waitForIdle();
    await inbox.drain();
    messages.length = 0;

    expect(runtime.sendWorkerMessage('worker', 'old')).toMatchObject({ status: 'sent' });
    await vi.waitFor(() => expect(promptSession).toHaveBeenCalledTimes(2));
    expect(runtime.sendWorkerMessage('worker', 'urgent', { preempt: true })).toMatchObject({ status: 'preempted' });
    expect(cancelSession).toHaveBeenCalledOnce();
    interrupted.reject(error);
    await vi.waitFor(() => expect(promptSession).toHaveBeenCalledTimes(3));
    await runtime.waitForIdle();
    await inbox.drain();

    const failures = messages.filter(message => message.type === 'worker.failed');
    expect(failures).toHaveLength(report ? 1 : 0);
    if (report) expect(failures[0]).toMatchObject({ error: 'fixture diagnostic', scope: 'round' });
    expect(messages.filter(message => message.type === 'worker.completed')).toHaveLength(1);
    expect(promptSession).toHaveBeenCalledTimes(3);
    expect(promptSession.mock.calls[2]?.[1]).toBe('urgent');
    expect(runtime.getWorkerStatus('worker')?.state).toBe('idle');
    await runtime.shutdown();
  });

  it('keeps cancel-before-failure as cancellation and executes the preempting instruction', async () => {
    const inbox = new ConductorInbox();
    const messages: InboxMessage[] = [];
    inbox.subscribe(message => { messages.push(message); });
    const interrupted = deferred<{ stopReason: string }>();
    const promptSession = vi.fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockReturnValueOnce(interrupted.promise)
      .mockResolvedValueOnce({ stopReason: 'end_turn', responseText: 'urgent done' });
    const bridge = {
      newSession: vi.fn().mockResolvedValue('sess-1'), promptSession, cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const runtime = new WorkerRuntime({ inbox, connectAcp: async () => bridge });
    runtime.start(params(builtinPi));
    await runtime.waitForIdle();
    await inbox.drain();
    messages.length = 0;
    runtime.sendWorkerMessage('worker', 'old');
    await vi.waitFor(() => expect(promptSession).toHaveBeenCalledTimes(2));
    runtime.sendWorkerMessage('worker', 'urgent', { preempt: true });
    interrupted.resolve({ stopReason: 'cancelled' });
    await vi.waitFor(() => expect(promptSession).toHaveBeenCalledTimes(3));
    await runtime.waitForIdle();
    await inbox.drain();
    expect(messages.filter(message => message.type === 'worker.failed')).toHaveLength(0);
    expect(messages.filter(message => message.type === 'worker.completed')).toHaveLength(1);
    expect(promptSession.mock.calls[2]?.[1]).toBe('urgent');
    await runtime.shutdown();
  });

  it('reports marked lazy init failure and discards a pending preempt instruction', async () => {
    const inbox = new ConductorInbox();
    const messages: InboxMessage[] = [];
    inbox.subscribe(message => { messages.push(message); });
    const initial = deferred<{ stopReason: string }>();
    const promptSession = vi.fn().mockReturnValue(initial.promise);
    const close = vi.fn().mockResolvedValue(undefined);
    const bridge = { newSession: vi.fn().mockResolvedValue('sess-1'), promptSession, cancelSession: vi.fn(), close } as unknown as AcpBridge;
    const runtime = new WorkerRuntime({ inbox, connectAcp: async () => bridge });
    runtime.start(params(builtinPi), { lazy: true });
    runtime.sendWorkerMessage('worker', 'old');
    await vi.waitFor(() => expect(promptSession).toHaveBeenCalledOnce());
    expect(runtime.sendWorkerMessage('worker', 'urgent', { preempt: true })).toMatchObject({ status: 'queued' });
    expect(bridge.cancelSession).not.toHaveBeenCalled();
    initial.reject(markedError());
    await runtime.waitForIdle();
    await inbox.drain();
    expect(messages.filter(message => message.type === 'worker.failed')).toHaveLength(1);
    expect(messages.find(message => message.type === 'worker.failed')).toMatchObject({
      scope: 'worker', failureStage: 'init', error: expect.stringContaining('fixture diagnostic'),
    });
    expect(promptSession).toHaveBeenCalledOnce();
    expect(runtime.getWorkerStatus('worker')?.state).toBe('failed');
    await runtime.shutdown();
  });
});
