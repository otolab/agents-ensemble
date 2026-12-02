import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConductorDispatchLifecycle, ConductorRecoveryInbox } from '@agents-ensemble/core/operator-runtime';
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
    let batch: OperatorDispatchBatch | undefined;
    vi.spyOn(watchPool, 'commitBatch').mockImplementation(async (selected, state) => {
      const committed = await commitBatch(selected, state);
      batch = selected;
      expect(queue.enqueueUser('arrived while commit was pending')).toBe(true);
      Object.assign(selected.events[0]!, { invalid: Infinity });
      return committed;
    });
    try {
      await expect(runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      })).rejects.toThrow('rejected before send');
      expect(send).not.toHaveBeenCalled();
      expect(lifecycle.state).toBe('ready');
      Reflect.deleteProperty(batch!.events[0]!, 'invalid');
      expect(queue.pendingUserCount).toBe(2);
      const remaining = queue.selectBatch({ continuationConsumed: false })!;
      expect(remaining.events[0]).toBe(batch!.events[0]);
      expect(remaining.events.map(event => event.text)).toEqual(['must remain recoverable', 'arrived while commit was pending']);
    } finally { watchPool.close(); recoveryInbox.dispose(); input.destroy(); output.end(); }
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
      await expect(runTtyConversation({
        agentHandle: { conductor: createFakeAgent({ send }), factory: { create: vi.fn(), resume: vi.fn() }, agentOptions: { cwd: '/unused', systemPrompt: '' } },
        backend: 'pi', systemPrompt: '', stdin: input, stdout: output, stderr: createOutput(),
        ttyLogRouter: { append: () => {}, attach: () => () => {}, drain: () => [] },
        piActivity: {}, dispatchQueue: queue, watchPool, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        operatorCanInspectRecovery: true, scheduling: resolveOperatorAgentScheduling({}), colorEnabled: false,
      })).rejects.toThrow('commit failed');
      expect(send).not.toHaveBeenCalled();
      expect(queue.pendingUserCount).toBe(1);
      expect(lifecycle.state).toBe('ready');
      expect(release).toHaveBeenCalledOnce();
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
      await expect(runTtyConversation(options)).rejects.toThrow('Invalid transition boundary value');
      const result = reserveSpy.mock.results[0]?.value;
      if (!result?.ok || !result.reservation || !selected) throw new Error('expected reserved selection');
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(result.reservation);
      expect(releaseSpy.mock.results[0]?.value).toBe(true);
      expect(queue.pendingUserCount).toBe(1);
      const original = selected.events[0];
      Reflect.deleteProperty(original!, 'invalid');
      const retained = select({ continuationConsumed: false });
      expect(retained?.events[0]).toBe(original);
      expect(send).not.toHaveBeenCalled();
    } finally {
      watchPool.close();
      recoveryInbox.dispose();
      input.destroy();
      output.end();
    }
  });
});
