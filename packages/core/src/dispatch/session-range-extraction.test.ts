import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { estimateContextTokens } from '../token-estimation.js';
import { openPiTranscriptHistorySnapshot } from '../conductor/pi-transcript-history.js';
import { piConductorSessionDir } from '../conductor/pi-conductor-session-dir.js';
import { createSessionHistoryTools, HISTORY_RESPONSE_MAX_BYTES } from './session-history-tools.js';
import { createSessionRangeExtractionTool } from './session-range-extraction-tool.js';
import { extractSessionRange, type RangeExtractionModel } from './session-range-extraction.js';
import { toPiCodingAgentTools } from '../conductor/conductor-tool-pi-adapter.js';

const issueUrl = 'https://github.com/example/repo/issues/989';
const time = '2027-01-01T00:00:00.000Z';
let root: string;
const msg = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp: time, message });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'range-extraction-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const file = join(piConductorSessionDir({ cwd: root, issueUrl }), 'history.jsonl');
  await mkdir(join(file, '..'), { recursive: true });
  const entries = [
    { type: 'session', version: 3, id: 'history', cwd: root, timestamp: time },
    msg('a', null, { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'report_session_state', arguments: { workUnitStart: true, statusLine: 'start' } }], timestamp: 1, api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse' }),
    msg('unit', 'a', { role: 'toolResult', toolCallId: 'call', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 1 }),
    msg('huge', 'unit', { role: 'user', content: [{ type: 'text', text: '日本語😀\\"\n<|endoftext|>'.repeat(1200) }], timestamp: 1 }),
    msg('end', 'huge', { role: 'user', content: [{ type: 'text', text: 'last' }], timestamp: 1 }),
  ];
  await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
function snapshot() { return openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl }); }
async function acquireSnapshot() { return { snapshotId: 'fixture', snapshot: await snapshot() }; }
function model(response?: (data: any) => unknown, options?: { body?: string; stopReason?: string }): RangeExtractionModel & { calls: ReturnType<typeof vi.fn> } {
  const calls = vi.fn((context: any) => {
    const data = JSON.parse(context.messages[0].content);
    expect(estimateContextTokens(context) + 512).toBeLessThanOrEqual(2048);
    return { result: async () => ({
      stopReason: options?.stopReason ?? 'stop',
      content: [{ type: 'text', text: options?.body ?? JSON.stringify(response ? response(data) : { findings: [{ text: 'evidence ' + '😀'.repeat(1000), refs: [data.fragments[0].ref] }] }) }],
    }) };
  });
  return { contextWindow: 2048, maxTokens: 512, stream: calls as any, calls };
}
async function part(tool: any, args: any) {
  const output = await tool.execute(args);
  expect(Buffer.byteLength(JSON.stringify({ ...output, details: {} }))).toBeLessThanOrEqual(HISTORY_RESPONSE_MAX_BYTES);
  return JSON.parse(output.content[0].text);
}

