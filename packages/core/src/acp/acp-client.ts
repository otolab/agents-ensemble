import type { ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { setDisplayUsageValidity, validateDisplayUsage } from '../usage/display-usage-validation.js';
import type { AcpProcessDiagnostic, AcpProcessObserver } from './acp-process-diagnostics.js';
import { JsonRpcPeer, JsonRpcTransportError } from './json-rpc-peer.js';
import type { JsonRpcNotification, JsonRpcRequest } from './json-rpc.js';
import type { AcpAuthenticateStrategy } from './resolve-acp-auth.js';
import {
  DEFAULT_PERMISSION_DECISION,
  type AcpPromptBlock,
  type LlmUsageSnapshot,
  type PermissionHandler,
  type PromptResult,
  type SessionUpdateNotification,
} from './types.js';

interface AcpWireUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  _meta?: unknown;
}

interface AcpWirePromptResult {
  stopReason: string;
  usage?: AcpWireUsage;
}

export interface AcpClientOptions {
  permissionHandler?: PermissionHandler;
  clientName?: string;
  clientVersion?: string;
  /** preset 解決結果。未指定時は Cursor 互換の `cursor_login`。 */
  authenticate?: AcpAuthenticateStrategy;
  /** ACP client capabilities metadata used by preset-specific extensions. */
  clientCapabilitiesMeta?: Record<string, unknown>;
  /** Preset-specific metadata passed to session/new and session/load. */
  sessionMeta?: Record<string, unknown>;
  /** Apply documented preset config options after session/new and session/load. */
  sessionConfigOptionOverrides?: AcpSessionConfigOptionOverride[];
  /** Set when backed by a child process (for cleanup). */
  childProcess?: ChildProcess;
  /** 子プロセス stderr capture の drain（close 時に呼ぶ）。 */
  drainChildStderr?: () => Promise<void>;
  processObserver?: AcpProcessObserver;
}

export class AcpProcessFailureError extends Error {
  constructor(readonly diagnostic: AcpProcessDiagnostic, cause?: unknown) {
    super(diagnostic.outcome === 'spawn-error'
      ? 'ACP worker process failed to spawn'
      : `ACP worker process exited (code=${diagnostic.exitCode ?? 'unknown'}, signal=${diagnostic.signal ?? 'none'})`, { cause });
    this.name = 'AcpProcessFailureError';
  }
}

export interface AcpSessionConfigOptionOverride {
  id: string;
  value: string;
}

export class AcpSessionConfigOptionError extends Error {
  constructor(
    message: string,
    options: { acpSessionId?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AcpSessionConfigOptionError';
    this.acpSessionId = options.acpSessionId;
  }

  readonly acpSessionId?: string;
}

export type SessionUpdateHandler = (
  update: SessionUpdateNotification,
) => void;

export interface AcpClientStreams {
  readable: Readable;
  writable: Writable;
}

/**
 * High-level ACP client: initialize → authenticate → session/* .
 */
export class AcpClient {
  readonly peer: JsonRpcPeer;
  private promptUpdateHandler?: SessionUpdateHandler;
  private permissionHandlerOverride?: PermissionHandler;

  private constructor(
    peer: JsonRpcPeer,
    private readonly options: AcpClientOptions,
  ) {
    this.peer = peer;
  }

  static create(
    streams: AcpClientStreams,
    options: AcpClientOptions = {},
  ): AcpClient {
    const holder: { client?: AcpClient } = {};
    const peer = new JsonRpcPeer({
      readable: streams.readable,
      writable: streams.writable,
      onNotification: (notification) =>
        holder.client?.handleNotification(notification),
      onRequest: (request) => holder.client?.handleRequest(request),
    });
    const client = new AcpClient(peer, options);
    holder.client = client;
    return client;
  }

  get childProcess(): ChildProcess | undefined {
    return this.options.childProcess;
  }

