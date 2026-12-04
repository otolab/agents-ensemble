import { spawn } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPiTranscriptHistorySnapshot, PiTranscriptAmbiguousToolCallError } from '../index.js';
import { piConductorSessionDir } from './pi-conductor-session-dir.js';
import { toPiCodingAgentTools } from './conductor-tool-pi-adapter.js';
import { createReportSessionStateTool } from '../dispatch/report-session-state-tool.js';

const ISSUE = 'https://github.com/example/repo/issues/987';
const TIME = '2027-01-01T00:00:00.000Z';
let root: string;
let input: { conductorAgentId: string; cwd: string; issueUrl: string };
let file: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-transcript-history-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  input = { conductorAgentId: 'history', cwd: root, issueUrl: ISSUE };
  file = join(piConductorSessionDir({ cwd: root, issueUrl: ISSUE }), 'history.jsonl');
  await mkdir(join(file, '..'), { recursive: true });
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

type Entry = Record<string, unknown>;
function message(id: string, parentId: string | null, value: Entry): Entry {
  return { type: 'message', id, parentId, timestamp: TIME, message: value };
}
function user(id: string, parent: string | null): Entry {
  return message(id, parent, { role: 'user', content: [{ type: 'text', text: id }], timestamp: 1 });
}
function assistant(id: string, parent: string | null, content: Entry[]): Entry {
  return message(id, parent, { role: 'assistant', content, timestamp: 1, api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse' });
}
function call(id: string, name: string, args: Entry = {}): Entry {
  return { type: 'toolCall', id, name, arguments: args };
}
function result(id: string, parent: string, toolCallId: string, isError = false): Entry {
  return message(id, parent, { role: 'toolResult', toolCallId, toolName: 'report_session_state', content: [{ type: 'text', text: 'result' }], isError, timestamp: 1 });
}
async function writeTranscript(entries: Entry[], options?: { version?: number; target?: string; id?: string }): Promise<void> {
  const header = { type: 'session', version: options?.version ?? 3, id: options?.id ?? 'history', cwd: root, timestamp: TIME };
  await writeFile(options?.target ?? file, [header, ...entries].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
}

describe('Pi transcript history snapshot', () => {
  it('reads successful result boundaries, groups calls and pages without losing recorded entries', async () => {
    await writeTranscript([
      user('u', null),
      assistant('a', 'u', [
        { type: 'text', text: 'declarations' },
        call('one', 'report_session_state', { statusLine: ' first ', workUnitStart: true }),
        call('other', 'read', { path: 'fixture' }),
        call('two', 'report_session_state', { statusLine: 'second', workUnitStart: true }),
        call('missing', 'read'),
      ]),
      { ...result('r1', 'a', 'one'), timestamp: '2027-01-01T00:00:05.000Z' }, result('other-result', 'r1', 'other'), result('r2', 'other-result', 'two'),
      { type: 'custom_message', id: 'custom', parentId: 'r2', timestamp: TIME, customType: 'fixture', content: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }], display: true },
      { type: 'context_edit', id: 'edit', parentId: 'custom', timestamp: TIME, targetId: 'custom', replacement: null },
      assistant('failed-call', 'edit', [call('failed', 'report_session_state', { statusLine: 'failed', workUnitStart: true })]),
      result('failed-result', 'failed-call', 'failed', true),
      assistant('pending', 'failed-result', [call('pending-id', 'report_session_state', { statusLine: 'pending', workUnitStart: true })]),
    ]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    expect(snapshot.listWorkUnits()).toEqual([
      { startEntryId: 'r1', endEntryId: 'other-result', startedAt: '2027-01-01T00:00:05.000Z', statusLine: 'first', messageCount: 2 },
      { startEntryId: 'r2', endEntryId: 'pending', startedAt: TIME, statusLine: 'second', messageCount: 5 },
    ]);
    const first = snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: 'r1' }, limit: 1 });
    expect(first.logicalRange).toEqual({ startEntryId: 'r1', endEntryId: 'other-result' });
    expect(first.actualRange).toEqual({ startEntryId: 'a', endEntryId: 'r2' });
    expect(first.messages.map((item) => item.entryId)).toEqual(['a', 'r1', 'other-result', 'r2']);
    expect(first.messages[0]?.toolCalls).toContainEqual({ id: 'missing', result: 'absentInSnapshot' });
    expect(first.cursor).toBeUndefined();
    const second = snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: 'r2' }, limit: 1 });
    expect(second.actualRange.startEntryId).toBe('a');
    expect(second.cursor).toBeDefined();
    const next = snapshot.readRange({ cursor: second.cursor!, limit: 1 });
    expect(next.messages[0]?.entryId).toBe('custom');
    expect(JSON.stringify(next.messages[0])).toContain('aGVsbG8=');
    expect(next.records.map((item) => item.entryId)).toContain('edit');
    expect(next.records[0]?.branchIndex).toBeGreaterThan(next.messages[0]!.branchIndex);
    expect(JSON.stringify(next.records)).toContain('context_edit');
    const rest = snapshot.readRange({ cursor: next.cursor!, limit: 1 });
    expect(rest.messages.map((item) => item.entryId)).toEqual(['failed-call', 'failed-result']);
    const last = snapshot.readRange({ cursor: rest.cursor!, limit: 1 });
    expect(last.messages[0]?.toolCalls).toEqual([{ id: 'pending-id', result: 'absentInSnapshot' }]);
    expect(last.cursor).toBeUndefined();
    const orderedPages = [second, next, rest, last];
    const positions = orderedPages.flatMap((page) => [...page.messages, ...page.records].map((item) => item.branchIndex).sort((a, b) => a - b));
    expect(positions).toEqual(Array.from({ length: positions.length }, (_, index) => positions[0]! + index));
    expect(snapshot.readRange({ cursor: second.cursor!, limit: 1 }).pageRange).toEqual(next.pageRange);
    const editOnly = snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'edit', endEntryId: 'edit' }, limit: 1 });
    expect(editOnly.records[0]?.entryId).toBe('edit');
    expect(editOnly.messages).toEqual([]);
    expect(() => snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'edit', endEntryId: 'u' }, limit: 1 })).toThrow();
    expect(() => snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'unknown', endEntryId: 'u' }, limit: 1 })).toThrow();
    expect(() => snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'u', endEntryId: 'u' }, limit: 0 })).toThrow();
  });

  it('expands transitively across intersecting call/result intervals', async () => {
    await writeTranscript([
      user('u', null), assistant('a', 'u', [call('x', 'one')]),
      assistant('b', 'a', [call('y', 'two')]), result('rx', 'b', 'x'),
      result('ry', 'rx', 'y'), user('end', 'ry'),
    ]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    const page = snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'rx', endEntryId: 'rx' }, limit: 1 });
    expect(page.actualRange).toEqual({ startEntryId: 'a', endEntryId: 'ry' });
    expect(page.messages.map((item) => item.entryId)).toEqual(['a', 'b', 'rx', 'ry']);
    expect(page.cursor).toBeUndefined();
  });

  it('matches sequential ID reuse and distinguishes missing, orphan and duplicate results', async () => {
    await writeTranscript([
      user('u', null), result('orphan', 'u', 'orphan-id'),
      assistant('a1', 'orphan', [call('same', 'report_session_state', { statusLine: 'first', workUnitStart: true })]),
      result('r1', 'a1', 'same'),
      assistant('a2', 'r1', [call('same', 'report_session_state', { statusLine: 'second', workUnitStart: true })]),
      result('r2', 'a2', 'same'), result('duplicate', 'r2', 'same'),
      assistant('a3', 'duplicate', [call('same', 'report_session_state', { statusLine: 'pending', workUnitStart: true })]),
    ]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    expect(snapshot.listWorkUnits().map((unit) => [unit.startEntryId, unit.statusLine])).toEqual([['r1', 'first'], ['r2', 'second']]);
    const page = snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'u', endEntryId: 'a3' }, limit: 100 });
    const items = new Map(page.messages.map((item) => [item.entryId, item]));
    expect(items.get('a1')?.toolCalls).toEqual([{ id: 'same', result: 'present' }]);
    expect(items.get('a2')?.toolCalls).toEqual([{ id: 'same', result: 'present' }]);
    expect(items.get('a3')?.toolCalls).toEqual([{ id: 'same', result: 'absentInSnapshot' }]);
    expect(items.get('orphan')?.toolResult).toEqual({ id: 'orphan-id', status: 'orphanResult' });
    expect(items.get('duplicate')?.toolResult).toEqual({ id: 'same', status: 'duplicateResult' });
    expect(page.diagnostics).toEqual([
      { kind: 'orphanResult', toolCallId: 'orphan-id', entryId: 'orphan' },
      { kind: 'duplicateResult', toolCallId: 'same', entryId: 'duplicate' },
    ]);
    const pair = snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'r2', endEntryId: 'r2' }, limit: 1 });
    expect(pair.actualRange).toEqual({ startEntryId: 'a2', endEntryId: 'r2' });
  });

  it('reports ambiguity without guessing after later results and preserves all candidates and intersections', async () => {
    await writeTranscript([
      user('u', null),
      assistant('previous', 'u', [call('same', 'report_session_state', { statusLine: 'previous', workUnitStart: true })]),
      result('previous-result', 'previous', 'same'),
      assistant('a', 'previous-result', [call('same', 'report_session_state', { statusLine: 'one', workUnitStart: true }), call('same', 'report_session_state', { statusLine: 'two', workUnitStart: true })]),
      result('r1', 'a', 'same'),
      assistant('b', 'r1', [call('other', 'read'), call('same', 'read')]),
      result('r2', 'b', 'same'), result('other-result', 'r2', 'other'),
      user('end', 'other-result'),
    ]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    expect(() => snapshot.listWorkUnits()).toThrow(PiTranscriptAmbiguousToolCallError);
    try { snapshot.listWorkUnits(); } catch (error) {
      expect((error as PiTranscriptAmbiguousToolCallError).toolCallIds).toEqual(['same']);
    }
    expect(() => snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: 'previous-result' }, limit: 1 })).toThrow('same');
    const page = snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'r1', endEntryId: 'r1' }, limit: 1 });
    expect(page.logicalRange).toEqual({ startEntryId: 'r1', endEntryId: 'r1' });
    expect(page.actualRange).toEqual({ startEntryId: 'previous', endEntryId: 'other-result' });
    expect(page.messages.map((item) => item.entryId)).toEqual(['previous', 'previous-result', 'a', 'r1', 'b', 'r2', 'other-result']);
    expect(page.cursor).toBeUndefined();
    expect(page.messages[0]?.toolCalls).toEqual([{ id: 'same', result: 'ambiguous' }]);
    expect(page.messages.find((item) => item.entryId === 'a')?.toolCalls).toEqual([
      { id: 'same', result: 'ambiguous' }, { id: 'same', result: 'ambiguous' },
    ]);
    expect(page.messages.find((item) => item.entryId === 'r1')?.toolResult).toEqual({ id: 'same', status: 'ambiguous' });
    expect(page.messages.find((item) => item.entryId === 'r2')?.toolResult).toEqual({ id: 'same', status: 'ambiguous' });
    expect(page.diagnostics).toEqual([
      { kind: 'ambiguous', toolCallId: 'same', entryId: 'r1' },
      { kind: 'ambiguous', toolCallId: 'same', entryId: 'r2' },
    ]);
  });

  it('pins the captured branch and rejects a cursor from another snapshot', async () => {
    await writeTranscript([user('u', null), user('abandoned', 'u'), user('active', 'u'), user('last', 'active')]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    expect(snapshot.listWorkUnits()).toEqual([]);
    const first = snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'u', endEntryId: 'last' }, limit: 1 });
    expect(first.cursor).toBeDefined();
    expect(() => snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'abandoned', endEntryId: 'last' }, limit: 1 })).toThrow();
    await appendFile(file, JSON.stringify(user('appended', 'last')) + '\n');
    const next = snapshot.readRange({ cursor: first.cursor!, limit: 1 });
    expect(next.messages.map((entry) => entry.entryId)).toEqual(['active']);
    const newer = await openPiTranscriptHistorySnapshot(input);
    expect(() => newer.readRange({ cursor: first.cursor!, limit: 1 })).toThrow('cursor');
    expect(() => snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'appended', endEntryId: 'appended' }, limit: 1 })).toThrow();
    const changed = snapshot.listWorkUnits();
    changed.push({ startEntryId: 'fake', endEntryId: 'fake', startedAt: TIME, statusLine: 'fake', messageCount: 1 });
    next.messages[0]!.entry.id = 'changed';
    expect(snapshot.listWorkUnits()).toEqual([]);
    expect(snapshot.readRange({ cursor: first.cursor!, limit: 1 }).messages[0]?.entry.id).toBe('active');
  });

  it('uses the actual report tool result contract for success and failure', async () => {
    const tool = toPiCodingAgentTools(createReportSessionStateTool({
      onReport: async (statusLine) => { if (statusLine === 'fail') throw new Error('write failed'); },
    }))[0]!;
    const success = await tool.execute('ok', { statusLine: 'ok', workUnitStart: true }, undefined, undefined, undefined as never);
    await expect(tool.execute('bad', { statusLine: 'fail', workUnitStart: true }, undefined, undefined, undefined as never)).rejects.toThrow('write failed');
    await writeTranscript([
      user('u', null),
      assistant('a', 'u', [call('ok', 'report_session_state', { statusLine: 'ok', workUnitStart: true }), call('bad', 'report_session_state', { statusLine: 'fail', workUnitStart: true })]),
      message('success', 'a', { role: 'toolResult', toolCallId: 'ok', toolName: 'report_session_state', ...success, isError: false, timestamp: 1 }),
      result('failure', 'success', 'bad', true),
    ]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    expect(snapshot.listWorkUnits().map((unit) => unit.startEntryId)).toEqual(['success']);
    const page = snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: 'success' }, limit: 1 });
    expect(page.messages.map((item) => item.entryId)).toEqual(['a', 'success', 'failure']);
    expect(JSON.stringify(page)).toContain('statusLine: ok');
  });

  it('returns valid snapshots or reports an observed concurrent append', async () => {
    await writeTranscript([user('u', null)]);
    const code = `
      const fs = require('node:fs'); let n = 0;
      process.stdout.write('ready\\n');
      setInterval(() => {
        const line = JSON.stringify({ type: 'custom', id: 'n' + (++n), parentId: null, timestamp: '${TIME}', customType: 'writer', data: {} }) + '\\n';
        fs.appendFileSync(process.argv[1], line.slice(0, 12));
        setTimeout(() => fs.appendFileSync(process.argv[1], line.slice(12)), 1);
      }, 8);
    `;
    const child = spawn(process.execPath, ['-e', code, file], { stdio: 'pipe' });
    try {
      const lines = createInterface({ input: child.stdout });
      await new Promise<void>((resolve, reject) => {
        lines.once('line', () => resolve());
        child.once('error', reject);
        child.once('exit', (status) => reject(new Error(`writer exited: ${status}`)));
      });
      lines.close();
      let success = 0;
      for (let i = 0; i < 25; i++) {
        try {
          const snapshot = await openPiTranscriptHistorySnapshot(input);
          expect(snapshot.listWorkUnits()).toEqual([]);
          success++;
        } catch (error) {
          expect((error as Error).constructor.name).toBe('PiTranscriptValidationError');
        }
        await new Promise((resolve) => setTimeout(resolve, 3));
      }
      expect(success).toBeGreaterThan(0);
    } finally {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await exited;
    }
  });

  it('does not treat malformed arguments or an unknown result state as success', async () => {
    const unknown = result('unknown', 'a', 'unknown');
    delete (unknown.message as Entry).isError;
    await writeTranscript([
      user('u', null),
      assistant('a', 'u', [
        call('unknown', 'report_session_state', { statusLine: 'unknown', workUnitStart: true }),
        call('invalid', 'report_session_state', { statusLine: '   ', workUnitStart: true }),
        call('wrong-flag', 'report_session_state', { statusLine: 'bad flag', workUnitStart: 'true' }),
      ]),
      unknown, result('invalid', 'unknown', 'invalid'), result('flag', 'invalid', 'wrong-flag'),
    ]);
    const snapshot = await openPiTranscriptHistorySnapshot(input);
    expect(snapshot.listWorkUnits()).toEqual([]);
    expect(snapshot.readRange({ selection: { kind: 'entries', startEntryId: 'u', endEntryId: 'flag' }, limit: 1 }).messages).toHaveLength(1);
  });

  it('reads a workspace v1 transcript with stable migrated IDs without altering the source', async () => {
    const url = 'workspace://history';
    const workspaceFile = join(piConductorSessionDir({ cwd: root, issueUrl: url }), 'history.jsonl');
    await mkdir(join(workspaceFile, '..'), { recursive: true });
    const source = [JSON.stringify({ type: 'session', id: 'history', cwd: root }), JSON.stringify({ type: 'message', message: { role: 'user', content: 'legacy', timestamp: 1 } })].join('\n') + '\n';
    await writeFile(workspaceFile, source);
    const workspaceInput = { ...input, issueUrl: url };
    const first = await openPiTranscriptHistorySnapshot(workspaceInput);
    expect(first.listWorkUnits()).toEqual([]);
    const second = await openPiTranscriptHistorySnapshot(workspaceInput);
    // Obtain the stable ID from the committed migration through the existing snapshot API.
    const { readPiTranscriptSnapshot } = await import('./pi-transcript-snapshot.js');
    const raw = await readPiTranscriptSnapshot(workspaceInput);
    const id = JSON.parse(raw!.contents.toString().trim().split('\n')[1]!).id as string;
    const selection = { kind: 'entries' as const, startEntryId: id, endEntryId: id };
    expect(first.readRange({ selection, limit: 1 })).toEqual(second.readRange({ selection, limit: 1 }));
    expect(await readFile(workspaceFile, 'utf8')).toBe(source);
  });
});
