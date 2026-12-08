import { randomUUID } from 'node:crypto';
import { type SessionEntry } from '@earendil-works/pi-coding-agent';
import { readPiTranscriptSnapshot } from './pi-transcript-snapshot.js';
import { createPiTranscriptSession } from './pi-transcript-session.js';
import { REPORT_SESSION_STATE_MAX_LENGTH } from '../dispatch/report-session-state-tool.js';

/** Coordinates refer to entries on the active branch, inclusive at both ends. */
export interface PiTranscriptRange {
  startEntryId: string;
  endEntryId: string;
}

export interface PiTranscriptWorkUnit extends PiTranscriptRange {
  startedAt: string;
  statusLine: string;
  /** Number of message and custom_message entries in the logical range. */
  messageCount: number;
}

export interface PiTranscriptCompaction {
  entryId: string;
  timestamp: string;
  /** First entry on this active branch, for reading earlier original records. */
  firstEntryId: string;
  /** The previous active-branch entry, if any. */
  previousEntryId?: string;
}

/** Raw recorded entries, not a reconstruction of the current model context. */
export interface PiTranscriptItem {
  entryId: string;
  timestamp: string;
  branchIndex: number;
  entry: SessionEntry;
  /** Result presence is evaluated against the entire immutable snapshot. */
  toolCalls?: { id: string; result: 'present' | 'absentInSnapshot' | 'ambiguous' }[];
  toolResult?: { id: string; status: 'matched' | 'ambiguous' | 'orphanResult' | 'duplicateResult' };
}

export interface PiTranscriptDiagnostic {
  kind: 'ambiguous' | 'orphanResult' | 'duplicateResult';
  toolCallId: string;
  entryId: string;
}

/** Work-unit boundaries cannot be established without guessing a tool result's call. */
export class PiTranscriptAmbiguousToolCallError extends Error {
  constructor(readonly toolCallIds: string[]) {
    super(`Ambiguous Pi transcript tool call IDs: ${toolCallIds.join(', ')}`);
    this.name = 'PiTranscriptAmbiguousToolCallError';
  }
}

export type PiTranscriptSelection =
  | { kind: 'workUnit'; startEntryId: string }
  | ({ kind: 'entries' } & PiTranscriptRange);

export interface PiTranscriptPage {
  logicalRange: PiTranscriptRange;
  actualRange: PiTranscriptRange;
  pageRange: PiTranscriptRange;
  messages: PiTranscriptItem[];
  /** Other recorded entries; branchIndex preserves their order among messages. */
  records: PiTranscriptItem[];
  /** Diagnostics cover the whole snapshot, not just this page. */
  diagnostics: PiTranscriptDiagnostic[];
  cursor?: string;
}

export interface PiTranscriptHistorySnapshot {
  listWorkUnits(): PiTranscriptWorkUnit[];
  readRange(input: { selection: PiTranscriptSelection; limit: number } | { cursor: string; limit: number }): PiTranscriptPage;
}

/** Snapshot returned by the built-in reader, with compaction discovery. */
export interface PiTranscriptReadableSnapshot extends PiTranscriptHistorySnapshot {
  listCompactions(): PiTranscriptCompaction[];
}

export interface OpenPiTranscriptHistoryInput {
  conductorAgentId: string;
  cwd: string;
  repoRoot?: string;
  issueUrl?: string;
  resumeCwds?: readonly string[];
}

/** Capture once; subsequent operations use only the captured active branch. */
export async function openPiTranscriptHistorySnapshot(input: OpenPiTranscriptHistoryInput): Promise<PiTranscriptReadableSnapshot> {
  const location = await readPiTranscriptSnapshot(input);
  if (!location) throw new Error('The Pi conductor transcript is missing or unreadable.');
  const branch = createPiTranscriptSession(location.contents, input.cwd).getBranch();
  return createPiTranscriptHistorySnapshot(branch);
}

/** Capture an already-authorized active branch without opening another session. */
export function createPiTranscriptHistorySnapshot(branch: SessionEntry[]): PiTranscriptReadableSnapshot {
  return new TranscriptSnapshot(branch);
}

function isMessage(entry: SessionEntry): boolean {
  return entry.type === 'message' || entry.type === 'custom_message';
}

type Call = { id: string; name: string; arguments: unknown };
function callsIn(entry: SessionEntry): Call[] {
  if (entry.type !== 'message' || entry.message.role !== 'assistant' || !Array.isArray(entry.message.content)) return [];
  return entry.message.content.filter((part): part is Call & typeof part =>
    part.type === 'toolCall' && typeof part.id === 'string' && typeof part.name === 'string');
}

