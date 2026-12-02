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

/** ConductorSession の単一イベント列（旧 inbox + conductor Queue の統合）。 */
export class SessionEventQueue {
  private readonly queue: ConductorSessionEvent[] = [];
  private readonly changeListeners = new Set<() => void>();
  private readonly waiters: Array<{
    accept: (event: SessionEvent) => boolean;
    resolve: (event: ConductorSessionEvent) => void;
    reject: (error: DOMException) => void;
  }> = [];

  get size(): number {
    return this.queue.length;
  }

  isEmpty(): boolean {
    return this.queue.length === 0;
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
    const event = this.queue.shift();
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
    return [...this.queue];
  }

  /** キュー全体を置き換える（dispatch 束の除去後など）。 */
  replaceQueue(next: SessionEvent[]): void {
    assertConductorSessionEvents(next);
    this.queue.length = 0;
    this.queue.push(...next);
    this.notifyChanged();
  }

  /** Remove only the selected event objects, preserving events enqueued meanwhile. */
  removeEvents(events: readonly SessionEvent[]): number {
    assertConductorSessionEvents(events);
    if (events.length === 0) return 0;
    const transition = stepConductorCore(
      createConductorCoreState({ queue: this.queue }),
      { type: 'queue.remove', events },
    );
    const removed = this.queue.length - transition.state.queue.length;
    if (removed > 0) {
      this.queue.length = 0;
      this.queue.push(...transition.state.queue);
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
    this.queue.unshift(event);
    this.notifyChanged();
  }

  /** 述語に合う最初の send イベントを取り出す（キュー順は維持）。 */
  findSendEvent(
    accept: (event: SessionEvent) => boolean,
  ): ConductorSessionEvent | undefined {
    assertConductorSessionEvents(this.queue);
    const index = this.queue.findIndex((event) => accept(event));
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
    for (const event of this.queue) {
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
        onlyNew: this.queue.length > 0,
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
    const index = this.queue.findIndex(accept);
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