  async initialize(): Promise<void> {
    await this.peer.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...(this.options.clientCapabilitiesMeta
          ? { _meta: this.options.clientCapabilitiesMeta }
          : {}),
      },
      clientInfo: {
        name: optionsClientName(this.options),
        version: optionsClientVersion(this.options),
      },
    });
  }

  async authenticate(methodId = 'cursor_login'): Promise<void> {
    await this.peer.request('authenticate', { methodId });
  }

  async connect(): Promise<void> {
    await this.initialize();
    const auth = this.options.authenticate ?? {
      kind: 'method',
      methodId: 'cursor_login',
    };
    if (auth.kind === 'method') {
      await this.authenticate(auth.methodId);
    }
  }

  async newSession(cwd: string, mcpServers: unknown[] = []): Promise<string> {
    const result = (await this.peer.request('session/new', {
      cwd,
      mcpServers,
      ...(this.options.sessionMeta ? { _meta: this.options.sessionMeta } : {}),
    })) as { sessionId: string; configOptions?: unknown };
    try {
      await this.applySessionConfigOptionOverrides(
        result.sessionId,
        result.configOptions,
      );
    } catch (error) {
      if (error instanceof AcpSessionConfigOptionError) {
        throw new AcpSessionConfigOptionError(error.message, {
          acpSessionId: result.sessionId,
          cause: error,
        });
      }
      throw error;
    }
    return result.sessionId;
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers: unknown[] = [],
  ): Promise<void> {
    const result = (await this.peer.request('session/load', {
      sessionId,
      cwd,
      mcpServers,
      ...(this.options.sessionMeta ? { _meta: this.options.sessionMeta } : {}),
    })) as { configOptions?: unknown };
    await this.applySessionConfigOptionOverrides(sessionId, result.configOptions);
  }

  private async applySessionConfigOptionOverrides(
    sessionId: string,
    rawConfigOptions: unknown,
  ): Promise<void> {
    const overrides = this.options.sessionConfigOptionOverrides ?? [];
    if (overrides.length === 0) return;

    let configOptions = readSessionConfigOptions(rawConfigOptions);
    for (const override of overrides) {
      const option = findSessionConfigOption(configOptions, override.id);
      const currentValue = option.currentValue;
      if (typeof currentValue !== 'string') {
        throw new AcpSessionConfigOptionError(
          `ACP agent returned an invalid currentValue for session config option "${override.id}"`,
        );
      }
      if (currentValue === override.value) continue;

      const availableValues = readSessionConfigOptionValues(option.options);
      if (!availableValues.includes(override.value)) {
        throw new AcpSessionConfigOptionError(
          `ACP agent does not advertise "${override.value}" for session config option "${override.id}" (available: ${availableValues.join(', ') || 'none'})`,
        );
      }

      let response: { configOptions?: unknown };
      try {
        response = (await this.peer.request('session/set_config_option', {
          sessionId,
          configId: override.id,
          value: override.value,
        })) as { configOptions?: unknown };
      } catch (error) {
        throw new AcpSessionConfigOptionError(
          `ACP agent failed to set session config option "${override.id}" to "${override.value}": ${errorMessage(error)}`,
        );
      }

      configOptions = readSessionConfigOptions(response.configOptions);
      const updatedOption = findSessionConfigOption(configOptions, override.id);
      if (updatedOption.currentValue !== override.value) {
        throw new AcpSessionConfigOptionError(
          `ACP agent acknowledged session config option "${override.id}" but reported currentValue ${formatConfigOptionValue(updatedOption.currentValue)} instead of "${override.value}"`,
        );
      }
    }
  }

  /** 進行中の `session/prompt` を中止する（ACP `session/cancel` notification）。 */
  cancelSession(sessionId: string): void {
    // Cancellation is best effort. A failed write closes the peer and rejects
    // the active prompt request; do not create an unhandled rejection here.
    void this.peer.notify('session/cancel', { sessionId }).catch(() => {
      // The active prompt observes the same transport failure.
    });
  }

  async prompt(
    sessionId: string,
    prompt: string | AcpPromptBlock[],
    onUpdate?: SessionUpdateHandler,
  ): Promise<PromptResult> {
    const responseChunks: string[] = [];
    const wrappedOnUpdate: SessionUpdateHandler = (update) => {
      const text = update.update?.content?.text;
      if (typeof text === 'string' && text.length > 0) {
        responseChunks.push(text);
      }
      onUpdate?.(update);
    };

    this.promptUpdateHandler = wrappedOnUpdate;
    try {
      const blocks = typeof prompt === 'string'
        ? [{ type: 'text' as const, text: prompt }]
        : prompt;
      const result = (await this.peer.request('session/prompt', {
        sessionId,
        prompt: blocks,
      })) as AcpWirePromptResult;
      const responseText = responseChunks.join('');
      return {
        ...result,
        responseText: responseText || undefined,
        usage: result.usage ? normalizeAcpUsage(result.usage) : undefined,
      };
    } finally {
      this.promptUpdateHandler = undefined;
    }
  }

  async processFailure(error: unknown): Promise<unknown> {
    const observer = this.options.processObserver;
    if (!observer || !(error instanceof JsonRpcTransportError)) return error;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observed = await Promise.race([
      observer.observed,
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 250); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (!observed) return error;
    const diagnostic = await observer.result;
    return diagnostic ? new AcpProcessFailureError(diagnostic, error) : error;
  }

  async close(): Promise<void> {
    this.options.processObserver?.beginStop();
    this.peer.close();
    if (this.options.childProcess) {
      await terminateChildProcess(this.options.childProcess);
    }
    if (this.options.drainChildStderr) {
      await this.options.drainChildStderr();
    }
    const child = this.options.childProcess;
    if (child && (child.exitCode !== null || child.signalCode !== null || child.pid === undefined)) {
      // A descendant can inherit the ACP pipes after the owned child exits.
      // Do not keep the harness alive solely for those pipes or kill the descendant.
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        if (stream && 'unref' in stream && typeof stream.unref === 'function') stream.unref();
      }
    }
  }

  withPermissionHandler<T>(
    handler: PermissionHandler,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.permissionHandlerOverride;
    this.permissionHandlerOverride = handler;
    return fn().finally(() => {
      this.permissionHandlerOverride = previous;
    });
  }

  handleNotification(notification: JsonRpcNotification): void {
    if (notification.method !== 'session/update') return;
    this.promptUpdateHandler?.(
      notification.params as SessionUpdateNotification,
    );
  }

  async handleRequest(request: JsonRpcRequest): Promise<void> {
    if (request.method !== 'session/request_permission') return;
    const handler =
      this.permissionHandlerOverride ??
      this.options.permissionHandler ??
      defaultPermissionHandler;
    try {
      const decision = await handler(request.params);
      await this.peer.respond(request.id, decision);
    } catch (error) {
      // A permission response cannot be retried after the ACP pipe is gone.
      // Closing the peer rejects the in-flight prompt, which lets the worker
      // runtime publish worker.failed and deny any still-pending permission.
      this.peer.close();
      throw error;
    }
  }
}

