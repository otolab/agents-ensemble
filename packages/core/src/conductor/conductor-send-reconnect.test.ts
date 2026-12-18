import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockClose, mockResume, mockCreate } = vi.hoisted(() => ({
  mockClose: vi.fn().mockResolvedValue(undefined),
  mockResume: vi.fn(),
  mockCreate: vi.fn(),
}));

function createFactory() {
  return { create: mockCreate, resume: mockResume };
}

function createConductorOptions() {
  return { cwd: '/repo', systemPrompt: 'system prompt' };
}

import {
  closeConductorAgentOnce,
  isConductorSendTransportError,
  reconnectConductorAgent,
  sendConductorWithReconnect,
  sendOperatorWithReconnect,
  type ConductorAgentHandle,
} from './conductor-send-reconnect.js';

import { ConductorDispatchLifecycle } from './conductor-dispatch-lifecycle.js';
import type { ConductorAgent } from './conductor-agent.js';

const PI_API_KEY_RESOLUTION_ERROR =
  'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.';

function createHandle(send: ReturnType<typeof vi.fn>): ConductorAgentHandle {
  return {
    conductor: {
      agentId: 'agent-1',
      send,
      close: mockClose,
    } as never,
  };
}

describe('sendConductorWithReconnect', () => {
  afterEach(() => {
    mockClose.mockClear();
    mockResume.mockReset();
  });

  it('returns first send result when not auth-like', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'ok',
    });
    const handle = createHandle(send);

    const result = await sendConductorWithReconnect(handle, 'hello', {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
    });

    expect(result.status).toBe('finished');
    expect(mockResume).not.toHaveBeenCalled();
  });

  it('resumes the same agentId but does not replay an auth-failed prompt', async () => {
    const firstSend = vi.fn().mockResolvedValue({
      runId: '',
      status: 'error',
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    });
    const secondSend = vi.fn().mockResolvedValue({
      runId: 'run-2',
      status: 'finished',
      result: 'recovered',
    });
    const handle = createHandle(firstSend);
    mockResume.mockImplementation(async () => ({
      agentId: 'agent-1',
      send: secondSend,
      close: mockClose,
    }));

    const onReconnectAttempt = vi.fn();
    const onAutomaticRetry = vi.fn();
    const result = await sendConductorWithReconnect(handle, 'hello', {
      conductorAgentFactory: createFactory(),
      conductorOptions: {
        cwd: '/repo',
        systemPrompt: 'system prompt',
        modelId: 'composer-2.5',
        mcpServers: {
          docs: { type: 'http', url: 'https://example.test/mcp' },
        },
      },
      onReconnectAttempt,
      onAutomaticRetry,
    });

    expect(mockClose).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledOnce();
    expect(firstSend).toHaveBeenCalledOnce();
    expect(secondSend).not.toHaveBeenCalled();
    expect(mockResume).toHaveBeenCalledWith('agent-1', {
      cwd: '/repo',
      systemPrompt: 'system prompt',
      modelId: 'composer-2.5',
      mcpServers: {
        docs: { type: 'http', url: 'https://example.test/mcp' },
      },
    });
    expect(onReconnectAttempt).toHaveBeenCalledWith({
      agentId: 'agent-1',
      source: 'automatic',
    });
    expect(onAutomaticRetry).not.toHaveBeenCalled();
    expect(result.status).toBe('error');
    expect(handle.conductor.send).toBe(secondSend);
  });

  it.each([
    {
      kind: 'auth',
      result: {
        runId: 'run-auth-error',
        status: 'error' as const,
        error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
      },
    },
    {
      kind: 'transport',
      result: {
        runId: 'run-transport-error',
        status: 'error' as const,
        error: { message: 'Connection stalled repeatedly' },
      },
    },
  ])(
    'resumes but does not replay the prompt after a tool starts ($kind)',
    async ({ result }) => {
      const firstSend = vi.fn(
        async (
          _message: string,
          callbacks?: {
            onToolCallStarted?: (info: {
              runId: string;
              tool: string;
              callId: string;
            }) => void;
          },
        ) => {
          callbacks?.onToolCallStarted?.({
            runId: 'run-with-tool',
            tool: 'prompt_worker',
            callId: 'call-1',
          });
          return result;
        },
      );
      const resumedSend = vi.fn();
      const handle = createHandle(firstSend);
      mockResume.mockResolvedValue({
        agentId: 'agent-1',
        send: resumedSend,
        close: mockClose,
      });
      const onToolCallStarted = vi.fn();
      const onAutomaticRetry = vi.fn();

      await expect(
        sendConductorWithReconnect(handle, 'dispatch with possible side effects', {
          conductorAgentFactory: createFactory(),
          conductorOptions: createConductorOptions(),
          onToolCallStarted,
          onAutomaticRetry,
        }),
      ).resolves.toEqual(result);

      expect(firstSend).toHaveBeenCalledOnce();
      expect(mockResume).toHaveBeenCalledWith('agent-1', createConductorOptions());
      expect(onToolCallStarted).toHaveBeenCalledWith({
        runId: 'run-with-tool',
        tool: 'prompt_worker',
        callId: 'call-1',
      });
      expect(resumedSend).not.toHaveBeenCalled();
      expect(onAutomaticRetry).not.toHaveBeenCalled();
    },
  );

  it('returns auth error after resume without retrying the prompt', async () => {
    const failingSend = vi.fn().mockResolvedValue({
      runId: '',
      status: 'error',
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    });
    const handle = createHandle(failingSend);
    mockResume.mockImplementation(async () => ({
      agentId: 'agent-1',
      send: failingSend,
      close: mockClose,
    }));

    const onAutomaticRetry = vi.fn();
    const result = await sendConductorWithReconnect(handle, 'hello', {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
      onAutomaticRetry,
    });

    expect(mockResume).toHaveBeenCalledOnce();
    expect(failingSend).toHaveBeenCalledOnce();
    expect(onAutomaticRetry).not.toHaveBeenCalled();
    expect(result.status).toBe('error');
  });

  it('reconnects on a transport stall without replaying the prompt', async () => {
    const firstSend = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'error',
      error: { message: 'Connection stalled repeatedly' },
    });
    const secondSend = vi.fn().mockResolvedValue({
      runId: 'run-2',
      status: 'finished',
      result: 'recovered',
    });
    const handle = createHandle(firstSend);
    mockResume.mockResolvedValue({
      agentId: 'agent-1',
      send: secondSend,
      close: mockClose,
    });

    const onAuthReconnectAttempt = vi.fn();
    const onTransportReconnectAttempt = vi.fn();
    const onTransportReconnectComplete = vi.fn();
    const result = await sendConductorWithReconnect(handle, 'same prompt', {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
      onAuthReconnectAttempt,
      onTransportReconnectAttempt,
      onTransportReconnectComplete,
    });

    expect(result.status).toBe('error');
    expect(mockClose).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledWith('agent-1', {
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });
    expect(firstSend).toHaveBeenCalledOnce();
    expect(secondSend).not.toHaveBeenCalled();
    expect(onAuthReconnectAttempt).not.toHaveBeenCalled();
    expect(onTransportReconnectAttempt).toHaveBeenCalledWith({
      agentId: 'agent-1',
      source: 'automatic',
    });
    expect(onTransportReconnectComplete).toHaveBeenCalledWith({
      agentId: 'agent-1',
      success: true,
      source: 'automatic',
    });
  });

  it('ends the originating invocation before automatic close and resume', async () => {
    const order: string[] = [];
    const firstSend = vi.fn().mockImplementation(async () => {
      order.push('send');
      return { runId: 'old', status: 'error', error: { message: 'network error' } };
    });
    const handle = createHandle(firstSend);
    mockClose.mockImplementationOnce(async () => { order.push('close'); });
    mockResume.mockImplementationOnce(async () => {
      order.push('resume');
      return { agentId: 'agent-1', send: vi.fn(), close: vi.fn() };
    });
    const original = handle.conductor;
    await sendConductorWithReconnect(handle, 'input', {
      conductorAgentFactory: createFactory(), conductorOptions: createConductorOptions(),
      onSendInvocation: (agent) => {
        expect(agent).toBe(original);
        order.push('invocation-start');
        return () => { order.push('invocation-end'); };
      },
    });
    expect(order).toEqual(['invocation-start', 'send', 'invocation-end', 'close', 'resume']);
  });

  it('does not turn an observer exception into a false reconnect failure', async () => {
    const firstSend = vi.fn().mockResolvedValue({ runId: 'old', status: 'error', error: { message: 'network error' } });
    const replacement = { agentId: 'agent-1', send: vi.fn(), close: mockClose } as unknown as ConductorAgent;
    mockResume.mockResolvedValueOnce(replacement);
    const observed = vi.fn(() => { throw new Error('observer failed'); });
    const observerError = vi.fn();
    const handle = createHandle(firstSend);
    const result = await sendConductorWithReconnect(handle, 'input', {
      conductorAgentFactory: createFactory(), conductorOptions: createConductorOptions(),
      onTransportReconnectComplete: observed, onReconnectNotificationError: observerError,
    });
    expect(result.runId).toBe('old');
    expect(handle.conductor).toBe(replacement);
    expect(observed).toHaveBeenCalledOnce();
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(observerError).toHaveBeenCalledWith(expect.any(Error));
  });

  it('preserves the actual reconnect failure when its observer throws', async () => {
    const operationError = new Error('resume failed');
    mockResume.mockRejectedValueOnce(operationError);
    const observed = vi.fn(() => { throw new Error('observer failed'); });
    const observerError = vi.fn();
    await expect(reconnectConductorAgent(createHandle(vi.fn()), {
      conductorAgentFactory: createFactory(), conductorOptions: createConductorOptions(),
      source: 'automatic', onReconnectComplete: observed, onReconnectNotificationError: observerError,
    })).rejects.toBe(operationError);
    expect(observed).toHaveBeenCalledOnce();
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    expect(observerError).toHaveBeenCalledOnce();
  });

  it('emits the automatic reconnect callback inside its originating send promise', async () => {
    const trace: string[] = [];
    let release!: (value: ConductorAgent) => void;
    const pendingResume = new Promise<ConductorAgent>(resolve => { release = resolve; });
    const original = vi.fn().mockResolvedValue({
      runId: 'original', status: 'error', error: { message: 'Connection stalled repeatedly' },
    });
    mockResume.mockReturnValueOnce(pendingResume);
    const sendPromise = sendConductorWithReconnect(createHandle(original), 'input', {
      conductorAgentFactory: createFactory(), conductorOptions: createConductorOptions(),
      onTransportReconnectComplete: () => { trace.push('reconnect'); },
    }).then(result => { trace.push('settled'); return result; });
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
    expect(trace).toEqual([]);
    release({ agentId: 'agent-1', send: vi.fn(), close: mockClose } as unknown as ConductorAgent);
    expect((await sendPromise).runId).toBe('original');
    expect(trace).toEqual(['reconnect', 'settled']);
    expect(original).toHaveBeenCalledOnce();
  });

  it('does not retry a transport error after shutdown has aborted the send', async () => {
    const controller = new AbortController();
    const send = vi.fn(async () => {
      controller.abort();
      return {
        runId: 'run-1',
        status: 'error',
        error: { message: 'Connection stalled repeatedly' },
      };
    });

    const result = await sendConductorWithReconnect(createHandle(send), 'answer', {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
      signal: controller.signal,
    });

    expect(result.status).toBe('error');
    expect(send).toHaveBeenCalledOnce();
    expect(mockResume).not.toHaveBeenCalled();
  });

  it('does not reconnect when shutdown intent arrives before a transport error settles', async () => {
    const shutdownIntent = new AbortController();
    const send = vi.fn(async () => {
      shutdownIntent.abort();
      return {
        runId: 'run-1',
        status: 'error' as const,
        error: { message: 'Connection stalled repeatedly' },
      };
    });

    const result = await sendConductorWithReconnect(createHandle(send), 'answer', {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
      retrySuppressionSignal: shutdownIntent.signal,
    });

    expect(result.status).toBe('error');
    expect(send).toHaveBeenCalledOnce();
    expect(mockResume).not.toHaveBeenCalled();
  });

  it('closes an automatic resume that completes after shutdown', async () => {
    const shutdown = new AbortController();
    const authError = {
      runId: 'run-auth-error',
      status: 'error' as const,
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const send = vi.fn().mockResolvedValue(authError);
    const handle = createHandle(send);
    const originalAgent = handle.conductor;
    const lateAgentClose = vi.fn().mockResolvedValue(undefined);
    const lateAgent = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: lateAgentClose,
    };
    let resolveResume!: (agent: typeof lateAgent) => void;
    const pendingResume = new Promise<typeof lateAgent>((resolve) => {
      resolveResume = resolve;
    });
    mockResume.mockReturnValueOnce(pendingResume);
    const onReconnectComplete = vi.fn();

    const sendPromise = sendConductorWithReconnect(handle, 'hello', {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
      signal: shutdown.signal,
      onReconnectComplete,
    });

    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
    shutdown.abort();
    resolveResume(lateAgent);

    await expect(sendPromise).resolves.toEqual(authError);
    expect(handle.conductor).toBe(originalAgent);
    expect(lateAgentClose).toHaveBeenCalledOnce();
    expect(onReconnectComplete).not.toHaveBeenCalled();
    expect(mockClose).toHaveBeenCalledOnce();
  });

  it('does not reconnect for unrelated conductor errors', async () => {
    const result = {
      runId: 'run-1',
      status: 'error' as const,
      error: { message: 'Model Blocked' },
    };
    const send = vi.fn().mockResolvedValue(result);

    await expect(
      sendConductorWithReconnect(createHandle(send), 'hello', {
        conductorAgentFactory: createFactory(),
        conductorOptions: createConductorOptions(),
      }),
    ).resolves.toEqual(result);
    expect(mockResume).not.toHaveBeenCalled();
  });

  it('returns the original transport error when reconnect fails', async () => {
    const result = {
      runId: 'run-1',
      status: 'error' as const,
      error: { message: 'Connection stalled repeatedly' },
    };
    const send = vi.fn().mockResolvedValue(result);
    mockResume.mockRejectedValue(new Error('resume unavailable'));
    const onTransportReconnectComplete = vi.fn();
    const onAutomaticRetry = vi.fn();

    await expect(
      sendConductorWithReconnect(createHandle(send), 'hello', {
        conductorAgentFactory: createFactory(),
        conductorOptions: createConductorOptions(),
        onTransportReconnectComplete,
        onAutomaticRetry,
      }),
    ).resolves.toEqual(result);
    expect(send).toHaveBeenCalledOnce();
    expect(onAutomaticRetry).not.toHaveBeenCalled();
    expect(onTransportReconnectComplete).toHaveBeenCalledWith({
      agentId: 'agent-1',
      success: false,
      source: 'automatic',
      error: 'resume unavailable',
    });
  });
});

