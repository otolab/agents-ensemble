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