function readSessionConfigOptions(
  value: unknown,
): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    throw new AcpSessionConfigOptionError(
      'ACP agent did not return session config options required by the configured worker model',
    );
  }
  return value.filter(
    (option): option is Record<string, unknown> =>
      option !== null && typeof option === 'object' && !Array.isArray(option),
  );
}

function findSessionConfigOption(
  options: Array<Record<string, unknown>>,
  id: string,
): Record<string, unknown> {
  const matches = options.filter((option) => option.id === id);
  if (matches.length !== 1) {
    throw new AcpSessionConfigOptionError(
      matches.length === 0
        ? `ACP agent did not advertise configured session option "${id}"`
        : `ACP agent advertised configured session option "${id}" more than once`,
    );
  }
  return matches[0]!;
}

function readSessionConfigOptionValues(value: unknown): string[] {
  const values: string[] = [];
  const visit = (items: unknown[]): void => {
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const option = item as Record<string, unknown>;
      if (typeof option.value === 'string') values.push(option.value);
      if (Array.isArray(option.options)) visit(option.options);
    }
  };
  if (Array.isArray(value)) visit(value);
  return values;
}

function formatConfigOptionValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  return JSON.stringify(value) ?? String(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeAcpUsage(usage: AcpWireUsage): LlmUsageSnapshot {
  const piAcp = normalizePiAcpUsageMetadata(usage._meta);
  const normalized: LlmUsageSnapshot = {
    ...(piAcp ? { piAcp } : {}),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.totalTokens !== undefined
      ? { totalTokens: usage.totalTokens }
      : {}),
    ...(typeof usage.cachedReadTokens === 'number'
      ? { cacheReadTokens: usage.cachedReadTokens }
      : {}),
    ...(typeof usage.cachedWriteTokens === 'number'
      ? { cacheWriteTokens: usage.cachedWriteTokens }
      : {}),
    ...(typeof usage.thoughtTokens === 'number'
      ? { reasoningTokens: usage.thoughtTokens }
      : {}),
  };
  setDisplayUsageValidity(normalized, validateDisplayUsage({
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cachedReadTokens,
    cacheWrite: usage.cachedWriteTokens,
  }));
  return normalized;
}

