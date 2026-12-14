import type { BuiltinJudgeInput } from './session-context.js';

// Process-wide tombstones prevent a delayed end from being mistaken for an ID
// reused by a replacement extension or another in-process node. Never evict IDs.
const STORE = Symbol.for('@agents-ensemble/model-judge-observations/v1');
const MAX_IDS = 4096;
const MAX_ID_BYTES = 512;
const MAX_ACTIVE = 500;
const MAX_AGE_MS = 120_000;
interface Observation { owner: object; input: BuiltinJudgeInput | undefined; toolName: string; parent?: Observation; parentId?: string; controller: AbortController; dispose(): void }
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
    start(id: string, input: BuiltinJudgeInput | undefined, signal: AbortSignal | undefined, toolName = input?.operation.name ?? '', parentId?: string): void {
      if (!id || Buffer.byteLength(id, 'utf8') > MAX_ID_BYTES) return;
      if (state.entries.has(id)) {
        const old = state.entries.get(id);
        if (old) release(id, old);
        return;
      }
      if (state.entries.size >= MAX_IDS) return;
      state.entries.set(id, null);
      const parent = parentId ? state.entries.get(parentId) : undefined;
      if (!signal || signal.aborted || state.active >= MAX_ACTIVE || !toolName
        || (!input && (toolName !== 'codemode' || parentId !== undefined))
        || (parentId && (!parent || parent.owner !== owner || parent.toolName !== 'codemode' || parent.parentId
          || !id.startsWith(`${parentId}/`) || !/^[1-9][0-9]*$/.test(id.slice(parentId.length + 1))))) return;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      const onAbort = () => release(id, record);
      const record: Observation = { owner, input, toolName, ...(parent ? { parent, parentId } : {}), controller, dispose: () => {
        clearTimeout(timer); signal.removeEventListener('abort', onAbort); parent?.controller.signal.removeEventListener('abort', onAbort); controller.abort();
      } };
      state.entries.set(id, record);
      state.active++;
      signal.addEventListener('abort', onAbort, { once: true });
      parent?.controller.signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(onAbort, MAX_AGE_MS);
      timer.unref();
      if (signal.aborted || parent?.controller.signal.aborted) onAbort();
    },
    get(id: string | undefined): Observation | undefined {
      if (!id) return undefined;
      const record = state.entries.get(id);
      return record && record.owner === owner && record.input
        && (!record.parentId || state.entries.get(record.parentId) === record.parent) ? record : undefined;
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
