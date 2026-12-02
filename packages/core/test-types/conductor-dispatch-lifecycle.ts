import { ConductorDispatchLifecycle } from '../src/conductor/conductor-dispatch-lifecycle.js';
import type { ConductorDispatchPayload } from '../src/conductor/conductor-session-driver.js';
import type { BoundaryValue, ConductorCoreEvent } from '../src/conductor/transition-core/index.js';
import type { SessionEvent } from '../src/conductor/session/session-event.js';
import { assertConductorSessionEvent } from '../src/conductor/session/conductor-session-event.js';

interface NamedPayload {
  values: readonly (string | undefined)[];
  nested: { ok: boolean; value: number | null };
}

new ConductorDispatchLifecycle<NamedPayload>().beginSend({
  values: ['x', undefined], nested: { ok: true, value: -0 },
});
new ConductorDispatchLifecycle<ConductorDispatchPayload>();
new ConductorDispatchLifecycle<BoundaryValue>().beginSend(undefined);
new ConductorDispatchLifecycle<undefined>().beginSend(undefined);

// @ts-expect-error Functions are not boundary payloads.
new ConductorDispatchLifecycle<() => void>().beginSend(() => {});
// @ts-expect-error A broad object type can include functions and special objects.
new ConductorDispatchLifecycle<object>().beginSend({});
// @ts-expect-error A nested function is not a boundary value.
new ConductorDispatchLifecycle<{ callback: () => void }>();
// @ts-expect-error An unknown nested value is not statically bounded.
new ConductorDispatchLifecycle<{ value: unknown }>();
// @ts-expect-error An any nested value is not statically bounded.
new ConductorDispatchLifecycle<{ value: any }>();
// @ts-expect-error An any root value is not statically bounded.
new ConductorDispatchLifecycle<any>().beginSend('unbounded');
// @ts-expect-error Bigints are not boundary values.
new ConductorDispatchLifecycle<bigint>();
// @ts-expect-error Symbol-keyed objects are not boundary values.
new ConductorDispatchLifecycle<{ [key: symbol]: string }>();
// @ts-expect-error Use undefined, not void, for an empty payload.
new ConductorDispatchLifecycle<void>();

function checkExternalEvent(event: SessionEvent): ConductorCoreEvent {
  // @ts-expect-error External events may contain unvalidated permission raw data.
  const unchecked: ConductorCoreEvent = { type: 'queue.arrival', event, waiterMatched: false };
  void unchecked;
  assertConductorSessionEvent(event);
  return { type: 'queue.arrival', event, waiterMatched: false };
}
void checkExternalEvent;
