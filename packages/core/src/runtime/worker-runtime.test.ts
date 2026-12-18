import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpBridge } from '../acp/acp-bridge.js';
import { ConductorInbox } from './conductor-inbox.js';
import { WorkerRuntime } from './worker-runtime.js';

const TEST_WORKTREE = {
  path: '/tmp/wt',
  branch: 'ensemble/issue-1',
  issue: {
    owner: 'org',
    repo: 'repo',
    number: 1,
    url: 'https://github.com/org/repo/issues/1',
  },
};

describe('ConductorInbox', () => {
  it('fulfills permission requests via inbox listener', async () => {
    const inbox = new ConductorInbox();
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') {
        inbox.fulfillPermission(message.id, {
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });
      }
    });

    const handler = inbox.createPermissionHandler('worker-1');
    const decision = await handler({ toolName: 'read', sessionId: 'sess-1' });
    await inbox.drain();

    expect(decision.outcome).toEqual({
      outcome: 'selected',
      optionId: 'allow-once',
    });
  });

  it('publishes worker completion to listeners', async () => {
    const inbox = new ConductorInbox();
    const completed: string[] = [];

    inbox.subscribe((message) => {
      if (message.type === 'worker.completed') {
        completed.push(message.workerId);
      }
    });

    inbox.publishWorkerCompleted('worker-abc', {
      name: 'ping-1',
      kind: 'ping',
      issue: TEST_WORKTREE.issue,
      worktree: TEST_WORKTREE,
      prompt: 'done',
      promptResult: { stopReason: 'end_turn' },
      acpSessionId: 'sess-1',
    });

    await inbox.drain();
    expect(completed).toEqual(['worker-abc']);
  });
});

