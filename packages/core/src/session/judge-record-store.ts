import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  encodeJudgeRecord, isJudgeRecord, judgeScopeIdentity, JUDGE_RECORD_MAX_BYTES,
  matchesJudgeRecord, newJudgeRecord, normalizeJudgeRecordFilter,
  type JudgeRecord, type JudgeRecordFact, type JudgeRecordFilter, type JudgeRecordScope,
} from './judge-record.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/** Internal capability. protectedRoot must already have builtin storage's owner-only protection (including Windows ACL).
 * The caller owns this session's single-writer lifecycle. This module neither discovers scopes nor authorizes callers.
 */
export interface JudgeRecordStore {
  readonly scope: JudgeRecordScope;
  readonly scopeKey: string;
  readonly protectedRoot: string;
  readonly directory: string;
  readonly path: string;
}

export function judgeRecordStore(protectedRoot: string, scope: JudgeRecordScope, stream: 'worker' | 'harness' = 'worker'): JudgeRecordStore {
  if (!isAbsolute(protectedRoot) || resolve(protectedRoot) !== protectedRoot) throw new Error('A canonical protected storage root is required.');
  const identity = judgeScopeIdentity(scope);
  if (stream !== 'worker' && stream !== 'harness') throw new Error('Invalid judge record stream.');
  const scopeKey = hash(`${identity}:${stream}`);
  const directory = join(protectedRoot, 'judge-records', hash(identity));
  const copied = JSON.parse(JSON.stringify(scope)) as JudgeRecordScope;
  Object.freeze(copied.workspace);
  Object.freeze(copied);
  return Object.freeze({ scope: copied, scopeKey, protectedRoot, directory, path: join(directory, `${stream}.jsonl`) });
}

/** HOME/reference spelling remains provenance. Only IO resolves an accepted ancestor alias.
 * Pin each capability's physical root; an alias retarget is not a root-migration fallback. */
const physicalStores = new WeakMap<JudgeRecordStore, Promise<{ root: string; directory: string; path: string }>>();
async function physicalStore(store: JudgeRecordStore) {
  const info = await lstat(store.protectedRoot);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe judge storage root.');
  let pending = physicalStores.get(store);
  if (!pending) {
    pending = realpath(store.protectedRoot).then(root => ({ root,
      directory: join(root, relative(store.protectedRoot, store.directory)),
      path: join(root, relative(store.protectedRoot, store.path)) }));
    physicalStores.set(store, pending);
    void pending.catch(() => { if (physicalStores.get(store) === pending) physicalStores.delete(store); });
  }
  const physical = await pending;
  if (await realpath(store.protectedRoot) !== physical.root) throw new Error('Judge storage root changed.');
  return physical;
}

/** Check containment without following root/record-directory symlinks. ACL setup belongs to the builtin wrapper. */
async function checkDirectories(store: JudgeRecordStore, create: boolean) {
  const physical = await physicalStore(store);
  for (const path of [physical.root, join(physical.root, 'judge-records'), physical.directory]) {
    if (create && path !== physical.root) await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
      throw new Error('Unsafe judge storage directory.');
    }
  }
  return physical;
}

async function openRecords(store: JudgeRecordStore, append: boolean): Promise<FileHandle> {
  const physical = await checkDirectories(store, append);
  // O_NOFOLLOW protects the final component on POSIX. Post-open identity checks also reject links/replacements.
  const flags = (append ? constants.O_RDWR | constants.O_CREAT | constants.O_APPEND : constants.O_RDONLY)
    | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
  const file = await open(physical.path, flags, 0o600);
  try {
    const [actual, named] = await Promise.all([file.stat(), lstat(physical.path)]);
    if (!actual.isFile() || !named.isFile() || named.isSymbolicLink() || actual.nlink !== 1
      || actual.dev !== named.dev || actual.ino !== named.ino
      || (process.platform !== 'win32' && (actual.mode & 0o077) !== 0)) throw new Error('Unsafe judge record file.');
    return file;
  } catch (error) { await file.close(); throw error; }
}

export async function appendJudgeRecordLine(store: JudgeRecordStore, line: string): Promise<void> {
  const file = await openRecords(store, true);
  try {
    const size = (await file.stat()).size;
    let prefix = '';
    if (size > 0) {
      const last = Buffer.alloc(1);
      await file.read(last, 0, 1, size - 1);
      // Preserve a torn old row as malformed evidence rather than concatenating a new fact onto it.
      if (last[0] !== 10) prefix = '\n';
    }
    await file.writeFile(prefix + line, 'utf8');
  } finally { await file.close(); }
}

export type JudgeRecordEnqueueResult = 'queued' | 'invalid' | 'full' | 'closed';

/** The non-blocking boundary is separately injectable for deterministic IO-failure/delay tests.
 * append receives only a validated, detached line. It must settle for drain() to finish.
 * Never await drain() as part of a permission decision. Runtime wiring/non-interference is not established here.
 */
