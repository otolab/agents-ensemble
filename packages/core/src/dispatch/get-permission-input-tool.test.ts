import { describe, expect, it, vi } from 'vitest';
import type { AcpBridge } from '../acp/acp-bridge.js';
import type { PermissionHandler } from '../acp/types.js';
import { PermissionPipeline } from '../permission/permission-pipeline.js';
import { parsePermissionRequest } from '../permission/permission-request.js';
import { WorkerSession } from '../runtime/worker-session.js';
import { encode, gateDisplay, gateFrameBody, gateInput, selectOptions } from '../../test/fixtures/permission-title-frame.js';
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
