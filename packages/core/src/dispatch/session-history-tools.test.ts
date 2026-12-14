import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPiTranscriptHistorySnapshot } from '../conductor/pi-transcript-history.js';
import { piConductorSessionDir } from '../conductor/pi-conductor-session-dir.js';
import { createSessionHistoryTools, HISTORY_RESPONSE_MAX_BYTES } from './session-history-tools.js';
import type { ConductorJsonValue, ConductorTool } from '../conductor/conductor-tool.js';

const issueUrl = 'https://github.com/example/repo/issues/988';
const time = '2027-01-01T00:00:00.000Z';
let root: string;
let file: string;
const entry = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp: time, message });
const user = (id: string, parent: string | null, text: string) => entry(id, parent, { role: 'user', content: [{ type: 'text', text }], timestamp: 1 });
const message = (value: string) => [{ type: 'text', text: value }];
const huge = '日本語😀\\"\n\t'.repeat(7000);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'history-tools-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  file = join(piConductorSessionDir({ cwd: root, issueUrl }), 'history.jsonl');
  await mkdir(join(file, '..'), { recursive: true });
  const entries = [
    { type: 'session', version: 3, id: 'history', cwd: root, timestamp: time },
    user('u', null, 'initial'),
    entry('a', 'u', { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'report_session_state', arguments: { workUnitStart: true, statusLine: '確認' } }], timestamp: 1, api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse' }),
    entry('r', 'a', { role: 'toolResult', toolCallId: 'call', toolName: 'report_session_state', content: message('ok'), isError: false, timestamp: 1 }),
    user('large', 'r', huge),
    user('end', 'large', 'last'),
    user('tail', 'end', 'tail'),
  ];
  await writeFile(file, entries.map((item) => JSON.stringify(item)).join('\n') + '\n');
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

function make(now?: () => number) {
  return createSessionHistoryTools({ openSnapshot: () => openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl }), now });
}
async function invoke(tool: ConductorTool, args: Record<string, ConductorJsonValue> = {}): Promise<any> {
  const output = await tool.execute(args);
  const text = output.content[0]!.text;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(HISTORY_RESPONSE_MAX_BYTES);
  expect(Buffer.byteLength(JSON.stringify(text))).toBeLessThanOrEqual(HISTORY_RESPONSE_MAX_BYTES);
  expect(Buffer.byteLength(JSON.stringify({ ...output, details: {} }))).toBeLessThanOrEqual(HISTORY_RESPONSE_MAX_BYTES);
  return JSON.parse(text);
}
async function collectList(tool: ConductorTool, args: Record<string, ConductorJsonValue> = {}): Promise<any> {
  let part = await invoke(tool, args);
  const snapshotId = part.snapshotId;
  const firstCursor = part.cursor;
  const units: any[] = [];
  let json = '';
  while (true) {
    expect(part.snapshotId).toBe(snapshotId);
    expect(part.offset).toBe(json.length);
    expect(part.fragment).not.toMatch(/[\uD800-\uDBFF]$/u);
    json += part.fragment;
    if (part.pageComplete) { units.push(...JSON.parse(json).units); json = ''; }
    if (part.listComplete) return { snapshotId, units, firstCursor };
    part = await invoke(tool, { cursor: part.cursor });
  }
}