describe('reconnectConductorAgent', () => {
  afterEach(() => {
    mockClose.mockClear();
    mockResume.mockReset();
  });

  it('closes and resumes the same agent id', async () => {
    const oldSend = vi.fn();
    const resumed = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: mockClose,
    };
    const handle = createHandle(oldSend);
    mockResume.mockResolvedValue(resumed);
    const onReconnectAttempt = vi.fn();

    await expect(
      reconnectConductorAgent(handle, {
        conductorAgentFactory: createFactory(),
        cwd: '/repo',
        systemPrompt: 'system prompt',
        onReconnectAttempt,
      }),
    ).resolves.toBe('agent-1');

    expect(onReconnectAttempt).toHaveBeenCalledWith({
      agentId: 'agent-1',
      source: 'manual',
    });
    expect(mockClose).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledWith('agent-1', {
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });
    expect(handle.conductor).toBe(resumed);
  });

  it('retries resume without closing the already-closed agent again', async () => {
    const handle = createHandle(vi.fn());
    const resumed = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: vi.fn(),
    };
    mockResume
      .mockRejectedValueOnce(new Error('resume unavailable'))
      .mockResolvedValueOnce(resumed);

    await expect(
      reconnectConductorAgent(handle, {
        conductorAgentFactory: createFactory(),
        conductorOptions: createConductorOptions(),
      }),
    ).rejects.toThrow('resume unavailable');

    await expect(
      reconnectConductorAgent(handle, {
        conductorAgentFactory: createFactory(),
        conductorOptions: createConductorOptions(),
      }),
    ).resolves.toBe('agent-1');

    expect(mockClose).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledTimes(2);
    expect(handle.conductor).toBe(resumed);
  });

  it('requires manual reconnect after close rejects, then resumes without retrying close', async () => {
    const closeError = new Error('agent cleanup failed');
    const oldClose = vi.fn().mockRejectedValue(closeError);
    const oldAgent = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: oldClose,
    };
    const handle = { conductor: oldAgent as never };
    const resumed = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: vi.fn(),
    };
    const automaticComplete = vi.fn();
    const manualComplete = vi.fn();
    mockResume.mockResolvedValue(resumed);

    await expect(
      reconnectConductorAgent(handle, {
        conductorAgentFactory: createFactory(),
        conductorOptions: createConductorOptions(),
        source: 'automatic',
        onReconnectComplete: automaticComplete,
      }),
    ).rejects.toBe(closeError);

    expect(mockResume).not.toHaveBeenCalled();
    expect(handle.conductor).toBe(oldAgent);
    expect(automaticComplete).toHaveBeenCalledWith({
      agentId: 'agent-1',
      success: false,
      source: 'automatic',
      error: 'agent cleanup failed',
      closeFailed: true,
    });

    await expect(
      reconnectConductorAgent(handle, {
        conductorAgentFactory: createFactory(),
        conductorOptions: createConductorOptions(),
        source: 'manual',
        onReconnectComplete: manualComplete,
      }),
    ).resolves.toBe('agent-1');

    expect(oldClose).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledWith('agent-1', createConductorOptions());
    expect(handle.conductor).toBe(resumed);
    expect(manualComplete).toHaveBeenCalledWith({
      agentId: 'agent-1',
      success: true,
      source: 'manual',
      closeFailed: true,
    });
  });

  it('shares the old agent close with finalization after resume fails', async () => {
    let resolveClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    const oldClose = vi.fn(() => closePromise);
    const oldAgent = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: oldClose,
    };
    const handle = { conductor: oldAgent };
    mockResume.mockRejectedValueOnce(new Error('resume unavailable'));

    const reconnect = reconnectConductorAgent(handle, {
      conductorAgentFactory: createFactory(),
      conductorOptions: createConductorOptions(),
    });
    await vi.waitFor(() => expect(oldClose).toHaveBeenCalledOnce());
    const finalizerClose = closeConductorAgentOnce(oldAgent as never);
    expect(oldClose).toHaveBeenCalledOnce();

    resolveClose();
    await expect(reconnect).rejects.toThrow('resume unavailable');
    await finalizerClose;
    expect(oldClose).toHaveBeenCalledOnce();
  });
});

