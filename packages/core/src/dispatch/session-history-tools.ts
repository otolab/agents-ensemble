import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ConductorJsonValue, ConductorToolResult, ConductorToolSet } from '../conductor/conductor-tool.js';
import type { PiTranscriptHistorySnapshot, PiTranscriptSelection } from '../conductor/pi-transcript-history.js';

export const HISTORY_RESPONSE_MAX_BYTES = 16 * 1024;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_SNAPSHOTS = 4;
const IDLE_MS = 10 * 60 * 1000;

type IndexedSelection =
  | { kind: 'workUnit'; start: number }
  | { kind: 'entries'; start: number; end: number };
type Token =
  | { version: 1; kind: 'list'; snapshotId: string; start: number; limit: number; offset: number }
  | { version: 1; kind: 'range'; snapshotId: string; selection: IndexedSelection; limit: number; page: number; offset: number };
type SnapshotState = {
  snapshot: PiTranscriptHistorySnapshot;
  usedAt: number;
  entryIds: Map<number, string>;
  page?:
    | { kind: 'range'; key: string; index: number; text: string; nextCoreCursor?: string }
    | { kind: 'list'; key: string; text: string; nextStart?: number };
};

export interface SessionHistoryToolsOptions {
  openSnapshot: () => Promise<PiTranscriptHistorySnapshot>;
  now?: () => number;
}

