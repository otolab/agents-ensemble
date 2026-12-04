import { describe, expect, it } from 'vitest';
import { ConductorInbox } from '../runtime/conductor-inbox.js';
import { startInboxProcessor } from '../runtime/inbox-processor.js';
import { deny } from './permission-broker.js';
import { PermissionPipeline } from './permission-pipeline.js';
import { createResolvePermissionTool } from './resolve-permission-tool.js';
import { parsePermissionRequest } from './permission-request.js';
import { formatSessionEventForConductor } from '../conductor/session/format-session-event.js';

const piOptions = ['No', 'Yes, allow bash "npm test*" for this session', 'No, provide reason', 'Yes']
  .map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' }));
const piRaw = { toolCall: { toolCallId: 'pi-ui-1', title: 'Permission Required\nrun npm test', rawInput: {
  method: 'select', title: 'Permission Required\nrun npm test', options: piOptions.map((option) => option.name),
} }, options: piOptions };

describe('PermissionPipeline', () => {
  it.each([['allow', 'choice-3'], ['deny', 'choice-0']] as const)(
    'uses the fixed Pi table for policy %s despite option order', (verdict, optionId) => {
      const pipeline = new PermissionPipeline({ policy: verdict === 'allow'
        ? { allowTools: ['unknown'] } : { denyTools: ['unknown'] } });
      expect(pipeline.evaluate('id', 'worker', parsePermissionRequest(piRaw))).toEqual({
        status: 'resolved', decision: { outcome: { outcome: 'selected', optionId } },
      });
    },
  );

  it('defers even a single unknown Pi select despite an allow policy', () => {
    const pipeline = new PermissionPipeline({ policy: { allowTools: ['unknown'] } });
    const raw = { toolCall: { rawInput: { method: 'select', title: 'Unknown' } },
      options: [{ name: 'No', optionId: 'only', kind: 'allow_once' }] };
    expect(pipeline.evaluate('id', 'worker', parsePermissionRequest(raw))).toEqual({ status: 'deferred' });
  });

  it('does not apply the known table when the title or options differ', () => {
    const pipeline = new PermissionPipeline({ policy: { allowTools: ['unknown'] } });
    const changedTitle = { ...piRaw, toolCall: { ...piRaw.toolCall, rawInput: { ...piRaw.toolCall.rawInput, title: 'Other extension' } } };
    const changedOptions = { ...piRaw, options: [...piOptions, { name: 'New choice', optionId: 'new', kind: 'allow_once' }] };
    expect(pipeline.evaluate('title', 'worker', parsePermissionRequest(changedTitle))).toEqual({ status: 'deferred' });
    expect(pipeline.evaluate('options', 'worker', parsePermissionRequest(changedOptions))).toEqual({ status: 'deferred' });
  });

  it('treats malformed raw options as unknown instead of partially matching the fixed table', () => {
    const pipeline = new PermissionPipeline({ policy: { allowTools: ['unknown'] } });
    const raw = { ...piRaw, options: [...piOptions, { name: 'extra' }] };
    expect(pipeline.evaluate('id', 'worker', parsePermissionRequest(raw))).toEqual({ status: 'deferred' });
  });

  it('automatically chooses the narrow fixed subagent scope regardless of order', () => {
    const pipeline = new PermissionPipeline();
    const raw = { toolCall: { rawInput: { method: 'select',
      title: 'Permission Required (Subagent)\nApply this session grant to:', options: [
        'The whole session — allow bash "npm test" for parent and all subagents', "This subagent ('child') only",
      ] } }, options: [
      { name: 'The whole session — allow bash "npm test" for parent and all subagents', optionId: 'wide', kind: 'allow_once' },
      { name: "This subagent ('child') only", optionId: 'narrow', kind: 'allow_once' },
    ] };
    expect(pipeline.evaluate('id', 'worker', parsePermissionRequest(raw))).toEqual({
      status: 'resolved', decision: { outcome: { outcome: 'selected', optionId: 'narrow' } },
    });
  });

  it('resolves obvious allow/deny immediately', () => {
    const pipeline = new PermissionPipeline({
      policy: { allowTools: ['read'], denyTools: ['shell'], allowReadOnlyTools: false },
    });

    const allow = pipeline.evaluate('req-1', 'worker-1', {
      toolName: 'read',
      options: [{ optionId: 'backend-allow', kind: 'allow_once' }],
      raw: {},
    });
    expect(allow).toEqual({
      status: 'resolved',
      decision: { outcome: { outcome: 'selected', optionId: 'backend-allow' } },
    });

    const denied = pipeline.evaluate('req-2', 'worker-1', {
      toolName: 'shell',
      options: [{ optionId: 'backend-deny', kind: 'reject_once' }],
      raw: {},
    });
    expect(denied).toEqual({
      status: 'resolved',
      decision: { outcome: { outcome: 'selected', optionId: 'backend-deny' } },
    });
    expect(pipeline.pending.size).toBe(0);
  });

  it('filters the reason choice from conductor event and retains the original raw request', () => {
    const request = parsePermissionRequest(piRaw);
    const text = formatSessionEventForConductor({ type: 'permission.pending',
      permission: { id: 'id', workerId: 'worker', request, createdAt: 0 } });
    expect(text).toContain('pi-permission-system');
    expect(text).toContain('rawIsFiltered: true');
    expect(text).not.toContain('No, provide reason');
    expect(request.raw).toEqual(piRaw);
  });

  it('defers non-obvious requests to pending', () => {
    const pipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });

    const outcome = pipeline.evaluate('req-3', 'worker-1', {
      toolName: 'Shell',
      raw: {},
    });
    expect(outcome).toEqual({ status: 'deferred' });
    expect(pipeline.pending.list()).toHaveLength(1);
  });

  it('resolveAndFulfill propagates decision to inbox', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });

    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) => {
        const outcome = pipeline.evaluate(requestId, workerId, request);
        return outcome.status === 'resolved' ? outcome.decision : null;
      },
    });

    const handler = inbox.createPermissionHandler('worker-1');
    const decisionPromise = handler({
      toolName: 'Shell',
      options: [{ optionId: 'backend-deny', kind: 'reject_once' }],
      raw: {},
    });
    await inbox.drain();
    const pendingId = pipeline.pending.list()[0]!.id;

    pipeline.resolveAndFulfill(inbox, pendingId, false);
    await expect(decisionPromise).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'backend-deny' },
    });
    await processor.stop();
  });

  it('cleans up known and unknown Pi selects on worker failure without fabricated IDs', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') pipeline.evaluate(message.id, message.workerId, message.request);
    });
    const known = inbox.requestPermission('worker', piRaw);
    const unknown = inbox.requestPermission('worker', { toolCall: { rawInput: { method: 'select', title: 'Unknown' } },
      options: [{ name: 'Something', optionId: 'one', kind: 'allow_once' }] });
    await inbox.drain();
    expect(pipeline.denyPendingForWorker(inbox, 'worker')).toHaveLength(2);
    await expect(known).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'choice-0' } });
    await expect(unknown).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    await inbox.waitForPermissionsIdle();
    expect(pipeline.pending.size).toBe(0);
  });

  it('denies pending permissions for a failed worker and resolves its waiter', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });
    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) => {
        const outcome = pipeline.evaluate(requestId, workerId, request);
        return outcome.status === 'resolved' ? outcome.decision : null;
      },
    });

    const workerOneHandler = inbox.createPermissionHandler('worker-1');
    const workerTwoHandler = inbox.createPermissionHandler('worker-2');
    const workerOneDecisionPromise = workerOneHandler({
      toolName: 'Shell',
      options: [{ optionId: 'backend-deny', kind: 'reject_once' }],
      raw: {},
    });
    const workerTwoDecisionPromise = workerTwoHandler({
      toolName: 'Shell',
      options: [{ optionId: 'worker-two-deny', kind: 'reject_once' }],
      raw: {},
    });
    await inbox.drain();

    const pending = pipeline.pending.list().find(
      (entry) => entry.workerId === 'worker-1',
    )!;
    expect(pipeline.denyPendingForWorker(inbox, 'worker-1')).toEqual([pending]);

    await expect(workerOneDecisionPromise).resolves.toEqual(
      deny({ options: pending.request.options }),
    );
    expect(pipeline.pending.list()).toEqual([
      expect.objectContaining({ workerId: 'worker-2' }),
    ]);

    const workerTwoPending = pipeline.pending.list()[0]!;
    pipeline.resolveAndFulfill(inbox, workerTwoPending.id, false);
    await expect(workerTwoDecisionPromise).resolves.toEqual(
      deny({ options: workerTwoPending.request.options }),
    );
    expect(pipeline.pending.size).toBe(0);
    await processor.stop();
  });
});

