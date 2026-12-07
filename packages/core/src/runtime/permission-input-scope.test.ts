import { describe, expect, it, vi } from 'vitest';
import type { AcpBridge } from '../acp/acp-bridge.js';
import type { PermissionHandler } from '../acp/types.js';
import type { WorkerAcpSession } from '../dispatch/worker-acp-session.js';
import { PermissionPipeline } from '../permission/permission-pipeline.js';
import { gateMetadataBody, metadataNamespace, gateFrameBody, gateInput, selectOptions } from '../../test/fixtures/permission-title-frame.js';
import { ConductorInbox } from './conductor-inbox.js';
import { startInboxProcessor } from './inbox-processor.js';
import { WorkerSession } from './worker-session.js';

const title = 'Permission Required\nshort display';
const available = { status: 'available', gateRequestId: gateFrameBody.requestId,
  executionId: gateFrameBody.executionId, toolName: 'codemode', parent: { status: 'root' }, input: gateInput };
const unavailable = { status: 'unavailable' };
const raw = (sessionId: unknown = 'session') => ({
  sessionId, toolCall: { toolCallId: 'ui', title, rawInput: { method: 'select', title, options: selectOptions } },
  options: selectOptions.map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' })),
  _meta: { [metadataNamespace]: gateMetadataBody },
});
const worktree = { path: '/tmp/wt', branch: 'ensemble/issue-1', issue: {
  owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1',
} };

async function waitPending(pipeline: PermissionPipeline, count = 1) {
  await vi.waitFor(() => expect(pipeline.pending.size).toBe(count), { timeout: 5000, interval: 10 });
}

