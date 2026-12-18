import { describe, expect, it, vi } from 'vitest';
import { PermissionPipeline } from '../../permission/permission-pipeline.js';
import { ConductorInbox } from '../../runtime/conductor-inbox.js';
import { startInboxProcessor } from '../../runtime/inbox-processor.js';
import { SessionClosingGate } from './session-closing-gate.js';

const request = { toolName: 'Shell', options: [
  { optionId: 'allow', kind: 'allow_once' },
  { optionId: 'deny', kind: 'reject_once' },
] };
const denied = { outcome: { outcome: 'selected', optionId: 'deny' } };
const allowed = { outcome: { outcome: 'selected', optionId: 'allow' } } as const;

describe('session closing gate', () => {
  it('closes once and keeps the original monotonic deadline', () => {
    const pipeline = new PermissionPipeline();
    const inbox = new ConductorInbox();
    let now = 100;
    const gate = new SessionClosingGate(pipeline, inbox, () => now);
    gate.closeAtAutonomousTurnLimit();
    now = 500;
    gate.closeAtAutonomousTurnLimit();
    expect(gate.closing).toEqual({ reason: 'autonomous-turn-limit', startedAt: 100, deadline: 60_100 });
  });

  it('denies pending and late ACP escalation without waiting for the notification chain', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowTools: [], allowReadOnlyTools: false } });
    const inbox = new ConductorInbox();
    const gate = new SessionClosingGate(pipeline, inbox);
    const processor = startInboxProcessor({ inbox, decidePermission: (input, worker, id) => {
      const result = pipeline.evaluate(id, worker, input);
      return result.status === 'resolved' ? result.decision : null;
    } });
    const pending = inbox.requestPermission('one', request);
    await inbox.drain();
    expect(pipeline.pending.size).toBe(1);
    const queued = inbox.requestPermission('two', request);
    gate.closeAtAutonomousTurnLimit();
    expect(pipeline.pending.size).toBe(0);
    await expect(pending).resolves.toEqual(denied);
    await expect(queued).resolves.toEqual(denied);
    await expect(inbox.requestPermission('late', request)).resolves.toEqual(denied);
    await expect(inbox.requestPermission('late', { toolName: 'Shell', options: [] })).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    await processor.stop();
  });

  it('skips an already denied request whose notification was blocked before processing', async () => {
    const pipeline = new PermissionPipeline();
    const inbox = new ConductorInbox();
    const gate = new SessionClosingGate(pipeline, inbox);
    let release!: () => void;
    inbox.subscribe(() => new Promise<void>(resolve => { release = resolve; }));
    const decide = vi.fn(() => null);
    const processor = startInboxProcessor({ inbox, decidePermission: decide });
    const pending = inbox.requestPermission('one', request);
    await Promise.resolve();
    gate.closeAtAutonomousTurnLimit();
    await expect(pending).resolves.toEqual(denied);
    release();
    await processor.stop();
    expect(decide).not.toHaveBeenCalled();
  });

  it('preserves a synchronous allow committed before closing', async () => {
    const pipeline = new PermissionPipeline();
    const inbox = new ConductorInbox();
    const gate = new SessionClosingGate(pipeline, inbox);
    const processor = startInboxProcessor({ inbox, decidePermission: () => {
      queueMicrotask(() => gate.closeAtAutonomousTurnLimit());
      return allowed;
    } });
    const decision = inbox.requestPermission('one', request);
    await expect(decision).resolves.toEqual(allowed);
    await processor.stop();
    expect(gate.closing).toBeDefined();
  });

  it('does not revoke a pending permission already resolved to allow', async () => {
    const pipeline = new PermissionPipeline({ policy: { allowTools: [], allowReadOnlyTools: false } });
    const inbox = new ConductorInbox();
    const gate = new SessionClosingGate(pipeline, inbox);
    const processor = startInboxProcessor({ inbox, decidePermission: (input, worker, id) => {
      const outcome = pipeline.evaluate(id, worker, input);
      return outcome.status === 'resolved' ? outcome.decision : null;
    } });
    const decision = inbox.requestPermission('one', request);
    await inbox.drain();
    pipeline.resolveAndFulfill(inbox, pipeline.pending.list()[0]!.id, true);
    gate.closeAtAutonomousTurnLimit();
    await expect(decision).resolves.toEqual(allowed);
    expect(pipeline.pending.size).toBe(0);
    await processor.stop();
  });

  it('denies an async decision which has not committed at gate closure', async () => {
    const pipeline = new PermissionPipeline();
    const inbox = new ConductorInbox();
    const gate = new SessionClosingGate(pipeline, inbox);
    let resolve!: (value: typeof allowed) => void;
    const processor = startInboxProcessor({ inbox, decidePermission: () => new Promise(r => { resolve = r; }) });
    const decision = inbox.requestPermission('one', request);
    await Promise.resolve();
    gate.closeAtAutonomousTurnLimit();
    resolve(allowed);
    await expect(decision).resolves.toEqual(denied);
    await processor.stop();
  });
});
