import { mkdtemp } from 'node:fs/promises';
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
      expect(lifecycle.state).toBe(status === 'finished' ? 'ready' : 'attention');
      if (status === 'finished') {
        expect(release).toHaveBeenCalledOnce();
        expect(commit).not.toHaveBeenCalled();
      } else {
        expect(commit).toHaveBeenCalledOnce();
        expect(recoveryInbox.list()).toHaveLength(1);
      }
    } finally { unsubscribe(); watchPool.close(); recoveryInbox.dispose(); input.destroy(); output.end(); }
  });

  it('retains a selected user input mutated after commit but before send', async () => {
    const queue = createOperatorDispatchQueue();
    expect(queue.enqueueUser('must remain recoverable')).toBe(true);
    const lifecycle = new ConductorDispatchLifecycle<OperatorAgentDispatchPayload>();
    const recoveryInbox = new ConductorRecoveryInbox();
    const send = vi.fn();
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
      batch = selected;
      expect(queue.enqueueUser('arrived while commit was pending')).toBe(true);
      Object.assign(selected.events[0]!, { invalid: Infinity });
      unsubscribe = recoveryInbox.subscribe(() => { throw new Error('release notification failed'); });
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
      await vi.waitFor(() => expect(lifecycle.state).toBe('attention'));
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.reason).toBe('invalid-boundary-before-send');
      expect(retained).toMatchObject({ attemptId: '1', outcome: 'not-sent', location: 'process-memory' });
      expect(retained.frozenBatchId).toBeUndefined();
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(batch!.events[0]);
      expect(send).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
      expect(lifecycle.state).toBe('attention');
      expect(lifecycle.canDispatch).toBe(false);
      expect(queue.pendingUserCount).toBe(1);
      const remaining = queue.selectBatch({ continuationConsumed: false })!;
      expect(remaining.events.map(event => event.text)).toEqual(['arrived while commit was pending']);
      input.write(`/recovery held-show ${retained.id}\n`);
      await vi.waitFor(() => expect(output.capturedText()).toContain('must remain recoverable'));
      expect(send).not.toHaveBeenCalled();
      input.write('/exit\n');
      await conversation;
      expect(queue.pendingUserCount).toBe(1);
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
      await vi.waitFor(() => expect(lifecycle.state).toBe('attention'));
      const retained = listUnsentAttention().at(-1)!;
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
      await vi.waitFor(() => expect(lifecycle.state).toBe('attention'));
      expect(send).not.toHaveBeenCalled();
      expect(queue.pendingUserCount).toBe(0);
      expect(lifecycle.state).toBe('attention');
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
      await vi.waitFor(() => expect(lifecycle.state).toBe('attention'));
      const result = reserveSpy.mock.results[0]?.value;
      if (!result?.ok || !result.reservation || !selected) throw new Error('expected reserved selection');
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(result.reservation);
      expect(releaseSpy.mock.results[0]?.value).toBe(true);
      expect(queue.pendingUserCount).toBe(0);
      const retained = listUnsentAttention().at(-1)!;
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(selected.events[0]);
      expect(retained.reason).toBe('invalid-boundary-before-send');
      expect(lifecycle.state).toBe('attention');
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
