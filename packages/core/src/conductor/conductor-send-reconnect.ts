import {
  type ConductorAgent,
  type ConductorAgentCreateOptions,
  type ConductorAgentFactory,
  type ConductorSendCallbacks,
  type ConductorSendResult,
} from './conductor-agent.js';
import { isConductorSendAuthError } from './conductor-auth.js';
import type { ConductorDispatchLease, ConductorDispatchLifecycle } from './conductor-dispatch-lifecycle.js';
import type { BoundaryCompatible, BoundaryRoot } from './transition-core/boundary-value.js';
import type { OperatorStartData, OperatorStartEffect } from './transition-core/conductor-transition-core.js';

/** セッション中に `ConductorAgent` インスタンスを差し替え可能にする holder。 */
export interface ConductorAgentHandle {
  conductor: ConductorAgent;
}

const conductorClosePromises = new WeakMap<ConductorAgent, Promise<void>>();

/**
 * Share one close attempt between reconnect and session teardown.
 *
 * A failed reconnect leaves the old agent in the handle after its close was
 * attempted. Reusing the same promise prevents a finalizer from invoking close
 * a second time, including while the first close is pending.
 */
export function closeConductorAgentOnce(
  agent: ConductorAgent,
  options: { forResume?: boolean } = {},
): Promise<void> {
  const existing = conductorClosePromises.get(agent);
  if (existing) return existing;

  const closePromise = Promise.resolve().then(() => {
    const close =
      options.forResume && agent.closeForResume
        ? agent.closeForResume
        : agent.close;
    return close.call(agent);
  });
  conductorClosePromises.set(agent, closePromise);
  return closePromise;
}

export interface ConductorReconnectCompleteInfo {
  agentId: string;
  success: boolean;
  source?: 'automatic' | 'manual';
  error?: string;
  /** The prior agent's one close attempt rejected; cleanup is unconfirmed. */
  closeFailed?: boolean;
}

export interface ConductorAutomaticRetryInfo {
  /** @deprecated Same-prompt automatic retry is disabled; this callback is not invoked. */
  attempt: 1;
  reason: 'auth' | 'transport';
}

export interface ConductorReconnectCallbacks {
  source?: 'automatic' | 'manual';
  signal?: AbortSignal;
  onReconnectAttempt?: (input: {
    agentId: string;
    source?: 'automatic' | 'manual';
  }) => void;
  onReconnectComplete?: (input: ConductorReconnectCompleteInfo) => void;
  /** Observers do not determine whether the reconnect operation succeeded. */
  onReconnectNotificationError?: (error: unknown) => void;
}

/** Direct な options と `conductorOptions` wrapper の両方を受け付ける。 */
export type ConductorReconnectOptions =
  | (ConductorAgentCreateOptions &
      ConductorReconnectCallbacks & {
        conductorAgentFactory: ConductorAgentFactory;
      })
  | ({
      conductorOptions: ConductorAgentCreateOptions;
      conductorAgentFactory: ConductorAgentFactory;
    } & ConductorReconnectCallbacks);

export interface ConductorSendReconnectOptions
  extends ConductorReconnectCallbacks {
  conductorOptions: ConductorAgentCreateOptions;
  conductorAgentFactory: ConductorAgentFactory;
  signal?: AbortSignal;
  /** Prevent reconnect/retry as soon as session shutdown is requested. */
  retrySuppressionSignal?: AbortSignal;
  /** 後方互換用。指定時は auth/transport 両方の attempt に使う。 */
  onReconnectAttempt?: (input: {
    agentId: string;
    source?: 'automatic' | 'manual';
  }) => void;
  onAuthReconnectAttempt?: (input: {
    agentId: string;
    source?: 'automatic' | 'manual';
  }) => void;
  onTransportReconnectAttempt?: (input: {
    agentId: string;
    source?: 'automatic' | 'manual';
  }) => void;
  onAuthReconnectComplete?: (input: ConductorReconnectCompleteInfo) => void;
  onTransportReconnectComplete?: (input: ConductorReconnectCompleteInfo) => void;
  /** Called after the send result, immediately before starting automatic reconnect. */
  onBeforeAutomaticReconnect?: (result: ConductorSendResult) => void;
  /** Internal send-invocation scope, ended before any automatic reconnect. */
  onSendInvocation?: (agent: ConductorAgent) => () => void;
  /** Called immediately before agent.send, after the invocation scope was acquired. */
  onAgentSendCall?: () => void;
  /** @deprecated Same-prompt automatic retry is disabled. */
  onAutomaticRetry?: (input: ConductorAutomaticRetryInfo) => void;
}

