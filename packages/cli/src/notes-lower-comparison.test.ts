import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

// #1350: 明示実行: ENSEMBLE_NOTES_LOWER_PROBE=1 pnpm --filter @agents-ensemble/cli exec vitest run src/notes-lower-comparison.test.ts
// Lean との比較・対象外・再現手順は Issue に記録する。通常の Vitest だけでは照合しない。
const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const scratch = fileURLToPath(new URL('../../../.tmp/', import.meta.url));

type Memo = { id: string; body: string; archived: boolean };
type ReadView = { note: { id: string; summary: string; archived: boolean }; memos: Memo[] };
type Page = { total: number; items: Array<{ id: string; summary: string; archived: boolean; latestMemoPreview: string }> };

let root = '';
afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

it.skipIf(process.env.ENSEMBLE_NOTES_LOWER_PROBE !== '1')('observes a shared notes history through CLI and conductor tools for lower comparison', async () => {
  const { createWorkspaceNotesTools } = await import('@agents-ensemble/core');
  await mkdir(scratch, { recursive: true });
  root = await mkdtemp(join(scratch, 'notes-lower-'));
  vi.stubEnv('HOME', root);
  if (process.platform === 'win32') vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const slugKey = 'notes-trial';
  const tools = createWorkspaceNotesTools({ repoRoot: root, slugKey });
  const events: Array<{ step: string; value: unknown }> = [];
  const bindings = new Map<string, string>();

  function bind(id: string, logicalId: string): void {
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(0);
    // 重複を「同じ論理 ID」として吸収せず、比較不能として止める。
    if (bindings.has(id)) throw new Error(`Generated IDs are not distinct: ${logicalId}`);
    bindings.set(id, logicalId);
  }
  function label(id: string): string {
    // 未知の ID は固定値に潰さず、生の値を残して不一致にする。
    return bindings.get(id) ?? `UNMAPPED:${id}`;
  }
  function memo(m: Memo) {
    return { id: label(m.id), body: m.body, archived: m.archived };
  }
  function read(v: ReadView) {
    return { note: { id: label(v.note.id), summary: v.note.summary, archived: v.note.archived }, memos: v.memos.map(memo) };
  }
  function page(v: Page) {
    return { total: v.total, items: v.items.map((item) => ({
      id: label(item.id), summary: item.summary, archived: item.archived, latestMemoPreview: item.latestMemoPreview,
    })) };
  }
  function record(step: string, value: unknown) { events.push({ step, value }); }
  function run(args: string[], input?: string) {
    const env = { ...process.env };
    delete env.ENSEMBLE_WORKSPACE_SLUG;
    delete env.ENSEMBLE_WORKSPACE_REPO_ROOT;
    delete env.ENSEMBLE_WORKSPACE_CONDUCTOR_CWD;
    return spawnSync(process.execPath, [cli, 'notes', ...args, '--repo-root', root, '--slug', slugKey, '--json'], {
      cwd: root, env, input, encoding: 'utf8',
    });
  }
  function cliJson<T>(args: string[], input?: string): T {
    const result = run(args, input);
    if (result.error || result.status !== 0) throw new Error(`CLI ${args[0]}: ${result.error ?? result.stderr}`);
    return JSON.parse(result.stdout) as T;
  }
  async function toolJson<T>(name: string, args: Parameters<typeof tools[string]['execute']>[0]): Promise<T> {
    const result = await tools[name]!.execute(args);
    if (result.content.length !== 1 || result.content[0]?.type !== 'text') throw new Error(`Unexpected ${name} result`);
    return JSON.parse(result.content[0].text) as T;
  }
  function archiveResult(value: { ok: boolean }) {
    // 非 true を成功に丸めない。
    return { outcome: value.ok === true ? 'accepted' : `unexpected-ok:${String(value.ok)}` };
  }

  const emptySummary = await tools.create_note!.execute({ summary: ' ' }).then(
    () => 'unexpected-accepted',
    (error: unknown) => error instanceof Error && error.message === 'Note summary is required.'
      ? 'rejected' : `unexpected-error:${String(error)}`,
  );
  record('empty-summary', { outcome: emptySummary, list: page(cliJson<Page>(['list'])) });

  const created = await toolJson<{ noteId: string; summary: string }>('create_note', { summary: 'Investigation' });
  bind(created.noteId, 'N');
  const noteId = created.noteId;
  record('create-tool', { outcome: 'accepted', noteId: label(created.noteId), summary: created.summary });

  const badMemo = run(['push', '--note', noteId], ' ');
  const blankOutcome = badMemo.status === 2 && badMemo.stdout === '' && badMemo.stderr.includes('Memo body must be non-empty')
    ? 'rejected' : `unexpected-exit:${String(badMemo.status)}:${badMemo.stderr}`;
  record('empty-memo', { outcome: blankOutcome, read: read(await toolJson<ReadView>('read_note', { noteId })) });

  const first = cliJson<Memo>(['push', '--note', noteId], 'A');
  bind(first.id, 'M1');
  record('push-cli', { outcome: 'accepted', memo: memo(first) });
  const second = await toolJson<{ memoId: string; noteId: string }>('push_memo', { noteId, body: 'B' });
  bind(second.memoId, 'M2');
  record('push-tool', { outcome: 'accepted', noteId: label(second.noteId), memoId: label(second.memoId) });

  record('latest-cli', read(cliJson<ReadView>(['show', noteId])));
  record('list-tool', page(await toolJson<Page>('list_notes', {})));
  record('archive-memo-cli', archiveResult(cliJson<{ ok: boolean }>(['archive-memo', '--note', noteId, '--memo', second.memoId])));
  record('latest-after-memo-tool', read(await toolJson<ReadView>('read_note', { noteId })));
  record('history-active-cli', read(cliJson<ReadView>(['show', noteId, '--history', '--offset', '0', '--limit', '20'])));
  record('history-all-tool', read(await toolJson<ReadView>('read_note', { noteId, includeHistory: true, includeArchived: true, historyOffset: 0, historyLimit: 20 })));
  record('history-page-cli', read(cliJson<ReadView>(['show', noteId, '--history', '--include-archived', '--offset', '1', '--limit', '1'])));
  record('list-after-memo-tool', page(await toolJson<Page>('list_notes', { includeArchived: true })));
  record('archive-note-tool', archiveResult(await toolJson<{ ok: boolean }>('archive_note', { noteId, archived: true })));
  record('list-hidden-cli', page(cliJson<Page>(['list'])));
  record('list-included-tool', page(await toolJson<Page>('list_notes', { includeArchived: true })));
  record('read-archived-cli', read(cliJson<ReadView>(['show', noteId])));
  record('restore-note-cli', archiveResult(cliJson<{ ok: boolean }>(['archive', noteId, '--archived', 'false'])));
  record('restore-memo-tool', archiveResult(await toolJson<{ ok: boolean }>('archive_memo', { noteId, memoId: second.memoId, archived: false })));
  record('latest-restored-cli', read(cliJson<ReadView>(['show', noteId])));
  record('list-restored-tool', page(await toolJson<Page>('list_notes', {})));
  record('history-restored-tool', read(await toolJson<ReadView>('read_note', { noteId, includeHistory: true, historyOffset: 0, historyLimit: 20 })));

  // これは観測の取得と fixture の確認であり、Lean との照合ではない。
  expect(events).toHaveLength(22);
  console.log(`NOTES_TS_TRACE=${JSON.stringify(events)}`);
}, 60000);
