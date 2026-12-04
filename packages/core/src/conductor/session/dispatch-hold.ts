import { assertConductorSessionEvents, type ConductorSessionEvent } from './conductor-session-event.js';
import type { SessionEventQueue } from './session-event-queue.js';
import {
  createConductorCoreState,
  stepConductorCore,
} from '../transition-core/index.js';
import { stepConductorCore as stepRemovalCore } from '../transition-core/conductor-transition-core.js';

/** Driver 内だけで生存する dispatch 保留状態。SessionResumeStore には保存しない。 */
export interface DispatchHoldState {
  dispatchHold: boolean;
  /** 保留中の trigger と、それに同梱する接続復旧 inform（operator 入力を除く）。到着順を維持する。 */
  heldEvents: ConductorSessionEvent[];
}

const provisionalHeld = new WeakMap<DispatchHoldState, Set<ConductorSessionEvent>>();

/** Validate the full backing buffer, including selected references, before projecting visibility. */
export function visibleHeldEvents(state: DispatchHoldState): ConductorSessionEvent[] {
  assertConductorSessionEvents(state.heldEvents);
  const selected = provisionalHeld.get(state);
  return selected ? state.heldEvents.filter(event => !selected.has(event)) : state.heldEvents;
}

function replaceVisibleHeld(state: DispatchHoldState, next: ConductorSessionEvent[]): void {
  assertConductorSessionEvents(state.heldEvents);
  assertConductorSessionEvents(next);
  const selected = provisionalHeld.get(state);
  if (!selected) { state.heldEvents = next; return; }
  if (next.some(event => selected.has(event))) throw new Error('Cannot reinsert a provisionally selected held event.');
  const buckets = Array.from({ length: next.length + 1 }, () => [] as ConductorSessionEvent[]);
  for (let i = 0; i < state.heldEvents.length; i++) {
    const event = state.heldEvents[i]!;
    if (!selected.has(event)) continue;
    const right = state.heldEvents.slice(i + 1).find(candidate => !selected.has(candidate) && next.includes(candidate));
    const left = state.heldEvents.slice(0, i).reverse().find(candidate => !selected.has(candidate) && next.includes(candidate));
    const position = right ? next.indexOf(right) : left ? next.indexOf(left) + 1 : 0;
    buckets[position]!.push(event);
  }
  const merged: ConductorSessionEvent[] = [];
  for (let i = 0; i <= next.length; i++) {
    merged.push(...buckets[i]!);
    if (i < next.length) merged.push(next[i]!);
  }
  state.heldEvents = merged;
}

export function beginProvisionalHeldRemoval(state: DispatchHoldState, events: readonly ConductorSessionEvent[]): { finish(): void; rollback(): void } {
  assertConductorSessionEvents(state.heldEvents);
  assertConductorSessionEvents(events);
  if (provisionalHeld.has(state) || events.some(event => !state.heldEvents.includes(event))) {
    throw new Error('Held selection is stale or already provisionally removed.');
  }
  const selected = new Set(events);
  provisionalHeld.set(state, selected);
  return {
    finish() {
      if (provisionalHeld.get(state) !== selected) throw new Error('Stale provisional held removal.');
      assertConductorSessionEvents(state.heldEvents);
      assertConductorSessionEvents(events);
      // The backing buffer and caller array were validated above. Do not
      // revalidate detached selected payloads that are no longer in either.
      const transition = stepRemovalCore(
        createConductorCoreState({ dispatchHold: state.dispatchHold, heldEvents: state.heldEvents }),
        { type: 'dispatchHold.remove', events: [...selected] },
      );
      // The driver already notified the provisional visibility change. Do not
      // emit a second notification when that same removal is finalized.
      state.heldEvents = [...transition.state.heldEvents];
      provisionalHeld.delete(state);
    },
    rollback() { if (provisionalHeld.get(state) === selected) provisionalHeld.delete(state); },
  };
}

/** Remove only the previously selected identities during an unsent handoff. */
export function detachRejectedHeldSelection(state: DispatchHoldState, events: readonly ConductorSessionEvent[]): void {
  const selected = new Set(events);
  const remaining = state.heldEvents.filter(event => !selected.has(event));
  assertConductorSessionEvents(remaining);
  state.heldEvents = remaining;
  provisionalHeld.delete(state);
}

export type DispatchHoldChangeStatus = 'enabled' | 'updated' | 'released';

