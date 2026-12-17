// This cache contains only the dispatch observed at a child's hook, not input
// or execution lifetime. Expiry never makes the operation itself unavailable.
const MAX_ACTIVE = 500;
const MAX_AGE_MS = 120_000;
const MAX_ID_BYTES = 512;
type Dispatch = { content: string } | { status: 'unavailable' };
type Entry = { parentId: string; toolName: string; dispatch: Dispatch; expires: number; ambiguous: boolean; timer: ReturnType<typeof setTimeout> };
export function createChildDispatchCache() {
  const entries = new Map<string, Entry>();
  function expire() {
    const now = Date.now();
    for (const [id, entry] of entries) if (entry.expires <= now) { clearTimeout(entry.timer); entries.delete(id); }
  }
  return {
    start(id: string, parentId: string, toolName: string, dispatch: Dispatch): void {
      expire();
      if (!id || !parentId || !toolName || Buffer.byteLength(id) > MAX_ID_BYTES || Buffer.byteLength(parentId) > MAX_ID_BYTES) return;
      const existing = entries.get(id);
      if (existing) { existing.ambiguous = true; return; }
      if (entries.size >= MAX_ACTIVE) return;
      const timer = setTimeout(() => {
        if (entries.get(id)?.timer === timer) entries.delete(id);
      }, MAX_AGE_MS);
      timer.unref?.();
      entries.set(id, { parentId, toolName, dispatch, expires: Date.now() + MAX_AGE_MS, ambiguous: false, timer });
    },
    get(id: string, parentId: string, toolName: string): Dispatch {
      expire();
      const entry = entries.get(id);
      return entry && !entry.ambiguous && entry.parentId === parentId && entry.toolName === toolName
        ? entry.dispatch : { status: 'unavailable' };
    },
    end(id: string): void {
      const entry = entries.get(id);
      if (entry && !entry.ambiguous) { clearTimeout(entry.timer); entries.delete(id); }
    },
    clear(): void {
      for (const entry of entries.values()) clearTimeout(entry.timer);
      entries.clear();
    },
  };
}
