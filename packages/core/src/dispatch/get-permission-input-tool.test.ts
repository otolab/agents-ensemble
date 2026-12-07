import { describe, expect, it, vi } from 'vitest';
import type { AcpBridge } from '../acp/acp-bridge.js';
import type { PermissionHandler } from '../acp/types.js';
import { PermissionPipeline } from '../permission/permission-pipeline.js';
import { parsePermissionRequest } from '../permission/permission-request.js';
import { WorkerSession } from '../runtime/worker-session.js';
import { encode, encodeVersion, gateDisplay, gateFrameBody, gateInput, selectOptions } from '../../test/fixtures/permission-title-frame.js';
import { createGetPermissionInputTool } from './get-permission-input-tool.js';
import { toPiCodingAgentTools } from '../conductor/conductor-tool-pi-adapter.js';

const title = encode(gateDisplay, gateFrameBody);
const raw = (sessionId: unknown = 'session', frame = title) => ({
  sessionId, toolCall: { toolCallId: 'pi-ui', title: frame, rawInput: { method: 'select', title: frame, options: selectOptions } },
  options: selectOptions.map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' })),
});
const worktree = { path: '/tmp/wt', branch: 'ensemble/issue-1', issue: {
  owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1',
} };

async function fixture() {
  const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
  let handler: PermissionHandler | undefined;
  const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
    workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
    connectAcp: async () => ({
      newSession: vi.fn().mockResolvedValue('session'), loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn(async (_id: string, _prompt: string, options: { permissionHandler: PermissionHandler }) => {
        handler = options.permissionHandler;
        return { stopReason: 'end_turn', responseText: 'ok' };
      }),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as AcpBridge,
    permissionPipeline: pipeline });
  worker.startWorkers();
  await worker.runtime.waitForIdle();
  const tool = createGetPermissionInputTool({ pending: pipeline.pending, runtime: worker.runtime }).get_permission_input!;
  const decisions: Promise<unknown>[] = [];
  return { worker, pipeline, tool, decisions, handler: () => handler! };
}

async function addPending(f: Awaited<ReturnType<typeof fixture>>, params: unknown, handler = f.handler()) {
  const previous = new Set(f.pipeline.pending.list().map((p) => p.id));
  f.decisions.push(handler(params));
  await vi.waitFor(() => expect(f.pipeline.pending.size).toBe(previous.size + 1), { timeout: 5000, interval: 10 });
  return f.pipeline.pending.list().find((entry) => !previous.has(entry.id))!;
}

async function cleanup(f: Awaited<ReturnType<typeof fixture>>) {
  for (const pending of f.pipeline.pending.list()) f.pipeline.resolveAndFulfill(f.worker.inbox, pending.id, 'cancelled');
  await Promise.all(f.decisions);
  await f.worker.stop();
}