/**
 * close → factory.resume(sameId) で in-process の agent を差し替える。
 * automatic reconnect は close reject で停止する。operator の明示操作である
 * manual reconnect は、close が reject しても同じ ID の resume を試みる。
 */
export async function reconnectConductorAgent(
  handle: ConductorAgentHandle,
  options: ConductorReconnectOptions,
): Promise<string> {
  const agentId = handle.conductor.agentId;
  const source = options.source ?? 'manual';
  throwIfReconnectAborted(options.signal);
  const notify = (callback: () => void) => {
    try { callback(); } catch (error) {
      try { options.onReconnectNotificationError?.(error); } catch { /* observation only */ }
    }
  };
  notify(() => options.onReconnectAttempt?.({ agentId, source }));
  let conductorOptions: ConductorAgentCreateOptions;
  const conductorAgentFactory = options.conductorAgentFactory;
  if ('conductorOptions' in options) {
    conductorOptions = options.conductorOptions;
  } else {
    const {
      onReconnectAttempt,
      onReconnectComplete,
      onReconnectNotificationError,
      source: _source,
      signal: _signal,
      conductorAgentFactory: _conductorAgentFactory,
      ...sdkOptions
    } = options;
    void onReconnectAttempt;
    void onReconnectComplete;
    void onReconnectNotificationError;
    void _source;
    void _signal;
    void _conductorAgentFactory;
    conductorOptions = sdkOptions;
  }

  let closeFailed = false;
  try {
    try {
      await closeConductorAgentOnce(handle.conductor);
    } catch (error) {
      closeFailed = true;
      if (source === 'automatic') {
        throw error;
      }
      // Manual reconnect is the operator's explicit decision to replace the
      // unavailable handle. The settled close attempt is not repeated because
      // backend cleanup may not be idempotent.
    }
    throwIfReconnectAborted(options.signal);
    const resumedAgent = await conductorAgentFactory.resume(
      agentId,
      conductorOptions,
    );
    if (options.signal?.aborted) {
      await closeConductorAgentOnce(resumedAgent);
      throwIfReconnectAborted(options.signal);
    }
    handle.conductor = resumedAgent;
    notify(() => options.onReconnectComplete?.({
      agentId,
      success: true,
      source,
      ...(closeFailed ? { closeFailed: true } : {}),
    }));
    return agentId;
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    const message = formatReconnectError(error);
    notify(() => options.onReconnectComplete?.({
      agentId,
      success: false,
      source,
      error: message,
      ...(closeFailed ? { closeFailed: true } : {}),
    }));
    throw error;
  }
}

/**
 * SDK の RetriableError / transport stall 相当の send 結果かを保守的に判定する。
 * auth-like error は呼び出し側で先に判定するため、ここでは扱わない。
 */
export function isConductorSendTransportError(
  result: ConductorSendResult,
): boolean {
  if (result.status !== 'error') {
    return false;
  }

  const signal = normalizeTransportSignal(
    `${result.error?.message ?? ''} ${result.error?.code ?? ''}`,
  );
  return /connection stalled(?: repeatedly)?|network error|transport error|socket error|connection (?:reset|refused|closed|timed out)|(?:request|operation) timed out|deadline exceeded|service unavailable|retriableerror|econnreset|econnrefused|etimedout|enetunreach|eai again/.test(
    signal,
  );
}

/**
 * send 経路の auth/transport error 時に同一 agentId で in-process 再接続する。
 * send 結果だけでは request 未受理を証明できないため、prompt は再送しない。
 */
export async function sendConductorWithReconnect(
  handle: ConductorAgentHandle,
  message: string,
  options: ConductorSendReconnectOptions & ConductorSendCallbacks,
): Promise<ConductorSendResult> {
  const sendCallbacks: ConductorSendCallbacks = {
    onToolCallStarted: options.onToolCallStarted,
    onToolCallCompleted: options.onToolCallCompleted,
    onOutputPhase: options.onOutputPhase,
    history: options.history,
  };
  const agent = handle.conductor;
  const endInvocation = options.onSendInvocation?.(agent);
  let result: ConductorSendResult;
  try {
    options.onAgentSendCall?.();
    result = await agent.send(message, sendCallbacks);
  } finally { endInvocation?.(); }
  if (result.invocation === 'not-invoked') return result;
  const reconnectReason = isConductorSendAuthError(result)
    ? 'auth'
    : isConductorSendTransportError(result)
      ? 'transport'
      : undefined;
  const reconnectSignal =
    options.signal && options.retrySuppressionSignal
      ? AbortSignal.any([options.signal, options.retrySuppressionSignal])
      : options.signal ?? options.retrySuppressionSignal;
  if (
    !reconnectReason ||
    reconnectSignal?.aborted
  ) {
    return result;
  }

  options.onBeforeAutomaticReconnect?.(result);
  try {
    await reconnectConductorAgent(handle, {
      conductorAgentFactory: options.conductorAgentFactory,
      conductorOptions: options.conductorOptions,
      source: 'automatic',
      signal: reconnectSignal,
      onReconnectAttempt: resolveReconnectAttempt(options, reconnectReason),
      onReconnectComplete: resolveReconnectComplete(options, reconnectReason),
      onReconnectNotificationError: options.onReconnectNotificationError,
    });
  } catch {
    return result;
  }

  return result;
}

