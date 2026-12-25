import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  runSessionTimelineCommand,
  type SessionTimelineCommandOptions,
} from './session-timeline-command.js';
import { resolveEnsemblePaths } from '@agents-ensemble/core/operator-runtime';
import type {
  WorkerSessionFailure,
  WorkerSessionGeneration,
  SessionResumeStore,
} from '@agents-ensemble/core/operator-runtime';
import {
  copyCursorAcpStoreFixture,
  CURSOR_ACP_FIXTURE_CWD,
  CURSOR_ACP_FIXTURE_SESSION_ID,
  hasCursorAcpSqliteSupport,
  readCursorAcpStoreFixtureIdentity,
  writeCursorAcpSessionMetadataFixture,
  writeCursorAcpWorkerSessionFixture,
} from '../../core/test/fixtures/cursor-acp-worker-session.js';

const PI_HISTORY_ENTRY_TYPE = 'agents-ensemble/conductor-message-history/v1';
const ISSUE_URL = 'https://github.com/otolab/agents-ensemble/issues/653';
const ISSUE_NUMBER = 653;
const WORKER_PI_SESSION_ID = 'pi-acp-worker-fixture-session';
const WORKER_PI_CWD = '/tmp/pi-acp-worker-fixture';
const WORKER_CODEX_SESSION_ID = '019a4b21-9c0e-7a44-b9ad-6a8df4fa7720';
const WORKER_CODEX_CWD = '/tmp/codex-acp-worker-fixture';
const WORKER_CODEX_FILENAME_TIMESTAMP = '2026-11-09T14-03-00';
const WORKER_CURSOR_SESSION_ID = CURSOR_ACP_FIXTURE_SESSION_ID;
const WORKER_CURSOR_CWD = CURSOR_ACP_FIXTURE_CWD;
const CODEX_MODEL_PROVIDER_DIGEST_SECRET = 'a'.repeat(64);
const ACP_MODEL_CONFIG_DIGEST_SECRET = 'b'.repeat(64);
const itWithCursorSqlite = (await hasCursorAcpSqliteSupport()) ? it : it.skip;