function normalizePiAcpUsageMetadata(meta: unknown): LlmUsageSnapshot['piAcp'] {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const value = (meta as Record<string, unknown>).piAcp;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  const { measuredMessages, unmeasuredMessages } = candidate;
  if (
    candidate.usageComplete !== false ||
    typeof measuredMessages !== 'number' ||
    !Number.isSafeInteger(measuredMessages) ||
    measuredMessages < 1 ||
    typeof unmeasuredMessages !== 'number' ||
    !Number.isSafeInteger(unmeasuredMessages) ||
    unmeasuredMessages < 1
  ) {
    return undefined;
  }
  return { usageComplete: false, measuredMessages, unmeasuredMessages };
}

function optionsClientName(options: AcpClientOptions): string {
  return options.clientName ?? 'agents-ensemble';
}

function optionsClientVersion(options: AcpClientOptions): string {
  return options.clientVersion ?? '0.0.0';
}

function defaultPermissionHandler(): typeof DEFAULT_PERMISSION_DECISION {
  return DEFAULT_PERMISSION_DECISION;
}

export interface ChildProcessTerminationOptions {
  /** Time to let the child exit after stdin EOF before sending SIGTERM. */
  gracefulExitMs?: number;
  /** Grace period after SIGTERM before SIGKILL. */
  graceMs?: number;
  /** Maximum time to wait for the child to be reaped after SIGKILL. */
  forceKillWaitMs?: number;
}

export async function terminateChildProcess(
  child: ChildProcess,
  options: ChildProcessTerminationOptions = {},
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;

  child.stdin?.end();

  const exitedGracefully = await waitForChildExit(
    child,
    options.gracefulExitMs ?? 500,
  );
  if (exitedGracefully) return;

  child.kill('SIGTERM');
  const exited = await waitForChildExit(child, options.graceMs ?? 5_000);
  if (!exited) {
    child.kill('SIGKILL');
    const forceKilled = await waitForChildExit(
      child,
      options.forceKillWaitMs ?? 2_000,
    );
    if (!forceKilled) {
      throw new Error(
        `Child process ${child.pid ?? '<unknown>'} did not exit after SIGKILL`,
      );
    }
  }
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);

    const onExit = () => {
      cleanup();
      resolve(true);
    };

    const cleanup = () => {
      clearTimeout(timer);
      child.off('exit', onExit);
    };

    child.once('exit', onExit);
  });
}