describe('permission input runtime scope', () => {
  it('binds the actual init and normal prompt handler without changing pending decisions', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let claimedSession: unknown = 'session';
    const bridge = {
      newSession: vi.fn().mockResolvedValue('session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn(async (_id: string, _prompt: string, options: { permissionHandler: PermissionHandler }) => {
        await options.permissionHandler(raw(claimedSession));
        return { stopReason: 'end_turn', responseText: 'ok' };
      }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      connectAcp: async () => bridge, permissionPipeline: pipeline });
    try {
      worker.startWorkers();
      // The bootstrap/init work prompt uses the same scoped prompt path.
      await waitPending(pipeline);
      let pending = pipeline.pending.list()[0]!;
      const session = worker.runtime.getAttached('w')!.session;
      const target = { workerId: pending.workerId, session };
      expect(session.sessionId).toBe('session');
      expect(pipeline.pending.getInput(pending.id, target)).toEqual(available);
      expect(pipeline.pending.getInput(pending.id, { ...target, workerId: 'other' })).toEqual(unavailable);
      expect(worker.inbox.pendingPermissionCount).toBe(1);
      pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await worker.runtime.waitForIdle();

      for (const [claim, expected] of [['session', available], ['other-session', unavailable], [null, unavailable]] as const) {
        claimedSession = claim;
        expect(worker.sendWorkerMessage('w', `test-${String(claim)}`).status).toBe('sent');
        await waitPending(pipeline);
        pending = pipeline.pending.list()[0]!;
        expect(pipeline.pending.getInput(pending.id, target)).toEqual(expected);
        expect(worker.inbox.pendingPermissionCount).toBe(1);
        pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
        await worker.runtime.waitForIdle();
      }
    } finally {
      for (const pending of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await worker.stop();
    }
  });

  it('keeps old and new same-ID session instances separate, including bridge replacement', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const processor = startInboxProcessor({ inbox, decidePermission: (request, workerId, id) => {
      const outcome = pipeline.evaluate(id, workerId, request);
      return outcome.status === 'resolved' ? outcome.decision : null;
    } });
    const oldSession = { sessionId: 'session', bridge: {} } as WorkerAcpSession;
    // Even a shared bridge does not make a new WorkerAcpSession the old instance.
    const newSession = { sessionId: 'session', bridge: oldSession.bridge } as WorkerAcpSession;
    const oldTarget = { workerId: 'worker', session: oldSession };
    const newTarget = { workerId: 'worker', session: newSession };
    const decisions: Promise<unknown>[] = [];
    try {
      decisions.push(inbox.createPermissionHandler('worker', oldSession)(raw()));
      await waitPending(pipeline);
      const oldId = pipeline.pending.list()[0]!.id;
      expect(pipeline.pending.getInput(oldId, oldTarget)).toEqual(available);
      expect(pipeline.pending.getInput(oldId, newTarget)).toEqual(unavailable);
      decisions.push(inbox.createPermissionHandler('worker', newSession)(raw()));
      await waitPending(pipeline, 2);
      const newId = pipeline.pending.list().find((entry) => entry.id !== oldId)!.id;
      expect(pipeline.pending.getInput(newId, newTarget)).toEqual(available);
      expect(pipeline.pending.getInput(newId, oldTarget)).toEqual(unavailable);
      // A changed bridge on the same session object cannot reuse old scope.
      newSession.bridge = {} as AcpBridge;
      expect(pipeline.pending.getInput(newId, newTarget)).toEqual(unavailable);
      decisions.push(inbox.createPermissionHandler('worker', newSession)(raw()));
      await waitPending(pipeline, 3);
      const replacementId = pipeline.pending.list().find((entry) => entry.id !== oldId && entry.id !== newId)!.id;
      expect(pipeline.pending.getInput(replacementId, newTarget)).toEqual(available);
      decisions.push(inbox.createPermissionHandler('worker')(raw()));
      await waitPending(pipeline, 4);
      const fallback = pipeline.pending.list().find((entry) => ![oldId, newId, replacementId].includes(entry.id))!;
      expect(pipeline.pending.getInput(fallback.id, newTarget)).toEqual(unavailable);
      expect(inbox.pendingPermissionCount).toBe(4);
    } finally {
      for (const pending of pipeline.pending.list()) pipeline.resolveAndFulfill(inbox, pending.id, 'cancelled');
      await Promise.all(decisions);
      await processor.stop();
    }
  });

  it('uses the replacement runtime session after a same-ID restart', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const connectAcp = async () => ({
      newSession: vi.fn().mockResolvedValue('session'),
      loadSession: vi.fn().mockResolvedValue(undefined),
      promptSession: vi.fn(async (_id: string, prompt: string, options: { permissionHandler: PermissionHandler }) => {
        if (prompt === 'new-prompt') await options.permissionHandler(raw());
        return { stopReason: 'end_turn', responseText: 'ok' };
      }),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as AcpBridge;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      connectAcp, permissionPipeline: pipeline });
    let oldDecision: Promise<unknown> | undefined;
    try {
      worker.startWorkers();
      await worker.runtime.waitForIdle();
      const workerId = worker.startedWorkerIds[0]!;
      const oldSession = worker.runtime.getAttached('w')!.session;
      // Simulate an outstanding request from the old connection without changing
      // its decision; the runtime's restart still replaces the actual instance.
      oldDecision = worker.inbox.createPermissionHandler(workerId, oldSession)(raw());
      await waitPending(pipeline);
      const oldId = pipeline.pending.list()[0]!.id;
      expect(pipeline.pending.getInput(oldId, { workerId, session: oldSession })).toEqual(available);
      await worker.runtime.restartWorker('w', 'session');
      const newSession = worker.runtime.getAttached('w')!.session;
      expect(newSession).not.toBe(oldSession);
      expect(newSession.sessionId).toBe(oldSession.sessionId);
      expect(pipeline.pending.getInput(oldId, { workerId, session: newSession })).toEqual(unavailable);
      expect(worker.sendWorkerMessage('w', 'new-prompt').status).toBe('sent');
      await waitPending(pipeline, 2);
      const newId = pipeline.pending.list().find((entry) => entry.id !== oldId)!.id;
      expect(pipeline.pending.getInput(newId, { workerId, session: newSession })).toEqual(available);
      expect(pipeline.pending.getInput(newId, { workerId, session: oldSession })).toEqual(unavailable);
    } finally {
      for (const pending of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      if (oldDecision) await oldDecision;
      await worker.runtime.waitForIdle();
      await worker.stop();
    }
  });

  it.each(['new', 'load'] as const)('does not infer scope during session/%s before confirmation', async (operation) => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let connectionHandler: PermissionHandler | undefined;
    let loadHandler: PermissionHandler | undefined;
    const bridge = {
      newSession: vi.fn(async () => { await connectionHandler!(raw()); return 'session'; }),
      loadSession: vi.fn(async (_id: string, _cwd: string, handler: PermissionHandler) => { loadHandler = handler; await handler(raw()); }),
      promptSession: vi.fn().mockResolvedValue({ stopReason: 'end_turn', responseText: 'ok' }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpBridge;
    const worker = new WorkerSession({ issueUrl: worktree.issue.url, worktree,
      workers: [{ name: 'w', kind: 'implementer' }], sessionState: { workers: [{ name: 'w', kind: 'implementer' }], kinds: ['implementer'] },
      ...(operation === 'load' ? { restoredWorkerSessions: { w: { acpSessionId: 'session' } } } : {}),
      connectAcp: async (options) => { connectionHandler = options.permissionHandler; return bridge; }, permissionPipeline: pipeline });
    try {
      worker.startWorkers();
      await waitPending(pipeline);
      const pending = pipeline.pending.list()[0]!;
      expect(worker.runtime.getAttached('w')).toBeUndefined();
      expect(pipeline.pending.getInput(pending.id)).toEqual(unavailable);
      if (operation === 'load') expect(loadHandler).toBe(connectionHandler);
      expect(worker.inbox.pendingPermissionCount).toBe(1);
      pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await worker.runtime.waitForIdle();
      const session = worker.runtime.getAttached('w')!.session;
      expect(session.sessionId).toBe('session');
      expect(pipeline.pending.getInput(pending.id, { workerId: pending.workerId, session })).toBeUndefined();
    } finally {
      for (const pending of pipeline.pending.list()) pipeline.resolveAndFulfill(worker.inbox, pending.id, 'cancelled');
      await worker.stop();
    }
  });
});
