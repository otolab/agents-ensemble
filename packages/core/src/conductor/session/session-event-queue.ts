import type { SessionEvent } from './session-event.js';
import {
  assertConductorSessionEvent,
  assertConductorSessionEvents,
  type ConductorSessionEvent,
} from './conductor-session-event.js';
import {
  createConductorCoreState,
  stepConductorCore,
} from '../transition-core/index.js';
import { stepConductorCore as stepRemovalCore } from '../transition-core/conductor-transition-core.js';

/** ConductorSession の単一イベント列（旧 inbox + conductor Queue の統合）。 */
export class SessionEventQueue {
  private readonly queue: ConductorSessionEvent[] = [];
  private provisional: Set<ConductorSessionEvent> | undefined;
  private visible(): ConductorSessionEvent[] {
    return this.provisional ? this.queue.filter(event => !this.provisional!.has(event)) : this.queue;
  }
  private replaceVisible(next: readonly ConductorSessionEvent[]): void {
    if (!this.provisional) {
      this.queue.splice(0, this.queue.length, ...next);
      return;
    }
    if (next.some(event => this.provisional!.has(event))) throw new Error('Cannot reinsert a provisionally selected event.');
    const buckets = Array.from({ length: next.length + 1 }, () => [] as ConductorSessionEvent[]);
    for (let i = 0; i < this.queue.length; i++) {
      const event = this.queue[i]!;
      if (!this.provisional.has(event)) continue;
      const right = this.queue.slice(i + 1).find(candidate => !this.provisional!.has(candidate) && next.includes(candidate));
      const left = this.queue.slice(0, i).reverse().find(candidate => !this.provisional!.has(candidate) && next.includes(candidate));
      const position = right ? next.indexOf(right) : left ? next.indexOf(left) + 1 : 0;
      buckets[position]!.push(event);
    }
    const merged: ConductorSessionEvent[] = [];
    for (let i = 0; i <= next.length; i++) {
      merged.push(...buckets[i]!);
      if (i < next.length) merged.push(next[i]!);
    }
    this.queue.splice(0, this.queue.length, ...merged);
  }
  private readonly changeListeners = new Set<() => void>();
  private readonly waiters: Array<{
    accept: (event: SessionEvent) => boolean;
    resolve: (event: ConductorSessionEvent) => void;
    reject: (error: DOMException) => void;
  }> = [];

  get size(): number {
    return this.visible().length;
  }

  isEmpty(): boolean {
    return this.visible().length === 0;
  }

  enqueue(event: SessionEvent): void {
    const state = createConductorCoreState({ queue: this.queue });
    assertConductorSessionEvent(event);
    const waiterIndex = this.waiters.findIndex((waiter) =>
      waiter.accept(event),
    );
    const transition = stepConductorCore(
      state,
      {
        type: 'queue.arrival',
        event,
        waiterMatched: waiterIndex >= 0,
      },
    );
    if (waiterIndex >= 0) {
      const [waiter] = this.waiters.splice(waiterIndex, 1);
      waiter!.resolve(event);
      this.notifyChanged();
      return;
    }
    this.queue.push(...transition.state.queue.slice(this.queue.length));
    this.notifyChanged();
  }

  dequeue(): ConductorSessionEvent | undefined {
    assertConductorSessionEvents(this.queue);
    const index = this.queue.findIndex(event => !this.provisional?.has(event));
    const event = index < 0 ? undefined : this.queue.splice(index, 1)[0];
    if (event) this.notifyChanged();
    return event;
  }

