import { describe, expect, it, vi } from 'vitest';
import { beginProvisionalHeldRemoval, visibleHeldEvents, type DispatchHoldState } from './dispatch-hold.js';
import { SessionEventQueue } from './session-event-queue.js';

type Event = { type: 'operator.message'; text: string };

function events() {
  return ['A', 'B', 'C', 'D'].map(text => ({ type: 'operator.message' as const, text }));
}

const mutations: Array<{
  name: string;
  initial: (all: Event[]) => Event[];
  mutate: (selection: Event[], all: Event[]) => void;
  remaining: string[];
}> = [
  { name: 'replace A with B', initial: all => [all[0]!], mutate: (selection, all) => { selection[0] = all[1]!; }, remaining: ['B', 'C', 'D'] },
  { name: 'append B', initial: all => [all[0]!], mutate: (selection, all) => { selection.push(all[1]!); }, remaining: ['B', 'C', 'D'] },
  { name: 'delete A', initial: all => [all[0]!], mutate: selection => { selection.pop(); }, remaining: ['B', 'C', 'D'] },
  { name: 'reorder A and C', initial: all => [all[0]!, all[2]!], mutate: selection => { selection.reverse(); }, remaining: ['B', 'D'] },
];

describe('provisional removal identity', () => {
  it.each(mutations)('queue keeps the start-time selection after caller arrays $name', ({ initial, mutate, remaining }) => {
    const all = events();
    const queue = new SessionEventQueue();
    all.forEach(event => queue.enqueue(event));
    const selection = initial(all);
    const observed: Event[][] = [];
    queue.subscribe(() => observed.push(queue.snapshot() as Event[]));
    const removal = queue.beginProvisionalRemoval(selection);
    expect(observed).toHaveLength(1);
    mutate(selection, all);
    removal.finish();
    const expected = all.filter(event => remaining.includes(event.text));
    expect(queue.snapshot()).toEqual(expected);
    expect(queue.snapshot().every((event, i) => event === expected[i])).toBe(true);
    expect(observed).toEqual([expected]);
  });

  it.each(mutations)('held buffer keeps the start-time selection after caller arrays $name', ({ initial, mutate, remaining }) => {
    const all = events();
    const state: DispatchHoldState = { dispatchHold: true, heldEvents: [...all] };
    const selection = initial(all);
    const removal = beginProvisionalHeldRemoval(state, selection);
    const expected = all.filter(event => remaining.includes(event.text));
    expect(visibleHeldEvents(state)).toEqual(expected);
    mutate(selection, all);
    removal.finish();
    expect(state.heldEvents).toEqual(expected);
    expect(state.heldEvents.every((event, i) => event === expected[i])).toBe(true);
  });

  it('queue rollback restores visibility and notifies once after the start notification', () => {
    const all = events();
    const queue = new SessionEventQueue();
    all.forEach(event => queue.enqueue(event));
    const selection = [all[0]!];
    const notify = vi.fn(() => queue.snapshot());
    queue.subscribe(notify);
    const removal = queue.beginProvisionalRemoval(selection);
    selection[0] = all[1]!;
    removal.rollback();
    expect(notify.mock.results.map(result => result.value)).toEqual([all.slice(1), all]);
    expect(queue.snapshot()).toEqual(all);
  });

  it('held rollback restores the original visibility after caller array mutation', () => {
    const all = events();
    const state: DispatchHoldState = { dispatchHold: true, heldEvents: [...all] };
    const selection = [all[0]!];
    const removal = beginProvisionalHeldRemoval(state, selection);
    selection[0] = all[1]!;
    removal.rollback();
    expect(visibleHeldEvents(state)).toEqual(all);
    expect(state.heldEvents.every((event, i) => event === all[i])).toBe(true);
  });

  it('does not newly validate a selected payload detached from the held buffer and caller array', () => {
    const all = events();
    const state: DispatchHoldState = { dispatchHold: true, heldEvents: [...all] };
    const selection = [all[0]!];
    const removal = beginProvisionalHeldRemoval(state, selection);
    state.heldEvents = all.slice(1);
    selection[0] = all[1]!;
    Object.assign(all[0]!, { invalid: Infinity });
    expect(() => removal.finish()).not.toThrow();
    expect(state.heldEvents).toEqual(all.slice(1));
  });
});