describe('ensemble session commands', () => {
  let tempRoot = '';
  let repoRoot = '';
  let userRoot = '';
  let homeRoot = '';
  let conductorAgentId = '';
  let conductorCwd = '';

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-session-cli-'));
    repoRoot = join(tempRoot, 'repository');
    userRoot = join(tempRoot, 'user-ensemble');
    homeRoot = join(tempRoot, 'home');
    conductorAgentId = 'session-fixture-653';
    conductorCwd = join(tempRoot, 'conductor');
    await mkdir(repoRoot, { recursive: true });
    await mkdir(homeRoot, { recursive: true });
    await mkdir(conductorCwd, { recursive: true });
    await writeResumeStore();
    await writeRelatedYaml();
    await writePiHistory();
  });

  afterEach(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    tempRoot = '';
    repoRoot = '';
    userRoot = '';
    homeRoot = '';
    conductorCwd = '';
  });

  // Eleven CLI processes make this slower on parallel CI runners.
  it('guides workspace discovery in run and session help', () => {
    expect(runCliExact(['run', '--help']).stdout).toContain('workspace://<slug>');
    for (const command of [['list'], ['show'], ['export'], ['messages'], ['work-units'], ['compactions'], ['transcript'], ['workers', 'generations'], ['workers', 'messages'], ['timeline']]) {
      const help = runCliExact(['session', ...command, '--help']);
      expect(help.status, command.join(' ')).toBe(0);
      expect(help.stdout, command.join(' ')).toContain('workspace://<slug>');
    }
  }, 120_000);

  it('registers list, show, and messages as read-only CLI commands', () => {
    const result = runCli(['session', '--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('list');
    expect(result.stdout).toContain('show');
    expect(result.stdout).toContain('messages');
    expect(result.stdout).toContain('workers');
    expect(result.stdout).toContain('export');
    expect(result.stdout).toContain('without starting an agent');
  });

  it('requires an explicit repository scope for id-based session reads', () => {
    const missingScope = runCliExact([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
    ]);
    expect(missingScope.status).toBe(1);
    expect(missingScope.stderr).toContain(
      'pass --github-repo or --issue-url',
    );

    const conflictingScope = runCliExact([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--github-repo',
      'other/repository',
      '--issue-url',
      ISSUE_URL,
    ]);
    expect(conflictingScope.status).toBe(1);
    expect(conflictingScope.stderr).toContain(
      'refer to different GitHub repositories',
    );
  });

  it('documents raw session export options and its secret warning', () => {
    const result = runCli(['session', 'export', '--help']);

    expect(result.status).toBe(0);
    const help = result.stdout.replace(/\s+/gu, ' ');
    expect(help).toContain('--output <dir>');
    expect(help).toContain('--include-tool-calls');
    expect(help).toContain('--summary <path>');
    expect(help).toContain('--harness-log <path>');
    expect(help).toContain('may contain secrets');
  });

  it('reads Pi work units and a multi-page range without leaking unusable cursors', async () => {
    await writeWorkUnitHistory();
    const list = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot, '--json']);
    expect(list.status).toBe(0);
    const units = JSON.parse(list.stdout).workUnits;
    expect(units.map((unit: { startEntryId: string; statusLine: string }) => [unit.startEntryId, unit.statusLine])).toEqual([
      ['r1', 'first'], ['r2', 'second'],
    ]);

    const one = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--work-unit', 'r2', '--limit', '1', '--json']);
    expect(one.status).toBe(0);
    const first = JSON.parse(one.stdout);
    expect(first.logicalRange).toEqual({ startEntryId: 'r2', endEntryId: 'last' });
    expect(first.actualRange).toEqual({ startEntryId: 'a2', endEntryId: 'last' });
    expect(first.messages.map((item: { entryId: string }) => item.entryId)).toEqual(['a2', 'r2']);
    expect(first.messages.length).toBeGreaterThan(1); // call/result soft limit
    expect(first.hasMore).toBe(true);
    expect(first.complete).toBe(false);
    expect(first).not.toHaveProperty('cursor');

    const all = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--work-unit', 'r2', '--all-pages', '--page-size', '1', '--json']);
    expect(all.status).toBe(0);
    const pages = all.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.map((page: { page: number }) => page.page)).toEqual(pages.map((_: unknown, index: number) => index + 1));
    expect(pages.slice(0, -1).every((page: { hasMore: boolean; complete: boolean }) => page.hasMore && !page.complete)).toBe(true);
    expect(pages.at(-1)).toMatchObject({ hasMore: false, complete: true });
    expect(pages.every((page: object) => !('cursor' in page))).toBe(true);
    const items = pages.flatMap((page: { messages: Array<{ entryId: string; branchIndex: number }>; records: Array<{ entryId: string; branchIndex: number }> }) => [...page.messages, ...page.records].sort((a, b) => a.branchIndex - b.branchIndex));
    expect(items.map((item: { entryId: string }) => item.entryId)).toEqual(['a2', 'r2', 'edit', 'last']);
    expect(new Set(items.map((item: { branchIndex: number }) => item.branchIndex)).size).toBe(items.length);
    expect(pages[0].messages[0].toolCalls).toEqual([{ id: 'two', result: 'present' }]);
    expect(JSON.stringify(pages)).toContain('context_edit');
    expect(JSON.stringify(pages)).toContain('fixture-secret');

    const entries = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--start', 'u', '--end', 'last', '--all-pages', '--page-size', '2', '--json']);
    expect(entries.status).toBe(0);
    const rangePages = entries.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(rangePages[0].logicalRange).toEqual({ startEntryId: 'u', endEntryId: 'last' });
    expect(rangePages.at(-1).complete).toBe(true);
    const firstUnit = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--work-unit', 'r1', '--all-pages', '--json']);
    const firstUnitPages = firstUnit.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(firstUnitPages[0].actualRange).toEqual({ startEntryId: 'a1', endEntryId: 'r2' });
    expect(firstUnitPages.flatMap((page: { messages: Array<{ entryId: string }> }) => page.messages.map((item) => item.entryId))).toContain('a2');
  }, 30_000);

  it.each([
    ['no range', []],
    ['start without end', ['--start', 'u']],
    ['work unit with end', ['--work-unit', 'r1', '--end', 'last']],
    ['zero limit', ['--work-unit', 'r1', '--limit', '0']],
    ['non-integer limit', ['--work-unit', 'r1', '--limit', '1e2']],
    ['all pages with limit', ['--work-unit', 'r1', '--all-pages', '--limit', '1']],
    ['page size without all pages', ['--work-unit', 'r1', '--page-size', '1']],
    ['zero page size', ['--work-unit', 'r1', '--all-pages', '--page-size', '0']],
    ['reversed range', ['--start', 'last', '--end', 'u']],
    ['missing start entry', ['--start', 'missing', '--end', 'last']],
    ['missing work unit', ['--work-unit', 'missing']],
  ])('transcript validation: rejects %s', async (_name, args) => {
    await writeWorkUnitHistory();
    const base = ['session', 'transcript', conductorAgentId, '--repo-root', repoRoot];
    const result = runCli([...base, ...args]);
    expect(result.status, args.join(' ')).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toBe('');
  }, 30_000);

  it('transcript validation: requires explicit scope', async () => {
    await writeWorkUnitHistory();
    const base = ['session', 'transcript', conductorAgentId, '--repo-root', repoRoot];
    const noScope = runCliExact([...base, '--work-unit', 'r1']);
    expect(noScope.status).toBe(1);
    expect(noScope.stderr).toContain('pass --github-repo or --issue-url');
  }, 30_000);

  it('transcript validation: rejects conflicting scope', async () => {
    await writeWorkUnitHistory();
    const base = ['session', 'transcript', conductorAgentId, '--repo-root', repoRoot];
    const wrongScope = runCliExact([...base, '--work-unit', 'r1', '--github-repo', 'other/repo', '--issue-url', ISSUE_URL]);
    expect(wrongScope.status).toBe(1);
    expect(wrongScope.stderr).toContain('refer to different GitHub repositories');
  }, 30_000);

  it('transcript validation: documents help', async () => {
    await writeWorkUnitHistory();
    const help = runCli(['session', 'transcript', '--help']);
    expect(help.stdout).toContain('JSONL');
    expect(help.stdout).toContain('may contain secrets');
    expect(help.stdout.replace(/\s+/gu, ' ')).toContain('not live follow or resumable');
  }, 30_000);

  it('handles legacy history, ambiguous calls and unsupported or missing Pi transcripts', async () => {
    const empty = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot, '--json']);
    expect(empty.status).toBe(0);
    expect(JSON.parse(empty.stdout).workUnits).toEqual([]);
    await writeWorkUnitHistory({ ambiguous: true });
    const list = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot, '--json']);
    expect(list.status).toBe(1);
    expect(list.stderr).toContain('Ambiguous');
    const byUnit = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--work-unit', 'r1', '--json']);
    expect(byUnit.status).toBe(1);
    const byEntry = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--start', 'u', '--end', 'last', '--all-pages', '--json']);
    expect(byEntry.status).toBe(0);
    expect(JSON.stringify(JSON.parse(byEntry.stdout.trim().split('\n')[0]!))).toContain('ambiguous');
    await writeWorkUnitHistory({ noBoundaries: true });
    const noUnits = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot, '--json']);
    expect(JSON.parse(noUnits.stdout).workUnits).toEqual([]);
    const oldRange = runCli(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--start', 'u', '--end', 'last', '--json']);
    expect(oldRange.status).toBe(0);
    expect(JSON.parse(oldRange.stdout).complete).toBe(true);
    await writeResumeStore({ conductorBackend: 'cursor' });
    const unsupported = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot]);
    expect(unsupported.status).toBe(1);
    expect(unsupported.stderr).toContain('backend cursor');
    await writeResumeStore();
    const dir = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot }).canonicalPiSessionsDir(ISSUE_URL);
    await rm(dir, { recursive: true, force: true });
    const missing = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('missing or unreadable');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${conductorAgentId}.jsonl`), '{invalid\n');
    const corrupt = runCli(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot]);
    expect(corrupt.status).toBe(1);
    expect(corrupt.stdout).toBe('');
  }, 30_000);

  it('reads work units for an explicitly scoped workspace session', async () => {
    const workspace = 'workspace://history';
    await writeResumeStore({ issueUrl: workspace });
    await writeWorkUnitHistory({ issueUrl: workspace });
    const result = runCliExact(['session', 'work-units', conductorAgentId, '--repo-root', repoRoot, '--issue-url', workspace, '--json']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).workUnits.map((unit: { startEntryId: string }) => unit.startEntryId)).toEqual(['r1', 'r2']);
    const range = runCliExact(['session', 'transcript', conductorAgentId, '--repo-root', repoRoot, '--issue-url', workspace, '--work-unit', 'r2', '--json']);
    expect(range.status).toBe(0);
    expect(JSON.parse(range.stdout).complete).toBe(true);
  });

  it('discovers workspace history, compactions and raw entries across the active branch', async () => {
    const workspace = 'workspace://history';
    await writeResumeStore({ issueUrl: workspace });
    await writeMixedWorkspaceHistory(workspace);
    const run = runCliExact(['run', 'list', '--repo-root', repoRoot]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`history\t`);
    expect(run.stdout).toContain(conductorAgentId);
    const list = runCliExact(['session', 'list', '--repo-root', repoRoot, '--issue-url', workspace, '--json']);
    expect(list.status).toBe(0);
    expect(JSON.parse(list.stdout).sessions.map((s: { conductorAgentId: string }) => s.conductorAgentId)).toEqual([conductorAgentId]);
    const unscoped = runCliExact(['session', 'list', '--repo-root', repoRoot, '--json']);
    expect(JSON.parse(unscoped.stdout).sessions.map((s: { issueUrl: string }) => s.issueUrl)).not.toContain(workspace);
    const repoOnly = runCliExact(['session', 'list', '--repo-root', repoRoot, '--github-repo', 'otolab/agents-ensemble', '--json']);
    expect(repoOnly.status).toBe(0);
    expect(JSON.parse(repoOnly.stdout).sessions.map((s: { issueUrl: string }) => s.issueUrl)).not.toContain(workspace);
    const scope = ['--repo-root', repoRoot, '--issue-url', workspace];
    const units = runCliExact(['session', 'work-units', conductorAgentId, ...scope, '--json']);
    expect(units.status).toBe(0);
    expect(JSON.parse(units.stdout).workUnits.map((u: { startEntryId: string; endEntryId: string; messageCount: number }) => [u.startEntryId, u.endEntryId, u.messageCount]))
      .toEqual([['r1', 'a2', 4], ['r2', 'last', 2]]);
    const unitText = runCliExact(['session', 'work-units', conductorAgentId, ...scope]);
    expect(unitText.stdout).toContain('4 messages (message + custom_message)');
    const compactions = runCliExact(['session', 'compactions', conductorAgentId, ...scope, '--json']);
    expect(compactions.status).toBe(0);
    const found = JSON.parse(compactions.stdout).compactions;
    expect(found).toEqual([
      { entryId: 'c0', timestamp: '2027-01-01T00:00:00.000Z', firstEntryId: 'u', previousEntryId: 'u' },
      { entryId: 'c1', timestamp: '2027-01-01T00:00:00.000Z', firstEntryId: 'u', previousEntryId: 'custom' },
    ]);
    const text = runCliExact(['session', 'compactions', conductorAgentId, ...scope]);
    expect(text.stdout).toContain('c0');
    expect(text.stdout).toContain('c1');
    expect(text.stdout).toContain('first=u  previous=u');
    expect(text.stdout).not.toContain('dead-compaction');
    const read = (start: string, end: string) => runCliExact(['session', 'transcript', conductorAgentId, ...scope, '--start', start, '--end', end, '--all-pages', '--page-size', '1', '--json']);
    const compaction = read(found[0].entryId, found[0].entryId);
    expect(compaction.status).toBe(0);
    expect(JSON.parse(compaction.stdout).records[0].entry.summary).toBe('first summary');
    const original = read(found[0].firstEntryId, found[0].previousEntryId);
    expect(original.status).toBe(0);
    expect(JSON.stringify(JSON.parse(original.stdout).messages)).toContain('original before compaction');
    const raw = read(found[1].firstEntryId, found[1].entryId);
    expect(raw.status).toBe(0);
    const pages = raw.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.at(-1).complete).toBe(true);
    const items = pages.flatMap((p: { messages: object[]; records: object[] }) => [...p.messages, ...p.records]);
    expect(JSON.stringify(items)).toContain('original before compaction');
    expect(JSON.stringify(items)).not.toContain('dead-compaction');
    expect(JSON.stringify(items)).toContain('custom_message');
    expect(JSON.stringify(items)).toContain('custom');
    expect(JSON.stringify(items)).toContain('compaction');
    const bundle = join(tempRoot, 'workspace-bundle');
    const exported = runCliExact(['session', 'export', conductorAgentId, ...scope, '--output', bundle, '--json']);
    expect(exported.status).toBe(0);
    expect(JSON.parse(await readFile(join(bundle, 'session', 'usage.json'), 'utf8')).status).toBe('unsupported');
    expect(await readFile(join(bundle, 'conductor', 'pi-transcript.jsonl'), 'utf8')).toContain('original before compaction');
    const missing = runCliExact(['session', 'compactions', conductorAgentId, '--repo-root', repoRoot]);
    expect(missing.status).toBe(1);
    const wrong = runCliExact(['session', 'compactions', conductorAgentId, '--repo-root', repoRoot, '--github-repo', 'otolab/agents-ensemble', '--issue-url', workspace]);
    expect(wrong.status).toBe(1);
    await writeWorkUnitHistory();
    const empty = runCli(['session', 'compactions', conductorAgentId, '--repo-root', repoRoot, '--json']);
    expect(JSON.parse(empty.stdout).compactions).toEqual([]);
    expect(runCli(['session', 'compactions', conductorAgentId, '--repo-root', repoRoot]).stdout).toContain('compaction はありません');
    await writeResumeStore({ conductorBackend: 'cursor' });
    const unsupported = runCli(['session', 'compactions', conductorAgentId, '--repo-root', repoRoot]);
    expect(unsupported.status).toBe(1);
    expect(unsupported.stderr).toContain('backend cursor');
    await writeResumeStore();
    await writeMixedWorkspaceHistory(ISSUE_URL);
    const issue = runCli(['session', 'compactions', conductorAgentId, '--repo-root', repoRoot, '--json']);
    expect(issue.status).toBe(0);
    expect(JSON.parse(issue.stdout).compactions.map((c: { entryId: string }) => c.entryId)).toEqual(['c0', 'c1']);
  }, 90_000);

  it('exports a worktree Pi transcript and Codex worker history with one command', async () => {
    conductorAgentId = 'session-export-cli-worktree-fixture';
    conductorCwd = join(
      repoRoot,
      '.ensemble',
      'worktrees',
      'issue-672',
    );
    await mkdir(conductorCwd, { recursive: true });
    const entries = Array.from({ length: 101 }, (_, index) => ({
      sendCount: index + 1,
      dispatchSource: 'operator',
      completedAt: 1_800_000_000_000 + index,
      inbound: `turn-${String(index).padStart(3, '0')}-inbound`,
      response: `turn-${index}-response`,
    }));
    await writeResumeStore({
      preset: 'codex',
      acpCwd: WORKER_CODEX_CWD,
      acpSessionId: WORKER_CODEX_SESSION_ID,
    });
    await writeRelatedYaml();
    await writePiHistory(entries);
    await writeCodexAcpWorkerHistory();

    const outputDirectory = join(tempRoot, 'session-bundle');
    const result = runCli(
      [
        'session',
        'export',
        conductorAgentId,
        '--repo-root',
        repoRoot,
        '--issue-url',
        ISSUE_URL,
        '--output',
        outputDirectory,
        '--json',
      ],
      { CODEX_HOME: join(homeRoot, '.codex') },
    );

    expect(result.status).toBe(0);
    const exported = JSON.parse(result.stdout);
    expect(exported.status).toBe('complete');
    expect(exported.manifest.session).toMatchObject({
      conductorAgentId,
      repoRoot,
      conductorCwd,
      backend: 'pi',
      workers: [
        {
          name: 'implementer',
          preset: 'codex',
          acpCwd: WORKER_CODEX_CWD,
        },
      ],
    });
    const piTranscript = await readFile(
      join(outputDirectory, 'conductor/pi-transcript.jsonl'),
      'utf8',
    );
    expect(piTranscript).toContain('turn-000-inbound');
    expect(piTranscript).toContain('turn-100-inbound');

    const workerBundlePath =
      exported.manifest.session.workers[0].bundlePath;
    const workerHistory = JSON.parse(
      await readFile(join(outputDirectory, workerBundlePath), 'utf8'),
    );
    expect(workerHistory).toMatchObject({
      status: 'supported',
      worker: 'implementer',
      sourceFiles: expect.arrayContaining([
        expect.stringContaining('rollout-'),
      ]),
    });
    expect(workerHistory.messages.length).toBeGreaterThan(0);
  });

  it('documents the timeline inputs and raw diagnostic output', () => {
    const result = runCli(['session', 'timeline', '--help']);

    expect(result.status).toBe(0);
    const help = result.stdout.replace(/\s+/gu, ' ');
    expect(help).toContain('--summary <path>');
    expect(help).toContain('--harness-log <path>');
    expect(help).toContain('may contain secrets');
  });

  it('shows the Issue 650 reconnect gap without inventing a transcript pair', async () => {
    const { summaryPath, harnessLogPath } = await writeReconnectGapFixture();

    const result = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--summary',
      summaryPath,
      '--harness-log',
      harnessLogPath,
      '--json',
    ]);

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.sources).toMatchObject({
      providerHistory: {
        status: 'available',
        backend: 'pi',
        count: 2,
        hasMore: false,
      },
      sessionSummary: { status: 'available', path: summaryPath },
      harnessLog: {
        status: 'available',
        path: harnessLogPath,
        recognizedEventCount: 3,
      },
      sessionLogEvents: { status: 'not-persisted' },
      sendCorrelation: {
        status: 'available',
        basis:
          'Pi sendCount strictly inside a Date.now-derived SessionSummary window; boundaries excluded as ambiguous; assumes non-overlapping processes and a stable wall clock',
      },
    });
    expect(output.sendTimeline).toMatchObject([
      {
        sendCount: 98,
        providerPairStatus: 'available',
        providerMessages: [
          {
            dispatchSource: 'worker:implementer',
            inbound:
              'Continue the diagnosis after implementer completed.',
            text: 'Inspecting the saved provider history around the failed send.',
          },
        ],
      },
      {
        sendCount: 99,
        providerPairStatus: 'not-found',
        providerMessages: [],
        harnessEvents: [
          {
            kind: 'conductor.send',
            line: 2,
            status: 'error\\u202e\\u2066',
          },
          {
            kind: 'conductor.transport.reconnect',
            line: 3,
            status: 'attempt',
            previousSendCountInLog: 99,
          },
          {
            kind: 'conductor.transport.reconnect',
            line: 4,
            status: 'succeeded',
            previousSendCountInLog: 99,
          },
        ],
        summary: {
          sendCount: 99,
          lastRunStatus: 'error\\u202e\\u2066',
        },
      },
    ]);
    expect(output.gaps).toMatchObject([
      {
        missingFromSendCount: 99,
        missingThroughSendCount: 99,
        evidence: expect.arrayContaining([
          'harness log line 2: send #99 status=error\\u202e\\u2066',
          'harness log line 3: transport reconnect attempt',
          'SessionSummary: send #99 status=error\\u202e\\u2066',
        ]),
        explanation: expect.stringContaining(
          'raw transcript に未対応 entry があるか',
        ),
      },
    ]);
    expect(output.uncorrelatedProviderMessages).toMatchObject([
      {
        sendCount: 99,
        inbound: 'A send #99 from the previous harness process.',
        text: 'Previous process response; not part of this run.',
      },
    ]);

    const text = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--summary',
      summaryPath,
      '--harness-log',
      harnessLogPath,
    ]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('send #98');
    expect(text.stdout).toContain('send #99');
    expect(text.stdout).toContain(
      'conductor.send n=99 status=error\\u202e\\u2066',
    );
    expect(text.stdout).toContain('lastRunStatus=error\\u202e\\u2066');
    expect(text.stdout).not.toContain('\u202e');
    expect(text.stdout).not.toContain('\u2066');
    expect(text.stdout).toContain(
      'conductor.transport.reconnect status=succeeded',
    );
    expect(text.stdout).toContain(
      'provider history: send #99 に対応する inbound / response pair は見つかりません。',
    );
    expect(text.stdout).toContain(
      '今回の run と send 番号を照合していない provider history:',
    );
    expect(text.stdout).toContain('sendCount=99');
    expect(text.stdout).toContain('raw transcript に未対応 entry があるか');
  });

  it('shows the Issue 650 reconnect gap without optional summary sources', async () => {
    const { harnessLogPath } = await writeReconnectGapFixture();

    const withoutOptionalSources = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--json',
    ]);
    expect(withoutOptionalSources.status).toBe(0);
    const withoutSummary = JSON.parse(withoutOptionalSources.stdout);
    expect(withoutSummary.sources).toMatchObject({
      sessionSummary: { status: 'not-provided' },
      harnessLog: { status: 'not-provided' },
      sessionLogEvents: { status: 'not-persisted' },
      sendCorrelation: {
        status: 'unavailable',
        reason: expect.stringContaining('run ごとに再利用'),
      },
    });
    expect(withoutSummary.sendTimeline).toEqual([]);
    expect(withoutSummary.uncorrelatedProviderMessages).toHaveLength(2);

    const logWithoutSummary = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--harness-log',
      harnessLogPath,
      '--json',
    ]);
    expect(logWithoutSummary.status).toBe(0);
    const unboundedLog = JSON.parse(logWithoutSummary.stdout);
    expect(unboundedLog.sendTimeline).toMatchObject([
      {
        sendCount: 99,
        providerPairStatus: 'not-correlatable',
        providerMessages: [],
        harnessEvents: [
          {
            kind: 'conductor.send',
            status: 'error\\u202e\\u2066',
          },
          { kind: 'conductor.transport.reconnect', status: 'attempt' },
          { kind: 'conductor.transport.reconnect', status: 'succeeded' },
        ],
      },
    ]);
    expect(unboundedLog.gaps).toEqual([]);
  });

  it('keeps Pi history on SessionSummary boundaries uncorrelated in JSON and text', async () => {
    conductorAgentId = 'session-fixture-655-boundaries';
    await writeResumeStore();
    const startedAt = 1_800_000_100_000;
    const durationMs = 1_000;
    const endedAt = startedAt + durationMs;
    const summaryPath = join(tempRoot, 'session-summary.json');
    await writePiHistory([
      {
        sendCount: 1,
        dispatchSource: 'worker:reviewer',
        completedAt: startedAt,
        inbound: 'Prior run entry at the resumed run start boundary.',
        response: 'Prior run response at the start boundary.',
      },
      {
        sendCount: 1,
        dispatchSource: 'operator',
        completedAt: startedAt + 1,
        inbound: 'Current run entry inside the summary window.',
        response: 'Current run response inside the summary window.',
      },
      {
        sendCount: 1,
        dispatchSource: 'worker:implementer',
        completedAt: endedAt,
        inbound: 'Following run entry at the previous run end boundary.',
        response: 'Following run response at the end boundary.',
      },
    ]);
    await writeFile(
      summaryPath,
      `${JSON.stringify({
        agentId: conductorAgentId,
        issueUrl: ISSUE_URL,
        repoRoot,
        startedAt,
        durationMs,
        sendCount: 1,
        lastRunStatus: 'finished',
      })}\n`,
      'utf8',
    );

    const json = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--summary',
      summaryPath,
      '--json',
    ]);

    expect(json.status).toBe(0);
    const output = JSON.parse(json.stdout);
    expect(output.sources.sendCorrelation).toMatchObject({
      status: 'available',
      basis:
        'Pi sendCount strictly inside a Date.now-derived SessionSummary window; boundaries excluded as ambiguous; assumes non-overlapping processes and a stable wall clock',
    });
    expect(output.sendTimeline).toMatchObject([
      {
        sendCount: 1,
        providerPairStatus: 'available',
        providerMessages: [
          {
            inbound: 'Current run entry inside the summary window.',
            text: 'Current run response inside the summary window.',
          },
        ],
      },
    ]);
    expect(output.uncorrelatedProviderMessages).toMatchObject([
      {
        at: startedAt,
        sendCount: 1,
        inbound: 'Prior run entry at the resumed run start boundary.',
      },
      {
        at: endedAt,
        sendCount: 1,
        inbound: 'Following run entry at the previous run end boundary.',
      },
    ]);
    expect(output.gaps).toEqual([]);

    const text = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--summary',
      summaryPath,
    ]);

    expect(text.status).toBe(0);
    expect(text.stdout).toContain(
      'send 番号の照合: Pi sendCount で照合（境界は除外。process の重複がなく、システム時計が安定している前提）',
    );
    const [timelineText, uncorrelatedText] = text.stdout.split(
      '今回の run と send 番号を照合していない provider history:',
    );
    expect(timelineText).toContain(
      'Current run entry inside the summary window.',
    );
    expect(timelineText).not.toContain('Prior run entry at the resumed run');
    expect(timelineText).not.toContain('Following run entry at the previous run');
    expect(uncorrelatedText).toContain(
      'Prior run entry at the resumed run start boundary.',
    );
    expect(uncorrelatedText).toContain(
      'Following run entry at the previous run end boundary.',
    );
  });

  it('reports missing provider, summary, and harness log sources explicitly', async () => {
    await rm(
      resolveEnsemblePaths({
        repoRoot,
        userEnsembleRoot: userRoot,
      }).legacyHashPiSessionsDir,
      { recursive: true, force: true },
    );
    await rm(
      resolveEnsemblePaths({
        repoRoot,
        userEnsembleRoot: userRoot,
      }).canonicalPiSessionsDir(ISSUE_URL),
      { recursive: true, force: true },
    );
    const result = runCli([
      'session',
      'timeline',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--summary',
      join(tempRoot, 'missing-summary.json'),
      '--harness-log',
      join(tempRoot, 'missing-harness.log'),
      '--json',
    ]);

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.sources).toMatchObject({
      providerHistory: {
        status: 'unavailable',
        backend: 'pi',
        reason: expect.stringContaining('Provider history is unavailable'),
      },
      sessionSummary: {
        status: 'unavailable',
        reason: expect.stringContaining('ENOENT'),
      },
      harnessLog: {
        status: 'unavailable',
        reason: expect.stringContaining('ENOENT'),
      },
      sessionLogEvents: { status: 'not-persisted' },
      sendCorrelation: { status: 'unavailable' },
    });
    expect(output.sendTimeline).toEqual([]);
    expect(output.gaps).toEqual([]);
  });

  it('uses summaries from both clones after a resume updates the Store and export', async () => {
    const fixturePath = fileURLToPath(
      new URL('../test/fixtures/session-716-clone-runs.json', import.meta.url),
    );
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      conductorAgentId: string;
      issueUrl: string;
      runs: Array<{
        clone: string;
        repoRoot: string;
        startedAt: number;
        durationMs: number;
        sendCount: number;
        lastRunStatus: string;
        providerEntry: {
          sendCount: number;
          dispatchSource: string;
          completedAt: number;
          inbound: string;
          response: string;
        };
      }>;
    };
    const cloneRoots = new Map(
      fixture.runs.map((run) => [run.clone, join(tempRoot, run.repoRoot)]),
    );
    const cloneARoot = cloneRoots.get('A')!;
    const cloneBRoot = cloneRoots.get('B')!;
    repoRoot = cloneBRoot;
    conductorAgentId = fixture.conductorAgentId;
    conductorCwd = join(cloneBRoot, '.ensemble', 'worktrees', 'issue-716');
    await Promise.all(
      [cloneARoot, conductorCwd].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );

    // This is the Store state after clone B resumes and flushes the session.
    await writeResumeStore({ issueUrl: fixture.issueUrl });
    await writePiHistory(
      fixture.runs.map((run) => run.providerEntry),
      fixture.issueUrl,
    );

    const summaryPaths = new Map<string, string>();
    for (const run of fixture.runs) {
      const summaryPath = join(
        tempRoot,
        `session-summary-clone-${run.clone}.json`,
      );
      await writeFile(
        summaryPath,
        `${JSON.stringify({
          agentId: fixture.conductorAgentId,
          issueUrl: fixture.issueUrl,
          repoRoot: cloneRoots.get(run.clone),
          startedAt: run.startedAt,
          durationMs: run.durationMs,
          sendCount: run.sendCount,
          lastRunStatus: run.lastRunStatus,
        })}\n`,
        'utf8',
      );
      summaryPaths.set(run.clone, summaryPath);
    }

    const bundlePath = join(tempRoot, 'session-bundle-clone-a');
    const exportResult = runCli([
      'session',
      'export',
      conductorAgentId,
      '--repo-root',
      cloneBRoot,
      '--issue-url',
      fixture.issueUrl,
      '--output',
      bundlePath,
      '--summary',
      summaryPaths.get('A')!,
      '--json',
    ]);
    expect(exportResult.status).toBe(0);
    const exportedSummaryPath = join(
      bundlePath,
      'inputs',
      'session-summary.json',
    );
    expect(await readFile(exportedSummaryPath, 'utf8')).toBe(
      await readFile(summaryPaths.get('A')!, 'utf8'),
    );

    for (const run of fixture.runs) {
      const otherRun = fixture.runs.find(
        (candidate) => candidate.clone !== run.clone,
      )!;
      const summaryPath =
        run.clone === 'A'
          ? exportedSummaryPath
          : summaryPaths.get(run.clone)!;
      let stdout: string;
      if (run.clone === 'A') {
        const result = runCli([
          'session',
          'timeline',
          conductorAgentId,
          '--repo-root',
          cloneBRoot,
          '--issue-url',
          fixture.issueUrl,
          '--summary',
          summaryPath,
          '--json',
        ]);
        expect(result.status).toBe(0);
        stdout = result.stdout;
      } else {
        const result = await runTimelineInProcess(conductorAgentId, {
          repoRoot: cloneBRoot,
          issueUrl: fixture.issueUrl,
          summary: summaryPath,
          json: true,
        });
        expect(result.didExit).toBe(false);
        expect(result.errors).toEqual([]);
        expect(result.output).toHaveLength(1);
        stdout = result.output[0];
      }
      const output = JSON.parse(stdout);
      expect(output.session.repoRoot).toBe(cloneBRoot);
      expect(output.sources.sessionSummary).toMatchObject({
        status: 'available',
        path: summaryPath,
      });
      expect(output.sources.sendCorrelation.status).toBe('available');
      expect(output.sendTimeline).toMatchObject([
        {
          sendCount: run.sendCount,
          providerPairStatus: 'available',
          providerMessages: [
            {
              inbound: run.providerEntry.inbound,
              text: run.providerEntry.response,
            },
          ],
          summary: { startedAt: run.startedAt },
        },
      ]);
      expect(output.sendTimeline).toHaveLength(1);
      expect(output.uncorrelatedProviderMessages).toMatchObject([
        {
          sendCount: otherRun.providerEntry.sendCount,
          inbound: otherRun.providerEntry.inbound,
          text: otherRun.providerEntry.response,
        },
      ]);
      expect(output.gaps).toEqual([]);

      if (run.clone === 'A') {
        expect(output.sources.sessionSummary.repoRootMismatch).toEqual({
          summaryRepoRoot: cloneARoot,
          storedSessionRepoRoot: cloneBRoot,
        });

        const text = runCli([
          'session',
          'timeline',
          conductorAgentId,
          '--repo-root',
          cloneBRoot,
          '--issue-url',
          fixture.issueUrl,
          '--summary',
          summaryPath,
        ]);
        expect(text.status).toBe(0);
        expect(text.stdout).toContain(
          'clone 間の実行 context 差として許容しました',
        );
      } else {
        expect(output.sources.sessionSummary).not.toHaveProperty(
          'repoRootMismatch',
        );
      }
    }
  });

  it('marks malformed and invalid SessionSummary sources unavailable in JSON and text', async () => {
    const baseSummary = {
      agentId: conductorAgentId,
      issueUrl: ISSUE_URL,
      repoRoot,
      sendCount: 1,
      lastRunStatus: 'finished',
    };
    const invalidSummaries = [
      {
        name: 'malformed',
        content: '{"agentId":',
        reason: '有効な JSON ではありません。',
      },
      {
        name: 'wrong-agent-id',
        content: JSON.stringify({
          ...baseSummary,
          agentId: 'another-session',
          startedAt: 1_800_000_000_000,
          durationMs: 100,
        }),
        reason:
          'SessionSummary の agentId が指定した session と一致しません。',
      },
      {
        name: 'wrong-issue-url',
        content: JSON.stringify({
          ...baseSummary,
          issueUrl: 'https://github.com/otolab/agents-ensemble/issues/715',
          startedAt: 1_800_000_000_000,
          durationMs: 100,
        }),
        reason: 'SessionSummary の issueUrl が保存 session と一致しません。',
      },
      {
        name: 'invalid-repo-root-format',
        content: JSON.stringify({
          ...baseSummary,
          repoRoot: 42,
          startedAt: 1_800_000_000_000,
          durationMs: 100,
        }),
        reason: 'SessionSummary の repoRoot は文字列である必要があります。',
      },
      {
        name: 'negative-duration',
        content: JSON.stringify({
          ...baseSummary,
          startedAt: 1_800_000_000_000,
          durationMs: -1,
        }),
        reason:
          'SessionSummary の durationMs が負のため、開始後の時間窓として解釈できません。',
      },
      {
        name: 'unrepresentable-duration',
        content: JSON.stringify({
          ...baseSummary,
          startedAt: 0,
          durationMs: 1e100,
        }),
        reason:
          'SessionSummary の durationMs はミリ秒精度を保てる安全な整数ではありません。',
      },
      {
        name: 'fractional-started-at',
        content: JSON.stringify({
          ...baseSummary,
          startedAt: 1_800_000_000_000.5,
          durationMs: 100,
        }),
        reason:
          'SessionSummary の startedAt は Date.now() で表せる整数の Unix epoch ms ではありません。',
      },
      {
        name: 'unrepresentable-end',
        content: JSON.stringify({
          ...baseSummary,
          startedAt: 8_640_000_000_000_000,
          durationMs: 1,
        }),
        reason:
          'SessionSummary の時間窓終端 startedAt + durationMs は Date.now() で表せる整数の Unix epoch ms ではありません。',
      },
    ];

    for (const invalidSummary of invalidSummaries) {
      const summaryPath = join(
        tempRoot,
        `session-summary-${invalidSummary.name}.json`,
      );
      await writeFile(summaryPath, `${invalidSummary.content}\n`, 'utf8');

      const assertJson = (stdout: string) => {
        const output = JSON.parse(stdout);
        expect(output.sources.sessionSummary).toMatchObject({
          status: 'unavailable',
          path: summaryPath,
          reason: invalidSummary.reason,
        });
        expect(output.sources.sendCorrelation).toMatchObject({
          status: 'unavailable',
          reason:
            'Pi sendCount は run ごとに再利用されます。対象 run の有効な時間窓を示す SessionSummary がないため provider history と照合しません。',
        });
        expect(output.sessionSummary).toBeNull();
        expect(output.sendTimeline).toEqual([]);
        expect(output.uncorrelatedProviderMessages).toMatchObject([
          {
            sendCount: 1,
            inbound: 'Local fixture inbound api_key=fixture-api-key-653',
          },
        ]);
      };
      const assertText = (stdout: string) => {
        expect(stdout).toContain(
          `SessionSummary: 読取不能: ${invalidSummary.reason}`,
        );
        expect(stdout).toContain(
          'send 番号の照合: Pi sendCount は run ごとに再利用されます。対象 run の有効な時間窓を示す SessionSummary がないため provider history と照合しません。',
        );
        expect(stdout).toContain(
          '今回の run と send 番号を照合していない provider history:',
        );
        const [timelineText, uncorrelatedText] = stdout.split(
          '今回の run と send 番号を照合していない provider history:',
        );
        expect(timelineText).not.toContain(
          'Local fixture inbound api_key=fixture-api-key-653',
        );
        expect(uncorrelatedText).toContain(
          'Local fixture inbound api_key=fixture-api-key-653',
        );
      };

      const options = {
        repoRoot,
        githubRepo: 'otolab/agents-ensemble',
        summary: summaryPath,
      };
      const json = await runTimelineInProcess(conductorAgentId, { ...options, json: true });
      expect(json.didExit).toBe(false);
      expect(json.errors).toEqual([]);
      expect(json.output).toHaveLength(1);
      assertJson(json.output[0]);

      const text = await runTimelineInProcess(conductorAgentId, options);
      expect(text.didExit).toBe(false);
      expect(text.errors).toEqual([]);
      expect(text.output).toHaveLength(1);
      assertText(text.output[0]);

      // Keep both formats as real CLI observations for two representative fixtures.
      if (invalidSummary.name === 'malformed' || invalidSummary.name === 'unrepresentable-end') {
        const args = ['session', 'timeline', conductorAgentId, '--repo-root', repoRoot, '--summary', summaryPath];
        const cliJson = runCli([...args, '--json']);
        expect(cliJson.status).toBe(0);
        assertJson(cliJson.stdout);
        const cliText = runCli(args);
        expect(cliText.status).toBe(0);
        assertText(cliText.stdout);
      }
    }
  }, 60_000);

  it('marks malformed and invalid SessionSummary sources unavailable: action exits on a missing session', async () => {
    const missingId = 'missing-timeline-session';
    const result = await runTimelineInProcess(missingId, {
      repoRoot,
      githubRepo: 'otolab/agents-ensemble',
    });

    expect(result.didExit).toBe(true);
    expect(result.exitCode).toBe(1);
    expect(result.output).toEqual([]);
    expect(result.errors).toEqual([`No saved session found for ${missingId}.`]);
  });

  it('marks malformed and invalid SessionSummary sources unavailable: CLI exits on a missing session', () => {
    const missingId = 'missing-timeline-session';
    const result = runCli(['session', 'timeline', missingId, '--repo-root', repoRoot]);

    expect(result.status).toBe(1);
    expect(result.signal).toBeNull();
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(`No saved session found for ${missingId}.`);
  });

  it('warns that messages prints raw provider history which may contain secrets', () => {
    const result = runCli(['session', 'messages', '--help']);

    expect(result.status).toBe(0);
    const help = result.stdout.replace(/\s+/gu, ' ');
    expect(help).toContain('raw saved conductor provider history');
    expect(help).toContain('may contain secrets');
  });

  it('documents the worker messages options and raw transcript warning', () => {
    const result = runCli(['session', 'workers', 'messages', '--help']);

    expect(result.status).toBe(0);
    const help = result.stdout.replace(/\s+/gu, ' ');
    expect(help).toContain('--worker <name>');
    expect(help).toContain('--json');
    expect(help).toContain('currently Pi, Codex, and Cursor');
    expect(help).toContain('may contain secrets');
  });

  it('lists and filters local session fixtures without exposing stored secrets', async () => {
    const secondAgentId = 'session-fixture-654';
    const secondIssueUrl =
      'https://github.com/otolab/agents-ensemble/issues/654';
    const paths = resolveEnsemblePaths({
      repoRoot,
      userEnsembleRoot: userRoot,
    });
    const secondPath = paths.canonicalSessionResumeStorePath(
      secondIssueUrl,
      secondAgentId,
    );
    await mkdir(dirname(secondPath), { recursive: true });
    await writeFile(
      secondPath,
      `${JSON.stringify({
        version: 1,
        conductorAgentId: secondAgentId,
        issueUrl: secondIssueUrl,
        repoRoot: join(tempRoot, 'another-clone'),
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        updatedAt: 1_800_000_000_010,
      })}\n`,
      'utf8',
    );

    const result = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
      '--json',
    ]);

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output).toMatchObject({
      repoRoot,
      total: 1,
      sessions: [
        {
          conductorAgentId,
          issueUrl: ISSUE_URL,
          conductorBackend: 'pi',
          lifecycle: 'closed',
          harnessPhase: 'close',
          workers: ['implementer'],
          workerSummaries: [],
        },
      ],
    });
    expect(result.stdout).not.toContain('SESSION_ENV_SECRET');
    expect(result.stdout).not.toContain('ACP_SESSION_SECRET');

    const legacyText = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
    ]);
    expect(legacyText.status).toBe(0);
    expect(legacyText.stdout).toContain('workers: implementer');
    expect(legacyText.stdout).not.toContain('worker の保存済み失敗履歴');

    const firstPage = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--github-repo',
      'otolab/agents-ensemble',
      '--limit',
      '1',
      '--json',
    ]);
    expect(firstPage.status).toBe(0);
    const firstPageResult = JSON.parse(firstPage.stdout);
    expect(firstPageResult.total).toBe(2);
    expect(firstPageResult.sessions).toHaveLength(1);
    expect(firstPageResult.nextCursor).toBeDefined();
    const secondPage = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--github-repo',
      'otolab/agents-ensemble',
      '--limit',
      '1',
      '--cursor',
      firstPageResult.nextCursor,
      '--json',
    ]);
    expect(secondPage.status).toBe(0);
    expect(JSON.parse(secondPage.stdout).sessions).toMatchObject([
      { conductorAgentId: secondAgentId, issueUrl: secondIssueUrl },
    ]);

    const unmatched = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      'https://github.com/otolab/agents-ensemble/issues/1',
      '--json',
    ]);
    expect(unmatched.status).toBe(0);
    expect(JSON.parse(unmatched.stdout).total).toBe(0);
  }, 60_000);

  it('lists the latest saved worker failure without merging its ID with current state', async () => {
    const latestReason = `provider rejected request: ${'additional diagnostic context '.repeat(8)}`;
    const failures: WorkerSessionFailure[] = [
      {
        scope: 'worker',
        acpSessionId: 'older-failed-acp-id',
        restartSessionId: 'current-acp-id',
        stage: 'restart',
        error: 'older failure',
        failedAt: 1_800_000_000_020,
      },
      {
        scope: 'recreate',
        acpSessionId: 'failed-candidate-acp-id',
        restartSessionId: 'current-acp-id',
        stage: 'recreate',
        error: latestReason,
        failedAt: 1_800_000_000_030,
      },
    ];
    await writeResumeStore({
      acpSessionId: 'current-acp-id',
      failures,
    });

    const jsonResult = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
      '--json',
    ]);
    expect(jsonResult.status).toBe(0);
    const session = JSON.parse(jsonResult.stdout).sessions[0];
    expect(session.workers).toEqual(['implementer']);
    expect(session.workerSummaries).toEqual([
      {
        worker: 'implementer',
        currentSessionId: 'current-acp-id',
        failureCount: 2,
        latestFailure: failures[1],
      },
    ]);

    const textResult = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
    ]);
    expect(textResult.status).toBe(0);
    expect(textResult.stdout).toContain('worker の保存済み失敗履歴:');
    expect(textResult.stdout).toContain('保存済み 2 件（最新:');
    expect(textResult.stdout).toContain('recreate/recreate）');
    expect(textResult.stdout).toContain(
      'current / restart 対象 ID: current-acp-id',
    );
    expect(textResult.stdout).toContain(
      '失敗記録の ACP session ID（restart 対象は current ID で判定）: failed-candidate-acp-id',
    );
    expect(textResult.stdout).toContain(
      '失敗時の restart 対象 ID: current-acp-id',
    );
    expect(textResult.stdout).toContain(
      `理由: ${Array.from(latestReason).slice(0, 160).join('')}…`,
    );
    expect(textResult.stdout).not.toContain(latestReason);
    expect(textResult.stdout).not.toContain('older failure');

    const shown = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
      '--json',
    ]);
    expect(shown.status).toBe(0);
    expect(JSON.parse(shown.stdout).workerSessions[0].failures).toEqual(
      failures,
    );
  });

  it('shows process diagnostics while keeping the debug tail out of list summaries', async () => {
    await writeResumeStore({
      acpSessionId: null,
      diagnostics: [{
        attemptId: 'dfbe6951-3f1a-4eed-90cb-251c3d537034', observedAt: 10, identity: 'external', outcome: 'exit', exitCode: 12, signal: null,
        stderr: { state: 'complete', truncated: false, tail: 'masked-debug-tail' },
      }],
    });
    const args = ['--repo-root', repoRoot, '--issue-url', ISSUE_URL];
    const list = runCli(['session', 'list', ...args, '--json']);
    expect(list.status).toBe(0);
    expect(list.stdout).not.toContain('masked-debug-tail');
    const text = runCli(['session', 'show', conductorAgentId, ...args]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('external exit code=12');
    expect(text.stdout).toContain('masked-debug-tail');
    const json = runCli(['session', 'show', conductorAgentId, ...args, '--json']);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout).workerSessions[0].processDiagnostics[0].stderr.tail).toBe('masked-debug-tail');
  });

  it('keeps a trace-only candidate separate from the restartable current ID', async () => {
    const traceOnlyFailure: WorkerSessionFailure = {
      scope: 'worker',
      acpSessionId: 'trace-only-candidate-id',
      stage: 'attach',
      error: 'initial attach failed',
      failedAt: 1_800_000_000_030,
    };
    await writeResumeStore({
      acpSessionId: null,
      failures: [traceOnlyFailure],
    });

    const jsonResult = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
      '--json',
    ]);
    expect(jsonResult.status).toBe(0);
    const session = JSON.parse(jsonResult.stdout).sessions[0];
    expect(session).toMatchObject({
      workers: ['implementer'],
      workerSummaries: [
        {
          worker: 'implementer',
          currentSessionId: null,
          failureCount: 1,
          latestFailure: traceOnlyFailure,
        },
      ],
    });
    expect(session.workerSummaries[0].latestFailure).not.toHaveProperty(
      'restartSessionId',
    );

    const textResult = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--issue-url',
      ISSUE_URL,
    ]);
    expect(textResult.status).toBe(0);
    expect(textResult.stdout).toContain('worker の保存済み失敗履歴:');
    expect(textResult.stdout).toContain(
      'current / restart 対象 ID: なし（未確定）',
    );
    expect(textResult.stdout).toContain(
      '失敗記録の ACP session ID（restart 対象は current ID で判定）: trace-only-candidate-id',
    );
    expect(textResult.stdout).toContain('失敗時の restart 対象 ID: 記録なし');
  });

  it.each(['before', 'after'] as const)(
    'does not list observed worker failure events as saved history for the %s-rename Store snapshot',
    async (failurePoint) => {
      const candidateId = `uncertain-first-session-${failurePoint}`;
      const failureReason =
        'configuration rejected; failure history save outcome is unknown';
      const currentSessionId = failurePoint === 'after' ? candidateId : null;
      await writeResumeStore({ acpSessionId: currentSessionId });

      // Mirrors the worker.failed event and harness.warning captured by the real
      // uncertain-save seam in conductor-session.test.ts. SessionLogger events
      // are best effort; this observed log is not a durable failure-history source.
      const paths = resolveEnsemblePaths({
        repoRoot,
        userEnsembleRoot: userRoot,
      });
      const resumeStorePath = paths.canonicalSessionResumeStorePath(
        ISSUE_URL,
        conductorAgentId,
      );
      const observedEvents = [
        {
          type: 'worker.failed',
          failure: {
            workerId: 'implementer-worker',
            name: 'implementer',
            kind: 'implementer',
            issueUrl: ISSUE_URL,
            scope: 'worker',
            failureStage: 'attach',
            acpSessionId: candidateId,
            error: failureReason,
            failedAt: 1_800_000_000_020,
          },
        },
        {
          type: 'harness.warning',
          message:
            `worker implementer の failure history を SessionResumeStore に保存できませんでした。` +
            `保存結果が不明な場合は既存の保護を維持し、以後の上書きは行いません。` +
            `failure log は best effort です。 error=${failureReason}`,
        },
      ];
      const observedLogPath = join(
        dirname(resumeStorePath),
        'observed-worker-events.jsonl',
      );
      await writeFile(
        observedLogPath,
        `${observedEvents.map((event) => JSON.stringify(event)).join('\n')}\n`,
      );

      const observedLog = await readFile(observedLogPath, 'utf8');
      expect(observedLog).toContain('worker.failed');
      expect(observedLog).toContain('harness.warning');
      expect(observedLog).toContain(candidateId);
      expect(observedLog).toContain(failureReason);
      const savedStore = JSON.parse(await readFile(resumeStorePath, 'utf8'));
      expect(savedStore.workerFailures).toBeUndefined();
      expect(savedStore.workers.implementer?.acpSessionId).toBe(
        currentSessionId ?? undefined,
      );

      const jsonResult = runCli([
        'session',
        'list',
        '--repo-root',
        repoRoot,
        '--issue-url',
        ISSUE_URL,
        '--json',
      ]);
      expect(jsonResult.status).toBe(0);
      expect(JSON.parse(jsonResult.stdout).sessions[0].workerSummaries).toEqual(
        [],
      );
      expect(jsonResult.stdout).not.toContain(candidateId);
      expect(jsonResult.stdout).not.toContain(failureReason);
      expect(jsonResult.stdout).not.toContain('失敗履歴');
      expect(jsonResult.stdout).not.toContain('保存済み');
      expect(jsonResult.stdout).not.toContain('保存結果が不明');

      const textResult = runCli([
        'session',
        'list',
        '--repo-root',
        repoRoot,
        '--issue-url',
        ISSUE_URL,
      ]);
      expect(textResult.status).toBe(0);
      expect(textResult.stdout).not.toContain(candidateId);
      expect(textResult.stdout).not.toContain(failureReason);
      expect(textResult.stdout).not.toContain('失敗履歴');
      expect(textResult.stdout).not.toContain('保存結果が不明');
      expect(textResult.stdout).not.toContain('保存済み');
    },
  );

  it('lists and reads canonical session data from another clone', async () => {
    const otherClone = join(tempRoot, 'other-clone');
    await mkdir(otherClone, { recursive: true });
    const listed = runCli([
      'session',
      'list',
      '--repo-root',
      otherClone,
      '--github-repo',
      'otolab/agents-ensemble',
      '--json',
    ]);
    expect(listed.status).toBe(0);
    expect(JSON.parse(listed.stdout).sessions).toMatchObject([
      {
        conductorAgentId,
        issueUrl: ISSUE_URL,
        location: 'canonical-slug',
      },
    ]);

    const shown = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      otherClone,
      '--github-repo',
      'otolab/agents-ensemble',
      '--json',
    ]);
    expect(shown.status).toBe(0);
    expect(JSON.parse(shown.stdout).session.conductorAgentId).toBe(
      conductorAgentId,
    );

    const messages = runCli([
      'session',
      'messages',
      conductorAgentId,
      '--repo-root',
      otherClone,
      '--issue-url',
      ISSUE_URL,
      '--json',
    ]);
    expect(messages.status).toBe(0);
    expect(JSON.parse(messages.stdout).messages).toHaveLength(1);

    await writeResumeStore({
      preset: 'pi',
      acpCwd: WORKER_PI_CWD,
      acpSessionId: WORKER_PI_SESSION_ID,
      piRuntime: 'builtin',
    });
    await writePiAcpWorkerHistory({ runtime: 'builtin' });
    const workerMessages = runCli([
      'session',
      'workers',
      'messages',
      conductorAgentId,
      '--worker',
      'implementer',
      '--repo-root',
      otherClone,
      '--github-repo',
      'otolab/agents-ensemble',
      '--json',
    ]);
    expect(workerMessages.status).toBe(0);
    expect(JSON.parse(workerMessages.stdout)).toMatchObject({
      status: 'supported',
      worker: 'implementer',
    });
  });

  it('shows and lists a session after migration from another clone', async () => {
    const migratedAgentId = 'session-migrated-from-another-clone';
    const migratedIssueUrl =
      'https://github.com/otolab/agents-ensemble/issues/698';
    const oldRepoRoot = join(tempRoot, 'old-clone');
    await mkdir(oldRepoRoot, { recursive: true });
    const init = spawnSync('git', ['init', '--quiet', repoRoot], {
      encoding: 'utf8',
    });
    expect(init.status).toBe(0);
    const remote = spawnSync(
      'git',
      [
        '-C',
        repoRoot,
        'remote',
        'add',
        'origin',
        'git@github.com:otolab/agents-ensemble.git',
      ],
      { encoding: 'utf8' },
    );
    expect(remote.status).toBe(0);

    const oldPaths = resolveEnsemblePaths({
      repoRoot: oldRepoRoot,
      userEnsembleRoot: userRoot,
    });
    const sourcePath = oldPaths.legacyHashSessionResumeStorePath(migratedAgentId);
    await mkdir(dirname(sourcePath), { recursive: true });
    await writeFile(
      sourcePath,
      `${JSON.stringify({
        version: 1,
        conductorAgentId: migratedAgentId,
        issueUrl: migratedIssueUrl,
        repoRoot: oldRepoRoot,
        profile: { workers: [] },
        openQuestions: [],
        sequence: 0,
        workers: {},
        updatedAt: 1_800_000_000_698,
      }, null, 2)}\n`,
      'utf8',
    );

    const migrationScript = fileURLToPath(
      new URL(
        '../../../scripts/migrate-project-ensemble-runtime-to-user.mjs',
        import.meta.url,
      ),
    );
    const manifestPath = join(tempRoot, 'migration-manifest.json');
    const migration = spawnSync(
      process.execPath,
      [
        migrationScript,
        '--user-root',
        userRoot,
        '--manifest',
        manifestPath,
        '--apply',
      ],
      { encoding: 'utf8' },
    );
    expect(migration.status).toBe(0, migration.stderr);

    const slugStorePath = join(
      userRoot,
      'sessions',
      'github.com',
      'otolab',
      'agents-ensemble',
      `${migratedAgentId}.json`,
    );
    const migratedStore = JSON.parse(await readFile(slugStorePath, 'utf8'));
    expect(migratedStore.repoRoot).toBe(oldRepoRoot);
    expect(await readFile(sourcePath, 'utf8')).toContain(migratedAgentId);

    const show = runCli([
      'session',
      'show',
      migratedAgentId,
      '--repo-root',
      repoRoot,
      '--github-repo',
      'otolab/agents-ensemble',
      '--json',
    ]);
    expect(show.status).toBe(0);
    expect(JSON.parse(show.stdout)).toMatchObject({
      repoRoot,
      session: {
        conductorAgentId: migratedAgentId,
        issueUrl: migratedIssueUrl,
        location: 'canonical-slug',
      },
      paths: { sessionResumeStore: slugStorePath },
    });

    const list = runCli([
      'session',
      'list',
      '--repo-root',
      repoRoot,
      '--json',
    ]);
    expect(list.status).toBe(0);
    expect(JSON.parse(list.stdout).sessions).toContainEqual(
      expect.objectContaining({
        conductorAgentId: migratedAgentId,
        issueUrl: migratedIssueUrl,
        location: 'canonical-slug',
      }),
    );
  });

  it('shows current and historical worker session IDs without exposing free-text values', async () => {
    await writeResumeStore({
      acpSessionId: 'tracked-current-session',
      generations: [
        {
          acpSessionId: 'tracked-original-session',
          nextSessionId: 'tracked-current-session',
          repoRoot,
          issueUrl: ISSUE_URL,
          replacedAt: 1_800_000_000_001,
          reason: 'explicit',
        },
      ],
      failures: [
        {
          scope: 'recreate',
          acpSessionId: 'failed-candidate-session',
          restartSessionId: 'tracked-original-session',
          stage: 'init',
          error: 'bootstrap could not complete',
          failedAt: 1_800_000_000_002,
        },
        {
          scope: 'round',
          acpSessionId: 'tracked-current-session',
          restartSessionId: 'tracked-current-session',
          stage: 'round',
          error: 'ordinary prompt failed',
          failedAt: 1_800_000_000_003,
        },
      ],
    });
    const result = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--json',
    ]);

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.session.conductorAgentId).toBe(conductorAgentId);
    expect(output.paths.sessionResumeStore).toContain(`${conductorAgentId}.json`);
    expect(output.relatedData.openQuestions).toMatchObject({
      found: true,
      summary: {
        sequence: 2,
        total: 2,
        open: 1,
        answered: 1,
      },
    });
    expect(output.relatedData.sessionState).toMatchObject({
      found: true,
      summary: {
        currentReportedAt: 1_800_000_000_020,
        historyCount: 1,
      },
    });
    expect(output.workerReaders).toMatchObject([
      {
        worker: 'implementer',
        preset: 'custom',
        status: 'unsupported',
        reason: expect.stringContaining('未対応'),
      },
    ]);
    expect(output.workerSessions).toMatchObject([
      {
        worker: 'implementer',
        currentSessionId: 'tracked-current-session',
        generations: [
          {
            acpSessionId: 'tracked-original-session',
            nextSessionId: 'tracked-current-session',
            reason: 'explicit',
          },
        ],
        failures: [
          {
            scope: 'recreate',
            acpSessionId: 'failed-candidate-session',
            restartSessionId: 'tracked-original-session',
            stage: 'init',
            error: 'bootstrap could not complete',
          },
          {
            scope: 'round',
            acpSessionId: 'tracked-current-session',
            restartSessionId: 'tracked-current-session',
            stage: 'round',
            error: 'ordinary prompt failed',
          },
        ],
      },
    ]);
    for (const secret of [
      'SESSION_ENV_SECRET',
      'QUESTION_SECRET',
      'ANSWER_SECRET',
      'STATUS_SECRET',
      'HISTORY_STATUS_SECRET',
    ]) {
      expect(result.stdout).not.toContain(secret);
    }
    expect(result.stdout).toContain('tracked-current-session');
    expect(result.stdout).toContain('failed-candidate-session');

    const sessionShowText = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
    ]);
    expect(sessionShowText.status).toBe(0);
    expect(sessionShowText.stdout).toContain('restart 対象 current ID=tracked-current-session');
    expect(sessionShowText.stdout).toContain('過去世代 1: ID=tracked-original-session');
    expect(sessionShowText.stdout).toContain('scope=recreate stage=init');
    expect(sessionShowText.stdout).toContain('scope=round stage=round');
    expect(sessionShowText.stdout).toContain('ACP ID=failed-candidate-session');

    const text = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
    ]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('implementer (custom): 未対応');
  });

  it('shows a trace-only failed attach without presenting its candidate as current', async () => {
    await writeResumeStore({
      acpSessionId: null,
      failures: [
        {
          scope: 'worker',
          acpSessionId: 'unconfirmed-first-session',
          stage: 'attach',
          error: 'configuration rejected',
          failedAt: 1_800_000_000_010,
        },
      ],
    });
    const json = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--json',
    ]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout).workerSessions).toMatchObject([
      {
        worker: 'implementer',
        currentSessionId: null,
        failures: [
          {
            acpSessionId: 'unconfirmed-first-session',
            error: 'configuration rejected',
          },
        ],
      },
    ]);
    const text = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
    ]);
    expect(text.stdout).toContain('restart 対象 current ID=なし（未確定）');
    expect(text.stdout).toContain('ACP ID=unconfirmed-first-session');
  });

  it.each(['before', 'after'] as const)(
    'shows the SessionResumeStore current after an uncertain recovery save failed %s rename',
    async (failurePoint) => {
      const currentSessionId =
        failurePoint === 'after' ? 'saved-new-session' : 'saved-old-session';
      const generations =
        failurePoint === 'after'
          ? [
              {
                acpSessionId: 'saved-old-session',
                nextSessionId: 'saved-new-session',
                repoRoot,
                issueUrl: ISSUE_URL,
                replacedAt: 1_800_000_000_011,
                reason: 'explicit' as const,
              },
            ]
          : [];
      await writeResumeStore({ acpSessionId: currentSessionId, generations });

      const json = runCli([
        'session',
        'show',
        conductorAgentId,
        '--repo-root',
        repoRoot,
        '--json',
      ]);
      expect(json.status).toBe(0);
      expect(JSON.parse(json.stdout).workerSessions).toMatchObject([
        {
          worker: 'implementer',
          currentSessionId,
          generations,
          failures: [],
        },
      ]);

      const text = runCli([
        'session',
        'show',
        conductorAgentId,
        '--repo-root',
        repoRoot,
      ]);
      expect(text.status).toBe(0);
      expect(text.stdout).toContain(
        `restart 対象 current ID=${currentSessionId}`,
      );
      expect(text.stdout).not.toContain('restart 対象=saved-old-session');
    },
  );

  it('reads provider history from the local Pi fixture and omits tool and thinking content', () => {
    const json = runCli([
      'session',
      'messages',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--json',
    ]);

    expect(json.status).toBe(0);
    const result = JSON.parse(json.stdout);
    expect(result).toMatchObject({
      conductorAgentId,
      backend: 'pi',
      hasMore: false,
      messages: [
        {
          backend: 'pi',
          inbound: 'Local fixture inbound api_key=fixture-api-key-653',
          text: 'Local fixture response token=fixture-token-653',
          sendCount: 1,
          dispatchSource: 'operator',
        },
      ],
    });
    expect(json.stdout).toContain('fixture-api-key-653');
    expect(json.stdout).toContain('fixture-token-653');
    expect(json.stdout).not.toContain('TOOL_SECRET');
    expect(json.stdout).not.toContain('THINKING_SECRET');

    const text = runCli([
      'session',
      'messages',
      conductorAgentId,
      '--repo-root',
      repoRoot,
    ]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('operator → conductor');
    expect(text.stdout).toContain(
      'Local fixture inbound api_key=fixture-api-key-653',
    );
    expect(text.stdout).toContain(
      'Local fixture response token=fixture-token-653',
    );
    expect(text.stdout).not.toContain('TOOL_SECRET');
    expect(text.stdout).not.toContain('THINKING_SECRET');
  });

  it.each(['running', 'exit'] as const)(
    'reads non-empty Pi provider history while the saved session is %s',
    async (harnessPhase) => {
      await writeResumeStore({ harnessPhase });
      const result = runCli([
        'session',
        'messages',
        conductorAgentId,
        '--repo-root',
        repoRoot,
        '--json',
      ]);

      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).messages).toHaveLength(1);
    },
  );

  it('inspects saved judge evidence without starting a worker or model', async () => {
    await writeResumeStore({ preset: 'pi', acpCwd: WORKER_PI_CWD, acpSessionId: WORKER_PI_SESSION_ID });
    await writePiAcpWorkerHistory();
    const transcript = join(homeRoot, '.pi', 'agent', 'sessions', 'pi-acp-worker-session.jsonl');
    const entries = (await readFile(transcript, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    const toolResult = entries.find((entry) => entry.id === 'tool-result');
    toolResult.message.nestedCalls = { complete: true, calls: [
      { id: 'fixture-tool-call/1', name: 'bash', status: 'ok' },
      { id: 'fixture-tool-call/2', name: 'bash', status: 'ok' },
      { id: 'fixture-tool-call/3', name: 'bash', status: 'ok' },
      { id: 'fixture-tool-call/4', name: 'bash', status: 'ok' },
      { id: 'fixture-tool-call/5', name: 'bash', status: 'ok' },
    ] };
    await writeFile(transcript, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
    const request = (n: number) => `perm-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const lines = [
      { event: 'permission_request.waiting', requestId: request(1), toolCallId: 'fixture-tool-call', toolName: 'read', toolInputPreview: 'fixture input' },
      { event: 'ensemble_model_judge.defer.invalid_response', requestId: request(1), elapsedMs: 0, usageOutput: 0 },
      { event: 'ensemble_model_judge.invalid_response.non_stop.length', requestId: request(1), elapsedMs: 0, usageOutput: 0 },
      { event: 'permission_request.approved', requestId: request(1), decidedBy: { kind: 'user', via: 'select' } },
      { event: 'permission_request.waiting', requestId: request(2), toolCallId: 'fixture-tool-call/1', toolName: 'bash' },
      { event: 'ensemble_model_judge.defer.model_deferred', requestId: request(2) },
      { event: 'permission_request.denied', requestId: request(2), decidedBy: { kind: 'user', via: 'select' } },
      { event: 'permission_request.waiting', requestId: request(3), toolCallId: 'fixture-tool-call/2', toolName: 'bash' },
      { event: 'ensemble_model_judge.defer.timeout', requestId: request(3), elapsedMs: 10 },
      { event: 'permission_request.approved', requestId: request(3), decidedBy: { kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'allow' } },
      { event: 'permission_request.waiting', requestId: request(4), toolCallId: 'other-session', toolName: 'write' },
      { event: 'permission_request.approved', requestId: request(4), decidedBy: { kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'allow' } },
      { event: 'permission_request.waiting', requestId: request(5), toolCallId: 'fixture-tool-call/3', toolName: 'bash' },
      { event: 'permission_request.waiting', requestId: request(5), toolCallId: 'fixture-tool-call/3', toolName: 'bash' },
      { event: 'ensemble_model_judge.defer.timeout', requestId: request(5) },
      { event: 'permission_request.waiting', requestId: request(6), toolCallId: 'fixture-tool-call/4', toolName: 'bash' },
      { event: 'permission_request.denied', requestId: request(6), decidedBy: { kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'deny' } },
      { event: 'permission_request.waiting', requestId: request(7), toolCallId: 'fixture-tool-call/5', toolName: 'bash' },
      { event: 'ensemble_model_judge.defer.model_deferred', requestId: request(7), elapsedMs: 2, rationale: 'Needs destination approval.' },
      { event: 'ensemble_model_judge.defer.model_deferred', requestId: request(7), elapsedMs: 3, rationale: 'Needs scope approval.\nQuoted \u001b[31mtext.' },
      { event: 'ensemble_model_judge.defer.timeout', requestId: 'p…' },
    ];
    const log = join(tempRoot, 'fixture-review.jsonl');
    await writeFile(log, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n{broken\n`);
    const args = ['session', 'workers', 'judge', conductorAgentId, '--repo-root', repoRoot, '--review-log', log];
    const json = runCli([...args, '--json']);
    expect(json.status).toBe(1);
    const output = JSON.parse(json.stdout);
    expect(output).toMatchObject({ unit: 'permission-request', coverage: 'identified-records-only', complete: false,
      log: { status: 'available', malformedLines: 1, unlinkedJudgeLines: 1, ambiguousRequests: 1 },
      totals: { requests: 5, allow: 1, defer: 4, deny: 1,
        deferredResolutions: { 'user/select:approved': 1, 'user/select:denied': 1, 'authorizer:approved': 1, 'not-recorded': 1 },
        diagnostics: { 'ensemble_model_judge.invalid_response.non_stop.length': 1 } }, workers: [{ worker: 'implementer', status: 'available' }] });
    expect(output.records).toMatchObject([
      { outcomes: ['defer'], deferReasons: ['invalid_response'], elapsedMs: 0, usageOutput: 0, usageReasoning: null, resolution: 'user/select:approved' },
      { outcomes: ['defer'], resolution: 'user/select:denied', elapsedMs: null },
      { outcomes: ['defer', 'allow'], resolution: 'authorizer:approved', elapsedMs: 10 },
      { outcomes: ['deny'], resolution: 'authorizer:denied', elapsedMs: null },
      { outcomes: ['defer'], resolution: 'not-recorded', elapsedMs: null, ambiguous: true },
    ]);
    expect(output.records[4].history).toMatchObject([
      { elapsedMs: 2, rationale: 'Needs destination approval.' },
      { elapsedMs: 3, rationale: 'Needs scope approval.\nQuoted \u001b[31mtext.' },
    ]);
    expect(output.records[1].history.map((row: { rationale: unknown }) => row.rationale)).toEqual([null, null]);
    expect(output.records[2].history).toMatchObject([
      { event: 'ensemble_model_judge.defer.timeout', elapsedMs: 10, rationale: null },
      { event: 'permission_request.approved', decidedBy: 'authorizer/ensemble-model-judge', rationale: null },
    ]);
    const text = runCli(args);
    expect(text.status).toBe(1);
    expect(text.stdout).toContain('usageOutput=0');
    expect(text.stdout).toContain('usageReasoning=not-recorded');
    expect(text.stdout).toContain(JSON.stringify('Needs destination approval.'));
    expect(text.stdout).toContain(JSON.stringify('Needs scope approval.\nQuoted \u001b[31mtext.'));
    expect(text.stdout).not.toContain('\u001b[31m');
    expect(text.stdout).toContain('user/select:denied');
    expect(text.stdout).not.toContain('other-session');
    const absent = runCli([...args.slice(0, -1), join(tempRoot, 'absent'), '--json']);
    expect(absent.status).toBe(1);
    expect(JSON.parse(absent.stdout)).toMatchObject({ log: { status: 'unavailable' }, totals: null });
  }, 60_000);

  it('diagnoses unattributable judge evidence without assigning it to the selected session', async () => {
    await writeResumeStore({ preset: 'pi', acpCwd: WORKER_PI_CWD, acpSessionId: WORKER_PI_SESSION_ID });
    await writePiAcpWorkerHistory();
    const request = (n: number) => `perm-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const log = join(tempRoot, 'unlinked-review.jsonl');
    const args = ['session', 'workers', 'judge', conductorAgentId, '--repo-root', repoRoot, '--review-log', log];
    const cases = [
      { rows: [], withoutWaiting: 0, withoutToolCallId: 0 },
      { rows: [{ event: 'ensemble_model_judge.defer.timeout', requestId: request(1) }], withoutWaiting: 1, withoutToolCallId: 0 },
      { rows: [{ event: 'permission_request.waiting', requestId: request(2) }, { event: 'ensemble_model_judge.defer.timeout', requestId: request(2) }], withoutWaiting: 0, withoutToolCallId: 1 },
      { rows: [{ event: 'permission_request.waiting', requestId: request(3), toolCallId: 'call…' }, { event: 'permission_request.approved', requestId: request(3), decidedBy: { kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'allow' } }], withoutWaiting: 0, withoutToolCallId: 1 },
      { rows: [{ event: 'permission_request.waiting', requestId: request(4), toolCallId: 'other-session' }, { event: 'ensemble_model_judge.defer.timeout', requestId: request(4) }], withoutWaiting: 0, withoutToolCallId: 0 },
    ];
    for (const sample of cases) {
      await writeFile(log, sample.rows.map((row) => JSON.stringify(row)).join('\n'));
      const json = runCli([...args, '--json']);
      expect(json.status).toBe(0);
      expect(JSON.parse(json.stdout)).toMatchObject({ complete: false, totals: { requests: 0 }, records: [], log: {
        status: 'available', judgeLinesWithoutWaiting: sample.withoutWaiting, judgeLinesWithoutToolCallId: sample.withoutToolCallId,
      } });
      const text = runCli(args);
      expect(text.status).toBe(0);
      expect(text.stdout).toContain(`waiting不在judge行=${sample.withoutWaiting}`);
      expect(text.stdout).toContain(`toolCallId欠落judge行=${sample.withoutToolCallId}`);
    }
  }, 60_000);

  it('reports contradictory judge decision rows without counting them as allow or deny', async () => {
    await writeResumeStore({ preset: 'pi', acpCwd: WORKER_PI_CWD, acpSessionId: WORKER_PI_SESSION_ID });
    await writePiAcpWorkerHistory();
    const request = (n: number) => `perm-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const log = join(tempRoot, 'contradictory-review.jsonl');
    const args = ['session', 'workers', 'judge', conductorAgentId, '--repo-root', repoRoot, '--review-log', log];
    const judge = (verdict: string) => ({ kind: 'authorizer', name: 'ensemble-model-judge', verdict });
    const rows = [
      { event: 'permission_request.waiting', requestId: request(1), toolCallId: 'fixture-tool-call', toolName: 'read' },
      { event: 'permission_request.approved', requestId: request(1), decidedBy: judge('deny') },
      { event: 'permission_request.waiting', requestId: request(2), toolCallId: 'fixture-tool-call', toolName: 'read' },
      { event: 'permission_request.denied', requestId: request(2), decidedBy: judge('allow') },
    ];
    await writeFile(log, rows.map((row) => JSON.stringify(row)).join('\n'));
    const json = runCli([...args, '--json']);
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({ totals: { requests: 0, allow: 0, defer: 0, deny: 0 }, log: { contradictoryRequests: 2 }, records: [
      { outcomes: [], resolution: 'contradictory', ambiguous: true, decisionConflicts: [{ event: 'permission_request.approved', verdict: 'deny' }], history: [{ event: 'permission_request.approved', judgeVerdict: 'deny' }] },
      { outcomes: [], resolution: 'contradictory', ambiguous: true, decisionConflicts: [{ event: 'permission_request.denied', verdict: 'allow' }], history: [{ event: 'permission_request.denied', judgeVerdict: 'allow' }] },
    ] });
    const text = runCli(args);
    expect(text.status).toBe(1);
    expect(text.stdout).toContain('決定行が矛盾するrequest=2');
    expect(text.stdout).toContain('resolution=contradictory');
    expect(text.stdout).toContain('"verdict":"deny"');
    expect(text.stdout).toContain('"verdict":"allow"');
    await writeFile(log, [...rows,
      { event: 'permission_request.waiting', requestId: request(3), toolCallId: 'fixture-tool-call', toolName: 'read' },
      { event: 'ensemble_model_judge.defer.timeout', requestId: request(3) },
      { event: 'permission_request.approved', requestId: request(3), decidedBy: judge('deny') },
    ].map((row) => JSON.stringify(row)).join('\n'));
    const withDefer = runCli([...args, '--json']);
    expect(withDefer.status).toBe(1);
    expect(JSON.parse(withDefer.stdout)).toMatchObject({ totals: { requests: 1, allow: 0, defer: 1, deny: 0, deferredResolutions: { contradictory: 1 } }, log: { contradictoryRequests: 3 }, records: [
      {}, {}, { outcomes: ['defer'], resolution: 'contradictory', ambiguous: true },
    ] });
  }, 60_000);

  it('keeps distinct workers separate and reports colliding transcript IDs', async () => {
    await writeResumeStore({ preset: 'pi', acpCwd: WORKER_PI_CWD, acpSessionId: WORKER_PI_SESSION_ID });
    await writePiAcpWorkerHistory();
    const storePath = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot }).canonicalSessionResumeStorePath(ISSUE_URL, conductorAgentId);
    const store = JSON.parse(await readFile(storePath, 'utf8'));
    store.workers.reviewer = { ...store.workers.implementer, acpSessionId: 'reviewer-session' };
    await writeFile(storePath, JSON.stringify(store));
    const dir = join(homeRoot, '.pi', 'agent', 'sessions');
    const first = await readFile(join(dir, 'pi-acp-worker-session.jsonl'), 'utf8');
    const secondPath = join(dir, 'reviewer.jsonl');
    await writeFile(secondPath, first.replaceAll(WORKER_PI_SESSION_ID, 'reviewer-session').replaceAll('fixture-tool-call', 'reviewer-call'));
    const mapPath = join(homeRoot, '.pi', 'pi-acp', 'session-map.json');
    const map = JSON.parse(await readFile(mapPath, 'utf8'));
    map.sessions['reviewer-session'] = { sessionId: 'reviewer-session', cwd: WORKER_PI_CWD, sessionFile: secondPath };
    await writeFile(mapPath, JSON.stringify(map));
    const log = join(tempRoot, 'reviews.jsonl');
    const rows = [
      { event: 'permission_request.waiting', requestId: 'perm-00000000-0000-0000-0000-000000000011', toolCallId: 'fixture-tool-call', toolName: 'read' },
      { event: 'ensemble_model_judge.defer.timeout', requestId: 'perm-00000000-0000-0000-0000-000000000011' },
      { event: 'permission_request.waiting', requestId: 'perm-00000000-0000-0000-0000-000000000012', toolCallId: 'reviewer-call', toolName: 'read' },
      { event: 'permission_request.approved', requestId: 'perm-00000000-0000-0000-0000-000000000012', decidedBy: { kind: 'authorizer', name: 'ensemble-model-judge', verdict: 'allow' } },
    ];
    await writeFile(log, rows.map((row) => JSON.stringify(row)).join('\n'));
    const args = ['session', 'workers', 'judge', conductorAgentId, '--repo-root', repoRoot, '--review-log', log, '--json'];
    const result = runCli(args);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ totals: { requests: 2 }, records: [{ worker: 'implementer' }, { worker: 'reviewer' }] });
    const filtered = runCli([...args, '--worker', 'reviewer']);
    expect(JSON.parse(filtered.stdout)).toMatchObject({ totals: { requests: 1 }, records: [{ worker: 'reviewer' }] });
    await writeFile(secondPath, first.replaceAll(WORKER_PI_SESSION_ID, 'reviewer-session'));
    const collision = runCli(args);
    expect(collision.status).toBe(1);
    expect(JSON.parse(collision.stdout)).toMatchObject({ totals: { requests: 0 }, log: { ambiguousRequests: 1 }, records: [] });
  }, 60_000);

  it('distinguishes empty, incomplete, unsupported, and explicitly selected worker generations', async () => {
    await writeResumeStore({ preset: 'pi', acpCwd: WORKER_PI_CWD, acpSessionId: WORKER_PI_SESSION_ID,
      generations: [{ acpSessionId: 'old-session', acpCwd: WORKER_PI_CWD, acpSpawn: { preset: 'pi', command: 'pi-acp', args: [] }, repoRoot, issueUrl: ISSUE_URL, replacedAt: 1, reason: 'explicit', nextSessionId: WORKER_PI_SESSION_ID }] });
    await writePiAcpWorkerHistory();
    const transcriptDir = join(homeRoot, '.pi', 'agent', 'sessions');
    const current = await readFile(join(transcriptDir, 'pi-acp-worker-session.jsonl'), 'utf8');
    const oldPath = join(transcriptDir, 'old.jsonl');
    await writeFile(oldPath, current.replaceAll(WORKER_PI_SESSION_ID, 'old-session').replaceAll('fixture-tool-call', 'old-call'));
    const mapPath = join(homeRoot, '.pi', 'pi-acp', 'session-map.json');
    const map = JSON.parse(await readFile(mapPath, 'utf8'));
    map.sessions['old-session'] = { sessionId: 'old-session', cwd: WORKER_PI_CWD, sessionFile: oldPath };
    await writeFile(mapPath, JSON.stringify(map));
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const storePath = paths.canonicalSessionResumeStorePath(ISSUE_URL, conductorAgentId);
    const store = JSON.parse(await readFile(storePath, 'utf8'));
    store.workers.other = { acpSessionId: 'other-session', acpCwd: WORKER_PI_CWD, acpSpawn: { preset: 'custom', command: 'fixture', args: [] } };
    store.profile.workers.push({ name: 'sleeping', kind: 'reviewer' });
    await writeFile(storePath, JSON.stringify(store));
    const log = join(tempRoot, 'empty-review.jsonl');
    await writeFile(log, '');
    const args = ['session', 'workers', 'judge', conductorAgentId, '--repo-root', repoRoot, '--review-log', log, '--json'];
    const all = runCli(args);
    expect(all.status).toBe(1);
    expect(JSON.parse(all.stdout)).toMatchObject({ complete: false, totals: { requests: 0 }, workers: [
      { worker: 'implementer', status: 'available' }, { worker: 'other', status: 'unsupported' }, { worker: 'sleeping', status: 'unavailable' },
    ] });
    const selected = runCli([...args, '--worker', 'implementer', '--generation', '1']);
    expect(selected.status).toBe(0);
    expect(JSON.parse(selected.stdout)).toMatchObject({ totals: { requests: 0 }, workers: [{ worker: 'implementer', status: 'available' }] });
    const oldRequest = 'perm-00000000-0000-0000-0000-000000000010';
    await writeFile(log, [
      { event: 'permission_request.waiting', requestId: oldRequest, toolCallId: 'old-call', toolName: 'read' },
      { event: 'ensemble_model_judge.defer.timeout', requestId: oldRequest },
    ].map((line) => JSON.stringify(line)).join('\n'));
    expect(JSON.parse(runCli([...args, '--worker', 'implementer', '--generation', '1']).stdout)).toMatchObject({ totals: { requests: 1 } });
    expect(JSON.parse(runCli([...args, '--worker', 'implementer']).stdout)).toMatchObject({ totals: { requests: 0 } });
    const invalid = runCli([...args, '--generation', '1']);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('--generation requires --worker');
    const transcript = join(homeRoot, '.pi', 'agent', 'sessions', 'pi-acp-worker-session.jsonl');
    const entries = (await readFile(transcript, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    entries.find((entry) => entry.id === 'tool-result').message.nestedCalls = { complete: false, calls: [] };
    await writeFile(transcript, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
    const incomplete = runCli([...args, '--worker', 'implementer']);
    expect(incomplete.status).toBe(1);
    expect(JSON.parse(incomplete.stdout)).toMatchObject({ workers: [{ status: 'available', incomplete: true }] });
  }, 60_000);

  it('reads Pi ACP worker messages from the fixture in JSON and text', async () => {
    await writeResumeStore({
      preset: 'pi',
      acpCwd: WORKER_PI_CWD,
      acpSessionId: WORKER_PI_SESSION_ID,
    });
    await writePiAcpWorkerHistory();

    const json = runCli([
      'session',
      'workers',
      'messages',
      conductorAgentId,
      '--worker',
      'implementer',
      '--repo-root',
      repoRoot,
      '--json',
    ]);
    expect(json.status).toBe(0);
    const output = JSON.parse(json.stdout);
    expect(output).toMatchObject({
      conductorAgentId,
      worker: 'implementer',
      preset: 'pi',
      reader: 'pi-acp-jsonl',
      status: 'supported',
      messages: [
        {
          source: 'worker:implementer',
          providerId: 'root-user',
          role: 'user',
          text: 'Earlier worker request remains on the active branch.',
        },
        {
          source: 'worker:implementer',
          providerId: 'current-user',
          role: 'user',
          text: 'Pi ACP fixture user message.',
        },
        {
          source: 'worker:implementer',
          providerId: 'current-assistant',
          role: 'assistant',
          text: 'Pi ACP fixture assistant reply.',
        },
      ],
    });
    expect(json.stdout).not.toContain('Abandoned branch');
    expect(json.stdout).not.toContain('TOOL_SECRET');
    expect(json.stdout).not.toContain('THINKING_SECRET');

    const generations = runCli([
      'session', 'workers', 'generations', conductorAgentId,
      '--worker', 'implementer', '--repo-root', repoRoot,
    ]);
    expect(generations.status).toBe(0);
    expect(JSON.parse(generations.stdout)).toMatchObject([
      { generation: 1, current: true, acpSessionId: WORKER_PI_SESSION_ID },
    ]);
    const selected = runCli([
      'session', 'workers', 'messages', conductorAgentId,
      '--worker', 'implementer', '--repo-root', repoRoot,
      '--generation', '1', '--json',
    ]);
    expect(selected.status).toBe(0);
    expect(JSON.parse(selected.stdout).messages).toEqual(output.messages);

    const text = runCli([
      'session',
      'workers',
      'messages',
      conductorAgentId,
      '--worker',
      'implementer',
      '--repo-root',
      repoRoot,
    ]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('(pi-acp-jsonl)');
    expect(text.stdout).toContain('user');
    expect(text.stdout).toContain('assistant');
    expect(text.stdout).toContain('Pi ACP fixture assistant reply.');
    expect(text.stdout).not.toContain('TOOL_SECRET');
    expect(text.stdout).not.toContain('THINKING_SECRET');

    const show = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--json',
    ]);
    expect(JSON.parse(show.stdout).workerReaders).toMatchObject([
      {
        worker: 'implementer',
        preset: 'pi',
        status: 'supported',
        reader: 'pi-acp-jsonl',
      },
    ]);
  }, 60_000);

  it('reads builtin Pi ACP worker messages from the user-scoped path', async () => {
    await writeResumeStore({
      preset: 'pi',
      acpCwd: WORKER_PI_CWD,
      acpSessionId: WORKER_PI_SESSION_ID,
      piRuntime: 'builtin',
    });
    await writePiAcpWorkerHistory({ runtime: 'builtin' });

    const result = runCli([
      'session',
      'workers',
      'messages',
      conductorAgentId,
      '--worker',
      'implementer',
      '--repo-root',
      repoRoot,
      '--json',
    ]);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      worker: 'implementer',
      preset: 'pi',
      reader: 'pi-acp-jsonl',
      status: 'supported',
      messages: [
        {
          role: 'user',
          text: 'Earlier worker request remains on the active branch.',
        },
        { role: 'user', text: 'Pi ACP fixture user message.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
    });
  });

  it('reads builtin Pi ACP worker messages from the saved custom root', async () => {
    const agentDir = join(tempRoot, 'custom-pi-agent');
    const workerPaths = resolveEnsemblePaths({
      repoRoot,
      userEnsembleRoot: userRoot,
      piAgentDir: agentDir,
    });
    await writeResumeStore({
      preset: 'pi',
      acpCwd: WORKER_PI_CWD,
      acpSessionId: WORKER_PI_SESSION_ID,
      piRuntime: 'builtin',
      piWorkerHome: workerPaths.piWorkerDir('implementer', ISSUE_NUMBER),
    });
    await writePiAcpWorkerHistory({ runtime: 'builtin', agentDir });

    const result = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
        '--json',
      ],
      { PI_CODING_AGENT_DIR: join(tempRoot, 'changed-pi-agent') },
    );

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      worker: 'implementer',
      preset: 'pi',
      reader: 'pi-acp-jsonl',
      status: 'supported',
      messages: expect.arrayContaining([
        expect.objectContaining({
          text: 'Pi ACP fixture assistant reply.',
        }),
      ]),
    });
  });

  it('reads Codex ACP worker messages and reports support in session show', async () => {
    await writeResumeStore({
      preset: 'codex',
      acpCwd: WORKER_CODEX_CWD,
      acpSessionId: WORKER_CODEX_SESSION_ID,
    });
    await writeCodexAcpWorkerHistory();
    const codexHome = join(homeRoot, '.codex');

    const json = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
        '--json',
      ],
      { CODEX_HOME: codexHome },
    );
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      conductorAgentId,
      worker: 'implementer',
      preset: 'codex',
      reader: 'codex-cli-rollout-jsonl',
      status: 'supported',
      messages: [
        {
          source: 'worker:implementer',
          providerId: 'codex:2',
          role: 'user',
          text: 'Codex ACP fixture user message.',
        },
        {
          source: 'worker:implementer',
          providerId: 'codex:5',
          role: 'assistant',
          text: 'Codex ACP fixture assistant reply.',
        },
      ],
    });
    for (const hiddenContent of [
      'This display event is not the canonical transcript message.',
      'IMAGE_SECRET',
      'REASONING_SECRET',
      'TOOL_SECRET',
      'REFUSAL_SECRET',
    ]) {
      expect(json.stdout).not.toContain(hiddenContent);
    }

    const text = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
      ],
      { CODEX_HOME: codexHome },
    );
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('(codex-cli-rollout-jsonl)');
    expect(text.stdout).toContain('Codex ACP fixture assistant reply.');

    const show = runCli([
      'session',
      'show',
      conductorAgentId,
      '--repo-root',
      repoRoot,
      '--json',
    ]);
    expect(show.status).toBe(0);
    expect(JSON.parse(show.stdout).workerReaders).toMatchObject([
      {
        worker: 'implementer',
        preset: 'codex',
        status: 'supported',
        reader: 'codex-cli-rollout-jsonl',
      },
    ]);
    expect(show.stdout).not.toContain(CODEX_MODEL_PROVIDER_DIGEST_SECRET);
    expect(show.stdout).not.toContain(ACP_MODEL_CONFIG_DIGEST_SECRET);
    expect(show.stdout).not.toContain('SESSION_ENV_SECRET');
  });

  itWithCursorSqlite('reads Cursor worker messages and supports session show', async () => {
    const fixtureIdentity = await readCursorAcpStoreFixtureIdentity();
    await writeResumeStore({
      preset: 'cursor',
      acpCwd: fixtureIdentity.cwd,
      acpSessionId: fixtureIdentity.sessionId,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      fixtureIdentity.sessionId,
    );
    await copyCursorAcpStoreFixture(sessionDirectory);
    const cursorConfigEnvironment = {
      CURSOR_CONFIG_DIR: '',
      XDG_CONFIG_HOME: '',
    };

    const json = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
        '--json',
      ],
      cursorConfigEnvironment,
    );
    expect(json.status).toBe(0);
    const jsonOutput = JSON.parse(json.stdout);
    expect(jsonOutput).toMatchObject({
      conductorAgentId,
      worker: 'implementer',
      preset: 'cursor',
      reader: 'cursor-acp-sqlite',
      status: 'supported',
    });
    expect(jsonOutput.messages.map((message: { role: string }) => message.role))
      .toEqual(['user', 'assistant']);
    expect(jsonOutput.messages).toHaveLength(2);
    for (const message of jsonOutput.messages as Array<{
      at?: number;
      source: string;
      text: string;
    }>) {
      expect(message.source).toBe('worker:implementer');
      expect(message.text.trim().length).toBeGreaterThan(0);
      expect(message.at).toEqual(expect.any(Number));
      expect(Number.isFinite(message.at)).toBe(true);
    }

    const text = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
      ],
      cursorConfigEnvironment,
    );
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('(cursor-acp-sqlite)');
    for (const message of jsonOutput.messages as Array<{ text: string }>) {
      expect(text.stdout).toContain(message.text);
    }

    const show = runCli(
      [
        'session',
        'show',
        conductorAgentId,
        '--repo-root',
        repoRoot,
        '--json',
      ],
      cursorConfigEnvironment,
    );
    expect(show.status).toBe(0);
    expect(JSON.parse(show.stdout).workerReaders).toMatchObject([
      {
        worker: 'implementer',
        preset: 'cursor',
        status: 'supported',
        reader: 'cursor-acp-sqlite',
      },
    ]);
  });

  it('returns unavailable JSON with exit code 1 when the Cursor store is missing', async () => {
    await writeResumeStore({
      preset: 'cursor',
      acpCwd: WORKER_CURSOR_CWD,
      acpSessionId: WORKER_CURSOR_SESSION_ID,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      WORKER_CURSOR_SESSION_ID,
    );
    await writeCursorAcpSessionMetadataFixture(sessionDirectory, {
      cwd: WORKER_CURSOR_CWD,
    });
    const cursorConfigEnvironment = {
      CURSOR_CONFIG_DIR: '',
      XDG_CONFIG_HOME: '',
    };
    const result = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
        '--json',
      ],
      cursorConfigEnvironment,
    );

    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      preset: 'cursor',
      status: 'unavailable',
      reason: expect.stringContaining('store.db が見つかりません'),
      messages: [],
    });
  });

  itWithCursorSqlite(
    'returns unavailable JSON with exit code 1 when the Cursor root blob is missing',
    async () => {
      await writeResumeStore({
        preset: 'cursor',
        acpCwd: WORKER_CURSOR_CWD,
        acpSessionId: WORKER_CURSOR_SESSION_ID,
      });
      const sessionDirectory = join(
        homeRoot,
        '.cursor',
        'acp-sessions',
        WORKER_CURSOR_SESSION_ID,
      );
      await writeCursorAcpWorkerSessionFixture(sessionDirectory, {
        transcriptShape: 'missing-root-blob',
      });

      const result = runCli(
        [
          'session',
          'workers',
          'messages',
          conductorAgentId,
          '--worker',
          'implementer',
          '--repo-root',
          repoRoot,
          '--json',
        ],
        { CURSOR_CONFIG_DIR: '', XDG_CONFIG_HOME: '' },
      );

      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        preset: 'cursor',
        status: 'unavailable',
        reason: expect.stringContaining('transcript blob が見つからない'),
        messages: [],
      });
    },
  );

  itWithCursorSqlite(
    'returns unavailable JSON with exit code 1 when node:sqlite is unavailable',
    async () => {
      await writeResumeStore({
        preset: 'cursor',
        acpCwd: WORKER_CURSOR_CWD,
        acpSessionId: WORKER_CURSOR_SESSION_ID,
      });
      const sessionDirectory = join(
        homeRoot,
        '.cursor',
        'acp-sessions',
        WORKER_CURSOR_SESSION_ID,
      );
      await writeCursorAcpWorkerSessionFixture(sessionDirectory);

      const result = runCli(
        [
          'session',
          'workers',
          'messages',
          conductorAgentId,
          '--worker',
          'implementer',
          '--repo-root',
          repoRoot,
          '--json',
        ],
        {
          CURSOR_CONFIG_DIR: '',
          XDG_CONFIG_HOME: '',
          NODE_OPTIONS: '--no-experimental-sqlite',
        },
      );

      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        preset: 'cursor',
        status: 'unavailable',
        reason: expect.stringContaining('22.13.0 以降'),
        messages: [],
      });
    },
  );

  it('returns unsupported JSON with exit code 2 for an unhandled preset', () => {
    const result = runCli([
      'session',
      'workers',
      'messages',
      conductorAgentId,
      '--worker',
      'implementer',
      '--repo-root',
      repoRoot,
      '--json',
    ]);

    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      preset: 'custom',
      status: 'unsupported',
      reason: expect.stringContaining('custom'),
      messages: [],
    });
  });

  it('returns unavailable JSON with exit code 1 when Pi transcript data is missing', async () => {
    await writeResumeStore({
      preset: 'pi',
      acpCwd: WORKER_PI_CWD,
      acpSessionId: WORKER_PI_SESSION_ID,
    });

    const result = runCli([
      'session',
      'workers',
      'messages',
      conductorAgentId,
      '--worker',
      'implementer',
      '--repo-root',
      repoRoot,
      '--json',
    ]);

    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      preset: 'pi',
      status: 'unavailable',
      reason: expect.stringContaining('session map が見つかりません'),
      messages: [],
    });
  });

  it('returns unavailable JSON when the Codex rollout is missing', async () => {
    await writeResumeStore({
      preset: 'codex',
      acpCwd: WORKER_CODEX_CWD,
      acpSessionId: WORKER_CODEX_SESSION_ID,
    });

    const result = runCli(
      [
        'session',
        'workers',
        'messages',
        conductorAgentId,
        '--worker',
        'implementer',
        '--repo-root',
        repoRoot,
        '--json',
      ],
      { CODEX_HOME: join(homeRoot, '.codex') },
    );

    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      preset: 'codex',
      status: 'unavailable',
      reason: expect.stringContaining('rollout が見つかりません'),
      messages: [],
    });
  });

  it('honors NO_COLOR even when FORCE_COLOR is set', () => {
    const result = runCli(
      ['session', 'list', '--repo-root', repoRoot],
      { FORCE_COLOR: '3', NO_COLOR: '1' },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/\u001b\[/u);
  });

  async function writeResumeStore(
    options: {
      preset?: 'pi' | 'codex' | 'cursor' | 'custom';
      acpCwd?: string;
      acpSessionId?: string | null;
      piRuntime?: 'builtin';
      piWorkerHome?: string;
      issueUrl?: string;
      harnessPhase?: 'running' | 'exit';
      conductorBackend?: 'pi' | 'cursor';
      generations?: WorkerSessionGeneration[];
      failures?: WorkerSessionFailure[];
      diagnostics?: NonNullable<SessionResumeStore['workerProcessDiagnostics']>[string];
    } = {},
  ): Promise<void> {
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const issueUrl = options.issueUrl ?? ISSUE_URL;
    const path = issueUrl.startsWith('workspace://')
      ? paths.workspaceSessionResumeStorePath(issueUrl.slice('workspace://'.length), conductorAgentId)
      : paths.canonicalSessionResumeStorePath(issueUrl, conductorAgentId);
    const preset = options.preset ?? 'custom';
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      `${JSON.stringify(
        {
          version: 1,
          conductorAgentId,
          conductorBackend: options.conductorBackend ?? 'pi',
          conductorCwd,
          harnessSocketPath: join(tempRoot, 'missing-harness.sock'),
          issueUrl,
          repoRoot,
          profile: {
            workers: [{ name: 'implementer', kind: 'implementer' }],
          },
          openQuestions: [],
          sequence: 0,
          workers:
            options.acpSessionId === null
              ? {}
              : {
                  implementer: {
                    acpSessionId:
                      options.acpSessionId ?? 'ACP_SESSION_SECRET',
              ...(options.acpCwd ? { acpCwd: options.acpCwd } : {}),
              ...(options.piWorkerHome
                ? { piWorkerHome: options.piWorkerHome }
                : {}),
              ...(options.generations
                ? { generations: options.generations }
                : {}),
              acpSpawn: {
                preset,
                command:
                  preset === 'pi'
                    ? 'pi-acp'
                    : preset === 'codex'
                      ? 'codex-acp'
                      : preset === 'cursor'
                        ? 'agent'
                        : 'fixture-acp',
                args: [],
                env: { API_TOKEN: 'SESSION_ENV_SECRET' },
                ...(preset === 'codex'
                  ? {
                      modelProviderDigest: CODEX_MODEL_PROVIDER_DIGEST_SECRET,
                    }
                  : {}),
                ...(options.piRuntime
                  ? { piRuntime: options.piRuntime }
                  : {}),
              },
                  },
                },
          ...(options.failures
            ? { workerFailures: { implementer: options.failures } }
            : {}),
          ...(options.diagnostics
            ? { workerProcessDiagnostics: { implementer: options.diagnostics } }
            : {}),
          ...(preset === 'codex'
            ? {
                acpModelConfigDigest: ACP_MODEL_CONFIG_DIGEST_SECRET,
              }
            : {}),
          lifecycle: options.harnessPhase === 'exit' ? 'exited' : 'closed',
          harnessPhase: options.harnessPhase ?? 'close',
          updatedAt: 1_800_000_000_010,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  async function writePiAcpWorkerHistory(options?: {
    runtime?: 'builtin';
    agentDir?: string;
  }): Promise<void> {
    const paths = resolveEnsemblePaths({
      repoRoot,
      userEnsembleRoot: userRoot,
      ...(options?.agentDir ? { piAgentDir: options.agentDir } : {}),
    });
    const transcriptPath =
      options?.runtime === 'builtin'
        ? join(
            paths.piWorkerSessionsDir('implementer', ISSUE_NUMBER),
            'pi-acp-worker-session.jsonl',
          )
        : join(
            homeRoot,
            '.pi',
            'agent',
            'sessions',
            'pi-acp-worker-session.jsonl',
          );
    await mkdir(dirname(transcriptPath), { recursive: true });
    await copyFile(
      fileURLToPath(
        new URL(
          '../../core/test/fixtures/pi-acp-worker-session.jsonl',
          import.meta.url,
        ),
      ),
      transcriptPath,
    );

    const mapPath =
      options?.runtime === 'builtin'
        ? paths.piWorkerSessionMapPath('implementer', ISSUE_NUMBER)
        : join(homeRoot, '.pi', 'pi-acp', 'session-map.json');
    await mkdir(dirname(mapPath), { recursive: true });
    await writeFile(
      mapPath,
      `${JSON.stringify(
        {
          version: 1,
          sessions: {
            [WORKER_PI_SESSION_ID]: {
              sessionId: WORKER_PI_SESSION_ID,
              cwd: WORKER_PI_CWD,
              sessionFile: transcriptPath,
              updatedAt: '2027-01-15T08:00:00.000Z',
            },
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  async function writeCodexAcpWorkerHistory(): Promise<void> {
    const codexHome = join(homeRoot, '.codex');
    const rolloutPath = join(
      codexHome,
      'sessions',
      '2026',
      '11',
      '09',
      `rollout-${WORKER_CODEX_FILENAME_TIMESTAMP}-${WORKER_CODEX_SESSION_ID}.jsonl`,
    );
    await mkdir(dirname(rolloutPath), { recursive: true });
    await copyFile(
      fileURLToPath(
        new URL(
          '../../core/test/fixtures/codex-cli-worker-rollout.jsonl',
          import.meta.url,
        ),
      ),
      rolloutPath,
    );
  }

  async function writeRelatedYaml(): Promise<void> {
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const questionsPath = paths.canonicalOpenQuestionsPath(
      ISSUE_URL,
      conductorAgentId,
    );
    const statePath = paths.canonicalSessionStatePath(
      ISSUE_URL,
      conductorAgentId,
    );
    await mkdir(dirname(questionsPath), { recursive: true });
    await writeFile(
      questionsPath,
      [
        'version: 1',
        'sequence: 2',
        'openQuestions:',
        '  - id: inq-1',
        '    question: QUESTION_SECRET',
        '    responseType: text',
        '    status: open',
        '    source: conductor',
        '    askedAt: 1800000000000',
        '  - id: inq-2',
        '    question: answered question',
        '    responseType: text',
        '    status: answered',
        '    source: conductor',
        '    askedAt: 1800000000001',
        '    answer: ANSWER_SECRET',
        '    answeredAt: 1800000000002',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      statePath,
      [
        'version: 2',
        'current:',
        '  statusLine: STATUS_SECRET',
        '  reportedAt: 1800000000020',
        'history:',
        '  - statusLine: HISTORY_STATUS_SECRET',
        '    reportedAt: 1800000000010',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  async function writeWorkUnitHistory(options: { ambiguous?: boolean; noBoundaries?: boolean; issueUrl?: string } = {}): Promise<void> {
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const url = options.issueUrl ?? ISSUE_URL;
    const dir = url.startsWith('workspace://')
      ? join(paths.workspaceSlugDir(url.slice('workspace://'.length)), 'pi')
      : paths.canonicalPiSessionsDir(url);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const timestamp = '2027-01-01T00:00:00.000Z';
    const entry = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp, message });
    const call = (id: string, statusLine: string) => ({ type: 'toolCall', id, name: 'report_session_state', arguments: { workUnitStart: !options.noBoundaries, statusLine } });
    const assistant = (calls: object[]) => ({ role: 'assistant', content: calls, api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse', timestamp: 1 });
    const result = (id: string) => ({ role: 'toolResult', toolCallId: id, toolName: 'report_session_state', content: [{ type: 'text', text: 'result' }], isError: false, timestamp: 1 });
    const entries = [
      { type: 'session', version: 3, id: conductorAgentId, cwd: conductorCwd, timestamp },
      entry('u', null, { role: 'user', content: [{ type: 'text', text: 'fixture-secret' }], timestamp: 1 }),
      entry('a1', 'u', assistant(options.ambiguous ? [call('one', 'first'), call('one', 'extra')] : [call('one', 'first')])),
      entry('r1', 'a1', result('one')),
      entry('middle', 'r1', { role: 'user', content: [{ type: 'text', text: 'middle' }], timestamp: 1 }),
      entry('a2', 'middle', assistant([call('two', 'second')])),
      entry('r2', 'a2', result('two')),
      { type: 'context_edit', id: 'edit', parentId: 'r2', timestamp, targetId: 'middle', replacement: null },
      entry('last', 'edit', { role: 'user', content: [{ type: 'text', text: 'last fixture-secret' }], timestamp: 1 }),
    ];
    await writeFile(join(dir, `${conductorAgentId}.jsonl`), entries.map((item) => JSON.stringify(item)).join('\n') + '\n');
  }

  async function writeMixedWorkspaceHistory(url: string): Promise<void> {
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const dir = url.startsWith('workspace://')
      ? join(paths.workspaceSlugDir(url.slice('workspace://'.length)), 'pi')
      : paths.canonicalPiSessionsDir(url);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const timestamp = '2027-01-01T00:00:00.000Z';
    const entry = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp, message });
    const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 });
    const call = (id: string) => ({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'report_session_state', arguments: { workUnitStart: true, statusLine: id } }], api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', usage: {}, stopReason: 'toolUse', timestamp: 1 });
    const result = (id: string) => ({ role: 'toolResult', toolCallId: id, toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 1 });
    const compact = (id: string, parentId: string, summary: string) => ({ type: 'compaction', id, parentId, timestamp, summary, firstKeptEntryId: 'u', tokensBefore: 100 });
    const entries = [
      { type: 'session', version: 3, id: conductorAgentId, cwd: conductorCwd, timestamp },
      entry('u', null, user('original before compaction')),
      compact('c0', 'u', 'first summary'),
      entry('a1', 'c0', call('one')),
      entry('r1', 'a1', result('one')),
      entry('middle', 'r1', user('middle')),
      { type: 'custom_message', id: 'cm', parentId: 'middle', timestamp, customType: 'fixture', content: 'custom message', display: true },
      { type: 'custom', id: 'custom', parentId: 'cm', timestamp, customType: 'fixture', data: {} },
      compact('c1', 'custom', 'second summary'),
      compact('dead-compaction', 'c1', 'not active'),
      entry('a2', 'c1', call('two')),
      entry('r2', 'a2', result('two')),
      entry('last', 'r2', user('last')),
    ];
    await writeFile(join(dir, `${conductorAgentId}.jsonl`), entries.map((item) => JSON.stringify(item)).join('\n') + '\n');
  }

  async function writePiHistory(
    entries?: Array<{
      sendCount: number;
      dispatchSource: string;
      completedAt: number;
      inbound: string;
      response: string;
    }>,
    issueUrl = ISSUE_URL,
  ): Promise<void> {
    const piPackageEntry = new URL(
      '../../core/node_modules/@earendil-works/pi-coding-agent/dist/index.js',
      import.meta.url,
    );
    const { SessionManager } = await import(piPackageEntry.href);
    const sessionDir = resolveEnsemblePaths({
      repoRoot,
      userEnsembleRoot: userRoot,
    }).canonicalPiSessionsDir(issueUrl);
    const manager = SessionManager.create(conductorCwd, sessionDir, {
      id: conductorAgentId,
    });
    if (entries) {
      for (const entry of entries) {
        const inboundEntryId = manager.appendMessage({
          role: 'user',
          content: [{ type: 'text', text: entry.inbound }],
          timestamp: entry.completedAt - 2,
        });
        const responseEntryId = manager.appendMessage({
          role: 'assistant',
          content: [{ type: 'text', text: entry.response }],
          api: 'anthropic-messages',
          provider: 'anthropic',
          model: 'fixture-model',
          usage: {},
          stopReason: 'stop',
          timestamp: entry.completedAt - 1,
        });
        manager.appendCustomEntry(PI_HISTORY_ENTRY_TYPE, {
          inboundEntryId,
          responseEntryId,
          completedAt: entry.completedAt,
          sendCount: entry.sendCount,
          dispatchSource: entry.dispatchSource,
        });
      }
      return;
    }

    const inboundEntryId = manager.appendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'Local fixture inbound api_key=fixture-api-key-653',
        },
      ],
      timestamp: 1_800_000_000_000,
    });
    manager.appendMessage({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'THINKING_SECRET' },
        {
          type: 'toolCall',
          id: 'fixture-tool',
          name: 'shell',
          arguments: { command: 'TOOL_SECRET' },
        },
      ],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'fixture-model',
      usage: {},
      stopReason: 'toolUse',
      timestamp: 1_800_000_000_001,
    });
    manager.appendMessage({
      role: 'toolResult',
      toolCallId: 'fixture-tool',
      toolName: 'shell',
      content: [{ type: 'text', text: 'TOOL_SECRET' }],
      isError: false,
      timestamp: 1_800_000_000_002,
    });
    const responseEntryId = manager.appendMessage({
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: 'Local fixture response token=fixture-token-653',
        },
      ],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'fixture-model',
      usage: {},
      stopReason: 'stop',
      timestamp: 1_800_000_000_003,
    });
    manager.appendCustomEntry(PI_HISTORY_ENTRY_TYPE, {
      inboundEntryId,
      responseEntryId,
      completedAt: 1_800_000_000_004,
      sendCount: 1,
      dispatchSource: 'operator',
    });
  }

  async function writeReconnectGapFixture() {
    const fixturePath = fileURLToPath(
      new URL('../test/fixtures/session-650-reconnect-gap.json', import.meta.url),
    );
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      summary: {
        agentId: string;
        issueUrl: string;
        repoRoot: string;
        startedAt: number;
        durationMs: number;
        sendCount: number;
        lastRunStatus: string;
        lastError: { message: string };
      };
      providerHistory: Array<{
        sendCount: number;
        dispatchSource: string;
        completedAt: number;
        inbound: string;
        response: string;
      }>;
      harnessLog: string[];
    };
    const backendStatus = 'error\u202e\u2066';
    fixture.summary.lastRunStatus = backendStatus;
    fixture.harnessLog = fixture.harnessLog.map((line) =>
      line.replace('status=error', `status=${backendStatus}`),
    );
    conductorAgentId = fixture.summary.agentId;
    await writeResumeStore({ issueUrl: fixture.summary.issueUrl });
    await writePiHistory(fixture.providerHistory);

    const summaryPath = join(tempRoot, 'session-summary.json');
    const harnessLogPath = join(tempRoot, 'harness.log');
    await writeFile(
      summaryPath,
      `${JSON.stringify(
        { ...fixture.summary, repoRoot },
        null,
        2,
      )}\n`,
      'utf8',
    );
    await writeFile(harnessLogPath, `${fixture.harnessLog.join('\n')}\n`, 'utf8');
    return { summaryPath, harnessLogPath };
  }

  async function runTimelineInProcess(
    agentId: string,
    options: SessionTimelineCommandOptions,
  ) {
    const previousHome = process.env.HOME;
    const previousUserRoot = process.env.ENSEMBLE_USER_ROOT;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSentinel = new Error('timeline test exit sentinel');
    let didExit = false;
    let exitCode: number | string | null | undefined;
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      didExit = true;
      exitCode = code;
      throw exitSentinel;
    });
    try {
      process.env.HOME = homeRoot;
      process.env.ENSEMBLE_USER_ROOT = userRoot;
      try {
        await runSessionTimelineCommand(agentId, options);
      } catch (caught) {
        if (caught !== exitSentinel) throw caught;
      }
      return {
        output: log.mock.calls.map((args) => args[0]),
        errors: error.mock.calls.map((args) => args[0]),
        didExit,
        exitCode,
      };
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousUserRoot === undefined) delete process.env.ENSEMBLE_USER_ROOT;
      else process.env.ENSEMBLE_USER_ROOT = previousUserRoot;
      exit.mockRestore();
      error.mockRestore();
      log.mockRestore();
    }
  }

  function runCli(
    args: string[],
    extraEnv: Record<string, string> = {},
  ) {
    const idRead =
      args[0] === 'session' &&
      (['export', 'show', 'messages', 'timeline', 'work-units', 'compactions', 'transcript'].includes(args[1] ?? '') ||
        (args[1] === 'workers' && ['messages', 'generations', 'judge'].includes(args[2] ?? '')));
    const hasScope =
      args.includes('--github-repo') || args.includes('--issue-url');
    const argsWithScope =
      idRead && !hasScope && !args.includes('--help')
        ? [...args, '--github-repo', 'otolab/agents-ensemble']
        : args;
    return runCliExact(argsWithScope, extraEnv);
  }

  function runCliExact(
    args: string[],
    extraEnv: Record<string, string> = {},
  ) {
    const cliEntry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
    return spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...extraEnv,
        HOME: homeRoot,
        ENSEMBLE_USER_ROOT: userRoot,
      },
      timeout: 10_000,
    });
  }
});