describe('operator near-call send', () => {
  const start = { domain: 'operator-agent' as const, sourceKey: 'user', members: [{ kind: 'user' as const, position: 0 }] };
  const options = () => ({ conductorAgentFactory: createFactory(), conductorOptions: createConductorOptions() });

  it('reads callbacks and method before the marker and invokes with the original receiver', async () => {
    const order: string[] = [];
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('payload')!;
    const mark = lifecycle.markOperatorSendStarted.bind(lifecycle);
    vi.spyOn(lifecycle, 'markOperatorSendStarted').mockImplementation((...args) => {
      order.push('marker');
      return mark(...args);
    });
    const conductor = { agentId: 'agent-1', close: vi.fn(), get send() {
      order.push('get.send');
      return function (this: unknown) {
        order.push('send.body');
        expect(this).toBe(conductor);
        return Promise.resolve({ runId: 'r', status: 'finished' });
      };
    } };
    const handle = { get conductor() { order.push('get.conductor'); return conductor; } };
    const opts = { ...options(), get onToolCallStarted() { order.push('get.callback'); return undefined; } };
    const invocation = sendOperatorWithReconnect(handle as never, 'hello', opts, lifecycle, lease, start);
    expect(invocation.kind).toBe('started');
    if (invocation.kind !== 'started') throw new Error('missing marker');
    expect(order).toEqual(['get.callback', 'get.conductor', 'get.send', 'marker', 'send.body']);
    expect(invocation.effect.observation.members).toEqual(start.members);
    await expect(invocation.result).resolves.toMatchObject({ status: 'finished' });
  });

  it('keeps getter rejection unknown and separates marker failure from send', async () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('payload')!;
    const mark = vi.spyOn(lifecycle, 'markOperatorSendStarted');
    const getterError = new Error('getter');
    const handle = { get conductor(): never { throw getterError; } };
    const rejected = sendOperatorWithReconnect(handle, 'hello', options(), lifecycle, lease, start);
    expect(rejected.kind).toBe('preparationRejected');
    if (rejected.kind !== 'preparationRejected') throw new Error('unexpected marker');
    await expect(rejected.result).rejects.toBe(getterError);
    expect(mark).not.toHaveBeenCalled();
    mark.mockImplementation(() => { throw new Error('marker'); });
    const send = vi.fn();
    const markerFailure = sendOperatorWithReconnect(createHandle(send), 'hello', options(), lifecycle, lease, start);
    expect(markerFailure.kind).toBe('markerRejected');
    expect(send).not.toHaveBeenCalled();
    expect(lifecycle.state).toBe('in_flight');
  });

  it('records a marker even when a callable proxy throws before its body', async () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('payload')!;
    const body = vi.fn();
    const proxy = new Proxy(body, { apply() { throw new Error('proxy'); } });
    const invocation = sendOperatorWithReconnect(createHandle(proxy), 'hello', options(), lifecycle, lease, start);
    expect(invocation.kind).toBe('started');
    if (invocation.kind !== 'started') throw new Error('missing marker');
    await expect(invocation.result).rejects.toThrow('proxy');
    expect(body).not.toHaveBeenCalled();
  });

  it.each(['sync throw', 'reject', 'resolve'] as const)('preserves the stop race for %s', async (outcome) => {
    async function race(operator: boolean) {
      const send = vi.fn(() => {
        if (outcome === 'sync throw') throw new Error('send');
        return outcome === 'reject' ? Promise.reject(new Error('send')) : Promise.resolve({ runId: 'r', status: 'finished' });
      });
      const handle = createHandle(send);
      const lifecycle = new ConductorDispatchLifecycle<string>();
      const lease = lifecycle.beginSend('payload')!;
      const invoked = operator ? sendOperatorWithReconnect(handle, 'hello', options(), lifecycle, lease, start) : undefined;
      if (invoked && invoked.kind !== 'started') throw new Error('missing marker');
      const result = invoked ? invoked.result : sendConductorWithReconnect(handle, 'hello', options());
      const winner = await Promise.race([result.then(() => 'result', () => 'rejected'), Promise.resolve().then(() => 'stop')]);
      return { winner, calls: send.mock.calls.length };
    }
    expect(await race(true)).toEqual(await race(false));
  });
});

describe('isConductorSendTransportError', () => {
  it('detects stall messages and transport codes', () => {
    expect(
      isConductorSendTransportError({
        runId: 'run-1',
        status: 'error',
        error: { message: 'Connection stalled repeatedly' },
      }),
    ).toBe(true);
    expect(
      isConductorSendTransportError({
        runId: 'run-2',
        status: 'error',
        error: { code: 'ERR_CONNECTION_STALLED' },
      }),
    ).toBe(true);
  });

  it('does not classify auth or model errors as transport errors', () => {
    expect(
      isConductorSendTransportError({
        runId: 'run-1',
        status: 'error',
        error: { message: 'Authentication error' },
      }),
    ).toBe(false);
    expect(
      isConductorSendTransportError({
        runId: 'run-2',
        status: 'error',
        error: { message: 'Model Blocked' },
      }),
    ).toBe(false);
  });
});
