import { describe, expect, it, vi } from 'vitest';
import { PermissionBroker } from '../../permission/permission-broker.js';
import { PermissionPipeline } from '../../permission/permission-pipeline.js';
import type { PermissionRequest } from '../../permission/permission-request.js';
import { ConductorInbox } from '../../runtime/conductor-inbox.js';
import { startInboxProcessor } from '../../runtime/inbox-processor.js';
import { admitConductorPermission } from './admit-permission.js';
import { SessionEventQueue } from './session-event-queue.js';

describe('conductor permission admission', () => {
  it('leaves the external PermissionBroker contract unchanged for non-boundary data', async () => {
    const raw = { toolName: 'Shell', extra: () => 'outside the boundary' };
    const onAsk = vi.fn((_request: PermissionRequest) => ({ outcome: { outcome: 'selected' as const, optionId: 'allow' } }));
    const broker = new PermissionBroker({
      policy: { allowTools: [], allowReadOnlyTools: false },
      onAsk,
    });
    await expect(broker.decide(raw)).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow' },
    });
    expect(onAsk.mock.calls[0]![0].raw).toBe(raw);
  });

  it('rejects invalid conductor data before policy, pending registration or event delivery', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowTools: [], allowReadOnlyTools: false } });
    const evaluate = vi.spyOn(pipeline, 'evaluate');
    const onDeferred = vi.fn();
    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) =>
        admitConductorPermission({ pipeline, requestId, workerId, request, onDeferred }),
    });
    const result = expect(inbox.requestPermission('worker', {
      toolName: 'Shell', extra: () => 'not a boundary value',
    })).rejects.toThrow('Invalid transition boundary value');
    await inbox.drain();
    await result;
    expect(evaluate).not.toHaveBeenCalled();
    expect(onDeferred).not.toHaveBeenCalled();
    expect(pipeline.pending.size).toBe(0);
    expect(inbox.pendingPermissionCount).toBe(0);
    await processor.stop();
  });

  it('removes only the new pending and rejects its waiter if enqueue fails after registration', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowTools: [], allowReadOnlyTools: false } });
    pipeline.evaluate('existing', 'other-worker', { toolName: 'Shell', raw: {} });
    const queue = new SessionEventQueue();
    const raw: { toolName: string; extra?: unknown } = { toolName: 'Shell' };
    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) => admitConductorPermission({
        pipeline, requestId, workerId, request,
        onDeferred: (pending) => {
          raw.extra = () => 'mutated after registration';
          queue.enqueue({ type: 'permission.pending', permission: pending });
        },
      }),
    });
    const result = expect(inbox.requestPermission('worker', raw))
      .rejects.toThrow('Invalid transition boundary value');
    await inbox.drain();
    await result;
    expect(pipeline.pending.list().map((entry) => entry.id)).toEqual(['existing']);
    expect(inbox.pendingPermissionCount).toBe(0);
    expect(queue.size).toBe(0);
    await processor.stop();
  });

  it('keeps valid request and event references until normal permission resolution', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowTools: [], allowReadOnlyTools: false } });
    const queue = new SessionEventQueue();
    const raw = { toolName: 'Shell', nested: { value: -0, missing: undefined },
      options: [{ optionId: 'backend-reject', kind: 'reject_once' }] };
    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) => admitConductorPermission({
        pipeline, requestId, workerId, request,
        onDeferred: (permission) => queue.enqueue({ type: 'permission.pending', permission }),
      }),
    });
    const decision = inbox.requestPermission('worker', raw);
    await inbox.drain();
    const event = queue.snapshot()[0];
    if (event?.type !== 'permission.pending') throw new Error('expected pending permission');
    expect(event.permission.request.raw).toBe(raw);
    expect(event.permission).toBe(pipeline.pending.get(event.permission.id));
    pipeline.resolveAndFulfill(inbox, event.permission.id, false);
    await expect(decision).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'backend-reject' } });
    expect(inbox.pendingPermissionCount).toBe(0);
    await processor.stop();
  });
});