export function createJudgeRecordBuffer(options: {
  scope: JudgeRecordScope;
  append: (line: string) => Promise<void>;
  maxQueuedRecords?: number;
  maxQueuedBytes?: number;
}) {
  const scope = JSON.parse(JSON.stringify(options.scope)) as JudgeRecordScope;
  judgeScopeIdentity(scope);
  const maxRecords = bounded(options.maxQueuedRecords, 100, 1, 1000);
  const maxBytes = bounded(options.maxQueuedBytes, 256 * 1024, JUDGE_RECORD_MAX_BYTES, 4 * 1024 * 1024);
  const queue: string[] = [];
  let bytes = 0;
  let running: Promise<void> | undefined;
  let closed = false;
  let written = 0;
  let failed = 0;
  let dropped = 0;
  const pump = async () => {
    while (queue.length) {
      const line = queue[0]!;
      try { await options.append(line); written++; }
      catch { failed++; } // No exception object, input, or provider error is copied into diagnostics.
      queue.shift(); bytes -= Buffer.byteLength(line);
    }
  };
  const schedule = () => {
    if (running) return;
    running = Promise.resolve().then(pump).finally(() => {
      running = undefined;
      if (queue.length) schedule();
    });
  };
  return {
    /** Synchronous admission only; never exposes the append promise or propagates IO failure. */
    enqueue(fact: JudgeRecordFact, recordedAt?: string): JudgeRecordEnqueueResult {
      if (closed) return 'closed';
      let line: string | undefined;
      try { line = encodeJudgeRecord(newJudgeRecord(scope, fact, recordedAt)); } catch { /* Invalid facts are not stored. */ }
      if (!line) { dropped++; return 'invalid'; }
      if (queue.length >= maxRecords || bytes + Buffer.byteLength(line) > maxBytes) { dropped++; return 'full'; }
      queue.push(line); bytes += Buffer.byteLength(line);
      // Defer even a synchronously throwing sink until after the caller receives admission.
      schedule();
      return 'queued';
    },
    stats: () => ({ queued: queue.length, queuedBytes: bytes, written, failed, dropped, closed }),
    async drain(): Promise<void> { while (running) await running; },
    close(): void { closed = true; },
  };
}

/** Reload-surviving, physical-path lease supplements runtime admission (whose HOME may use an alias).
 * Readers never acquire it. Acquisition happens inside queued IO, not a permission decision. */
const sinkOwnersKey = Symbol.for('agents-ensemble.judge-record-physical-writers.v1');
const sinkGlobals = globalThis as typeof globalThis & { [sinkOwnersKey]?: Map<string, symbol> };
const sinkOwners = sinkGlobals[sinkOwnersKey] ??= new Map<string, symbol>();
export function createJudgeRecordSink(store: JudgeRecordStore) {
  const owner = Symbol();
  let ownedPath: string | undefined;
  return {
    async append(line: string) {
      const physical = await physicalStore(store);
      const existing = sinkOwners.get(physical.path);
      if (existing && existing !== owner) throw new Error('Judge stream already has a writer.');
      sinkOwners.set(physical.path, owner); ownedPath = physical.path;
      await appendJudgeRecordLine(store, line);
    },
    release() { if (ownedPath && sinkOwners.get(ownedPath) === owner) sinkOwners.delete(ownedPath); },
  };
}

export function createJudgeRecordWriter(store: JudgeRecordStore) {
  const sink = createJudgeRecordSink(store);
  const buffer = createJudgeRecordBuffer({ scope: store.scope, append: sink.append });
  return { ...buffer, close() { buffer.close(); void buffer.drain().finally(sink.release); } };
}

export interface JudgeRecordCursor {
  version: 1;
  scopeKey: string;
  filterKey: string;
  fileIdentity: string;
  end: number;
  offset: number;
  /** An overlong row can span bounded scan pages. Never parse a suffix as a new row. */
  skipping: boolean;
}

export interface JudgeRecordPage {
  status: 'available' | 'missing' | 'unavailable' | 'changed';
  reason?: 'io_or_storage_protection' | 'file_replaced_or_truncated' | 'record_exceeds_page_budget';
  records: JudgeRecord[];
  /** Diagnostics describe this scan page, not the entire log or all evaluations. */
  diagnostics: { malformed: number; foreignScope: number; oversized: number; incompleteTail: boolean };
  scannedBytes: number;
  recordBytes: number;
  end?: number;
  next?: JudgeRecordCursor;
  requiredRecordBytes?: number;
}

/** Local read capability: cursor/filter never choose a file or grant a broader scope.
 * Captures a byte end on the first page. New appends require a new read; no retained snapshot manager.
 * maxBytes limits the serialized records array; maxScanBytes also bounds filtered/corrupt scans.
 */