/** Synchronous preparation status; the promise retains the normal helper's rejection semantics. */
export type OperatorSendInvocation =
  | { kind: 'started'; effect: OperatorStartEffect; result: Promise<ConductorSendResult> }
  | { kind: 'preparationRejected'; result: Promise<ConductorSendResult> }
  | { kind: 'markerRejected'; error: unknown };

/**
 * Operator-only near-call marker. Keep the await/reconnect body aligned with
 * sendConductorWithReconnect: an extra async wrapper changes race ordering.
 * A marker is not proof that a callable proxy or process reached send's body.
 */
export function sendOperatorWithReconnect<T extends BoundaryRoot & BoundaryCompatible<T>>(
  handle: ConductorAgentHandle,
  message: string,
  options: ConductorSendReconnectOptions & ConductorSendCallbacks,
  lifecycle: ConductorDispatchLifecycle<T>,
  lease: ConductorDispatchLease<T>,
  start: OperatorStartData,
): OperatorSendInvocation {
  const status: { effect?: OperatorStartEffect; failure?: { error: unknown } } = Object.create(null);
  const result = (async (): Promise<ConductorSendResult> => {
    const sendCallbacks: ConductorSendCallbacks = {
      onToolCallStarted: options.onToolCallStarted,
      onToolCallCompleted: options.onToolCallCompleted,
      onOutputPhase: options.onOutputPhase,
      history: options.history,
    };
    const conductor = handle.conductor;
    const send = conductor.send;
    const apply = Reflect.apply;
    const args = [message, sendCallbacks] as const;
    try {
      status.effect = lifecycle.markOperatorSendStarted(lease, start);
    } catch (error) {
      status.failure = { error };
      throw error;
    }
    const sendResult = await apply(send, conductor, args);
    if (sendResult.invocation === 'not-invoked') return sendResult;
    const reconnectReason = isConductorSendAuthError(sendResult)
      ? 'auth'
      : isConductorSendTransportError(sendResult)
        ? 'transport'
        : undefined;
    const reconnectSignal =
      options.signal && options.retrySuppressionSignal
        ? AbortSignal.any([options.signal, options.retrySuppressionSignal])
        : options.signal ?? options.retrySuppressionSignal;
    if (!reconnectReason || reconnectSignal?.aborted) return sendResult;
    try {
      await reconnectConductorAgent(handle, {
        conductorAgentFactory: options.conductorAgentFactory,
        conductorOptions: options.conductorOptions,
        source: 'automatic',
        signal: reconnectSignal,
        onReconnectAttempt: resolveReconnectAttempt(options, reconnectReason),
        onReconnectComplete: resolveReconnectComplete(options, reconnectReason),
        onReconnectNotificationError: options.onReconnectNotificationError,
      });
    } catch {
      return sendResult;
    }
    return sendResult;
  })();
  if (status.failure) {
    // The caller handles this synchronously as unsent; prevent an unhandled rejection.
    void result.catch(() => {});
    return { kind: 'markerRejected', error: status.failure.error };
  }
  if (!status.effect) return { kind: 'preparationRejected', result };
  return { kind: 'started', effect: status.effect, result };
}

function throwIfReconnectAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  const error = new Error('Conductor reconnect was aborted.');
  error.name = 'AbortError';
  throw error;
}

function resolveReconnectAttempt(
  options: ConductorSendReconnectOptions,
  reason: 'auth' | 'transport',
): ((input: { agentId: string }) => void) | undefined {
  const callback =
    reason === 'auth'
      ? options.onAuthReconnectAttempt ?? options.onReconnectAttempt
      : options.onTransportReconnectAttempt ?? options.onReconnectAttempt;
  return callback;
}

function resolveReconnectComplete(
  options: ConductorSendReconnectOptions,
  reason: 'auth' | 'transport',
): ((input: ConductorReconnectCompleteInfo) => void) | undefined {
  const callback =
    reason === 'auth'
      ? options.onAuthReconnectComplete
      : options.onTransportReconnectComplete;
  return callback;
}

function normalizeTransportSignal(signal: string): string {
  return signal.toLowerCase().replace(/[_-]+/g, ' ');
}

function formatReconnectError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