/** Session-local capabilities and one disposable serialized page per snapshot. */
export function createSessionHistoryTools(options: SessionHistoryToolsOptions): {
  tools: ConductorToolSet;
  acquireSnapshot: (snapshotId?: string) => Promise<{ snapshotId: string; snapshot: PiTranscriptHistorySnapshot }>;
  dispose: () => void;
} {
  const snapshots = new Map<string, SnapshotState>();
  const secret = randomBytes(32);
  const now = options.now ?? Date.now;
  let closed = false;

  const assertOpen = () => {
    if (closed) throw new Error('Session history is unavailable during shutdown.');
  };
  const prune = () => {
    const time = now();
    for (const [id, state] of snapshots) if (time - state.usedAt >= IDLE_MS) snapshots.delete(id);
  };
  const get = (id: string): SnapshotState => {
    assertOpen();
    prune();
    const state = snapshots.get(id);
    if (!state) throw new Error('The history snapshot expired or is unavailable; start again with a new snapshot.');
    state.usedAt = now();
    snapshots.delete(id);
    snapshots.set(id, state);
    return state;
  };
  const open = async (): Promise<[string, SnapshotState]> => {
    assertOpen();
    prune();
    const snapshot = await options.openSnapshot();
    // A pending open must never repopulate a disposed session.
    assertOpen();
    prune();
    while (snapshots.size >= MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!);
    const id = randomUUID();
    const state: SnapshotState = { snapshot, usedAt: now(), entryIds: new Map() };
    snapshots.set(id, state);
    return [id, state];
  };
  const sign = (token: Token): string => {
    const payload = Buffer.from(JSON.stringify(token)).toString('base64url');
    const mac = createHmac('sha256', secret).update(payload).digest('base64url');
    return `${payload}.${mac}`;
  };
  const verify = (value: string): Token => {
    assertOpen();
    const parts = value.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('Invalid history cursor.');
    const expected = createHmac('sha256', secret).update(parts[0]).digest();
    const actual = Buffer.from(parts[1], 'base64url');
    if (actual.length !== expected.length || actual.toString('base64url') !== parts[1] || !timingSafeEqual(actual, expected)) throw new Error('Invalid history cursor.');
    try {
      const token = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Token;
      if (token.version !== 1 || (token.kind !== 'list' && token.kind !== 'range')) throw new Error();
      return token;
    } catch {
      throw new Error('Invalid history cursor.');
    }
  };
  const result = (data: unknown): ConductorToolResult => {
    const text = JSON.stringify(data);
    if (!fits(text)) throw new Error('History response metadata exceeds the 16 KiB delivery budget.');
    return { content: [{ type: 'text', text }] };
  };
  // A single-entry selection is expanded to its indivisible call/result group.
  // Its first page therefore contains the requested entry and its branch index.
  // Only validated snapshot IDs are retained, never arbitrary ranges or cursors.
  const findEntry = (state: SnapshotState, id: string): { index: number; id: string } => {
    const page = state.snapshot.readRange({ selection: { kind: 'entries', startEntryId: id, endEntryId: id }, limit: 1 });
    const item = [...page.messages, ...page.records].find((entry) => entry.entryId === id);
    if (!item) throw new Error('The transcript entry is unavailable.');
    return { index: item.branchIndex, id: item.entryId };
  };
  const resolveSelection = (state: SnapshotState, selection: IndexedSelection): PiTranscriptSelection => {
    const getEntry = (index: number): string => {
      const id = state.entryIds.get(index);
      if (id === undefined) throw new Error('The history cursor entry is unavailable; start the selection again.');
      return id;
    };
    return selection.kind === 'workUnit'
      ? { kind: 'workUnit', startEntryId: getEntry(selection.start) }
      : { kind: 'entries', startEntryId: getEntry(selection.start), endEntryId: getEntry(selection.end) };
  };
  const readPage = (state: SnapshotState, selection: IndexedSelection, limit: number, index: number) => {
    const key = JSON.stringify({ selection, limit });
    if (state.page?.kind === 'range' && state.page.key === key && state.page.index === index) return state.page;
    let current: number;
    let page;
    if (state.page?.kind === 'range' && state.page.key === key && state.page.index + 1 === index && state.page.nextCoreCursor) {
      current = index;
      page = state.snapshot.readRange({ cursor: state.page.nextCoreCursor, limit });
    } else {
      current = 0;
      page = state.snapshot.readRange({ selection: resolveSelection(state, selection), limit });
      while (current < index) {
        if (!page.cursor) throw new Error('History cursor points beyond the end of the range.');
        page = state.snapshot.readRange({ cursor: page.cursor, limit });
        current++;
      }
    }
    const { cursor, ...recordedPage } = page;
    const cached = { kind: 'range' as const, key, index, text: JSON.stringify(recordedPage), ...(cursor ? { nextCoreCursor: cursor } : {}) };
    state.page = cached;
    return cached;
  };
  const readListPage = (state: SnapshotState, start: number, limit: number) => {
    const key = JSON.stringify({ start, limit });
    if (state.page?.kind === 'list' && state.page.key === key) return state.page;
    const units = state.snapshot.listWorkUnits();
    if (start > 0 && start >= units.length) throw new Error('History list cursor points beyond the end of the list.');
    const next = Math.min(start + limit, units.length);
    const cached = { kind: 'list' as const, key, text: JSON.stringify({ units: units.slice(start, next) }), ...(next < units.length ? { nextStart: next } : {}) };
    state.page = cached;
    return cached;
  };
  const fragmentResult = (text: string, offset: number, makeData: (end: number) => unknown): ConductorToolResult => {
    if (offset >= text.length || (offset > 0 && isHighSurrogate(text.charCodeAt(offset - 1)) && isLowSurrogate(text.charCodeAt(offset)))) {
      throw new Error('History cursor points beyond a valid fragment boundary.');
    }
    // Include the signed continuation and both response and JSON-escaped response.
    let low = offset + 1;
    let high = text.length - 1;
    let best = fits(JSON.stringify(makeData(text.length))) ? text.length : offset;
    if (best === text.length) return result(makeData(best));
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      let end = mid;
      if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) end--;
      if (end > offset && fits(JSON.stringify(makeData(end)))) {
        best = end;
        low = mid + 1;
      } else if (end === offset) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (best === offset) throw new Error('History response metadata exceeds the 16 KiB delivery budget.');
    return result(makeData(best));
  };

  const tools: ConductorToolSet = {
    list_work_units: {
      name: 'list_work_units',
      description: 'List recorded Pi conductor work units as JSON string fragments in a fixed snapshot. Initial call: {} or {limit: 20}; omit cursor, not an empty string. Continuation: {cursor: "returned-cursor"}, optionally with the same limit as the initial call. Do not modify the returned cursor. Concatenate fragment in UTF-16 offset order until pageComplete, then JSON.parse it to recover units. Follow cursor until listComplete. Pass snapshotId and a unit startEntryId to read_session_range. limit is fixed for the whole list. Snapshots expire after 10 idle minutes or earlier on capacity eviction; start again if expired.',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: 'Maximum units per page (default 20, maximum 100); fixed for the whole list.' },
          cursor: { type: 'string', description: 'Continuation cursor returned by list_work_units.' },
        },
      },
      async execute(args) {
        requireKeys(args, ['limit', 'cursor']);
        let limit: number;
        let id: string;
        let state: SnapshotState;
        let start = 0;
        let offset = 0;
        if (args.cursor !== undefined) {
          const token = verify(requireHistoryCursor(args.cursor));
          if (token.kind !== 'list') throw new Error('list_work_units requires a list cursor.');
          id = token.snapshotId;
          state = get(id);
          limit = args.limit === undefined ? token.limit : readLimit(args.limit);
          if (limit !== token.limit) throw new Error('limit cannot change while reading a list.');
          start = token.start;
          offset = token.offset;
          if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid history cursor position.');
        } else {
          limit = readLimit(args.limit);
          [id, state] = await open();
        }
        const page = readListPage(state, start, limit);
        const makeData = (end: number) => {
          const pageComplete = end === page.text.length;
          const listComplete = pageComplete && page.nextStart === undefined;
          const cursor = listComplete ? undefined : sign({
            version: 1, kind: 'list', snapshotId: id, limit,
            start: pageComplete ? page.nextStart! : start,
            offset: pageComplete ? 0 : end,
          });
          return {
            snapshotId: id, fragment: page.text.slice(offset, end), offset, endOffset: end,
            totalLength: page.text.length, pageComplete, listComplete, ...(cursor ? { cursor } : {}),
          };
        };
        return fragmentResult(page.text, offset, makeData);
      },
    },
    read_session_range: {
      name: 'read_session_range',
      description: 'Read recorded Pi conductor history in JSON string fragments, not complete messages. Initial call: omit cursor and choose exactly one range: {workUnitStartEntryId: "unit-id"} OR {startEntryId: "first-id", endEntryId: "last-id"}. Optionally add snapshotId from list_work_units; omit it to open a new snapshot. Omit unused optional strings instead of passing empty strings; entry IDs are used as given, including whitespace. Continuation: {cursor: "returned-cursor"}, optionally with the same limit as the initial call; omit snapshotId and selection. Do not modify the returned cursor. Concatenate fragment in UTF-16 offset order until pageComplete, then JSON.parse it to recover messages, records and ranges. Follow cursor until rangeComplete. limit (default 20, max 100) is fixed for the entire range. Snapshots may expire or be evicted; restart the selection from a new snapshot. Raw history is not redacted.',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          snapshotId: { type: 'string', description: 'Snapshot returned by list_work_units; omit to open a new snapshot.' },
          workUnitStartEntryId: { type: 'string', description: 'Initial calls only. Work unit startEntryId from the list; mutually exclusive with startEntryId and endEntryId.' },
          startEntryId: { type: 'string', description: 'Initial calls only. Inclusive first entry ID; requires endEntryId and excludes workUnitStartEntryId.' },
          endEntryId: { type: 'string', description: 'Initial calls only. Inclusive last entry ID; requires startEntryId and excludes workUnitStartEntryId.' },
          cursor: { type: 'string', description: 'Continuation cursor from read_session_range; do not combine with a selection or snapshotId.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: 'Soft message count per core page, default 20, maximum 100.' },
        },
      },
      async execute(args) {
        requireKeys(args, ['snapshotId', 'workUnitStartEntryId', 'startEntryId', 'endEntryId', 'cursor', 'limit']);
        let id: string;
        let state: SnapshotState;
        let selection: IndexedSelection;
        let limit: number;
        let offset = 0;
        let pageIndex = 0;
        if (args.cursor !== undefined) {
          const cursor = requireHistoryCursor(args.cursor);
          if (args.snapshotId !== undefined || args.workUnitStartEntryId !== undefined || args.startEntryId !== undefined || args.endEntryId !== undefined) {
            throw new Error('cursor cannot be combined with snapshotId or a selection. For an initial read omit cursor; for continuation pass only cursor and optionally the same limit as the initial call.');
          }
          const token = verify(cursor);
          if (token.kind !== 'range') throw new Error('read_session_range requires a range cursor.');
          id = token.snapshotId;
          state = get(id);
          limit = args.limit === undefined ? token.limit : readLimit(args.limit);
          if (limit !== token.limit) throw new Error('limit cannot change while reading a range.');
          selection = token.selection;
          offset = token.offset;
          pageIndex = token.page;
          if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(pageIndex) || pageIndex < 0) {
            throw new Error('Invalid history cursor position.');
          }
        } else {
          limit = readLimit(args.limit);
          for (const key of ['workUnitStartEntryId', 'startEntryId', 'endEntryId', 'snapshotId']) {
            if (args[key] !== undefined) requireString(args[key], key);
          }
          const hasUnit = args.workUnitStartEntryId !== undefined;
          const hasStart = args.startEntryId !== undefined;
          const hasEnd = args.endEntryId !== undefined;
          if ((hasUnit && (hasStart || hasEnd)) || (!hasUnit && (!hasStart || !hasEnd))) {
            throw new Error('Choose exactly one selection: workUnitStartEntryId OR both startEntryId and endEntryId. Omit the unused selection arguments.');
          }
          const firstId = hasUnit
            ? requireString(args.workUnitStartEntryId, 'workUnitStartEntryId')
            : requireString(args.startEntryId, 'startEntryId');
          const lastId = hasUnit ? undefined : requireString(args.endEntryId, 'endEntryId');
          if (args.snapshotId !== undefined) {
            id = requireString(args.snapshotId, 'snapshotId');
            state = get(id);
          } else {
            [id, state] = await open();
          }
          if (hasUnit && !state.snapshot.listWorkUnits().some((unit) => unit.startEntryId === firstId)) {
            throw new Error('The transcript work unit is unavailable.');
          }
          const first = findEntry(state, firstId);
          const last = lastId === undefined ? undefined : lastId === firstId ? first : findEntry(state, lastId);
          if (last && first.index > last.index) throw new Error('The transcript range is unavailable or reversed.');
          state.entryIds.set(first.index, first.id);
          if (last) state.entryIds.set(last.index, last.id);
          selection = hasUnit
            ? { kind: 'workUnit', start: first.index }
            : { kind: 'entries', start: first.index, end: last!.index };
        }
        const page = readPage(state, selection, limit, pageIndex);
        const makeData = (end: number) => {
          const pageComplete = end === page.text.length;
          const hasNext = page.nextCoreCursor !== undefined;
          const cursor = pageComplete && !hasNext ? undefined : sign({
            version: 1, kind: 'range', snapshotId: id, selection, limit,
            page: pageComplete ? pageIndex + 1 : pageIndex,
            offset: pageComplete ? 0 : end,
          });
          return {
            snapshotId: id, fragment: page.text.slice(offset, end), offset, endOffset: end,
            totalLength: page.text.length, pageComplete,
            rangeComplete: pageComplete && !hasNext,
            ...(cursor ? { cursor } : {}),
          };
        };
        return fragmentResult(page.text, offset, makeData);
      },
    },
  };
  return {
    tools,
    acquireSnapshot: async (id) => {
      const [snapshotId, state] = id === undefined ? await open() : [id, get(id)] as const;
      return { snapshotId, snapshot: state.snapshot };
    },
    dispose: () => { closed = true; snapshots.clear(); },
  };
}

function fits(text: string): boolean {
  // Include the Pi adapter's complete result envelope as well as JSON escaping.
  const piResult = { content: [{ type: 'text', text }], details: {} };
  return Buffer.byteLength(text, 'utf8') <= HISTORY_RESPONSE_MAX_BYTES &&
    Buffer.byteLength(JSON.stringify(piResult), 'utf8') <= HISTORY_RESPONSE_MAX_BYTES;
}
function isHighSurrogate(value: number): boolean { return value >= 0xd800 && value <= 0xdbff; }
function isLowSurrogate(value: number): boolean { return value >= 0xdc00 && value <= 0xdfff; }
function requireString(value: ConductorJsonValue | undefined, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${name} must be a non-empty string. Provide a value, or omit it if optional.`);
  return value;
}
function requireHistoryCursor(value: ConductorJsonValue): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('cursor must be a non-blank returned cursor. For an initial call omit cursor; for continuation pass the returned cursor and optionally the same limit as the initial call.');
  }
  return value;
}
function readLimit(value: ConductorJsonValue | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new Error(`limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }
  return value;
}
function requireKeys(args: Record<string, ConductorJsonValue>, allowed: string[]): void {
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error(`Unknown argument: ${key}.`);
}
