import type { ModelJudgeInput } from './judge.js';

// Process-wide tombstones prevent a delayed end from being mistaken for an ID
// reused by a replacement extension or another in-process node. Never evict IDs.
const STORE = Symbol.for('@agents-ensemble/model-judge-observations/v1');
const MAX_IDS = 4096;
const MAX_ID_BYTES = 512;
const MAX_ACTIVE = 16;
const MAX_AGE_MS = 120_000;
interface Observation { owner: object; input: ModelJudgeInput; controller: AbortController; dispose(): void }
interface Store { entries: Map<string, Observation | null>; active: number }
function store(): Store {
  const global = globalThis as typeof globalThis & { [STORE]?: Store };
  return global[STORE] ??= { entries: new Map(), active: 0 };
}
export function createObservationTracker() {
  const owner = {};
  const state = store();
  function release(id: string, record: Observation) {
    if (state.entries.get(id) !== record) return;
    state.entries.set(id, null);
    state.active--;
    record.dispose();
  }
  return {
    start(id: string, input: ModelJudgeInput | undefined, signal: AbortSignal | undefined): void {
      if (!id || Buffer.byteLength(id, 'utf8') > MAX_ID_BYTES) return;
      if (state.entries.has(id)) {
        const old = state.entries.get(id);
        if (old) release(id, old);
        return;
      }
      if (state.entries.size >= MAX_IDS) return;
      state.entries.set(id, null);
      if (!input || !signal || signal.aborted || state.active >= MAX_ACTIVE) return;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      const onAbort = () => release(id, record);
      const record: Observation = { owner, input, controller, dispose: () => {
        clearTimeout(timer); signal.removeEventListener('abort', onAbort); controller.abort();
      } };
      state.entries.set(id, record);
      state.active++;
      signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(onAbort, MAX_AGE_MS);
      timer.unref();
      if (signal.aborted) onAbort();
    },
    get(id: string | undefined): Observation | undefined {
      if (!id) return undefined;
      const record = state.entries.get(id);
      return record && record.owner === owner ? record : undefined;
    },
    end(id: string) {
      const record = state.entries.get(id);
      if (record && record.owner === owner) release(id, record);
    },
    clear() {
      for (const [id, record] of state.entries) if (record?.owner === owner) release(id, record);
    },
  };
}