function createMockBridge(close = vi.fn()): AcpBridge {
  return {
    newSession: vi.fn().mockResolvedValue('sess-1'),
    loadSession: vi.fn().mockResolvedValue(undefined),
    promptSession: vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'pong',
    }),
    close,
  } as unknown as AcpBridge;
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('WorkerRuntime', () => {
  it('rejects new work and start after the session gate, retaining attaching instruction counts', async () => {
    const inbox = new ConductorInbox();
    const connected = createDeferred<AcpBridge>();
    let closing = false;
    const runtime = new WorkerRuntime({ inbox, connectAcp: () => connected.promise, isClosing: () => closing });
    const params = { name: 'ping-1', kind: 'ping', issueUrl: TEST_WORKTREE.issue.url,
      worktree: TEST_WORKTREE, sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } };
    runtime.start(params, { lazy: true });
    expect(runtime.sendWorkerMessage('ping-1', 'first secret').status).toBe('sent');
    expect(runtime.sendWorkerMessage('ping-1', 'second secret').status).toBe('queued');
    closing = true;
    expect(runtime.sendWorkerMessage('ping-1', 'rejected').status).toBe('error');
    expect(() => runtime.start({ ...params, name: 'new-worker' })).toThrow('shutdown');
    expect(runtime.pendingInstructionCounts()).toEqual({ resident: 0, attaching: 2 });
    // The existing force path reports an in-flight attach as unconfirmed.
    const shutdown = expect(runtime.shutdown({ force: true })).rejects.toThrow('Worker ACP shutdown failed');
    connected.resolve(createMockBridge(vi.fn().mockResolvedValue(undefined)));
    await shutdown;
    await runtime.waitForIdle();
  });

  it('keeps a restarted worker unaffected by an old attempt diagnostic', async () => {
    const inbox = new ConductorInbox();
    const failures: string[] = [];
    inbox.subscribe((message) => { if (message.type === 'worker.failed') failures.push(message.error); });
    const callbacks: Array<NonNullable<import('../acp/acp-process.js').SpawnAcpProcessOptions['onProcessDiagnostic']>> = [];
    const diagnostics: string[] = [];
    const first = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const second = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const runtime = new WorkerRuntime({ inbox,
      spawn: { onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic.attemptId) },
      connectAcp: async ({ spawn }) => {
        callbacks.push(spawn!.onProcessDiagnostic!);
        return callbacks.length === 1 ? first : second;
      },
    });
    runtime.start({ name: 'ping-1', kind: 'ping', issueUrl: TEST_WORKTREE.issue.url,
      worktree: TEST_WORKTREE, sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    await runtime.waitForIdle();
    await runtime.restartWorker('ping-1', 'sess-1');
    callbacks[0]!({ attemptId: 'dfbe6951-3f1a-4eed-90cb-251c3d537034', observedAt: 10, identity: 'external', outcome: 'exit', exitCode: 8, signal: null, stderr: { state: 'disabled', truncated: false } }, 'ping-1');
    expect(diagnostics).toHaveLength(1);
    expect(runtime.getWorkerStatus('ping-1')?.state).toBe('idle');
    expect(runtime.sendWorkerMessage('ping-1', 'work').status).toBe('sent');
    await runtime.waitForIdle();
    await inbox.drain();
    expect(failures).toEqual([]);
    expect(second.promptSession).toHaveBeenCalled();
    await runtime.shutdown();
  });

  it('assigns a fresh real process attempt when restarting a saved session', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'restart-worker-process-'));
    const diagnostics: import('../acp/acp-process-diagnostics.js').AcpProcessDiagnostic[] = [];
    const script = [
      'require("node:readline").createInterface({input:process.stdin}).on("line", line => {',
      ' const m=JSON.parse(line); if(!m.id) return;',
      ' const result=m.method==="session/new" ? {sessionId:"sess-1"} : m.method==="session/prompt" ? {stopReason:"end_turn"} : {};',
      ' process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n");',
      ' if(m.method==="session/new" || m.method==="session/prompt") setTimeout(() => process.exit(12), 150);',
      '});',
    ].join('\n');
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), spawn: {
      command: process.execPath, args: ['-e', script], authenticate: { kind: 'skip' },
      onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    } });
    runtime.start({ name: 'ping-1', kind: 'ping', issueUrl: TEST_WORKTREE.issue.url,
      worktree: { ...TEST_WORKTREE, path: directory }, sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    try {
      await vi.waitFor(() => expect(diagnostics).toHaveLength(1), { timeout: 5_000 });
      await runtime.restartWorker('ping-1', 'sess-1');
      expect(runtime.sendWorkerMessage('ping-1', 'work').status).toBe('sent');
      await runtime.waitForIdle();
      await vi.waitFor(() => expect(diagnostics).toHaveLength(2), { timeout: 5_000 });
      expect(diagnostics[0]!.attemptId).not.toBe(diagnostics[1]!.attemptId);
      expect(diagnostics.map((diagnostic) => diagnostic.exitCode)).toEqual([12, 12]);
    } finally {
      await runtime.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  }, 12_000);

  it('finishes an in-flight round once when the ACP child exits with inherited pipes open', async () => {
    const inbox = new ConductorInbox();
    const failures: string[] = [];
    const diagnostics: number[] = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.failed') failures.push(message.error);
    });
    const script = [
      'const rl = require("node:readline").createInterface({input: process.stdin});',
      'rl.on("line", line => {',
      '  const m = JSON.parse(line); if (!m.id) return;',
      '  if (m.method === "session/prompt") {',
      '    require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{}, 8000)"], {stdio:"inherit"}).unref();',
      '    process.exit(17);',
      '  }',
      '  process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:m.method === "session/new" ? {sessionId:"fixture"} : {}}) + "\\n");',
      '});',
    ].join('\n');
    const runtime = new WorkerRuntime({ inbox });
    runtime.start({
      name: 'ping-1', kind: 'ping', issueUrl: TEST_WORKTREE.issue.url,
      worktree: { ...TEST_WORKTREE, path: process.cwd() },
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
      spawn: { command: process.execPath, args: ['-e', script], authenticate: { kind: 'skip' }, onProcessDiagnostic: (diagnostic) => { if (diagnostic.exitCode !== null) diagnostics.push(diagnostic.exitCode); } },
    });
    await runtime.waitForIdle();
    await inbox.drain();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('code=17');
    expect(diagnostics).toEqual([17]);
    expect(runtime.getWorkerStatus('ping-1')?.state).toBe('idle');
    await runtime.shutdown();
  }, 8_000);
  it('retries migration from the old session if shutdown interrupts bootstrap', async () => {
    const report = createDeferred<{ stopReason: string; responseText: string }>();
    const firstBridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    firstBridge.cancelSession = vi.fn();
    vi.mocked(firstBridge.promptSession).mockReturnValueOnce(report.promise);
    const committed = vi.fn().mockResolvedValue(undefined);
    const issue = { ...TEST_WORKTREE.issue, url: 'workspace://research' };
    const params = { name: 'ping-1', kind: 'ping', issueUrl: issue.url,
      worktree: { ...TEST_WORKTREE, issue }, sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
      resumeAcpSessionId: 'old-session', migrateWorkspacePrompt: true };
    const first = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(firstBridge), onWorkerSessionRecovered: committed });
    first.start(params);
    await vi.waitFor(() => expect(firstBridge.promptSession).toHaveBeenCalledOnce());
    const stopping = first.shutdown({ force: true });
    report.resolve({ stopReason: 'end_turn', responseText: 'late report' });
    await stopping;
    expect(committed).not.toHaveBeenCalled();
    expect(first.listAttachedForResume()).toHaveLength(0);
    const retryBridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const retry = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(retryBridge), onWorkerSessionRecovered: committed });
    retry.start(params);
    await retry.waitForIdle();
    expect(retryBridge.loadSession).not.toHaveBeenCalled();
    expect(committed).toHaveBeenCalledWith(expect.objectContaining({ previousSessionId: 'old-session', reason: 'workspace_prompt_migration' }));
    expect(retry.sendWorkerMessage('ping-1', 'work').status).toBe('error');
    await retry.shutdown();
  });

  it.each(['new', 'resume', 'recovery'] as const)(
    'uses workspace prompts through attach and dispatch (%s)', async (mode) => {
      const bridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
      if (mode === 'recovery') vi.mocked(bridge.loadSession).mockRejectedValueOnce(new Error('load failed'));
      const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(bridge) });
      const issue = { ...TEST_WORKTREE.issue, url: 'workspace://research' };
      runtime.start({
        name: 'explore', kind: 'explore', issueUrl: issue.url,
        worktree: { ...TEST_WORKTREE, issue },
        sessionState: { workers: [{ name: 'explore', kind: 'explore' }], kinds: ['explore'] },
        ...(mode !== 'new' ? { resumeAcpSessionId: 'saved' } : {}),
      });
      await runtime.waitForIdle();
      const calls = vi.mocked(bridge.promptSession).mock.calls;
      const firstPrompt = calls[0]![1];
      expect(firstPrompt).not.toMatch(/Issue|\bPR\b|GitHub|\bgh\b/);
      if (mode === 'resume') {
        expect(firstPrompt).toContain('前回の続き');
        expect(bridge.loadSession).toHaveBeenCalledOnce();
      } else {
        expect(firstPrompt).toContain('作業場 **research**');
        expect(firstPrompt).toContain('permission を要求する');
        if (mode === 'recovery') expect(firstPrompt).toContain('以前の会話はこの session に引き継がれていません');
      }
      if (mode === 'recovery') {
        expect(runtime.sendWorkerMessage('explore', '調査してください').status).toBe('error');
        await runtime.confirmWorkerHandoff('explore', runtime.inspectWorkerHandoff('explore').token);
      }
      expect(runtime.sendWorkerMessage('explore', '調査してください').status).toBe('sent');
      await runtime.waitForIdle();
      expect(vi.mocked(bridge.promptSession).mock.calls.at(-1)?.[1]).toBe('調査してください');
      expect(vi.mocked(bridge.promptSession).mock.calls.at(-1)?.[0]).toBe(mode === 'resume' ? 'saved' : 'sess-1');
      await runtime.shutdown();
    },
  );
  it('closes a delayed attach without starting its prompt after forced shutdown', async () => {
    const connection = createDeferred<AcpBridge>();
    const close = vi.fn().mockResolvedValue(undefined);
    const bridge = createMockBridge(close);
    const connectAcp = vi.fn(() => connection.promise);
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp });
    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await vi.waitFor(() => expect(connectAcp).toHaveBeenCalledOnce());
    await expect(runtime.shutdown({ force: true })).rejects.toThrow(/shutdown failed/);
    connection.resolve(bridge);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(bridge.promptSession).not.toHaveBeenCalled();
  });

  it('does not deliver delayed ACP updates after forced shutdown', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'late-worker-save-'));
    const path = join(directory, 'history');
    await writeFile(path, 'before');
    const inbox = new ConductorInbox();
    const result = createDeferred<{ stopReason: string }>();
    let lateUpdate: ((update: unknown) => void) | undefined;
    const writes: Promise<void>[] = [];
    const onAcpUpdate = vi.fn(() => {
      writes.push(writeFile(path, 'late update'));
    });
    const runtime = new WorkerRuntime({
      inbox,
      onAcpUpdate,
      connectAcp: async () => ({
        ...createMockBridge(vi.fn().mockResolvedValue(undefined)),
        promptSession: vi.fn((_id: string, _prompt: string, options: { onUpdate: (update: unknown) => void }) => {
          lateUpdate = options.onUpdate;
          return result.promise;
        }),
        cancelSession: vi.fn(),
      }) as unknown as AcpBridge,
    });
    try {
      runtime.start({
        name: 'ping-1',
        issueUrl: TEST_WORKTREE.issue.url,
        kind: 'ping',
        prompt: { instructions: ['pong'] },
        worktree: TEST_WORKTREE,
        sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
      });
      await vi.waitFor(() => expect(lateUpdate).toBeDefined());
      await runtime.shutdown({ force: true });
      lateUpdate!({
        sessionId: 'sess-1',
        update: { sessionUpdate: 'tool_call', toolCallId: 'late' },
      });
      await Promise.all(writes);
      expect(await readFile(path, 'utf8')).toBe('before');
      expect(onAcpUpdate).not.toHaveBeenCalled();
      result.resolve({ stopReason: 'cancelled' });
      await runtime.waitForIdle();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not load or dispatch a worker awaiting recreation after a rename', async () => {
    const bridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const connect = vi.fn().mockResolvedValue(bridge);
    const committed = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({
      inbox: new ConductorInbox(), connectAcp: connect,
      onWorkerSessionRecovered: committed,
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping',
      worktree: TEST_WORKTREE, resumeAcpSessionId: 'old-id', recreateRequired: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    expect(connect).not.toHaveBeenCalled();
    expect(runtime.sendWorkerMessage('ping-1', 'work').status).toBe('error');
    await runtime.recreateWorker('ping-1', 'old-id');
    expect(bridge.loadSession).not.toHaveBeenCalled();
    expect(bridge.newSession).toHaveBeenCalledOnce();
    expect(committed).toHaveBeenCalledWith(expect.objectContaining({
      previousSessionId: 'old-id', reason: 'explicit',
    }));
    expect(runtime.sendWorkerMessage('ping-1', 'work').status).toBe('error');
    await runtime.shutdown();
  });

  it('restores a pending handoff and blocks instructions until confirmation', async () => {
    const bridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const confirm = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({
      inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(bridge),
      onWorkerHandoffConfirmed: confirm,
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping',
      worktree: TEST_WORKTREE, resumeAcpSessionId: 'saved', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    expect(bridge.promptSession).toHaveBeenCalledWith(
      'saved', expect.stringContaining('引き継ぎ確認が完了していません'), expect.any(Object),
    );
    expect(runtime.sendWorkerMessage('ping-1', 'continue').status).toBe('error');
    await runtime.confirmWorkerHandoff('ping-1', runtime.inspectWorkerHandoff('ping-1').token);
    expect(confirm).toHaveBeenCalledWith('ping-1', 'saved');
    expect(runtime.sendWorkerMessage('ping-1', 'continue').status).toBe('sent');
    await runtime.waitForIdle();
    await runtime.shutdown();
  });

  it('rejects early confirmation through attach and report delivery, even with lazy workers', async () => {
    const load = createDeferred<void>();
    const report = createDeferred<{ stopReason: string; responseText: string }>();
    const delivered = createDeferred<void>();
    const releaseDelivery = createDeferred<void>();
    const inbox = new ConductorInbox();
    inbox.subscribe(async (message) => {
      if (message.type === 'worker.completed') {
        delivered.resolve();
        await releaseDelivery.promise;
      }
    });
    const bridge = {
      loadSession: vi.fn().mockReturnValue(load.promise),
      promptSession: vi.fn().mockReturnValue(report.promise),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const confirm = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({ inbox, connectAcp: vi.fn().mockResolvedValue(bridge), onWorkerHandoffConfirmed: confirm });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'saved', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    }, { lazy: true });
    await vi.waitFor(() => expect(bridge.loadSession).toHaveBeenCalledOnce());
    await expect(runtime.confirmWorkerHandoff('ping-1', 'unknown')).rejects.toThrow('handoff report');
    expect(runtime.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    load.resolve();
    await vi.waitFor(() => expect(bridge.promptSession).toHaveBeenCalledOnce());
    await expect(runtime.confirmWorkerHandoff('ping-1', 'unknown')).rejects.toThrow('handoff report');
    const prompt = vi.mocked(bridge.promptSession).mock.calls[0]![1];
    expect(prompt).toContain('引き継ぎ確認が完了していません');
    expect(prompt).not.toContain('中断していた作業を再開してください');
    report.resolve({ stopReason: 'end_turn', responseText: '中断操作を確認しました' });
    await delivered.promise;
    await expect(runtime.confirmWorkerHandoff('ping-1', 'unknown')).rejects.toThrow('handoff report');
    expect(confirm).not.toHaveBeenCalled();
    releaseDelivery.resolve();
    await runtime.waitForIdle();
    await expect(runtime.confirmWorkerHandoff('ping-1', 'unknown')).rejects.toThrow('Inspect the handoff report');
    expect(runtime.inspectWorkerHandoff('ping-1').report).toBe('中断操作を確認しました');
    await runtime.confirmWorkerHandoff('ping-1', runtime.inspectWorkerHandoff('ping-1').token);
    expect(confirm).toHaveBeenCalledOnce();
    expect(bridge.promptSession).toHaveBeenCalledOnce();
    await runtime.shutdown();
  });

  it.each(['error', 'cancelled', 'empty', 'incomplete'])('keeps the handoff gate closed when resume bootstrap is %s', async (failure) => {
    const bridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    vi.mocked(bridge.promptSession).mockImplementation(async () => {
      if (failure === 'error') throw new Error('bootstrap failed');
      if (failure === 'cancelled') return { stopReason: 'cancelled', responseText: 'partial' };
      if (failure === 'incomplete') return { stopReason: 'max_tokens', responseText: 'partial' };
      return { stopReason: 'end_turn', responseText: '  ' };
    });
    const confirm = vi.fn();
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(bridge), onWorkerHandoffConfirmed: confirm });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'saved', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    await expect(runtime.confirmWorkerHandoff('ping-1', 'unknown')).rejects.toThrow('handoff report');
    expect(runtime.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    expect(confirm).not.toHaveBeenCalled();
    await runtime.shutdown();
  });

  it('invalidates the old handoff when recreation commits but closing the previous bridge fails', async () => {
    const oldBridge = createMockBridge(vi.fn().mockRejectedValue(new Error('close failed')));
    vi.mocked(oldBridge.promptSession).mockResolvedValue({ stopReason: 'end_turn', responseText: 'old report' });
    const candidate = {
      newSession: vi.fn().mockResolvedValue('new-id'),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'new report' }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const confirmed = vi.fn().mockResolvedValue(undefined);
    const committed = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({
      inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(candidate),
      onWorkerSessionRecovered: committed, onWorkerHandoffConfirmed: confirmed,
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'old-id', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    const old = runtime.inspectWorkerHandoff('ping-1');
    expect(old.report).toBe('old report');
    await expect(runtime.recreateWorker('ping-1', 'old-id')).rejects.toThrow('old connection did not close');
    expect(committed).toHaveBeenCalledWith(expect.objectContaining({ acpSessionId: 'new-id' }));
    await expect(runtime.confirmWorkerHandoff('ping-1', old.token)).rejects.toThrow();
    expect(confirmed).not.toHaveBeenCalled();
    expect(runtime.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    expect(runtime.inspectWorkerHandoff('ping-1').report).toBe('new report');
    await expect(runtime.shutdown()).rejects.toThrow(/restart the owning process/);
  });

  it('reports an unconfirmed old ACP close during forced shutdown', async () => {
    const closeGate = createDeferred<void>();
    const oldBridge = createMockBridge(vi.fn(() => closeGate.promise));
    const candidate = createMockBridge(vi.fn().mockResolvedValue(undefined));
    candidate.cancelSession = vi.fn();
    vi.mocked(candidate.newSession).mockResolvedValue('new-id');
    vi.mocked(candidate.promptSession).mockResolvedValue({ stopReason: 'end_turn', responseText: 'handoff' });
    const runtime = new WorkerRuntime({
      inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(candidate),
      onWorkerSessionRecovered: vi.fn().mockResolvedValue(undefined),
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'sess-1',
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    const recreation = runtime.recreateWorker('ping-1', 'sess-1');
    await vi.waitFor(() => expect(oldBridge.close).toHaveBeenCalledOnce());
    await expect(runtime.shutdown({ force: true })).rejects.toThrow(/shutdown failed/);
    closeGate.resolve();
    await recreation;
  });

  it('serializes confirmation against recreation and rejects a second confirmation', async () => {
    const saved = createDeferred<void>();
    const confirm = vi.fn().mockReturnValue(saved.promise);
    const bridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(bridge), onWorkerHandoffConfirmed: confirm });
    runtime.start({ name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'saved', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    await runtime.waitForIdle();
    const { token } = runtime.inspectWorkerHandoff('ping-1');
    const confirmation = runtime.confirmWorkerHandoff('ping-1', token);
    expect(confirm).toHaveBeenCalledWith('ping-1', 'saved');
    await expect(runtime.recreateWorker('ping-1', 'saved')).rejects.toThrow('busy');
    await expect(runtime.confirmWorkerHandoff('ping-1', token)).rejects.toThrow();
    expect(runtime.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    saved.resolve();
    await confirmation;
    await runtime.shutdown();
  });

  it('requires a fresh inspection after confirmation persistence fails', async () => {
    const bridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const confirm = vi.fn().mockRejectedValueOnce(new Error('save failed')).mockResolvedValueOnce(undefined);
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(bridge), onWorkerHandoffConfirmed: confirm });
    runtime.start({ name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'saved', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    await runtime.waitForIdle();
    const oldToken = runtime.inspectWorkerHandoff('ping-1').token;
    await expect(runtime.confirmWorkerHandoff('ping-1', oldToken)).rejects.toThrow('save failed');
    await expect(runtime.confirmWorkerHandoff('ping-1', oldToken)).rejects.toThrow('Inspect the handoff report');
    expect(runtime.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    await runtime.confirmWorkerHandoff('ping-1', runtime.inspectWorkerHandoff('ping-1').token);
    expect(confirm).toHaveBeenCalledTimes(2);
    await runtime.shutdown();
  });

  it.each(['bootstrap', 'save'])('invalidates the old token when recreation fails at %s', async (stage) => {
    const oldBridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const bootstrap = createDeferred<{ stopReason: string; responseText: string }>();
    const candidate = {
      newSession: vi.fn().mockResolvedValue('new-id'),
      promptSession: vi.fn().mockReturnValue(bootstrap.promise),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(),
      connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(candidate),
      onWorkerSessionRecovered: vi.fn().mockRejectedValue(new Error('save outcome unknown')) });
    runtime.start({ name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'old-id', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    await runtime.waitForIdle();
    const { token } = runtime.inspectWorkerHandoff('ping-1');
    const attempt = runtime.recreateWorker('ping-1', 'old-id');
    await vi.waitFor(() => expect(candidate.promptSession).toHaveBeenCalledOnce());
    await expect(runtime.confirmWorkerHandoff('ping-1', token)).rejects.toThrow();
    if (stage === 'bootstrap') bootstrap.reject(new Error('bootstrap failed'));
    else bootstrap.resolve({ stopReason: 'end_turn', responseText: 'new report' });
    await expect(attempt).rejects.toThrow();
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('old-id');
    await expect(runtime.confirmWorkerHandoff('ping-1', token)).rejects.toThrow();
    if (stage === 'bootstrap') expect(runtime.inspectWorkerHandoff('ping-1').report).toBe('pong');
    else expect(() => runtime.inspectWorkerHandoff('ping-1')).toThrow('handoff report');
    expect(runtime.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    await runtime.shutdown();
  });

  it('requires a new report and token after restarting the committed generation', async () => {
    const old = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const runtime = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(old) });
    runtime.start({ name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'old-id', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    await runtime.waitForIdle();
    const stale = runtime.inspectWorkerHandoff('ping-1').token;
    await runtime.shutdown();
    const resumedBridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    vi.mocked(resumedBridge.promptSession).mockResolvedValue({ stopReason: 'end_turn', responseText: 'new generation report' });
    const resumed = new WorkerRuntime({ inbox: new ConductorInbox(), connectAcp: vi.fn().mockResolvedValue(resumedBridge) });
    resumed.start({ name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping', worktree: TEST_WORKTREE,
      resumeAcpSessionId: 'new-id', handoffPending: true,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] } });
    await resumed.waitForIdle();
    await expect(resumed.confirmWorkerHandoff('ping-1', stale)).rejects.toThrow();
    expect(resumed.inspectWorkerHandoff('ping-1').report).toBe('new generation report');
    expect(resumed.sendWorkerMessage('ping-1', 'old instruction').status).toBe('error');
    await resumed.confirmWorkerHandoff('ping-1', resumed.inspectWorkerHandoff('ping-1').token);
    await resumed.shutdown();
  });

  it('allows explicit recreation after builtin Pi rejects an unexpected load failure', async () => {
    const oldBridge = {
      loadSession: vi.fn().mockRejectedValue(new Error('map missing')),
      newSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('replacement'),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'checked' }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const committed = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({
      inbox: new ConductorInbox(),
      connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(newBridge),
      onWorkerSessionRecovered: committed,
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping',
      worktree: TEST_WORKTREE, resumeAcpSessionId: 'saved',
      acpFingerprint: { preset: 'pi', piRuntime: 'builtin', command: 'pi-acp', args: [] },
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    expect(oldBridge.newSession).not.toHaveBeenCalled();
    expect(runtime.getWorkerStatus('ping-1')?.state).toBe('failed');
    expect(await runtime.recreateWorker('ping-1', 'saved')).toBe('checked');
    expect(committed).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'explicit', previousSessionId: 'saved', acpSessionId: 'replacement',
    }));
    await runtime.shutdown();
  });

  it.each(['bootstrap', 'save'])('keeps the old session when explicit recreation fails at %s', async (stage) => {
    const oldBridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const closeCandidate = vi.fn().mockResolvedValue(undefined);
    const candidate = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      promptSession: stage === 'bootstrap'
        ? vi.fn().mockRejectedValue(new Error('bootstrap failed'))
        : vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'handoff report' }),
      close: closeCandidate,
    } as unknown as AcpBridge;
    const runtime = new WorkerRuntime({
      inbox: new ConductorInbox(),
      connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(candidate),
      onWorkerSessionRecovered: stage === 'save'
        ? vi.fn().mockRejectedValue(new Error('save failed'))
        : vi.fn(),
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    await expect(runtime.recreateWorker('ping-1', 'sess-1')).rejects.toThrow();
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-1');
    expect(closeCandidate).toHaveBeenCalledOnce();
    await runtime.shutdown();
  });

  it('publishes explicit recreation only after its bootstrap and durable callback succeed', async () => {
    const inbox = new ConductorInbox();
    const oldBridge = createMockBridge(vi.fn().mockResolvedValue(undefined));
    const newPrompt = createDeferred<{ stopReason: string; responseText: string }>();
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      promptSession: vi.fn().mockReturnValue(newPrompt.promise),
      close: vi.fn().mockResolvedValue(undefined),
      cancelSession: vi.fn(),
    } as unknown as AcpBridge;
    const committed = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({
      inbox, connectAcp: vi.fn().mockResolvedValueOnce(oldBridge).mockResolvedValueOnce(newBridge),
      onWorkerSessionRecovered: committed,
    });
    runtime.start({
      name: 'ping-1', issueUrl: TEST_WORKTREE.issue.url, kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: { workers: [{ name: 'ping-1', kind: 'ping' }], kinds: ['ping'] },
    });
    await runtime.waitForIdle();
    await inbox.drain();
    const pending = runtime.recreateWorker('ping-1', 'sess-1');
    await vi.waitFor(() => expect(newBridge.promptSession).toHaveBeenCalledOnce());
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-1');
    expect(runtime.sendWorkerMessage('ping-1', 'work').status).toBe('error');
    expect(committed).not.toHaveBeenCalled();
    newPrompt.resolve({ stopReason: 'end_turn', responseText: 'ready' });
    await pending;
    expect(committed).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'explicit', previousSessionId: 'sess-1', acpSessionId: 'sess-new',
    }));
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-new');
    await runtime.shutdown();
  });

  it('attaches workers and reports harness init prompt completion via inbox', async () => {
    const inbox = new ConductorInbox();
    const completed: Array<{ workerId: string; source?: string }> = [];
    const promptTelemetry: string[] = [];
    const workerStates: string[] = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.completed') {
        completed.push({
          workerId: message.workerId,
          source: message.result.source,
        });
      }
    });

    const close = vi.fn().mockResolvedValue(undefined);
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () => createMockBridge(close),
      onPromptTelemetry: (event) => {
        promptTelemetry.push(event.phase);
      },
      onWorkerState: (event) => {
        workerStates.push(event.state);
      },
    });
    const workerId = runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    expect(workerId).toBeTruthy();

    await runtime.waitForIdle();
    await inbox.drain();

    expect(runtime.runningCount).toBe(0);
    expect(runtime.attachedCount).toBe(1);
    expect(completed).toEqual([{ workerId, source: 'harness' }]);
    expect(promptTelemetry).toEqual(['started', 'completed']);
    expect(workerStates).toEqual(['attaching', 'processing', 'idle']);
    expect(close).not.toHaveBeenCalled();

    await runtime.shutdown();
    expect(close).toHaveBeenCalledOnce();
    expect(runtime.attachedCount).toBe(0);
  });

  it('forwards ACP session/update to onAcpUpdate during prompt', async () => {
    const inbox = new ConductorInbox();
    const acpUpdates: string[] = [];

    const promptSession = vi.fn(
      async (
        _sessionId: string,
        _prompt: string,
        options?: { onUpdate?: (update: unknown) => void },
      ) => {
        options?.onUpdate?.({
          sessionId: 'sess-1',
          update: { sessionUpdate: 'agent_thought_chunk' },
        });
        return { stopReason: 'end_turn', responseText: 'pong' };
      },
    );

    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () =>
        ({
          newSession: vi.fn().mockResolvedValue('sess-1'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession,
          close: vi.fn().mockResolvedValue(undefined),
        }) as unknown as AcpBridge,
      onAcpUpdate: (event) => {
        acpUpdates.push(event.sessionUpdate);
      },
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      systemPrompt: 'pong',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await runtime.waitForIdle();
    expect(acpUpdates).toContain('agent_thought_chunk');
    await runtime.shutdown();
  });

  it('increments runningCount synchronously when sendWorkerMessage starts a round', async () => {
    const inbox = new ConductorInbox();
    let resolveInit: (() => void) | undefined;
    const initPrompt = new Promise<void>((resolve) => {
      resolveInit = resolve;
    });

    const promptSession = vi.fn(async () => {
      if (!resolveInit) {
        return { stopReason: 'end_turn', responseText: 'pong' };
      }
      await initPrompt;
      resolveInit = undefined;
      return { stopReason: 'end_turn', responseText: 'pong' };
    });

    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () =>
        ({
          newSession: vi.fn().mockResolvedValue('sess-1'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession,
          close: vi.fn().mockResolvedValue(undefined),
        }) as unknown as AcpBridge,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await vi.waitFor(() => {
      expect(promptSession).toHaveBeenCalledOnce();
    });
    resolveInit!();
    await runtime.waitForIdle();

    const sent = runtime.sendWorkerMessage('ping-1', 'follow-up task');
    expect(sent).toEqual({ status: 'sent', worker: 'ping-1' });
    expect(runtime.runningCount).toBe(1);

    await runtime.waitForIdle();
    await runtime.shutdown();
  });

  it('keeps runningCount non-zero while an inbox permission request is pending', async () => {
    const inbox = new ConductorInbox();
    let permissionId: string | undefined;
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') {
        permissionId = message.id;
      }
    });
    const runtime = new WorkerRuntime({ inbox });

    const decisionPromise = inbox.createPermissionHandler('worker-1')({
      toolName: 'Shell',
      raw: { command: 'echo test' },
    });

    await vi.waitFor(() => {
      expect(permissionId).toBeDefined();
      expect(runtime.runningCount).toBe(1);
    });

    inbox.fulfillPermission(permissionId!, {
      outcome: { outcome: 'selected', optionId: 'deny' },
    });
    await decisionPromise;
    expect(runtime.runningCount).toBe(0);
  });

  it('queues sendWorkerMessage while processing and drains after round completes', async () => {
    const inbox = new ConductorInbox();
    const prompts: string[] = [];
    let resolveFirst: (() => void) | undefined;
    const firstPrompt = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });

    const promptSession = vi.fn(async (_sessionId: string, prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        await firstPrompt;
      }
      return { stopReason: 'end_turn', responseText: 'pong' };
    });

    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () =>
        ({
          newSession: vi.fn().mockResolvedValue('sess-1'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession,
          close: vi.fn().mockResolvedValue(undefined),
        }) as unknown as AcpBridge,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await vi.waitFor(() => {
      expect(promptSession).toHaveBeenCalledOnce();
    });

    const queued = runtime.sendWorkerMessage('ping-1', 'follow-up task');
    expect(queued).toEqual({
      status: 'queued',
      worker: 'ping-1',
      position: 1,
    });

    resolveFirst!();
    await runtime.waitForIdle();
    await inbox.drain();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe('follow-up task');
    expect(runtime.attachedCount).toBe(1);

    await runtime.shutdown();
  });

  it('emits prompt.failed telemetry when attach fails', async () => {
    const inbox = new ConductorInbox();
    const promptTelemetry: Array<{ phase: string; error?: string }> = [];
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () => {
        throw new Error('attach failed');
      },
      onPromptTelemetry: (event) => {
        promptTelemetry.push({ phase: event.phase, error: event.error });
      },
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await runtime.waitForIdle();
    await inbox.drain();

    expect(promptTelemetry).toEqual([
      { phase: 'started' },
      { phase: 'failed', error: 'attach failed' },
    ]);
    expect(runtime.attachedCount).toBe(0);
    expect(runtime.listWorkerStatuses()).toEqual([
      expect.objectContaining({
        name: 'ping-1',
        state: 'failed',
        error: 'attach failed',
      }),
    ]);
  });

  it('emits prompt.failed telemetry when init prompt fails', async () => {
    const inbox = new ConductorInbox();
    const failures: Array<{ scope?: string; failureStage?: string; acpSessionId?: string }> = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.failed') failures.push(message);
    });
    const promptTelemetry: Array<{ phase: string; error?: string }> = [];
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () =>
        ({
          newSession: vi.fn().mockResolvedValue('sess-1'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession: vi.fn().mockRejectedValue(new Error('prompt failed')),
          close: vi.fn().mockResolvedValue(undefined),
        }) as unknown as AcpBridge,
      onPromptTelemetry: (event) => {
        promptTelemetry.push({ phase: event.phase, error: event.error });
      },
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await runtime.waitForIdle();
    await inbox.drain();

    expect(promptTelemetry).toEqual([
      { phase: 'started' },
      { phase: 'failed', error: 'prompt failed' },
    ]);
    expect(runtime.attachedCount).toBe(1);
    expect(runtime.getWorkerStatus('ping-1')?.state).toBe('idle');
    expect(failures).toMatchObject([
      {
        scope: 'round',
        failureStage: 'round',
        acpSessionId: 'sess-1',
      },
    ]);
  });

  it('replaces an unreadable resumed thread and does not replay the interrupted conductor instruction', async () => {
    const inbox = new ConductorInbox();
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider or account encrypted. Start a new thread.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({
        stopReason: 'end_turn',
        responseText: 'resumed',
      })
      .mockRejectedValueOnce(historyError);
    const oldClose = vi.fn().mockResolvedValue(undefined);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: oldClose,
    } as unknown as AcpBridge;
    const newPromptSession = vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'ready',
    });
    const newSession = vi.fn().mockResolvedValue('sess-new');
    const newClose = vi.fn().mockResolvedValue(undefined);
    const newBridge = {
      newSession,
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: newClose,
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });
    const workerId = runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });

    await runtime.waitForIdle();
    await inbox.drain();
    const resumePrompt = oldPromptSession.mock.calls[0]?.[1];

    expect(runtime.sendWorkerMessage('ping-1', 'inspect the current issue')).toEqual({
      status: 'sent',
      worker: 'ping-1',
    });
    await runtime.waitForIdle();
    await inbox.drain();

    expect(oldPromptSession).toHaveBeenNthCalledWith(
      2,
      'sess-old',
      'inspect the current issue',
      expect.any(Object),
    );
    expect(oldClose).toHaveBeenCalledOnce();
    expect(connectAcp).toHaveBeenCalledTimes(2);
    expect(newSession).toHaveBeenCalledOnce();
    expect(newSession).toHaveBeenCalledWith(TEST_WORKTREE.path);
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(newPromptSession.mock.calls[0]?.[0]).toBe('sess-new');
    expect(newPromptSession.mock.calls[0]?.[1]).not.toBe(resumePrompt);
    expect(newPromptSession.mock.calls[0]?.[1]).toContain('pong');
    expect(onWorkerSessionRecovered).toHaveBeenCalledWith({
      workerId,
      name: 'ping-1',
      kind: 'ping',
      reason: 'prompt_history_unreadable',
      previousSessionId: 'sess-old',
      acpSessionId: 'sess-new',
      acpCwd: TEST_WORKTREE.path,
    });
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-new');

    await runtime.shutdown();
    expect(newClose).toHaveBeenCalledOnce();
  });

  it('recovers when the resume init prompt cannot read the saved thread history', async () => {
    const inbox = new ConductorInbox();
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi.fn().mockRejectedValue(historyError);
    const oldClose = vi.fn().mockResolvedValue(undefined);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: oldClose,
    } as unknown as AcpBridge;
    const newPromptSession = vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'ready',
    });
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });

    await runtime.waitForIdle();
    await inbox.drain();

    expect(oldBridge.loadSession).toHaveBeenCalledOnce();
    expect(oldPromptSession).toHaveBeenCalledOnce();
    expect(newBridge.newSession).toHaveBeenCalledOnce();
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(newPromptSession.mock.calls[0]?.[0]).toBe('sess-new');
    expect(newPromptSession.mock.calls[0]?.[1]).toContain('pong');
    expect(onWorkerSessionRecovered).toHaveBeenCalledOnce();
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-new');

    await runtime.shutdown();
  });

  it.each([false, true])(
    'does not replay an interrupted instruction after history failure (tool activity: %s)',
    async (toolActivityObserved) => {
    const inbox = new ConductorInbox();
    const failures: string[] = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.failed') failures.push(message.error);
    });
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    let oldPromptCount = 0;
    const oldPromptSession = vi.fn(
      async (
        _sessionId: string,
        _prompt: string,
        options?: { onUpdate?: (update: unknown) => void },
      ) => {
        oldPromptCount++;
        if (oldPromptCount === 1) {
          return { stopReason: 'end_turn' };
        }
        if (toolActivityObserved) {
          options?.onUpdate?.({
            sessionId: 'sess-old',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'call-1',
              title: 'write_file',
            },
          });
        }
        throw historyError;
      },
    );
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const newPromptSession = vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'ready',
    });
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();

    runtime.sendWorkerMessage('ping-1', 'apply the requested change');
    await runtime.waitForIdle();
    await inbox.drain();

    expect(oldPromptSession).toHaveBeenCalledTimes(2);
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(newPromptSession.mock.calls[0]?.[1]).toContain('pong');
    expect(onWorkerSessionRecovered).toHaveBeenCalledOnce();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('instruction was not replayed');

    expect(runtime.sendWorkerMessage('ping-1', 'inspect current state')).toMatchObject({
      status: 'error',
      message: expect.stringContaining('handoff confirmation'),
    });
    await runtime.confirmWorkerHandoff('ping-1', runtime.inspectWorkerHandoff('ping-1').token);
    expect(runtime.sendWorkerMessage('ping-1', 'inspect current state')).toEqual({
      status: 'sent',
      worker: 'ping-1',
    });
    await runtime.waitForIdle();
    await inbox.drain();
    expect(newPromptSession).toHaveBeenCalledTimes(2);
    expect(newPromptSession.mock.calls[1]?.[1]).toBe('inspect current state');
    expect(
      newPromptSession.mock.calls.some(
        ([, prompt]) => prompt === 'apply the requested change',
      ),
    ).toBe(false);
    await runtime.shutdown();
    },
  );

  it('does not replace a resumed thread after a generic prompt error', async () => {
    const inbox = new ConductorInbox();
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockRejectedValueOnce(new Error('prompt timed out'));
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi.fn().mockResolvedValue(oldBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();
    await inbox.drain();

    runtime.sendWorkerMessage('ping-1', 'inspect the current issue');
    await runtime.waitForIdle();
    await inbox.drain();

    expect(connectAcp).toHaveBeenCalledOnce();
    expect(oldBridge.newSession).not.toHaveBeenCalled();
    expect(onWorkerSessionRecovered).not.toHaveBeenCalled();
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-old');
    await runtime.shutdown();
  });

  it('fails the worker after recovery bootstrap fails and rejects later instructions', async () => {
    const inbox = new ConductorInbox();
    const failures: string[] = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.failed') failures.push(message.error);
    });
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockRejectedValueOnce(historyError);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const newPromptSession = vi.fn().mockRejectedValue(historyError);
    const newSession = vi.fn().mockResolvedValue('sess-new');
    const newClose = vi.fn().mockResolvedValue(undefined);
    const newBridge = {
      newSession,
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: newClose,
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();
    await inbox.drain();

    runtime.sendWorkerMessage('ping-1', 'inspect the current issue');
    await runtime.waitForIdle();
    await inbox.drain();

    expect(connectAcp).toHaveBeenCalledTimes(2);
    expect(newSession).toHaveBeenCalledOnce();
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(newClose).toHaveBeenCalledOnce();
    expect(onWorkerSessionRecovered).not.toHaveBeenCalled();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('session recovery did not complete');
    expect(runtime.attachedCount).toBe(0);
    expect(runtime.getWorkerStatus('ping-1')).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('session recovery did not complete'),
    });
    expect(runtime.sendWorkerMessage('ping-1', 'try again')).toMatchObject({
      status: 'error',
      message: expect.stringContaining('failed to initialize'),
    });
    await runtime.shutdown();
  });

  it('discards a preempted instruction during recovery without cancelling the closed thread', async () => {
    const inbox = new ConductorInbox();
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockRejectedValueOnce(historyError);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    let resolveNewBridge!: (bridge: AcpBridge) => void;
    const pendingBridge = new Promise<AcpBridge>((resolve) => {
      resolveNewBridge = resolve;
    });
    const newPromptSession = vi.fn().mockResolvedValue({
      stopReason: 'end_turn',
      responseText: 'ready',
    });
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockReturnValueOnce(pendingBridge);
    const runtime = new WorkerRuntime({ inbox, connectAcp });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();
    await inbox.drain();

    runtime.sendWorkerMessage('ping-1', 'old instruction');
    await vi.waitFor(() => expect(connectAcp).toHaveBeenCalledTimes(2));
    expect(
      runtime.sendWorkerMessage('ping-1', 'urgent instruction', {
        preempt: true,
      }),
    ).toEqual({ status: 'preempted', worker: 'ping-1' });
    expect(oldBridge.cancelSession).not.toHaveBeenCalled();

    resolveNewBridge(newBridge);
    await runtime.waitForIdle();
    await inbox.drain();

    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(
      newPromptSession.mock.calls.some(
        ([, prompt]) => prompt === 'old instruction',
      ),
    ).toBe(false);
    await runtime.shutdown();
  });

  it('does not cancel recovery bootstrap or run the queued preempt instruction', async () => {
    const inbox = new ConductorInbox();
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockRejectedValueOnce(historyError);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const bootstrapStarted = createDeferred<void>();
    const bootstrapResult = createDeferred<{ stopReason: string; responseText: string }>();
    const newPromptSession = vi.fn(
      (_sessionId: string, prompt: string) => {
        if (prompt.includes('pong')) {
          bootstrapStarted.resolve();
          return bootstrapResult.promise;
        }
        return Promise.resolve({ stopReason: 'end_turn' });
      },
    );
    const newCancelSession = vi.fn();
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: newCancelSession,
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();

    runtime.sendWorkerMessage('ping-1', 'old instruction');
    await bootstrapStarted.promise;
    expect(
      runtime.sendWorkerMessage('ping-1', 'urgent instruction', {
        preempt: true,
      }),
    ).toEqual({ status: 'preempted', worker: 'ping-1' });
    expect(newCancelSession).not.toHaveBeenCalled();

    bootstrapResult.resolve({ stopReason: 'end_turn', responseText: 'handoff reviewed' });
    await runtime.waitForIdle();
    await inbox.drain();

    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(
      newPromptSession.mock.calls.some(
        ([, prompt]) => prompt === 'old instruction',
      ),
    ).toBe(false);
    expect(onWorkerSessionRecovered).toHaveBeenCalledOnce();
    await runtime.shutdown();
  });

  it('reports bootstrap failure and discards a pending preempt instruction', async () => {
    const inbox = new ConductorInbox();
    const failures: string[] = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.failed') failures.push(message.error);
    });
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockRejectedValueOnce(historyError);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const bootstrapStarted = createDeferred<void>();
    const bootstrapResult = createDeferred<{ stopReason: string }>();
    const newPromptSession = vi.fn((_sessionId: string, _prompt: string) => {
      bootstrapStarted.resolve();
      return bootstrapResult.promise;
    });
    const newClose = vi.fn().mockResolvedValue(undefined);
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: vi.fn(),
      close: newClose,
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();

    runtime.sendWorkerMessage('ping-1', 'old instruction');
    await bootstrapStarted.promise;
    expect(
      runtime.sendWorkerMessage('ping-1', 'urgent instruction', {
        preempt: true,
      }),
    ).toEqual({ status: 'preempted', worker: 'ping-1' });
    expect(newBridge.cancelSession).not.toHaveBeenCalled();

    bootstrapResult.reject(new Error('bootstrap unavailable'));
    await runtime.waitForIdle();
    await inbox.drain();

    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(newClose).toHaveBeenCalledOnce();
    expect(onWorkerSessionRecovered).not.toHaveBeenCalled();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('session recovery did not complete');
    expect(failures[0]).toContain('bootstrap unavailable');
    expect(runtime.sendWorkerMessage('ping-1', 'after failure')).toMatchObject({
      status: 'error',
    });
    await runtime.shutdown();
  });

  it('does not persist recovery when close interrupts the bootstrap prompt', async () => {
    const inbox = new ConductorInbox();
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    const oldPromptSession = vi
      .fn()
      .mockResolvedValueOnce({ stopReason: 'end_turn' })
      .mockRejectedValueOnce(historyError);
    const oldClose = vi.fn().mockResolvedValue(undefined);
    const oldBridge = {
      newSession: vi.fn(),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: oldPromptSession,
      cancelSession: vi.fn(),
      close: oldClose,
    } as unknown as AcpBridge;
    const bootstrapStarted = createDeferred<void>();
    const bootstrapResult = createDeferred<{ stopReason: string }>();
    const newPromptSession = vi.fn(
      (_sessionId: string, _prompt: string) => {
        bootstrapStarted.resolve();
        return bootstrapResult.promise;
      },
    );
    const newClose = vi.fn().mockResolvedValue(undefined);
    const newCancelSession = vi.fn(() => {
      bootstrapResult.resolve({ stopReason: 'cancelled' });
    });
    const newBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn(),
      promptSession: newPromptSession,
      cancelSession: newCancelSession,
      close: newClose,
    } as unknown as AcpBridge;
    const connectAcp = vi
      .fn()
      .mockResolvedValueOnce(oldBridge)
      .mockResolvedValueOnce(newBridge);
    const onWorkerSessionRecovered = vi.fn();
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      onWorkerSessionRecovered,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    await runtime.waitForIdle();

    runtime.sendWorkerMessage('ping-1', 'inspect the current issue');
    await bootstrapStarted.promise;

    await runtime.shutdown({ force: true });
    await runtime.waitForIdle();
    await inbox.drain();

    expect(oldClose).toHaveBeenCalledOnce();
    expect(newCancelSession).toHaveBeenCalledOnce();
    expect(newClose).toHaveBeenCalledOnce();
    expect(newPromptSession).toHaveBeenCalledOnce();
    expect(onWorkerSessionRecovered).not.toHaveBeenCalled();
  });

  it('keeps a shared ACP bridge open while recovering one worker session', async () => {
    const inbox = new ConductorInbox();
    const historyError = new Error(
      "The current provider can't read this thread's earlier reasoning, which another provider encrypted.",
    );
    let historyFailureUsed = false;
    const promptSession = vi.fn(
      async (sessionId: string, prompt: string) => {
        if (
          sessionId === 'sess-old' &&
          prompt === 'inspect the current issue' &&
          !historyFailureUsed
        ) {
          historyFailureUsed = true;
          throw historyError;
        }
        return { stopReason: 'end_turn', responseText: 'ready' };
      },
    );
    const sharedClose = vi.fn().mockResolvedValue(undefined);
    const sharedBridge = {
      newSession: vi.fn().mockResolvedValue('sess-new'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession,
      cancelSession: vi.fn(),
      close: sharedClose,
    } as unknown as AcpBridge;
    const connectAcp = vi.fn().mockResolvedValue(sharedBridge);
    const runtime = new WorkerRuntime({
      inbox,
      connectAcp,
      ownsWorkerAcpConnections: false,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-old',
    });
    runtime.start({
      name: 'ping-2',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [
          { name: 'ping-1', kind: 'ping' },
          { name: 'ping-2', kind: 'ping' },
        ],
        kinds: ['ping'],
      },
      resumeAcpSessionId: 'sess-other',
    });
    await runtime.waitForIdle();

    runtime.sendWorkerMessage('ping-1', 'inspect the current issue');
    await runtime.waitForIdle();
    await inbox.drain();

    expect(connectAcp).toHaveBeenCalledTimes(3);
    expect(sharedBridge.newSession).toHaveBeenCalledOnce();
    expect(promptSession.mock.calls).toHaveLength(4);
    expect(
      promptSession.mock.calls.some(
        ([sessionId, prompt]) =>
          sessionId === 'sess-new' &&
          prompt === 'inspect the current issue',
      ),
    ).toBe(false);
    expect(sharedClose).not.toHaveBeenCalled();
    expect(runtime.getAttached('ping-1')?.session.sessionId).toBe('sess-new');
    expect(runtime.getAttached('ping-2')?.session.sessionId).toBe('sess-other');

    expect(runtime.sendWorkerMessage('ping-2', 'still usable')).toEqual({
      status: 'sent',
      worker: 'ping-2',
    });
    await runtime.waitForIdle();
    expect(promptSession).toHaveBeenCalledWith(
      'sess-other',
      'still usable',
      expect.any(Object),
    );

    await runtime.shutdown();
    expect(sharedClose).not.toHaveBeenCalled();
  });

  it('preempts in-flight prompt and runs the new instruction', async () => {
    const inbox = new ConductorInbox();
    const completed: string[] = [];
    inbox.subscribe((message) => {
      if (message.type === 'worker.completed') {
        completed.push(message.workerId);
      }
    });

    const prompts: string[] = [];
    let cancelFirst: (() => void) | undefined;
    const cancelSession = vi.fn(() => {
      cancelFirst?.();
    });

    const promptSession = vi.fn((_sessionId: string, prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        return new Promise<{ stopReason: string; responseText?: string }>(
          (resolve) => {
            cancelFirst = () => resolve({ stopReason: 'cancelled' });
          },
        );
      }
      return Promise.resolve({
        stopReason: 'end_turn',
        responseText: 'pong',
      });
    });

    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () =>
        ({
          newSession: vi.fn().mockResolvedValue('sess-1'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession,
          cancelSession,
          close: vi.fn().mockResolvedValue(undefined),
        }) as unknown as AcpBridge,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await vi.waitFor(() => {
      expect(promptSession).toHaveBeenCalledOnce();
    });

    const preempted = runtime.sendWorkerMessage('ping-1', 'urgent task', {
      preempt: true,
    });
    expect(preempted).toEqual({ status: 'preempted', worker: 'ping-1' });
    expect(cancelSession).toHaveBeenCalledOnce();

    cancelFirst!();
    await runtime.waitForIdle();
    await inbox.drain();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe('urgent task');
    expect(completed).toHaveLength(1);

    await runtime.shutdown();
  });

  it('force shutdown cancels in-flight prompts without waiting for idle', async () => {
    const inbox = new ConductorInbox();
    const cancelSession = vi.fn();
    let resolvePrompt: (() => void) | undefined;
    const close = vi.fn().mockResolvedValue(undefined);

    const promptSession = vi.fn(
      () =>
        new Promise<{ stopReason: string }>((resolve) => {
          resolvePrompt = () => resolve({ stopReason: 'cancelled' });
        }),
    );

    const runtime = new WorkerRuntime({
      inbox,
      connectAcp: async () =>
        ({
          newSession: vi.fn().mockResolvedValue('sess-1'),
          loadSession: vi.fn().mockResolvedValue(undefined),
          promptSession,
          cancelSession,
          close,
        }) as unknown as AcpBridge,
    });

    runtime.start({
      name: 'ping-1',
      issueUrl: TEST_WORKTREE.issue.url,
      kind: 'ping',
      prompt: { instructions: ['pong'] },
      worktree: TEST_WORKTREE,
      sessionState: {
        workers: [{ name: 'ping-1', kind: 'ping' }],
        kinds: ['ping'],
      },
    });

    await vi.waitFor(() => {
      expect(promptSession).toHaveBeenCalledOnce();
      expect(runtime.listWorkerStatuses()[0]?.state).toBe('processing');
    });

    const shutdownPromise = runtime.shutdown({ force: true });
    await expect(shutdownPromise).resolves.toBeUndefined();
    expect(cancelSession).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(runtime.attachedCount).toBe(0);

    resolvePrompt?.();
    await runtime.waitForIdle();
  });
});