describe('session history tools', () => {
  it('replays core pages deterministically apart from continuation UUIDs', async () => {
    const snapshot = await openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl });
    const walk = () => {
      const pages: { data: string; hasCursor: boolean; cursor?: string }[] = [];
      let page = snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: 'r' }, limit: 1 });
      while (true) {
        const { cursor, ...data } = page;
        pages.push({ data: JSON.stringify(data), hasCursor: cursor !== undefined, cursor });
        if (!cursor) return pages;
        page = snapshot.readRange({ cursor, limit: 1 });
      }
    };
    const first = walk();
    const second = walk();
    expect(first.length).toBeGreaterThanOrEqual(4);
    expect(first.map(({ data, hasCursor }) => ({ data, hasCursor }))).toEqual(second.map(({ data, hasCursor }) => ({ data, hasCursor })));
    expect(first[0]!.cursor).not.toBe(second[0]!.cursor);
  });

  it('lists then restores complete core pages from bounded Unicode fragments with replay and a fixed limit', async () => {
    const { tools, dispose } = make();
    const list = await collectList(tools.list_work_units!);
    expect(list.units).toMatchObject([{ startEntryId: 'r', endEntryId: 'tail', statusLine: '確認' }]);
    const args = { snapshotId: list.snapshotId, workUnitStartEntryId: 'r', limit: 1 };
    let response = await invoke(tools.read_session_range!, args);
    const pages: any[] = [];
    let text = '';
    let fragments = 0;
    let priorCursor: string | undefined;
    let replay: any;
    while (true) {
      expect(response.offset).toBe(text.length);
      text += response.fragment;
      expect(response.endOffset).toBe(text.length);
      expect(response.fragment).not.toMatch(/[\uD800-\uDBFF]$/u);
      fragments++;
      if (response.pageComplete) {
        expect(response.totalLength).toBe(text.length);
        pages.push(JSON.parse(text));
        text = '';
      }
      if (response.rangeComplete) break;
      priorCursor = response.cursor;
      response = await invoke(tools.read_session_range!, { cursor: priorCursor! });
      if (!replay && response.totalLength > 20_000 && !response.pageComplete) {
        replay = response;
        const repeated = await invoke(tools.read_session_range!, { cursor: priorCursor!, limit: 1 });
        expect(repeated).toEqual(response);
        await expect(tools.read_session_range!.execute({ cursor: priorCursor!, limit: 2 })).rejects.toThrow('limit cannot change');
        const token = JSON.parse(Buffer.from(response.cursor.split('.')[0], 'base64url').toString('utf8'));
        expect(token).toEqual({ version: 1, kind: 'range', snapshotId: list.snapshotId, selection: { kind: 'workUnit', start: 2 }, limit: 1, page: 1, offset: response.endOffset });
        const nextFragment = await invoke(tools.read_session_range!, { cursor: response.cursor });
        // Evict the retained page, then retry both a page boundary and a fragment.
        await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'u', endEntryId: 'u' });
        expect(await invoke(tools.read_session_range!, { cursor: priorCursor!, limit: 1 })).toEqual(replay);
        await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'u', endEntryId: 'u' });
        expect(await invoke(tools.read_session_range!, { cursor: response.cursor })).toEqual(nextFragment);
      }
    }
    expect(fragments).toBeGreaterThan(2);
    expect(pages[0].messages.map((item: any) => item.entryId)).toEqual(['a', 'r']);
    expect(pages.flatMap((page) => page.messages).find((item: any) => item.entryId === 'large').entry.message.content[0].text).toBe(huge);
    expect(pages.flatMap((page) => page.messages).map((item: any) => item.entryId)).toEqual(['a', 'r', 'large', 'end', 'tail']);
    dispose();
  });

  it('advances sequentially and measures replay of an evicted page', async () => {
    let parent = 'tail';
    for (let index = 0; index < 50; index++) {
      const id = `extra-${index}`;
      await appendFile(file, JSON.stringify(user(id, parent, id)) + '\n');
      parent = id;
    }
    const snapshot = await openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl });
    let reads = 0;
    let issued = 0;
    const { tools } = createSessionHistoryTools({ openSnapshot: async () => ({
      listWorkUnits: () => snapshot.listWorkUnits(),
      readRange: (args) => { reads++; const page = snapshot.readRange(args); if (page.cursor) issued++; return page; },
    }) });
    const list = await collectList(tools.list_work_units!);
    let page = await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, workUnitStartEntryId: 'r', limit: 1 });
    let pages = 0;
    let replayCursor = '';
    while (true) {
      if (page.pageComplete) pages++;
      if (page.rangeComplete) break;
      if (pages === 40 && page.pageComplete) replayCursor = page.cursor;
      page = await invoke(tools.read_session_range!, { cursor: page.cursor });
    }
    expect(pages).toBe(54);
    expect(reads).toBe(55); // One additional single-entry probe to index the selection.
    expect(issued).toBe(53);
    const start = performance.now();
    await invoke(tools.read_session_range!, { cursor: replayCursor });
    const elapsed = performance.now() - start;
    expect(reads).toBe(96);
    expect(issued).toBe(94);
    console.info(`history replay: 54 sequential pages + 1 index probe, 55 reads/53 cursors; page 41 replay, 41 reads/41 cursors, ${elapsed.toFixed(2)} ms`);
  });

  it('paginates the unit list and rejects its cursor in the range tool', async () => {
    const snapshot = await openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl });
    const units = Array.from({ length: 55 }, (_, index) => ({ startEntryId: `s${index}`, endEntryId: `e${index}`, startedAt: time, statusLine: '日本語😀'.repeat(10), messageCount: index }));
    const { tools } = createSessionHistoryTools({ openSnapshot: async () => ({
      listWorkUnits: () => units, readRange: (args) => snapshot.readRange(args),
    }) });
    const list = await collectList(tools.list_work_units!, { limit: 3 });
    await expect(tools.read_session_range!.execute({ cursor: list.firstCursor })).rejects.toThrow('range cursor');
    await expect(tools.list_work_units!.execute({ cursor: list.firstCursor, limit: 4 })).rejects.toThrow('limit cannot change');
    expect(await invoke(tools.list_work_units!, { cursor: list.firstCursor, limit: 3 })).toEqual(await invoke(tools.list_work_units!, { cursor: list.firstCursor }));
    await expect(tools.list_work_units!.execute({ cursor: ` ${list.firstCursor}` })).rejects.toThrow('Invalid history cursor');
    expect(list.units).toEqual(units);
  });

  it('rejects cursor positions beyond the regenerated range or fragment', async () => {
    const snapshot = await openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl });
    let shorten = false;
    const { tools } = createSessionHistoryTools({ openSnapshot: async () => ({
      listWorkUnits: () => snapshot.listWorkUnits(),
      readRange: (args) => {
        const page = snapshot.readRange(args);
        return shorten ? { ...page, messages: [], records: [], cursor: undefined } : page;
      },
    }) });
    const list = await collectList(tools.list_work_units!);
    const first = await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'large', endEntryId: 'large' });
    expect(first.pageComplete).toBe(false);
    await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'u', endEntryId: 'u' });
    shorten = true;
    await expect(tools.read_session_range!.execute({ cursor: first.cursor })).rejects.toThrow('fragment boundary');
    shorten = false;
    const page = await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'u', endEntryId: 'tail', limit: 1 });
    expect(page.pageComplete).toBe(true);
    await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'u', endEntryId: 'u' });
    shorten = true;
    await expect(tools.read_session_range!.execute({ cursor: page.cursor })).rejects.toThrow('beyond the end');
  });

  it('indexes non-message records and preserves expanded call/result boundaries', async () => {
    await appendFile(file, JSON.stringify({ type: 'custom', id: 'record', parentId: 'tail', timestamp: time, customType: 'fixture', data: { value: 1 } }) + '\n');
    const { tools } = make();
    const list = await collectList(tools.list_work_units!);
    const response = await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'record', endEntryId: 'record' });
    const page = JSON.parse(response.fragment);
    expect(page.messages).toEqual([]);
    expect(page.records).toMatchObject([{ entryId: 'record', branchIndex: 6 }]);
    const pair = await invoke(tools.read_session_range!, { snapshotId: list.snapshotId, startEntryId: 'r', endEntryId: 'r' });
    const pairPage = JSON.parse(pair.fragment);
    expect(pairPage.messages.map((item: any) => item.entryId)).toEqual(['a', 'r']);
    expect(pairPage.logicalRange).toEqual({ startEntryId: 'r', endEntryId: 'r' });
    expect(pairPage.actualRange).toEqual({ startEntryId: 'a', endEntryId: 'r' });
  });

  it('rejects invalid arguments, reversed or unavailable ranges and wrong or modified cursor kinds', async () => {
    const { tools } = make();
    const list = await collectList(tools.list_work_units!);
    const read = tools.read_session_range!;
    await expect(read.execute({ snapshotId: list.snapshotId, workUnitStartEntryId: 'unknown' })).rejects.toThrow('work unit');
    await expect(read.execute({ snapshotId: list.snapshotId, startEntryId: 'end', endEntryId: 'u' })).rejects.toThrow('reversed');
    await expect(read.execute({ startEntryId: 'u' })).rejects.toThrow('Choose exactly one selection');
    await expect(read.execute({ startEntryId: 'u', endEntryId: 'end', limit: 0 })).rejects.toThrow('limit');
    await expect(read.execute({ cursor: 'bad' })).rejects.toThrow('cursor');
    const page = await invoke(read, { snapshotId: list.snapshotId, startEntryId: 'u', endEntryId: 'end', limit: 1 });
    await expect(tools.list_work_units!.execute({ cursor: page.cursor })).rejects.toThrow('list cursor');
    await expect(read.execute({ cursor: page.cursor + 'x' })).rejects.toThrow('cursor');
    await expect(read.execute({ cursor: page.cursor + '!' })).rejects.toThrow('cursor');
    await expect(read.execute({ cursor: page.cursor, snapshotId: list.snapshotId })).rejects.toThrow('cannot be combined');
  });

  it('pins snapshots, expires idle entries and evicts the least recently used', async () => {
    let clock = 0;
    const { tools } = make(() => clock);
    const first = await invoke(tools.list_work_units!);
    await appendFile(file, JSON.stringify(user('new', 'tail', 'new')) + '\n');
    const old = await invoke(tools.read_session_range!, { snapshotId: first.snapshotId, startEntryId: 'new', endEntryId: 'new' }).catch((e) => e);
    expect(old.message).toContain('unavailable');
    const second = await invoke(tools.list_work_units!);
    await invoke(tools.list_work_units!);
    await invoke(tools.list_work_units!);
    await invoke(tools.read_session_range!, { snapshotId: first.snapshotId, startEntryId: 'u', endEntryId: 'u' });
    await invoke(tools.list_work_units!);
    await expect(tools.read_session_range!.execute({ snapshotId: second.snapshotId, startEntryId: 'u', endEntryId: 'u' })).rejects.toThrow('expired');
    clock += 600_000;
    await expect(tools.read_session_range!.execute({ snapshotId: first.snapshotId, startEntryId: 'u', endEntryId: 'u' })).rejects.toThrow('expired');
  });

  it('describes and explains initial and continuation shapes for list and range', async () => {
    const { tools } = make();
    const list = tools.list_work_units!;
    const read = tools.read_session_range!;
    expect(list.description).toContain('Initial call');
    expect(list.description).toContain('same limit');
    expect(read.description).toContain('workUnitStartEntryId');
    expect(read.description).toContain('startEntryId');
    expect(read.description).toContain('Continuation');
    expect(read.inputSchema.properties).toMatchObject({
      workUnitStartEntryId: { description: expect.stringMatching(/Initial calls only.*startEntryId and endEntryId/) },
      startEntryId: { description: expect.stringMatching(/Initial calls only.*requires endEntryId and excludes workUnitStartEntryId/) },
      endEntryId: { description: expect.stringMatching(/Initial calls only.*requires startEntryId and excludes workUnitStartEntryId/) },
    });
    for (const cursor of ['', '  ']) {
      await expect(list.execute({ cursor })).rejects.toThrow(/initial call omit cursor.*continuation/i);
      await expect(list.execute({ cursor, limit: 1 })).rejects.toThrow(/initial call omit cursor/i);
      await expect(read.execute({ cursor, startEntryId: 'u', endEntryId: 'end' })).rejects.toThrow(/initial call omit cursor.*continuation/i);
      await expect(read.execute({ cursor })).rejects.toThrow(/initial call omit cursor/i);
    }
    for (const selection of [
      { workUnitStartEntryId: 'r', startEntryId: 'u', endEntryId: 'end' },
      { startEntryId: 'u' }, { endEntryId: 'end' }, {},
    ]) {
      await expect(read.execute(selection)).rejects.toThrow(/Choose exactly one selection: workUnitStartEntryId OR both startEntryId and endEntryId/);
    }
    for (const key of ['workUnitStartEntryId', 'startEntryId', 'endEntryId', 'snapshotId']) {
      await expect(read.execute({ startEntryId: 'u', endEntryId: 'end', [key]: '' })).rejects.toThrow(new RegExp(`${key} must be a non-empty string.*omit`));
    }
    const first = await invoke(read, { startEntryId: 'u', endEntryId: 'tail', limit: 1 });
    await expect(read.execute({ cursor: first.cursor, startEntryId: 'u' })).rejects.toThrow(/initial read omit cursor.*same limit/i);
    await expect(read.execute({ cursor: ` ${first.cursor}` })).rejects.toThrow('Invalid history cursor');
    expect(await invoke(read, { cursor: first.cursor, limit: 1 })).toEqual(await invoke(read, { cursor: first.cursor }));
    await expect(read.execute({ cursor: first.cursor, limit: 2 })).rejects.toThrow('limit cannot change');
  });

  it('accepts whitespace-only IDs supported by the snapshot API', async () => {
    const id = ' \t';
    await writeFile(file, [
      { type: 'session', version: 3, id: 'history', cwd: root, timestamp: time },
      user(id, null, 'body'),
    ].map((item) => JSON.stringify(item)).join('\n') + '\n');
    const { tools } = make();
    const response = await invoke(tools.read_session_range!, { startEntryId: id, endEntryId: id });
    expect(JSON.parse(response.fragment).messages[0].entryId).toBe(id);
  });

  it('lists, selects and fully restores a work unit with oversized entry IDs', async () => {
    const id = 'x'.repeat(20_000);
    const endId = 'y'.repeat(20_000);
    await writeFile(file, [
      { type: 'session', version: 3, id: 'history', cwd: root, timestamp: time },
      entry('a', null, { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'report_session_state', arguments: { workUnitStart: true, statusLine: '巨大ID' } }], timestamp: 1, api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse' }),
      entry(id, 'a', { role: 'toolResult', toolCallId: 'call', toolName: 'report_session_state', content: message('ok'), isError: false, timestamp: 1 }),
      user(endId, id, 'body'),
    ].map((item) => JSON.stringify(item)).join('\n') + '\n');
    const { tools } = make();
    const firstList = await invoke(tools.list_work_units!);
    expect(firstList.pageComplete).toBe(false);
    const listCursor = firstList.cursor;
    const secondList = await invoke(tools.list_work_units!, { cursor: listCursor });
    const listToken = JSON.parse(Buffer.from(listCursor.split('.')[0], 'base64url').toString('utf8'));
    expect(listToken).toEqual({ version: 1, kind: 'list', snapshotId: firstList.snapshotId, limit: 20, start: 0, offset: firstList.endOffset });
    let json = firstList.fragment + secondList.fragment;
    let listPart = secondList;
    while (!listPart.pageComplete) {
      listPart = await invoke(tools.list_work_units!, { cursor: listPart.cursor });
      json += listPart.fragment;
    }
    expect(listPart.listComplete).toBe(true);
    const units = JSON.parse(json).units;
    expect(units[0].startEntryId).toBe(id);
    expect(units[0].endEntryId).toBe(endId);

    let part = await invoke(tools.read_session_range!, { snapshotId: firstList.snapshotId, workUnitStartEntryId: units[0].startEntryId, limit: 1 });
    expect(part.pageComplete).toBe(false);
    const rangeToken = JSON.parse(Buffer.from(part.cursor.split('.')[0], 'base64url').toString('utf8'));
    expect(rangeToken.selection).toEqual({ kind: 'workUnit', start: 1 });
    expect(part.cursor.length).toBeLessThan(1000);
    const nextRange = await invoke(tools.read_session_range!, { cursor: part.cursor });
    // Evict each cached page before retrying its cursor.
    expect(await invoke(tools.list_work_units!, { cursor: listCursor })).toEqual(secondList);
    expect(await invoke(tools.read_session_range!, { cursor: part.cursor })).toEqual(nextRange);
    let pageText = '';
    const pages: any[] = [];
    while (true) {
      expect(part.offset).toBe(pageText.length);
      pageText += part.fragment;
      if (part.pageComplete) { pages.push(JSON.parse(pageText)); pageText = ''; }
      if (part.rangeComplete) break;
      part = await invoke(tools.read_session_range!, { cursor: part.cursor });
    }
    expect(pages.flatMap((page) => page.messages).map((item: any) => item.entryId)).toEqual(['a', id, endId]);
    let direct = await invoke(tools.read_session_range!, { snapshotId: firstList.snapshotId, startEntryId: id, endEntryId: endId, limit: 1 });
    const directToken = JSON.parse(Buffer.from(direct.cursor.split('.')[0], 'base64url').toString('utf8'));
    expect(directToken.selection).toEqual({ kind: 'entries', start: 1, end: 2 });
    let directText = '';
    const directPages: any[] = [];
    while (true) {
      directText += direct.fragment;
      if (direct.pageComplete) { directPages.push(JSON.parse(directText)); directText = ''; }
      if (direct.rangeComplete) break;
      direct = await invoke(tools.read_session_range!, { cursor: direct.cursor });
    }
    expect(directPages.flatMap((page) => page.messages).map((item: any) => item.entryId)).toEqual(['a', id, endId]);
  });

  it('does not install a pending snapshot after disposal', async () => {
    let finish!: (value: Awaited<ReturnType<typeof openPiTranscriptHistorySnapshot>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof openPiTranscriptHistorySnapshot>>>((resolve) => { finish = resolve; });
    const { tools, dispose } = createSessionHistoryTools({ openSnapshot: () => pending });
    const opening = tools.list_work_units!.execute({});
    dispose();
    finish(await openPiTranscriptHistorySnapshot({ conductorAgentId: 'history', cwd: root, issueUrl }));
    await expect(opening).rejects.toThrow('shutdown');
    await expect(tools.list_work_units!.execute({})).rejects.toThrow('shutdown');
  });
});
