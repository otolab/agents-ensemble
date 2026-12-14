import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ConductorJsonValue, ConductorToolResult, ConductorToolSet } from '../conductor/conductor-tool.js';
import type { PiTranscriptHistorySnapshot, PiTranscriptSelection } from '../conductor/pi-transcript-history.js';
import { HISTORY_RESPONSE_MAX_BYTES } from './session-history-tools.js';
import { extractSessionRange, type RangeExtractionModel } from './session-range-extraction.js';

const MAX_RESULTS = 4;
const IDLE_MS = 10 * 60 * 1000;
type Token = { version: 1; id: string; offset: number };
type Saved = { text: string; usedAt: number };

export function createSessionRangeExtractionTool(options: {
  acquireSnapshot: (id?: string) => Promise<{ snapshotId: string; snapshot: PiTranscriptHistorySnapshot }>;
  prepareModel: (signal?: AbortSignal) => Promise<{ model: RangeExtractionModel; close: () => Promise<void> }>;
  now?: () => number;
}): { tools: ConductorToolSet; dispose: () => Promise<void> } {
  const secret = randomBytes(32);
  const saved = new Map<string, Saved>();
  const pending = new Set<AbortController>();
  const completions = new Set<Promise<void>>();
  const now = options.now ?? Date.now;
  let closed = false;
  const assertOpen = () => { if (closed) throw new Error('Session extraction is unavailable during shutdown.'); };
  const prune = () => { for (const [id, value] of saved) if (now() - value.usedAt >= IDLE_MS) saved.delete(id); };
  const sign = (token: Token): string => {
    const payload = Buffer.from(JSON.stringify(token)).toString('base64url');
    return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
  };
  const verify = (cursor: string): Token => {
    const parts = cursor.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('Invalid extraction cursor.');
    const mac = createHmac('sha256', secret).update(parts[0]).digest();
    const given = Buffer.from(parts[1], 'base64url');
    if (given.length !== mac.length || given.toString('base64url') !== parts[1] || !timingSafeEqual(mac, given)) throw new Error('Invalid extraction cursor.');
    try {
      const token = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Token;
      if (token.version !== 1 || typeof token.id !== 'string' || !Number.isSafeInteger(token.offset) || token.offset < 0) throw new Error();
      return token;
    } catch { throw new Error('Invalid extraction cursor.'); }
  };
  const deliver = (id: string, offset: number): ConductorToolResult => {
    assertOpen(); prune();
    const value = saved.get(id);
    if (!value) throw new Error('The extraction result expired or was evicted; extract again.');
    value.usedAt = now(); saved.delete(id); saved.set(id, value);
    const text = value.text;
    const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
    const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
    if (offset >= text.length || (offset > 0 && isHigh(text.charCodeAt(offset - 1)) && isLow(text.charCodeAt(offset)))) throw new Error('Invalid extraction cursor position.');
    const make = (end: number) => ({
      fragment: text.slice(offset, end), offset, endOffset: end, totalLength: text.length,
      complete: end === text.length,
      replayCursor: sign({ version: 1, id, offset }),
      ...(end < text.length ? { cursor: sign({ version: 1, id, offset: end }) } : {}),
    });
    const fits = (end: number) => {
      const resultText = JSON.stringify(make(end));
      return Buffer.byteLength(resultText) <= HISTORY_RESPONSE_MAX_BYTES &&
        Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: resultText }], details: {} })) <= HISTORY_RESPONSE_MAX_BYTES;
    };
    let low = offset + 1, high = text.length, best = offset;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const end = mid < text.length && isHigh(text.charCodeAt(mid - 1)) && isLow(text.charCodeAt(mid)) ? mid - 1 : mid;
      if (end > offset && fits(end)) { best = end; low = mid + 1; }
      else if (end === offset) low = mid + 1;
      else high = mid - 1;
    }
    if (best === offset) throw new Error('Extraction response metadata exceeds the delivery budget.');
    return { content: [{ type: 'text', text: JSON.stringify(make(best)) }] };
  };
  const string = (value: ConductorJsonValue | undefined, name: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a non-blank string. Provide a value, or omit it if optional; initial extraction requires focus and one range selection.`);
    return value;
  };
  const tools: ConductorToolSet = {
    extract_session_range: {
      name: 'extract_session_range',
      description: 'Extract findings with entry ID evidence from a fixed Pi session snapshot using the configured model. Initial call: omit cursor and choose exactly one range: {workUnitStartEntryId: "unit-id", focus: "decisions"} OR {startEntryId: "first-id", endEntryId: "last-id", focus: "decisions"}. Optionally add snapshotId from list_work_units or read_session_range; omit it to open a new snapshot. All supplied strings must be non-blank; omit unused optional arguments rather than passing empty strings. Continuation or replay: {cursor: "returned-cursor"} only; do not repeat focus, selection, or snapshotId. Do not modify the returned cursor. Concatenate JSON fragments in UTF-16 offset order, then JSON.parse. replayCursor retries a fragment without rerunning the model. Results expire after 10 idle minutes or LRU eviction. Raw history is sent to the selected provider; it is not redacted.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        snapshotId: { type: 'string', description: 'Optional snapshot from list_work_units or read_session_range.' },
        workUnitStartEntryId: { type: 'string', description: 'Initial calls only. Work unit startEntryId; mutually exclusive with startEntryId and endEntryId.' },
        startEntryId: { type: 'string', description: 'Initial calls only. Inclusive first entry ID; requires endEntryId and excludes workUnitStartEntryId.' },
        endEntryId: { type: 'string', description: 'Initial calls only. Inclusive last entry ID; requires startEntryId and excludes workUnitStartEntryId.' },
        focus: { type: 'string', description: 'Natural-language perspective for extraction. Required on initial calls; omit when using cursor.' },
        cursor: { type: 'string', description: 'Non-blank cursor returned by this tool; pass it unchanged and alone. Omit on initial calls.' },
      } },
      async execute(args, signal) {
        assertOpen();
        signal?.throwIfAborted();
        for (const key of Object.keys(args)) if (!['snapshotId', 'workUnitStartEntryId', 'startEntryId', 'endEntryId', 'focus', 'cursor'].includes(key)) throw new Error(`Unknown argument: ${key}.`);
        if (args.cursor !== undefined) {
          if (typeof args.cursor !== 'string' || !args.cursor.trim()) throw new Error('cursor must be a non-blank returned cursor. For an initial extraction omit cursor; for continuation or replay pass only {cursor: "returned-cursor"}.');
          if (Object.keys(args).length !== 1) throw new Error('cursor cannot be combined with other arguments. For an initial extraction omit cursor; for continuation or replay pass only {cursor: "returned-cursor"}.');
          const token = verify(args.cursor);
          return deliver(token.id, token.offset);
        }
        for (const key of ['workUnitStartEntryId', 'startEntryId', 'endEntryId', 'snapshotId']) {
          if (args[key] !== undefined) string(args[key], key);
        }
        const hasUnit = args.workUnitStartEntryId !== undefined;
        if (hasUnit ? args.startEntryId !== undefined || args.endEntryId !== undefined : args.startEntryId === undefined || args.endEntryId === undefined) throw new Error('Choose exactly one selection: workUnitStartEntryId OR both startEntryId and endEntryId. Omit the unused selection arguments. Initial extraction also requires focus.');
        const selection: PiTranscriptSelection = hasUnit
          ? { kind: 'workUnit', startEntryId: string(args.workUnitStartEntryId, 'workUnitStartEntryId') }
          : { kind: 'entries', startEntryId: string(args.startEntryId, 'startEntryId'), endEntryId: string(args.endEntryId, 'endEntryId') };
        const focus = string(args.focus, 'focus');
        const snapshotId = args.snapshotId === undefined ? undefined : string(args.snapshotId, 'snapshotId');
        const controller = new AbortController();
        const onAbort = () => controller.abort(signal?.reason);
        if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
        pending.add(controller);
        let complete!: () => void;
        const completion = new Promise<void>((resolve) => { complete = resolve; });
        completions.add(completion);
        try {
          controller.signal.throwIfAborted();
          const selectedSnapshot = await options.acquireSnapshot(snapshotId);
          assertOpen(); controller.signal.throwIfAborted();
          const execution = await options.prepareModel(controller.signal);
          let result: Awaited<ReturnType<typeof extractSessionRange>>;
          try {
            assertOpen(); controller.signal.throwIfAborted();
            result = await extractSessionRange({ snapshot: selectedSnapshot.snapshot, selection, focus, model: execution.model, signal: controller.signal });
          } finally {
            await execution.close();
          }
          // A result is not committed until credential writes have settled.
          assertOpen(); controller.signal.throwIfAborted();
          prune();
          while (saved.size >= MAX_RESULTS) saved.delete(saved.keys().next().value!);
          const id = randomUUID(); saved.set(id, { text: JSON.stringify({ snapshotId: selectedSnapshot.snapshotId, ...result }), usedAt: now() });
          return deliver(id, 0);
        } finally {
          pending.delete(controller);
          signal?.removeEventListener('abort', onAbort);
          completions.delete(completion);
          complete();
        }
      },
    },
  };
  return {
    tools,
    dispose: async () => {
      closed = true;
      for (const controller of pending) controller.abort();
      saved.clear();
      // Do not let the session finish while an aborted extraction still owns
      // a runtime with credential writes or a late provider response.
      await Promise.all(completions);
    },
  };
}
