import type { PermissionPipeline } from '../../permission/permission-pipeline.js';
import type { ConductorInbox } from '../../runtime/conductor-inbox.js';

export interface SessionClosingState {
  readonly reason: 'autonomous-turn-limit';
  /** Monotonic milliseconds, in the same clock domain as performance.now(). */
  readonly startedAt: number;
  readonly deadline: number;
}

/** Session-owned one-way admission barrier. It does not start worker shutdown. */
export class SessionClosingGate {
  private state: SessionClosingState | undefined;

  constructor(
    private readonly pipeline: PermissionPipeline,
    private readonly inbox: ConductorInbox,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get closing(): SessionClosingState | undefined { return this.state; }

  closeAtAutonomousTurnLimit(): void {
    if (this.state) return;
    const startedAt = this.now();
    this.state = Object.freeze({ reason: 'autonomous-turn-limit', startedAt, deadline: startedAt + 60_000 });
    // Neither operation calls observers synchronously. A completed decision was
    // already removed from the inbox and cannot be overwritten here.
    this.inbox.closePermissionRequests();
    for (const entry of this.pipeline.pending.list()) this.pipeline.pending.take(entry.id);
  }
}