describe('createResolvePermissionTool', () => {
  it('rejects hidden or unknown IDs without consuming the pending request', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const tools = createResolvePermissionTool({ pipeline, inbox });
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') pipeline.evaluate(message.id, message.workerId, message.request);
    });
    const result = inbox.requestPermission('worker', piRaw);
    await inbox.drain();
    const requestId = pipeline.pending.list()[0]!.id;
    for (const optionId of ['choice-2', 'missing']) {
      await expect(tools.resolve_permission.execute({ requestId, decision: 'select', optionId })).rejects.toThrow('optionId');
      expect(pipeline.pending.size).toBe(1);
    }
    const selected = await tools.resolve_permission.execute({ requestId, decision: 'select', optionId: 'choice-1' });
    expect(selected.structuredContent).toMatchObject({ optionId: 'choice-1', name: piOptions[1]!.name });
    await expect(result).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'choice-1' } });
  });

  it('retains ambiguous manual decisions and selects duplicate names by ID', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const tools = createResolvePermissionTool({ pipeline, inbox });
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') pipeline.evaluate(message.id, message.workerId, message.request);
    });
    const result = inbox.requestPermission('worker', { toolCall: { rawInput: { method: 'select', title: 'Unknown' } },
      options: [{ name: 'Same', optionId: 'one', kind: 'allow_once' }, { name: 'Same', optionId: 'two', kind: 'allow_once' }] });
    await inbox.drain();
    const requestId = pipeline.pending.list()[0]!.id;
    await expect(tools.resolve_permission.execute({ requestId, decision: 'allow' })).rejects.toThrow('Ambiguous');
    expect(pipeline.pending.size).toBe(1);
    await tools.resolve_permission.execute({ requestId, decision: 'select', optionId: 'two' });
    await expect(result).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'two' } });
  });

  it('leaves an empty-options request pending for allow and deny until cancelled', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowTools: ['shell'] } });
    const tools = createResolvePermissionTool({ pipeline, inbox });
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') {
        expect(pipeline.evaluate(message.id, message.workerId, message.request)).toEqual({ status: 'deferred' });
      }
    });
    const result = inbox.requestPermission('worker', { toolName: 'shell', options: [] });
    await inbox.drain();
    const requestId = pipeline.pending.list()[0]!.id;
    for (const decision of ['allow', 'deny']) {
      await expect(tools.resolve_permission.execute({ requestId, decision })).rejects.toThrow('Ambiguous');
      expect(pipeline.pending.size).toBe(1);
    }
    await tools.resolve_permission.execute({ requestId, decision: 'cancelled' });
    await expect(result).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    expect(pipeline.pending.size).toBe(0);
  });

  it('distinguishes cancelled from unknown or duplicate IDs', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const tools = createResolvePermissionTool({ pipeline, inbox });
    inbox.subscribe((message) => {
      if (message.type === 'permission.request') pipeline.evaluate(message.id, message.workerId, message.request);
    });
    const result = inbox.requestPermission('worker', { options: [
      { name: 'one', optionId: 'duplicate', kind: 'allow_once' },
      { name: 'two', optionId: 'duplicate', kind: 'reject_once' },
    ] });
    await inbox.drain();
    const requestId = pipeline.pending.list()[0]!.id;
    await expect(tools.resolve_permission.execute({ requestId, decision: 'select', optionId: 'duplicate' })).rejects.toThrow('optionId');
    expect(pipeline.pending.size).toBe(1);
    await tools.resolve_permission.execute({ requestId, decision: 'cancelled' });
    await expect(result).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    expect(pipeline.pending.size).toBe(0);
  });

  it('resolves pending permission via tool execute', async () => {
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });
    const tools = createResolvePermissionTool({ pipeline, inbox });

    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) => {
        const outcome = pipeline.evaluate(requestId, workerId, request);
        return outcome.status === 'resolved' ? outcome.decision : null;
      },
    });

    const handler = inbox.createPermissionHandler('worker-1');
    const decisionPromise = handler({
      toolName: 'Shell',
      options: [{ optionId: 'backend-allow', kind: 'allow_once' }],
      raw: {},
    });
    await inbox.drain();
    const pendingId = pipeline.pending.list()[0]!.id;

    const result = await tools.resolve_permission.execute({
      requestId: pendingId,
      decision: 'allow',
      reason: 'smoke test',
    });

    await expect(decisionPromise).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'backend-allow' },
    });
    expect(result.structuredContent).toMatchObject({
      requestId: pendingId,
      decision: 'allow',
      toolName: 'Shell',
      reason: 'smoke test',
    });
    await expect(
      tools.resolve_permission.execute({
        requestId: pendingId,
        decision: 'deny',
      }),
    ).rejects.toThrow(
      'Unknown pending permission (already resolved or worker failed)',
    );
    await processor.stop();
  });
});
