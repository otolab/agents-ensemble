import type { PermissionRequest } from './permission-request.js';
import { decodePermissionInputMetadata, type PermissionInputFrame } from './permission-input-frame.js';
import { matchesPermissionInputTarget, takePermissionInputScope, type PermissionInputTarget } from './permission-input-scope.js';

/** conductor 判断待ちの permission 要求。 */
export interface PendingPermission {
  id: string;
  workerId: string;
  request: PermissionRequest;
  createdAt: number;
}

export class PendingPermissionRegistry {
  private readonly entries = new Map<string, PendingPermission>();
  // Keep both the scope and input outside the pending event/log payload.
  private readonly inputs = new WeakMap<PendingPermission, {
    input: PermissionInputFrame;
    scope: NonNullable<ReturnType<typeof takePermissionInputScope>>;
  }>();

  add(entry: PendingPermission): void {
    const scope = takePermissionInputScope(entry.request);
    const previous = this.entries.get(entry.id);
    if (previous) this.inputs.delete(previous);
    this.entries.set(entry.id, entry);
    if (scope && scope.workerId === entry.workerId) {
      this.inputs.set(entry, { input: decodePermissionInputMetadata(entry.request.raw), scope });
    }
  }

  get(id: string): PendingPermission | undefined {
    return this.entries.get(id);
  }

  list(): PendingPermission[] {
    return [...this.entries.values()];
  }

  /** The caller must obtain the target from the current worker runtime. */
  getInput(id: string, target?: PermissionInputTarget): PermissionInputFrame | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const data = this.inputs.get(entry);
    return data && target && matchesPermissionInputTarget(data.scope, target)
      ? data.input : { status: 'unavailable' };
  }

  take(id: string): PendingPermission | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.entries.delete(id);
    this.inputs.delete(entry);
    return entry;
  }

  takeForWorker(workerId: string): PendingPermission[] {
    const entries = this.list().filter((entry) => entry.workerId === workerId);
    for (const entry of entries) {
      this.entries.delete(entry.id);
      this.inputs.delete(entry);
    }
    return entries;
  }

  get size(): number {
    return this.entries.size;
  }
}