describe('session range extraction', () => {
  it('uses shared snapshots, splits a giant entry, validates refs, and replays bounded fragments without LLM calls', async () => {
    const history = createSessionHistoryTools({ openSnapshot: snapshot });
    const selected = model();
    const prepareModel = vi.fn(async () => ({ model: selected, close: async () => {} }));
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot: history.acquireSnapshot, prepareModel });
    const tool = extraction.tools.extract_session_range!;
    // Exercise listing, reading, extraction and continuation through the Pi adapter.
    const piTools = toPiCodingAgentTools({ ...history.tools, ...extraction.tools });
    const piCall = async (name: string, args: Record<string, any>) => {
      const piTool = piTools.find((candidate) => candidate.name === name)!;
      const output = await piTool.execute('call', args, undefined, undefined as never, undefined as never);
      return JSON.parse(output.content[0]!.text!);
    };
    const list = await piCall('list_work_units', {});
    const units = JSON.parse(list.fragment).units;
    expect(units[0].startEntryId).toBe('unit');
    const read = await piCall('read_session_range', { snapshotId: list.snapshotId, workUnitStartEntryId: units[0].startEntryId, limit: 1 });
    const nextRead = await piCall('read_session_range', { cursor: read.cursor, limit: 1 });
    expect(nextRead.snapshotId).toBe(list.snapshotId);
    expect(tool.inputSchema.properties).not.toHaveProperty('model');
    await expect(tool.execute({ startEntryId: 'end', endEntryId: 'end', focus: 'x', model: 'p/m' })).rejects.toThrow('Unknown argument: model');
    let current = await piCall('extract_session_range', { snapshotId: list.snapshotId, workUnitStartEntryId: units[0].startEntryId, focus: 'important decisions' });
    let text = '';
    let count = 0;
    const first = current;
    while (true) {
      expect(current.offset).toBe(text.length);
      expect(current.fragment).not.toMatch(/[\uD800-\uDBFF]$/u);
      text += current.fragment; count++;
      if (current.complete) break;
      current = await piCall('extract_session_range', { cursor: current.cursor });
    }
    expect(count).toBeGreaterThan(1);
    const result = JSON.parse(text);
    expect(result.snapshotId).toBe(list.snapshotId);
    expect(result.logicalRange).toEqual({ startEntryId: 'unit', endEntryId: 'end' });
    expect(result.actualRange.startEntryId).toBe('a');
    expect(result.findings.some((finding: any) => finding.entryIds.includes('huge'))).toBe(true);
    expect(selected.calls.mock.calls.length).toBeGreaterThan(1);
    const calls = selected.calls.mock.calls.length;
    expect(await piCall('extract_session_range', { cursor: first.replayCursor })).toEqual(first);
    const aborted = new AbortController(); aborted.abort();
    await expect(tool.execute({ cursor: first.replayCursor }, aborted.signal)).rejects.toThrow(/abort/i);
    expect(selected.calls.mock.calls.length).toBe(calls);
    expect(prepareModel).toHaveBeenCalledOnce();
    extraction.dispose(); history.dispose();
  });
  it('explains initial and continuation arguments without changing their meaning', async () => {
    const selected = model(() => ({ findings: [] }));
    const prepareModel = vi.fn(async () => ({ model: selected, close: async () => {} }));
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot, prepareModel });
    const tool = extraction.tools.extract_session_range!;
    expect(tool.description).toContain('workUnitStartEntryId');
    expect(tool.description).toContain('startEntryId');
    expect(tool.description).toContain('focus');
    expect(tool.description).toContain('Continuation or replay');
    expect(tool.description).toContain('Do not modify the returned cursor.');
    expect(tool.inputSchema).not.toHaveProperty('required');
    expect(tool.inputSchema.properties).toMatchObject({
      workUnitStartEntryId: { description: expect.stringMatching(/Initial calls only.*startEntryId and endEntryId/) },
      startEntryId: { description: expect.stringMatching(/Initial calls only.*requires endEntryId and excludes workUnitStartEntryId/) },
      endEntryId: { description: expect.stringMatching(/Initial calls only.*requires startEntryId and excludes workUnitStartEntryId/) },
      focus: { description: 'Natural-language perspective for extraction. Required on initial calls; omit when using cursor.' },
      cursor: { description: 'Non-blank cursor returned by this tool; pass it unchanged and alone. Omit on initial calls.' },
    });
    const initial = { startEntryId: 'end', endEntryId: 'end', focus: 'x' };
    for (const cursor of ['', '  ']) {
      await expect(tool.execute({ ...initial, cursor })).rejects.toThrow(/initial extraction omit cursor.*continuation or replay/i);
      await expect(tool.execute({ cursor })).rejects.toThrow(/initial extraction omit cursor/i);
    }
    for (const selection of [
      { workUnitStartEntryId: 'unit', startEntryId: 'end', endEntryId: 'end' },
      { startEntryId: 'end' }, { endEntryId: 'end' }, {},
    ]) {
      await expect(tool.execute({ ...selection, focus: 'x' })).rejects.toThrow(/Choose exactly one selection: workUnitStartEntryId OR both startEntryId and endEntryId.*Initial extraction also requires focus/);
    }
    for (const focus of [undefined, '', '  ']) {
      await expect(tool.execute({ ...initial, focus } as any)).rejects.toThrow(/focus must be a non-blank string/);
    }
    for (const key of ['workUnitStartEntryId', 'startEntryId', 'endEntryId', 'snapshotId']) {
      for (const value of ['', '  ']) {
        await expect(tool.execute({ ...initial, [key]: value })).rejects.toThrow(new RegExp(`${key} must be a non-blank string.*omit`));
      }
    }
    expect(prepareModel).not.toHaveBeenCalled();
    const first = await part(tool, initial);
    await expect(tool.execute({ cursor: first.replayCursor, focus: 'x' })).rejects.toThrow(/only \{cursor/);
    await expect(tool.execute({ cursor: ` ${first.replayCursor}` })).rejects.toThrow('Invalid extraction cursor');
    expect(await part(tool, { cursor: first.replayCursor })).toEqual(first);
    expect(prepareModel).toHaveBeenCalledOnce();
    await extraction.dispose();
  });
  it('returns a new snapshot ID that can be used to read evidence back', async () => {
    const history = createSessionHistoryTools({ openSnapshot: snapshot });
    const selected = model((data) => ({ findings: [{ text: 'evidence', refs: [data.fragments[0].ref] }] }));
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot: history.acquireSnapshot, prepareModel: async () => ({ model: selected, close: async () => {} }) });
    const output = await part(extraction.tools.extract_session_range, { startEntryId: 'end', endEntryId: 'end', focus: 'x' });
    expect(output.complete).toBe(true);
    const result = JSON.parse(output.fragment);
    const entryId = result.findings[0].entryIds[0];
    const read = await part(history.tools.read_session_range, { snapshotId: result.snapshotId, startEntryId: entryId, endEntryId: entryId });
    expect(read.snapshotId).toBe(result.snapshotId);
    expect(JSON.parse(read.fragment).messages[0].entryId).toBe(entryId);
    await extraction.dispose(); history.dispose();
  });
  it('rejects missing or unknown evidence, model errors, truncation and insufficient budget', async () => {
    const snap = await snapshot();
    const base = { snapshot: snap, selection: { kind: 'entries' as const, startEntryId: 'end', endEntryId: 'end' }, focus: 'decisions' };
    await expect(extractSessionRange({ ...base, model: model(() => ({ findings: [{ text: 'x', refs: ['unknown'] }] })) })).rejects.toThrow('unknown evidence');
    await expect(extractSessionRange({ ...base, model: model(() => ({ findings: [{ text: 'x', refs: [] }] })) })).rejects.toThrow('at least one');
    await expect(extractSessionRange({ ...base, model: model(undefined, { stopReason: 'length' }) })).rejects.toThrow('truncated');
    await expect(extractSessionRange({ ...base, model: model(undefined, { stopReason: 'error' }) })).rejects.toThrow('model failed');
    await expect(extractSessionRange({ ...base, model: model(undefined, { body: 'not json' }) })).rejects.toThrow('invalid JSON');
    const tiny = model(); tiny.contextWindow = 0;
    await expect(extractSessionRange({ ...base, model: tiny })).rejects.toThrow('positive');
    tiny.contextWindow = 512;
    await expect(extractSessionRange({ ...base, model: tiny })).rejects.toThrow('insufficient');
    tiny.contextWindow = 511;
    await expect(extractSessionRange({ ...base, model: tiny })).rejects.toThrow('insufficient');
    tiny.contextWindow = undefined as unknown as number;
    await expect(extractSessionRange({ ...base, model: tiny })).rejects.toThrow('positive');
    expect(tiny.calls).not.toHaveBeenCalled();
    const noMatch = await extractSessionRange({ ...base, model: model(() => ({ findings: [] })) });
    expect(noMatch.findings).toEqual([]);
  });
  it('propagates abort and discards partial findings when a later chunk fails', async () => {
    const snap = await snapshot();
    const base = { snapshot: snap, selection: { kind: 'entries' as const, startEntryId: 'huge', endEntryId: 'huge' }, focus: 'decisions' };
    let calls = 0;
    const partial = model((data) => {
      calls++;
      return calls === 1 ? { findings: [{ text: 'first', refs: [data.fragments[0].ref] }] } : { findings: [{ text: 'bad', refs: ['invalid'] }] };
    });
    await expect(extractSessionRange({ ...base, model: partial })).rejects.toThrow('unknown evidence');
    expect(calls).toBeGreaterThan(1);
    const controller = new AbortController();
    let observed: AbortSignal | undefined;
    const waiting: RangeExtractionModel = {
      contextWindow: 2048, maxTokens: 512,
      stream: (_context, signal) => {
        observed = signal;
        return { result: () => new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) };
      },
    };
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: async () => ({ model: waiting, close: async () => {} }) });
    const pending = extraction.tools.extract_session_range!.execute({ startEntryId: 'huge', endEntryId: 'huge', focus: 'x' }, controller.signal);
    await vi.waitFor(() => expect(observed).toBeDefined());
    controller.abort();
    await expect(pending).rejects.toThrow('aborted');
    expect(observed!.aborted).toBe(true);
    extraction.dispose();
  });
  it('settles cleanup before commit and rejects cleanup failure, abort, and late shutdown', async () => {
    const snap = await snapshot();
    const args = { startEntryId: 'end', endEntryId: 'end', focus: 'x' };
    const selected = model(() => ({ findings: [] }));
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const close = vi.fn(async () => { await wait; });
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: async () => ({ model: selected, close }) });
    const abort = new AbortController();
    const pending = extraction.tools.extract_session_range!.execute(args, abort.signal);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    abort.abort(); release();
    await expect(pending).rejects.toThrow(/abort/i);
    extraction.dispose();

    let finishPrepare!: () => void;
    let preparing = false;
    const prepareClose = vi.fn(async () => {});
    const preparingTool = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: async () => {
      preparing = true;
      await new Promise<void>((resolve) => { finishPrepare = resolve; });
      return { model: selected, close: prepareClose };
    } });
    const pendingPrepare = preparingTool.tools.extract_session_range!.execute(args);
    await vi.waitFor(() => expect(preparing).toBe(true));
    preparingTool.dispose(); finishPrepare();
    await expect(pendingPrepare).rejects.toThrow(/shutdown|abort/i);
    expect(prepareClose).toHaveBeenCalledOnce();

    const failedClose = vi.fn(async () => { throw new Error('cleanup failed'); });
    const failed = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: async () => ({ model: selected, close: failedClose }) });
    await expect(failed.tools.extract_session_range!.execute(args)).rejects.toThrow('cleanup failed');
    expect(failedClose).toHaveBeenCalledOnce();
    failed.dispose();

    const badModel = model(() => ({ findings: [{ text: 'partial', refs: ['unknown'] }] }));
    const badClose = vi.fn(async () => {});
    const bad = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: async () => ({ model: badModel, close: badClose }) });
    await expect(bad.tools.extract_session_range!.execute(args)).rejects.toThrow('unknown evidence');
    expect(badClose).toHaveBeenCalledOnce();
    bad.dispose();

    let finish!: () => void;
    let started = false;
    const late = model(() => ({ findings: [] }));
    late.stream = () => ({ result: async () => {
      started = true;
      await new Promise<void>((resolve) => { finish = resolve; });
      return { stopReason: 'stop', content: [{ type: 'text', text: '{"findings":[]}' }] } as any;
    } });
    const lateClose = vi.fn(async () => {});
    const closing = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: async () => ({ model: late, close: lateClose }) });
    const work = closing.tools.extract_session_range!.execute(args);
    await vi.waitFor(() => expect(started).toBe(true));
    let disposed = false;
    const disposal = closing.dispose().then(() => { disposed = true; });
    await Promise.resolve();
    expect(disposed).toBe(false);
    finish();
    await expect(work).rejects.toThrow(/abort|shutdown/i);
    await disposal;
    expect(lateClose).toHaveBeenCalledOnce();
    expect(disposed).toBe(true);
  });
  it('expires and evicts results, detects tampering, and disposes in-flight extraction', async () => {
    let now = 0;
    const selected = model(() => ({ findings: [] }));
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot, prepareModel: async () => ({ model: selected, close: async () => {} }), now: () => now });
    const tool = extraction.tools.extract_session_range!;
    const args = { startEntryId: 'end', endEntryId: 'end', focus: 'x' };
    const first = await part(tool, args);
    await expect(tool.execute({ cursor: first.replayCursor + 'x' })).rejects.toThrow('Invalid');
    const second = await part(tool, args);
    await part(tool, args); await part(tool, args);
    await part(tool, { cursor: first.replayCursor }); // first is now most recently used
    await part(tool, args);
    await expect(tool.execute({ cursor: second.replayCursor })).rejects.toThrow('expired or was evicted');
    expect(await part(tool, { cursor: first.replayCursor })).toEqual(first);
    const latest = await part(tool, args); now += 600_000;
    await expect(tool.execute({ cursor: latest.replayCursor })).rejects.toThrow('expired or was evicted');
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const waiting = createSessionRangeExtractionTool({ acquireSnapshot: async () => { await wait; return acquireSnapshot(); }, prepareModel: async () => ({ model: selected, close: async () => {} }) });
    const pending = waiting.tools.extract_session_range!.execute(args);
    waiting.dispose(); release();
    await expect(pending).rejects.toThrow(/shutdown|abort/i);
    extraction.dispose();
  });
});