export async function readJudgeRecords(store: JudgeRecordStore, input: {
  filter?: JudgeRecordFilter;
  cursor?: JudgeRecordCursor;
  limit?: number;
  maxBytes?: number;
  maxScanBytes?: number;
} = {}): Promise<JudgeRecordPage> {
  const filter = normalizeJudgeRecordFilter(input.filter);
  const filterKey = hash(JSON.stringify(filter));
  const limit = bounded(input.limit, 20, 1, 100);
  const maxBytes = bounded(input.maxBytes, 64 * 1024, 256, 256 * 1024);
  const scanBudget = bounded(input.maxScanBytes, 256 * 1024, JUDGE_RECORD_MAX_BYTES, 1024 * 1024);
  const cursor = input.cursor;
  if (cursor && (cursor.version !== 1 || cursor.scopeKey !== store.scopeKey || cursor.filterKey !== filterKey
    || typeof cursor.fileIdentity !== 'string' || !safeOffset(cursor.offset) || !safeOffset(cursor.end)
    || cursor.offset > cursor.end || typeof cursor.skipping !== 'boolean')) throw new Error('Invalid judge record cursor or scope/filter mismatch.');
  const page: JudgeRecordPage = { status: 'available', records: [],
    diagnostics: { malformed: 0, foreignScope: 0, oversized: 0, incompleteTail: false }, scannedBytes: 0, recordBytes: 2 };
  let file: FileHandle;
  try { file = await openRecords(store, false); }
  catch (error) {
    page.status = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unavailable';
    if (page.status === 'unavailable') page.reason = 'io_or_storage_protection';
    return page;
  }
  try {
    const info = await file.stat();
    const fileIdentity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
    const end = cursor?.end ?? info.size;
    page.end = end;
    if ((cursor && fileIdentity !== cursor.fileIdentity) || info.size < end) {
      return { ...page, status: 'changed', reason: 'file_replaced_or_truncated' };
    }
    let position = cursor?.offset ?? 0;
    let skipping = cursor?.skipping ?? false;
    let rowStart = position;
    let row: number[] = [];
    const next = (offset: number, skip = false): JudgeRecordCursor => ({ version: 1, scopeKey: store.scopeKey, filterKey, fileIdentity, end, offset, skipping: skip });
    const scopeIdentity = judgeScopeIdentity(store.scope);
    const chunk = Buffer.alloc(Math.min(8192, scanBudget));
    let stop = false;
    while (position < end && page.scannedBytes < scanBudget && !stop) {
      const amount = Math.min(chunk.length, end - position, scanBudget - page.scannedBytes);
      const { bytesRead } = await file.read(chunk, 0, amount, position);
      if (!bytesRead) return { ...page, status: 'changed', reason: 'file_replaced_or_truncated', records: [], recordBytes: 2 };
      for (let i = 0; i < bytesRead; i++) {
        const byte = chunk[i]!;
        position++; page.scannedBytes++;
        if (byte !== 10) {
          if (!skipping) {
            row.push(byte);
            if (row.length >= JUDGE_RECORD_MAX_BYTES) { row = []; skipping = true; page.diagnostics.oversized++; }
          }
          continue;
        }
        if (skipping) { skipping = false; rowStart = position; continue; }
        let value: unknown;
        try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(row))); }
        catch { page.diagnostics.malformed++; row = []; rowStart = position; continue; }
        row = [];
        if (!isJudgeRecord(value)) page.diagnostics.malformed++;
        else if (judgeScopeIdentity(value.scope) !== scopeIdentity) page.diagnostics.foreignScope++;
        else if (matchesJudgeRecord(value, filter)) {
          const size = Buffer.byteLength(JSON.stringify(value)) + (page.records.length ? 1 : 0);
          if (page.recordBytes + size > maxBytes) {
            page.next = next(rowStart);
            if (!page.records.length) {
              page.reason = 'record_exceeds_page_budget'; page.requiredRecordBytes = size + 2;
            }
            stop = true; break;
          }
          page.records.push(value); page.recordBytes += size;
          if (page.records.length >= limit) {
            if (position < end) page.next = next(position);
            stop = true; break;
          }
        }
        rowStart = position;
      }
    }
    if (!stop && position < end) {
      // Re-read an ordinary partial row next page; overlong rows resume in discard mode.
      page.next = next(skipping ? position : rowStart, skipping);
    } else if (!stop && (row.length || skipping)) page.diagnostics.incompleteTail = true;
    const after = await file.stat();
    if (after.size < end) return { ...page, status: 'changed', reason: 'file_replaced_or_truncated', records: [], recordBytes: 2, next: undefined };
    return page;
  } catch {
    return { ...page, status: 'unavailable', reason: 'io_or_storage_protection', records: [], recordBytes: 2, next: undefined };
  } finally { await file.close(); }
}

function safeOffset(v: number): boolean { return Number.isSafeInteger(v) && v >= 0; }
function bounded(v: number | undefined, fallback: number, min: number, max: number): number {
  if (v === undefined) return fallback;
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new Error(`Judge record limit must be an integer in ${min}..${max}.`);
  return v;
}