export interface DispatchHoldChange {
  status: DispatchHoldChangeStatus;
  hold: boolean;
  /** held buffer に積まれた trigger の件数（permission.pending は含み、permission.stall は含まない）。 */
  heldEventCount: number;
  flushedEventCount?: number;
}

export interface BufferDispatchHoldEventsOptions {
  state: DispatchHoldState;
  eventQueue: SessionEventQueue;
  onChanged?: (change: DispatchHoldChange) => void;
}

export interface PruneStalePermissionEventsOptions {
  state: DispatchHoldState;
  eventQueue: SessionEventQueue;
  /** PermissionPipeline.pending を authoritative source として参照する。 */
  isPermissionPending: (requestId: string) => boolean;
  onChanged?: (change: DispatchHoldChange) => void;
}

export function createDispatchHoldState(): DispatchHoldState {
  return {
    dispatchHold: false,
    heldEvents: [],
  };
}

/**
 * hold 中に queue へ到着した hold 対象 trigger を、同じ同期区間で held buffer へ移す。
 * release tool からも呼び出すため、OFF の件数確定前に queue を回収できる。
 */
export function bufferDispatchHoldEvents(
  options: BufferDispatchHoldEventsOptions,
): number {
  const queue = options.eventQueue.snapshot();
  const held = visibleHeldEvents(options.state);
  const transition = stepConductorCore(
    createConductorCoreState({
      dispatchHold: options.state.dispatchHold,
      heldEvents: held,
      queue,
    }),
    { type: 'dispatchHold.buffer', queue },
  );
  const heldEventCount = transition.state.heldEvents.length - held.length;
  if (heldEventCount === 0) return 0;

  options.state.heldEvents.push(
    ...transition.state.heldEvents.slice(held.length),
  );
  options.eventQueue.replaceQueue([...transition.state.queue]);
  const changed = transition.effects.find(
    (effect) =>
      effect.kind === 'action' &&
      effect.action.type === 'dispatchHoldChanged',
  );
  if (
    changed?.kind === 'action' &&
    changed.action.type === 'dispatchHoldChanged'
  ) {
    options.onChanged?.({
      status: changed.action.status,
      hold: changed.action.hold,
      heldEventCount: changed.action.heldEventCount,
      ...(changed.action.flushedEventCount !== undefined
        ? { flushedEventCount: changed.action.flushedEventCount }
        : {}),
    });
  }
  return heldEventCount;
}

/**
 * cleanup 済みの permission.pending を dispatch 前に queue / held buffer から除去する。
 *
 * PermissionPipeline.pending を owner として参照する処理は adapter に残し、
 * reducer には生存している request ID の投影だけを渡す。
 */
export function pruneStalePermissionEvents(
  options: PruneStalePermissionEventsOptions,
): number {
  const queue = options.eventQueue.snapshot();
  const held = visibleHeldEvents(options.state);
  const candidateEvents = [...queue, ...held];
  const pendingPermissionIds = [
    ...new Set(
      candidateEvents.flatMap((event) =>
        event.type === 'permission.pending' &&
        options.isPermissionPending(event.permission.id)
          ? [event.permission.id]
          : [],
      ),
    ),
  ];
  const transition = stepConductorCore(
    createConductorCoreState({
      dispatchHold: options.state.dispatchHold,
      heldEvents: held,
      queue,
    }),
    { type: 'permissions.prune', queue, pendingPermissionIds },
  );
  const removedFromQueue = queue.length - transition.state.queue.length;
  const removedFromHeld =
    held.length - transition.state.heldEvents.length;
  if (removedFromQueue > 0) {
    options.eventQueue.replaceQueue([...transition.state.queue]);
  }
  if (removedFromHeld > 0) {
    replaceVisibleHeld(options.state, [...transition.state.heldEvents]);
  }
  if (removedFromHeld > 0) {
    const changed = transition.effects.find(
      (effect) =>
        effect.kind === 'action' &&
        effect.action.type === 'dispatchHoldChanged',
    );
    if (
      changed?.kind === 'action' &&
      changed.action.type === 'dispatchHoldChanged'
    ) {
      options.onChanged?.({
        status: changed.action.status,
        hold: changed.action.hold,
        heldEventCount: changed.action.heldEventCount,
      });
    }
  }
  return removedFromQueue + removedFromHeld;
}