  subscribe(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** キュー内容のスナップショット（到着順）。 */
  snapshot(): ConductorSessionEvent[] {
    assertConductorSessionEvents(this.queue);
    return [...this.visible()];
  }

  /** Hide selected references without removing them until the provider call starts. */
  beginProvisionalRemoval(events: readonly ConductorSessionEvent[]): { finish(): void; rollback(): void } {
    assertConductorSessionEvents(this.queue);
    assertConductorSessionEvents(events);
    if (this.provisional) throw new Error('A provisional queue removal is already active.');
    const selected = new Set(events);
    if (events.some(event => !this.queue.includes(event))) throw new Error('Selected event is no longer queued.');
    this.provisional = selected;
    try { this.notifyChanged(); }
    catch (error) { this.provisional = undefined; throw error; }
    return {
      finish: () => {
        if (this.provisional !== selected) throw new Error('Stale provisional queue removal.');
        assertConductorSessionEvents(this.queue);
        assertConductorSessionEvents(events);
        // The original backing queue and caller array were validated above.
        // Preserve the start-time identity set without revalidating detached
        // selected payloads that are no longer in either validated array.
        const transition = stepRemovalCore(
          createConductorCoreState({ queue: this.queue }),
          { type: 'queue.remove', events: [...selected] },
        );
        this.queue.splice(0, this.queue.length, ...transition.state.queue);
        this.provisional = undefined;
      },
      rollback: () => {
        if (this.provisional !== selected) return;
        this.provisional = undefined;
        this.notifyChanged();
      },
    };
  }

  /** Remove previously selected identities for an unsent attention handoff.
   * The rejected values never enter the transition core; the remainder must
   * still validate. This operation cannot restore or dispatch the values. */
  detachRejectedSelection(events: readonly ConductorSessionEvent[]): void {
    const selected = new Set(events);
    const remaining = this.queue.filter(event => !selected.has(event));
    assertConductorSessionEvents(remaining);
    this.queue.splice(0, this.queue.length, ...remaining);
    this.provisional = undefined;
    this.notifyChanged();
  }

  /** キュー全体を置き換える（dispatch 束の除去後など）。 */
  replaceQueue(next: SessionEvent[]): void {
    assertConductorSessionEvents(next);
    if (this.provisional) assertConductorSessionEvents(this.queue);
    this.replaceVisible(next);
    this.notifyChanged();
  }

  /** Remove only the selected event objects, preserving events enqueued meanwhile. */
  removeEvents(events: readonly SessionEvent[]): number {
    assertConductorSessionEvents(events);
    if (events.length === 0) return 0;
    assertConductorSessionEvents(this.queue);
    const visible = this.visible();
    const transition = stepConductorCore(
      createConductorCoreState({ queue: visible }),
      { type: 'queue.remove', events },
    );
    const removed = visible.length - transition.state.queue.length;
    if (removed > 0) {
      this.replaceVisible(transition.state.queue);
      this.notifyChanged();
    }
    return removed;
  }

  /**
   * 先頭に挿入する（waiter 経由で取り出したイベントを到着順どおり戻すとき用）。
   * 新しい waiter は起こさない。
   */
  prependSilent(event: SessionEvent): void {
    assertConductorSessionEvent(event);
    if (this.provisional?.has(event)) throw new Error('Cannot reinsert a provisionally selected event.');
    this.queue.unshift(event);
    this.notifyChanged();
  }

  /** 述語に合う最初の send イベントを取り出す（キュー順は維持）。 */
  findSendEvent(
    accept: (event: SessionEvent) => boolean,
  ): ConductorSessionEvent | undefined {
    assertConductorSessionEvents(this.queue);
    const index = this.queue.findIndex((event) => !this.provisional?.has(event) && accept(event));
    if (index < 0) {
      return undefined;
    }
    const event = this.queue.splice(index, 1)[0];
    this.notifyChanged();
    return event;
  }

  /** 条件に合う send event をすべて取り出し、残りの順序を保つ。 */
  findSendEvents(accept: (event: SessionEvent) => boolean): ConductorSessionEvent[] {
    assertConductorSessionEvents(this.queue);
    const matched: ConductorSessionEvent[] = [];
    const retained: ConductorSessionEvent[] = [];
    for (const event of this.visible()) {
      (accept(event) ? matched : retained).push(event);
    }
    if (matched.length > 0) this.replaceQueue(retained);
    return matched;
  }

  /**
   * `accept` に合う send イベントが来るまで待つ。
   * 合わないイベントはキュー末尾へ戻し、到着順を壊さない。
   *
   * @deprecated 本番 Driver は `waitForDispatchBatch`（ADR 0014）を使用。単体テスト用 legacy API。
   */
  async waitForSendEvent(input: {
    accept: (event: SessionEvent) => boolean;
    signal?: AbortSignal;
  }): Promise<ConductorSessionEvent> {
    for (;;) {
      const found = this.findSendEvent(input.accept);
      if (found) {
        return found;
      }

      const incoming = await this.waitForEvent(input.signal, {
        onlyNew: this.visible().length > 0,
      });
      if (input.accept(incoming)) {
        return incoming;
      }
      this.queue.push(incoming);
    }
  }

  async waitForEvent(
    signal?: AbortSignal,
    options?: { onlyNew?: boolean },
  ): Promise<ConductorSessionEvent> {
    if (!options?.onlyNew) {
      const pending = this.dequeue();
      if (pending) {
        return pending;
      }
    }
    if (signal?.aborted) {
      throw new DOMException('Session event wait aborted', 'AbortError');
    }
    return this.waitForIncomingEvent(() => true, signal);
  }

  /**
   * 条件に合う event を1件待つ。ほかの queue event は消費・並べ替えしない。
   * これにより conductor が close 済みの間も `/reconnect` を待ちながら、
   * その間に届く message や worker outcome を保持できる。
   */
  async waitForMatchingEvent(
    accept: (event: SessionEvent) => boolean,
    signal?: AbortSignal,
  ): Promise<ConductorSessionEvent> {
    assertConductorSessionEvents(this.queue);
    const index = this.queue.findIndex(event => !this.provisional?.has(event) && accept(event));
    if (index >= 0) {
      const event = this.queue.splice(index, 1)[0]!;
      this.notifyChanged();
      return event;
    }
    return this.waitForIncomingEvent(accept, signal);
  }

  private waitForIncomingEvent(
    accept: (event: SessionEvent) => boolean,
    signal?: AbortSignal,
  ): Promise<ConductorSessionEvent> {
    if (signal?.aborted) {
      return Promise.reject(
        new DOMException('Session event wait aborted', 'AbortError'),
      );
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        accept,
        resolve,
        reject: (error: DOMException) => reject(error),
      };
      const onAbort = () => {
        cleanup();
        waiter.reject(
          new DOMException('Session event wait aborted', 'AbortError'),
        );
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
      };
      const originalResolve = waiter.resolve;
      waiter.resolve = (event) => {
        cleanup();
        this.notifyChanged();
        originalResolve(event);
      };
      signal?.addEventListener('abort', onAbort);
      this.waiters.push(waiter);
    });
  }

  private notifyChanged(): void {
    for (const listener of [...this.changeListeners]) {
      listener();
    }
  }
}