interface CursorState { logicalStart: number; logicalEnd: number; actualStart: number; actualEnd: number; next: number }
interface Group { start: number; end: number }
interface CallState { index: number; call: Call; result: 'present' | 'absentInSnapshot' | 'ambiguous' }
type ResultStatus = 'matched' | 'ambiguous' | 'orphanResult' | 'duplicateResult';

class TranscriptSnapshot implements PiTranscriptReadableSnapshot {
  readonly #entries: SessionEntry[];
  readonly #indices: Map<string, number>;
  readonly #groups: Group[];
  readonly #groupsByStart: Map<number, Group>;
  readonly #units: PiTranscriptWorkUnit[];
  readonly #callsByIndex = new Map<number, CallState[]>();
  readonly #resultStatuses = new Map<number, ResultStatus>();
  readonly #diagnostics: PiTranscriptDiagnostic[] = [];
  readonly #ambiguousIds = new Set<string>();
  readonly #cursors = new Map<string, CursorState>();

  constructor(branch: SessionEntry[]) {
    // Do not retain mutable references supplied by Pi or expose these objects.
    this.#entries = structuredClone(branch);
    this.#indices = new Map(this.#entries.map((entry, index) => [entry.id, index]));
    const pending = new Map<string, CallState[]>();
    const positions = new Map<string, number[]>();
    const completed = new Set<string>();
    const matchedResults = new Map<number, CallState>();
    const intervals: Group[] = [];
    const rememberPosition = (id: string, index: number): void => {
      const found = positions.get(id) ?? [];
      found.push(index);
      positions.set(id, found);
    };
    this.#entries.forEach((entry, index) => {
      const callStates = callsIn(entry).map((call): CallState => ({
        index, call, result: this.#ambiguousIds.has(call.id) ? 'ambiguous' : 'absentInSnapshot',
      }));
      if (callStates.length) this.#callsByIndex.set(index, callStates);
      for (const state of callStates) {
        rememberPosition(state.call.id, index);
        const open = pending.get(state.call.id) ?? [];
        open.push(state);
        pending.set(state.call.id, open);
      }
      if (entry.type !== 'message' || entry.message.role !== 'toolResult' || typeof entry.message.toolCallId !== 'string') return;
      const id = entry.message.toolCallId;
      rememberPosition(id, index);
      const open = pending.get(id) ?? [];
      let status: ResultStatus;
      if (this.#ambiguousIds.has(id) || open.length > 1) {
        this.#ambiguousIds.add(id);
        for (const state of open) state.result = 'ambiguous';
        status = 'ambiguous';
      } else if (open.length === 1) {
        const state = open[0]!;
        state.result = 'present';
        matchedResults.set(index, state);
        intervals.push({ start: state.index, end: index });
        pending.delete(id);
        completed.add(id);
        status = 'matched';
      } else {
        status = completed.has(id) ? 'duplicateResult' : 'orphanResult';
      }
      this.#resultStatuses.set(index, status);
      if (status !== 'matched') this.#diagnostics.push({ kind: status, toolCallId: id, entryId: entry.id });
    });
    for (const id of this.#ambiguousIds) {
      const found = positions.get(id)!;
      for (const index of found) {
        for (const state of this.#callsByIndex.get(index) ?? []) {
          if (state.call.id === id) state.result = 'ambiguous';
        }
        if (this.#resultStatuses.get(index) === 'matched') this.#resultStatuses.set(index, 'ambiguous');
      }
      // The input is in branch order, so its first/last positions cover every candidate.
      intervals.push({ start: found[0]!, end: found[found.length - 1]! });
    }
    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
    this.#groups = [];
    for (const interval of intervals) {
      const last = this.#groups.at(-1);
      if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
      else this.#groups.push({ ...interval });
    }
    this.#groupsByStart = new Map(this.#groups.map((group) => [group.start, group]));
    const boundaries: { index: number; statusLine: string }[] = [];
    this.#entries.forEach((entry, index) => {
      if (entry.type !== 'message' || entry.message.role !== 'toolResult' || entry.message.isError !== false) return;
      const match = matchedResults.get(index);
      if (!match) return;
      const { call } = match;
      if (call.name !== 'report_session_state' || !call.arguments || typeof call.arguments !== 'object') return;
      const args = call.arguments as Record<string, unknown>;
      if (args.workUnitStart !== true || typeof args.statusLine !== 'string') return;
      const statusLine = args.statusLine.trim();
      if (!statusLine || /[\r\n]/u.test(statusLine) || Array.from(statusLine).length > REPORT_SESSION_STATE_MAX_LENGTH) return;
      boundaries.push({ index, statusLine });
    });
    this.#units = boundaries.map((boundary, index) => {
      const end = (boundaries[index + 1]?.index ?? this.#entries.length) - 1;
      return {
        startEntryId: this.#entries[boundary.index]!.id,
        endEntryId: this.#entries[end]!.id,
        startedAt: this.#entries[boundary.index]!.timestamp,
        statusLine: boundary.statusLine,
        messageCount: this.#entries.slice(boundary.index, end + 1).filter(isMessage).length,
      };
    });
  }

  #assertUnambiguous(): void {
    if (this.#ambiguousIds.size) throw new PiTranscriptAmbiguousToolCallError([...this.#ambiguousIds].sort());
  }

  listWorkUnits(): PiTranscriptWorkUnit[] {
    this.#assertUnambiguous();
    return structuredClone(this.#units);
  }

  listCompactions(): PiTranscriptCompaction[] {
    return this.#entries.flatMap((entry, index) => entry.type === 'compaction'
      ? [{ entryId: entry.id, timestamp: entry.timestamp, firstEntryId: this.#entries[0]!.id,
          ...(index > 0 ? { previousEntryId: this.#entries[index - 1]!.id } : {}) }]
      : []);
  }

  readRange(input: { selection: PiTranscriptSelection; limit: number } | { cursor: string; limit: number }): PiTranscriptPage {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1) throw new Error('Transcript page limit must be a positive integer.');
    let state: CursorState;
    if ('cursor' in input) {
      const saved = this.#cursors.get(input.cursor);
      if (!saved) throw new Error('The transcript cursor is invalid for this snapshot.');
      state = saved;
    } else {
      if (input.selection.kind === 'workUnit') this.#assertUnambiguous();
      const range = input.selection.kind === 'workUnit'
        ? this.#units.find((unit) => unit.startEntryId === input.selection.startEntryId)
        : input.selection;
      if (!range) throw new Error('The transcript work unit is unavailable.');
      const logicalStart = this.#indices.get(range.startEntryId);
      const logicalEnd = this.#indices.get(range.endEntryId);
      if (logicalStart === undefined || logicalEnd === undefined || logicalStart > logicalEnd) {
        throw new Error('The transcript range is unavailable or reversed.');
      }
      let actualStart = logicalStart;
      let actualEnd = logicalEnd;
      for (const group of this.#groups) {
        if (group.end >= actualStart && group.start <= actualEnd) {
          actualStart = Math.min(actualStart, group.start);
          actualEnd = Math.max(actualEnd, group.end);
        }
      }
      state = { logicalStart, logicalEnd, actualStart, actualEnd, next: actualStart };
    }
    const start = state.next;
    let next = start;
    let count = 0;
    while (next <= state.actualEnd) {
      const group = this.#groupsByStart.get(next);
      const end = group ? Math.min(group.end, state.actualEnd) : next;
      const groupCount = this.#entries.slice(next, end + 1).filter(isMessage).length;
      if (count > 0 && groupCount > 0 && count + groupCount > input.limit) break;
      count += groupCount;
      next = end + 1;
    }
    const messages: PiTranscriptItem[] = [];
    const records: PiTranscriptItem[] = [];
    for (let index = start; index < next; index++) {
      const entry = this.#entries[index]!;
      const calls = this.#callsByIndex.get(index);
      const resultStatus = this.#resultStatuses.get(index);
      const item: PiTranscriptItem = {
        entryId: entry.id, timestamp: entry.timestamp, branchIndex: index,
        entry: structuredClone(entry),
        ...(calls ? { toolCalls: calls.map((state) => ({ id: state.call.id, result: state.result })) } : {}),
        ...(resultStatus && entry.type === 'message' && entry.message.role === 'toolResult'
          ? { toolResult: { id: entry.message.toolCallId, status: resultStatus } } : {}),
      };
      (isMessage(entry) ? messages : records).push(item);
    }
    const range = (first: number, last: number): PiTranscriptRange => ({ startEntryId: this.#entries[first]!.id, endEntryId: this.#entries[last]!.id });
    const cursor = next <= state.actualEnd ? randomUUID() : undefined;
    if (cursor) this.#cursors.set(cursor, { ...state, next });
    return {
      logicalRange: range(state.logicalStart, state.logicalEnd),
      actualRange: range(state.actualStart, state.actualEnd),
      pageRange: range(start, next - 1),
      messages, records, diagnostics: structuredClone(this.#diagnostics),
      ...(cursor ? { cursor } : {}),
    };
  }
}
