import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';

/** Only fixed classifications, never the command or its arguments. */
export type AcpProcessIdentity = 'builtin-pi-wrapper' | 'external' | 'unknown';

export interface AcpProcessDiagnostic {
  attemptId: string;
  observedAt: number;
  identity: AcpProcessIdentity;
  outcome: 'exit' | 'spawn-error';
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stderr: {
    state: 'disabled' | 'complete' | 'incomplete';
    truncated: boolean;
    tail?: string;
  };
}

export const MAX_ACP_DIAGNOSTIC_TAIL_BYTES = 16 * 1024;
const DRAIN_WAIT_MS = 1_000;

export function deliverProcessDiagnostic(handler: (() => void) | undefined): void {
  try { handler?.(); } catch {
    // Do not expose the callback's arbitrary error text or reject an ACP operation.
    process.emitWarning('ACP process diagnostic could not be delivered');
  }
}

/** Collect a bounded in-memory tail. Existing stderr sink remains independent. */
export class AcpProcessObserver {
  readonly attemptId = randomUUID();
  private stopping = false;
  private settled = false;
  private tail = Buffer.alloc(0);
  private truncated = false;
  private captureClosed = false;
  private detachCapture: () => void = () => {};
  private readonly debug: boolean;
  private readonly secrets: string[];
  private onTermination?: () => void;
  private resolveObserved!: (value: boolean) => void;
  readonly observed = new Promise<boolean>((resolve) => { this.resolveObserved = resolve; });
  private resolveResult!: (value: AcpProcessDiagnostic | undefined) => void;
  readonly result = new Promise<AcpProcessDiagnostic | undefined>((resolve) => {
    this.resolveResult = resolve;
  });

  constructor(
    private readonly child: ChildProcess,
    private readonly identity: AcpProcessIdentity,
    env: NodeJS.ProcessEnv,
    private readonly onDiagnostic?: (diagnostic: AcpProcessDiagnostic) => void,
  ) {
    this.debug = process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG === '1';
    this.secrets = this.debug
      ? Object.entries(env)
          .filter(([name, value]) => value && value.length <= MAX_ACP_DIAGNOSTIC_TAIL_BYTES && (/token|secret|password|credential|api.?key|auth/i.test(name) || value.length >= 8))
          .map(([, value]) => value!)
          .sort((a, b) => b.length - a.length)
      : [];
    const onData = (data: Buffer | string) => {
      if (!this.debug || this.captureClosed) return;
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (chunk.length >= MAX_ACP_DIAGNOSTIC_TAIL_BYTES) {
        this.truncated ||= chunk.length > MAX_ACP_DIAGNOSTIC_TAIL_BYTES || this.tail.length > 0;
        this.tail = Buffer.from(chunk.subarray(chunk.length - MAX_ACP_DIAGNOSTIC_TAIL_BYTES));
      } else {
        const combined = Buffer.concat([this.tail, chunk]);
        if (combined.length > MAX_ACP_DIAGNOSTIC_TAIL_BYTES) this.truncated = true;
        this.tail = Buffer.from(combined.subarray(Math.max(0, combined.length - MAX_ACP_DIAGNOSTIC_TAIL_BYTES)));
      }
    };
    child.stderr?.on('data', onData);
    this.detachCapture = () => { child.stderr?.off('data', onData); };
    child.once('exit', (code, signal) => {
      if (this.stopping) return this.finishWithoutFailure();
      this.resolveObserved(true);
      this.onTermination?.();
      void this.finish('exit', code, signal);
    });
    child.on('error', () => {
      if (this.stopping) return this.finishWithoutFailure();
      if (child.pid !== undefined) return;
      this.resolveObserved(true);
      this.onTermination?.();
      void this.finish('spawn-error', null, null);
    });
  }

  setTerminationHandler(handler: () => void): void {
    this.onTermination = handler;
  }

  /** Set before stdin EOF or signal so an intentional stop is not a failure. */
  beginStop(): void {
    this.stopping = true;
  }

  private finishWithoutFailure(): void {
    if (this.settled) return;
    this.settled = true;
    this.captureClosed = true;
    this.detachCapture();
    this.tail = Buffer.alloc(0);
    this.secrets.length = 0;
    this.resolveObserved(false);
    this.resolveResult(undefined);
  }

  private async finish(outcome: AcpProcessDiagnostic['outcome'], code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    const observedAt = Date.now();
    const stderr = this.child.stderr;
    let complete = !stderr || stderr.readableEnded;
    if (!complete && stderr && !stderr.destroyed) {
      complete = await new Promise<boolean>((resolve) => {
        const done = (value: boolean) => {
          clearTimeout(timer);
          stderr.off('end', onEnd);
          stderr.off('close', onClose);
          stderr.off('error', onError);
          resolve(value);
        };
        const onEnd = () => done(true);
        const onClose = () => done(stderr.readableEnded);
        const onError = () => done(false);
        const timer = setTimeout(() => done(false), DRAIN_WAIT_MS);
        stderr.once('end', onEnd);
        stderr.once('close', onClose);
        stderr.once('error', onError);
      });
    }
    let tail: string | undefined;
    if (this.debug) {
      const decoder = new StringDecoder('utf8');
      let value = decoder.end(this.tail);
      // A truncated prefix may contain only part of a secret. Discard that line.
      if (this.truncated) {
        const newline = value.indexOf('\n');
        value = newline < 0 ? '' : value.slice(newline + 1);
      }
      // Use a sentinel until every known secret has been removed: replacement
      // markers must not themselves match a later short environment value.
      for (const secret of this.secrets) value = value.split(secret).join('\0');
      value = value.replace(/\0/g, '[REDACTED]');
      value = value.replace(/\b(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]');
      value = value.replace(/\b(token|secret|password|api[_-]?key|authorization)\s*([=:])\s*[^\s,;]+/gi, '$1$2[REDACTED]');
      const encoded = Buffer.from(value);
      if (encoded.length > MAX_ACP_DIAGNOSTIC_TAIL_BYTES) {
        this.truncated = true;
        let start = encoded.length - MAX_ACP_DIAGNOSTIC_TAIL_BYTES;
        while (start < encoded.length && (encoded[start]! & 0xc0) === 0x80) start++;
        value = encoded.subarray(start).toString('utf8');
      }
      tail = value;
    }
    this.captureClosed = true;
    this.detachCapture();
    this.tail = Buffer.alloc(0);
    this.secrets.length = 0;
    const diagnostic: AcpProcessDiagnostic = {
      attemptId: this.attemptId,
      observedAt,
      identity: this.identity,
      outcome,
      exitCode: code,
      signal,
      stderr: {
        state: this.debug ? (complete ? 'complete' : 'incomplete') : 'disabled',
        truncated: this.truncated,
        ...(tail !== undefined ? { tail } : {}),
      },
    };
    this.resolveResult(diagnostic);
    deliverProcessDiagnostic(() => this.onDiagnostic?.(diagnostic));
  }
}