describe('get_permission_input', () => {
  it('uses the current resident scope and returns the whole framed input until resolution', async () => {
    const f = await fixture();
    try {
      const pending = await addPending(f, raw());
      const result = await f.tool.execute({ pendingId: pending.id });
      expect(result.structuredContent).toEqual({ status: 'available', pendingId: pending.id,
        workerId: pending.workerId, sessionId: 'session', gateRequestId: gateFrameBody.requestId,
        executionId: gateFrameBody.executionId, toolName: null, toolNameReason: 'not_carried_in_frame', input: gateInput });
      expect(result.content[0]?.text).toContain('本物末尾');
      const [piTool] = toPiCodingAgentTools({ get_permission_input: f.tool });
      const piResult = await piTool!.execute('tool-call', { pendingId: pending.id });
      expect(piResult.details).toEqual(result.structuredContent);
      expect(piResult.content).toEqual(result.content);
      expect(f.worker.inbox.pendingPermissionCount).toBe(1);
      expect(Object.keys(pending).sort()).toEqual(['createdAt', 'id', 'request', 'workerId']);
      f.pipeline.resolveAndFulfill(f.worker.inbox, pending.id, true);
      expect((await f.tool.execute({ pendingId: pending.id })).structuredContent).toEqual({
        status: 'unavailable', pendingId: pending.id, reason: 'pending_not_found' });
      expect((await f.tool.execute({ pendingId: 'missing' })).structuredContent).toEqual({
        status: 'unavailable', pendingId: 'missing', reason: 'pending_not_found' });
      await expect(f.tool.execute({ pendingId: '' })).rejects.toThrow('requires pendingId');
    } finally { await cleanup(f); }
  });

  it('returns v2 tool/parent identity or the sender input failure for the same scoped pending', async () => {
    const f = await fixture();
    const body = { version: 2, requestId: 'gate-v2', executionId: 'child', toolName: 'read',
      parent: { status: 'known', executionId: 'parent' }, input: { status: 'available', payload: JSON.stringify(gateInput) } };
    try {
      const frame = encodeVersion(gateDisplay, body, 2);
      const pending = await addPending(f, raw('session', frame));
      expect((await f.tool.execute({ pendingId: pending.id })).structuredContent).toEqual({ status: 'available',
        pendingId: pending.id, workerId: pending.workerId, sessionId: 'session', gateRequestId: 'gate-v2',
        executionId: 'child', toolName: 'read', parent: body.parent, input: gateInput });
      f.pipeline.resolveAndFulfill(f.worker.inbox, pending.id, 'cancelled');
      const bad = encodeVersion(gateDisplay, { ...body, input: { status: 'unavailable', reason: 'input_not_lossless_json' } }, 2);
      const unavailable = await addPending(f, raw('session', bad));
      expect((await f.tool.execute({ pendingId: unavailable.id })).structuredContent).toEqual({ status: 'unavailable',
        pendingId: unavailable.id, workerId: unavailable.workerId, sessionId: 'session', reason: 'sender_input_unavailable',
        inputReason: 'input_not_lossless_json', gateRequestId: 'gate-v2', executionId: 'child', toolName: 'read', parent: body.parent });
      f.pipeline.resolveAndFulfill(f.worker.inbox, unavailable.id, 'cancelled');
      expect((await f.tool.execute({ pendingId: unavailable.id })).structuredContent?.reason).toBe('pending_not_found');
    } finally { await cleanup(f); }
  });

  it('does not substitute input on mismatch, bad frame, missing scope, cancellation or cleanup', async () => {
    const f = await fixture();
    try {
      for (const params of [raw('other'), raw(null), raw('session', 'ordinary')]) {
        const pending = await addPending(f, params);
        expect((await f.tool.execute({ pendingId: pending.id })).structuredContent).toEqual({
          status: 'unavailable', pendingId: pending.id, workerId: pending.workerId, reason: 'scope_or_frame_unavailable' });
        f.pipeline.resolveAndFulfill(f.worker.inbox, pending.id, 'cancelled');
        expect((await f.tool.execute({ pendingId: pending.id })).structuredContent?.reason).toBe('pending_not_found');
      }
      const workerId = f.worker.startedWorkerIds[0]!;
      const fallback = await addPending(f, raw(), f.worker.inbox.createPermissionHandler(workerId));
      expect((await f.tool.execute({ pendingId: fallback.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      f.pipeline.denyPendingForWorker(f.worker.inbox, workerId);
      expect((await f.tool.execute({ pendingId: fallback.id })).structuredContent?.reason).toBe('pending_not_found');
      f.pipeline.evaluate('unattached', 'unknown-worker', parsePermissionRequest(raw()));
      expect((await f.tool.execute({ pendingId: 'unattached' })).structuredContent).toEqual({
        status: 'unavailable', pendingId: 'unattached', workerId: 'unknown-worker', reason: 'current_worker_session_unavailable' });
      f.pipeline.denyPendingForWorker(f.worker.inbox, 'unknown-worker');
    } finally { await cleanup(f); }
  });

  it.each(['new', 'load'] as const)('returns unavailable during session/%s before the session is confirmed', async (operation) => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let fallback: PermissionHandler | undefined;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      ...(operation === 'load' ? { restoredWorkerSessions: { w: { acpSessionId: 'session' } } } : {}),
      connectAcp: async (options) => {
        fallback = options.permissionHandler;
        return { newSession: async () => { await fallback!(raw()); return 'session'; },
          loadSession: async (_id: string, _cwd: string, handler: PermissionHandler) => { await handler(raw()); },
          promptSession: async () => ({ stopReason: 'end_turn', responseText: 'ok' }), close: async () => {} } as unknown as AcpBridge;
      }, permissionPipeline: pipeline });
    const tool = createGetPermissionInputTool({ pending: pipeline.pending, runtime: worker.runtime }).get_permission_input!;
    try {
      worker.startWorkers();
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
      const pending = pipeline.pending.list()[0]!;
      expect((await tool.execute({ pendingId: pending.id })).structuredContent).toEqual({
        status: 'unavailable', pendingId: pending.id, workerId: pending.workerId, reason: 'current_worker_session_unavailable' });
      expect(worker.inbox.pendingPermissionCount).toBe(1);
      pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await worker.runtime.waitForIdle();
      expect((await tool.execute({ pendingId: pending.id })).structuredContent?.reason).toBe('pending_not_found');
    } finally {
      for (const pending of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await worker.stop();
    }
  });

  it.each(['new', 'load'] as const)('does not retroactively bind a session/%s request but binds the established connection fallback', async (operation) => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let fallback!: PermissionHandler;
    let controlDecision: Promise<unknown> | undefined;
    let release!: () => void;
    const resume = new Promise<void>((resolve) => { release = resolve; });
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      ...(operation === 'load' ? { restoredWorkerSessions: { w: { acpSessionId: 'session' } } } : {}),
      connectAcp: async (options) => {
        fallback = options.permissionHandler!;
        return {
          newSession: async () => { controlDecision = fallback(raw()); await resume; return 'session'; },
          loadSession: async (_id: string, _cwd: string, handler: PermissionHandler) => { controlDecision = handler(raw()); await resume; },
          promptSession: async () => ({ stopReason: 'end_turn', responseText: 'ok' }), close: async () => {},
        } as unknown as AcpBridge;
      }, permissionPipeline: pipeline });
    const tool = createGetPermissionInputTool({ pending: pipeline.pending, runtime: worker.runtime }).get_permission_input!;
    let fallbackDecision: Promise<unknown> | undefined;
    try {
      worker.startWorkers();
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
      const control = pipeline.pending.list()[0]!;
      expect((await tool.execute({ pendingId: control.id })).structuredContent?.reason).toBe('current_worker_session_unavailable');
      release();
      await vi.waitFor(() => expect(worker.runtime.getAttached('w')).toBeDefined(), { timeout: 5000, interval: 10 });
      expect(worker.runtime.getAttached('w')!.session.sessionId).toBe('session');
      expect((await tool.execute({ pendingId: control.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      fallbackDecision = fallback(raw());
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(2), { timeout: 5000, interval: 10 });
      const current = pipeline.pending.list().find((p) => p.id !== control.id)!;
      expect((await tool.execute({ pendingId: current.id })).structuredContent).toMatchObject({
        status: 'available', pendingId: current.id, sessionId: 'session', input: gateInput });
      expect(worker.inbox.pendingPermissionCount).toBe(2);
    } finally {
      release();
      for (const p of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, p.id, 'cancelled');
      await Promise.all([controlDecision, fallbackDecision]);
      await worker.stop();
    }
  });

  it('leaves the fallback unbound when the injected connection is shared', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let fallback!: PermissionHandler;
    let promptHandler!: PermissionHandler;
    let decision: Promise<unknown> | undefined;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      ownsWorkerAcpConnections: false,
      connectAcp: async (options) => {
        fallback = options.permissionHandler!;
        return { newSession: async () => 'session', loadSession: async () => {},
          promptSession: async (_id: string, _prompt: string, options: { permissionHandler: PermissionHandler }) => {
            promptHandler = options.permissionHandler;
            return { stopReason: 'end_turn', responseText: 'ok' };
          }, close: async () => {} } as unknown as AcpBridge;
      }, permissionPipeline: pipeline });
    const tool = createGetPermissionInputTool({ pending: pipeline.pending, runtime: worker.runtime }).get_permission_input!;
    try {
      worker.startWorkers();
      await worker.runtime.waitForIdle();
      decision = fallback(raw());
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
      const pending = pipeline.pending.list()[0]!;
      expect((await tool.execute({ pendingId: pending.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await decision;
      decision = promptHandler(raw());
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
      const prompt = pipeline.pending.list()[0]!;
      expect((await tool.execute({ pendingId: prompt.id })).structuredContent).toMatchObject({ status: 'available', input: gateInput });
    } finally {
      for (const p of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, p.id, 'cancelled');
      await decision;
      await worker.stop();
    }
  });

  it('retrieves the actual recreate candidate init prompt and never reuses old or replaced scopes', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const fallbacks: PermissionHandler[] = [];
    const decisions: Promise<unknown>[] = [];
    const initPrompts: string[] = [];
    let aborting = false;
    let connections = 0;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      connectAcp: async (options) => {
        const index = connections++;
        const fallback = options.permissionHandler!;
        fallbacks.push(fallback);
        return {
          newSession: async () => {
            if (index === 1 && !aborting) await fallback(raw());
            return 'session'; // Deliberately reuse the old session ID.
          },
          loadSession: async () => {},
          promptSession: async (_id: string, prompt: string, options: { permissionHandler: PermissionHandler }) => {
            if (index > 0 && !aborting) {
              initPrompts.push(prompt);
              await options.permissionHandler(raw());
            }
            return { stopReason: 'end_turn', responseText: 'handoff report' };
          },
          close: async () => {},
        } as unknown as AcpBridge;
      }, permissionPipeline: pipeline });
    const tool = createGetPermissionInputTool({ pending: pipeline.pending, runtime: worker.runtime }).get_permission_input!;
    const recreations: Promise<string>[] = [];
    try {
      worker.startWorkers();
      await worker.runtime.waitForIdle();
      const workerId = worker.startedWorkerIds[0]!;
      const oldSession = worker.runtime.getAttached('w')!.session;
      decisions.push(fallbacks[0]!(raw()));
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
      const old = pipeline.pending.list()[0]!;
      expect((await tool.execute({ pendingId: old.id })).structuredContent?.status).toBe('available');

      recreations.push(worker.runtime.recreateWorker('w', 'session'));
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(2), { timeout: 5000, interval: 10 });
      const control = pipeline.pending.list().find((p) => p.id !== old.id)!;
      expect(worker.runtime.getPermissionInputTarget(workerId)).toBeUndefined();
      expect((await tool.execute({ pendingId: old.id })).structuredContent?.reason).toBe('current_worker_session_unavailable');
      expect((await tool.execute({ pendingId: control.id })).structuredContent?.reason).toBe('current_worker_session_unavailable');
      pipeline.resolveAndFulfill(worker.inbox, control.id, 'cancelled');

      await vi.waitFor(() => expect(initPrompts).toHaveLength(1), { timeout: 5000, interval: 10 });
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(2), { timeout: 5000, interval: 10 });
      const first = pipeline.pending.list().find((p) => p.id !== old.id)!;
      const firstTarget = worker.runtime.getPermissionInputTarget(workerId)!;
      expect(firstTarget.session).not.toBe(oldSession);
      expect(firstTarget.session.sessionId).toBe(oldSession.sessionId);
      expect((await tool.execute({ pendingId: old.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      expect((await tool.execute({ pendingId: first.id })).structuredContent).toMatchObject({
        status: 'available', pendingId: first.id, workerId, sessionId: 'session', input: gateInput });
      pipeline.resolveAndFulfill(worker.inbox, first.id, 'cancelled');
      await recreations[0];
      expect(worker.runtime.getAttached('w')!.session).toBe(firstTarget.session);

      // The old connection was closed and unbound. A late fallback cannot acquire
      // the replacement scope, even though both connections use the same ID.
      decisions.push(fallbacks[0]!(raw()));
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(2), { timeout: 5000, interval: 10 });
      const lateOld = pipeline.pending.list().find((p) => p.id !== old.id)!;
      expect((await tool.execute({ pendingId: lateOld.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      pipeline.resolveAndFulfill(worker.inbox, lateOld.id, 'cancelled');
      decisions.push(fallbacks[1]!(raw()));
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(2), { timeout: 5000, interval: 10 });
      const retained = pipeline.pending.list().find((p) => p.id !== old.id)!;
      expect((await tool.execute({ pendingId: retained.id })).structuredContent?.status).toBe('available');

      recreations.push(worker.runtime.recreateWorker('w', 'session'));
      await vi.waitFor(() => expect(initPrompts).toHaveLength(2), { timeout: 5000, interval: 10 });
      await vi.waitFor(() => expect(pipeline.pending.size).toBe(3), { timeout: 5000, interval: 10 });
      const second = pipeline.pending.list().find((p) => p.id !== old.id && p.id !== retained.id)!;
      expect(worker.runtime.getPermissionInputTarget(workerId)!.session).not.toBe(firstTarget.session);
      expect((await tool.execute({ pendingId: retained.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      expect((await tool.execute({ pendingId: second.id })).structuredContent).toMatchObject({
        status: 'available', pendingId: second.id, workerId, sessionId: 'session', input: gateInput });
      pipeline.resolveAndFulfill(worker.inbox, second.id, 'cancelled');
      await recreations[1];
      expect((await tool.execute({ pendingId: first.id })).structuredContent?.reason).toBe('pending_not_found');
      expect(worker.inbox.pendingPermissionCount).toBe(2);
    } finally {
      aborting = true;
      for (const p of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, p.id, 'cancelled');
      await Promise.allSettled(recreations);
      await Promise.all(decisions);
      await worker.stop();
    }
  });

  it('cleans up a failed candidate pending before returning to the old resident', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let candidateDecision: Promise<unknown> | undefined;
    let candidatePendingId = '';
    let connection = 0;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      connectAcp: async () => {
        const index = connection++;
        return {
          newSession: async () => 'session', loadSession: async () => {},
          promptSession: async (_id: string, _prompt: string, options: { permissionHandler: PermissionHandler }) => {
            if (index > 0) {
              candidateDecision = options.permissionHandler(raw());
              await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
              candidatePendingId = pipeline.pending.list()[0]!.id;
              return { stopReason: 'end_turn', responseText: '' };
            }
            return { stopReason: 'end_turn', responseText: 'ok' };
          }, close: async () => {},
        } as unknown as AcpBridge;
      }, permissionPipeline: pipeline });
    const tool = createGetPermissionInputTool({ pending: pipeline.pending, runtime: worker.runtime }).get_permission_input!;
    try {
      worker.startWorkers();
      await worker.runtime.waitForIdle();
      const workerId = worker.startedWorkerIds[0]!;
      const old = worker.runtime.getAttached('w')!.session;
      await expect(worker.runtime.recreateWorker('w', 'session')).rejects.toThrow('did not produce a complete handoff report');
      expect(worker.runtime.getPermissionInputTarget(workerId)?.session).toBe(old);
      expect(candidatePendingId).not.toBe('');
      expect((await tool.execute({ pendingId: candidatePendingId })).structuredContent?.reason).toBe('pending_not_found');
      expect(worker.inbox.pendingPermissionCount).toBe(0);
      await expect(candidateDecision).resolves.toBeDefined();
    } finally {
      for (const p of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, p.id, 'cancelled');
      await candidateDecision;
      await worker.stop();
    }
  });

  it('never uses a retained old session after a same-ID runtime restart', async () => {
    const f = await fixture();
    try {
      const old = await addPending(f, raw());
      const oldSession = f.worker.runtime.getAttached('w')!.session;
      await f.worker.runtime.restartWorker('w', 'session');
      expect(f.worker.runtime.getAttached('w')!.session).not.toBe(oldSession);
      expect((await f.tool.execute({ pendingId: old.id })).structuredContent?.reason).toBe('scope_or_frame_unavailable');
      const oldHandler = f.handler();
      expect(f.worker.sendWorkerMessage('w', 'new prompt').status).toBe('sent');
      await vi.waitFor(() => expect(f.handler()).not.toBe(oldHandler), { timeout: 5000, interval: 10 });
      const current = await addPending(f, raw());
      expect((await f.tool.execute({ pendingId: current.id })).structuredContent).toMatchObject({
        status: 'available', pendingId: current.id, sessionId: 'session', input: gateInput });
      expect(f.worker.inbox.pendingPermissionCount).toBe(2);
    } finally { await cleanup(f); }
  });
});
