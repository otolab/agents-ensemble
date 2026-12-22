import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import type { Transform } from 'node:stream';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { resolveEnsemblePaths } from '../ensemble-paths.js';
import {
  saveSessionResumeStore as saveOwnedSessionResumeStore,
  loadSessionResumeStore,
  type SessionResumeStore,
} from './session-resume-store.js';
import {
  copyCursorAcpStoreFixture,
  CURSOR_ACP_FIXTURE_CWD,
  CURSOR_ACP_FIXTURE_SESSION_ID,
  hasCursorAcpSqliteSupport,
  readCursorAcpStoreFixtureIdentity,
  writeCursorAcpSessionMetadataFixture,
  writeCursorAcpWorkerSessionFixture,
} from '../../test/fixtures/cursor-acp-worker-session.js';
import {
  getWorkerSessionHistoryReaderSupport,
  readWorkerSessionHistory,
} from './worker-session-history.js';

const CONDUCTOR_AGENT_ID = 'worker-history-fixture';
const WORKER_NAME = 'implementer';
const ISSUE_NUMBER = 654;
const ACP_SESSION_ID = 'pi-acp-worker-fixture-session';
const ACP_CWD = '/tmp/pi-acp-worker-fixture';
const FIXTURE_PATH = fileURLToPath(
  new URL('../../test/fixtures/pi-acp-worker-session.jsonl', import.meta.url),
);
const CODEX_SESSION_ID = '019a4b21-9c0e-7a44-b9ad-6a8df4fa7720';
const CODEX_CWD = '/tmp/codex-acp-worker-fixture';
const CODEX_FILENAME_TIMESTAMP = '2026-11-09T14-03-00';
const CODEX_FIXTURE_PATH = fileURLToPath(
  new URL('../../test/fixtures/codex-cli-worker-rollout.jsonl', import.meta.url),
);
const itWithCursorSqlite = (await hasCursorAcpSqliteSupport()) ? it : it.skip;

import { SessionOwnership } from './session-ownership.js';
import { readWorkerJudgeHistory } from './worker-judge-history.js';
import { projectJudgeContext } from '../pi/model-judge/session-context.js';
// @ts-expect-error Developer script has no TypeScript declarations.
import { selectJudgeRecords } from '../../scripts/replay-model-judge.mjs';

async function saveSessionResumeStore(path: string, store: Parameters<typeof saveOwnedSessionResumeStore>[1]): Promise<void> {
  const owner = await SessionOwnership.acquire(path);
  try {
    await owner.runWrite((lease) => saveOwnedSessionResumeStore(path, store, owner, lease));
  } finally {
    await owner.closeWritesAndDrain();
    owner.release();
  }
}

describe('worker session history', () => {
  let tempRoot = '';
  let repoRoot = '';
  let homeRoot = '';
  let userRoot = '';

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-worker-history-'));
    repoRoot = join(tempRoot, 'repository');
    homeRoot = join(tempRoot, 'home');
    userRoot = join(tempRoot, 'user-ensemble');
    await mkdir(repoRoot, { recursive: true });
    await mkdir(homeRoot, { recursive: true });
    vi.stubEnv('HOME', homeRoot);
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    vi.stubEnv('CODEX_HOME', '');
    vi.stubEnv('CURSOR_CONFIG_DIR', '');
    vi.stubEnv('XDG_CONFIG_HOME', '');
    await writeResumeStore('pi');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    tempRoot = '';
    repoRoot = '';
    homeRoot = '';
    userRoot = '';
  });

  it('registers the Pi, Codex, and Cursor readers and reports other presets', () => {
    expect(getWorkerSessionHistoryReaderSupport('pi')).toEqual({
      preset: 'pi',
      status: 'supported',
      reader: 'pi-acp-jsonl',
    });
    expect(getWorkerSessionHistoryReaderSupport('codex')).toEqual({
      preset: 'codex',
      status: 'supported',
      reader: 'codex-cli-rollout-jsonl',
    });
    expect(getWorkerSessionHistoryReaderSupport('cursor')).toEqual({
      preset: 'cursor',
      status: 'supported',
      reader: 'cursor-acp-sqlite',
    });
    expect(getWorkerSessionHistoryReaderSupport(undefined)).toMatchObject({
      preset: null,
      status: 'unsupported',
      reason: expect.stringContaining('preset がない'),
    });
  });

  it('reads user and assistant text from a Codex CLI rollout only', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    await writeCodexAcpRollout();

    const result = await readHistory();

    expect(result).toMatchObject({
      conductorAgentId: CONDUCTOR_AGENT_ID,
      worker: WORKER_NAME,
      preset: 'codex',
      status: 'supported',
      reader: 'codex-cli-rollout-jsonl',
      messages: [
        {
          source: 'worker:implementer',
          providerId: 'codex:2',
          role: 'user',
          at: Date.parse('2026-11-09T14:03:01.001Z'),
          text: 'Codex ACP fixture user message.',
        },
        {
          source: 'worker:implementer',
          providerId: 'codex:5',
          role: 'assistant',
          at: Date.parse('2026-11-09T14:03:03.000Z'),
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
      expect(JSON.stringify(result)).not.toContain(hiddenContent);
    }
  });

  itWithCursorSqlite('reads Cursor text and excludes tool / thinking steps', async () => {
    await writeResumeStore('cursor', {
      acpSessionId: CURSOR_ACP_FIXTURE_SESSION_ID,
      acpCwd: CURSOR_ACP_FIXTURE_CWD,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      CURSOR_ACP_FIXTURE_SESSION_ID,
    );
    await writeCursorAcpWorkerSessionFixture(sessionDirectory);

    const result = await readHistory({ includeSourceFiles: true });

    expect(result).toMatchObject({
      conductorAgentId: CONDUCTOR_AGENT_ID,
      worker: WORKER_NAME,
      preset: 'cursor',
      status: 'supported',
      reader: 'cursor-acp-sqlite',
      sourceFiles: [
        join(sessionDirectory, 'meta.json'),
        join(sessionDirectory, 'store.db'),
      ],
      messages: [
        {
          source: 'worker:implementer',
          providerId: 'cursor:0:user',
          role: 'user',
          at: Date.parse('2026-11-11T10:00:01.000Z'),
          text: 'Cursor ACP fixture user message.',
        },
        {
          source: 'worker:implementer',
          providerId: 'cursor:0:assistant:2',
          role: 'assistant',
          at: Date.parse('2026-11-11T10:00:02.000Z'),
          text: 'Cursor ACP fixture assistant reply.',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('TOOL_SECRET');
    expect(JSON.stringify(result)).not.toContain('THINKING_SECRET');
  });

  itWithCursorSqlite(
    'reads user and assistant messages from the scrubbed Cursor store fixture',
    async () => {
      const fixtureIdentity = await readCursorAcpStoreFixtureIdentity();
      await writeResumeStore('cursor', {
        acpSessionId: fixtureIdentity.sessionId,
        acpCwd: fixtureIdentity.cwd,
      });
      const sessionDirectory = join(
        homeRoot,
        '.cursor',
        'acp-sessions',
        fixtureIdentity.sessionId,
      );
      await copyCursorAcpStoreFixture(sessionDirectory);

      const result = await readHistory();

      expect(result).toMatchObject({
        preset: 'cursor',
        status: 'supported',
        reader: 'cursor-acp-sqlite',
      });
      expect(result.messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
      ]);
      expect(result.messages).toHaveLength(2);
      for (const message of result.messages) {
        expect(message.source).toBe(`worker:${WORKER_NAME}`);
        expect(message.text.trim().length).toBeGreaterThan(0);
        expect(message.at).toEqual(expect.any(Number));
        expect(Number.isFinite(message.at)).toBe(true);
      }
      expect(result.messages[0]?.at).toBeLessThan(
        result.messages[1]?.at ?? Number.NEGATIVE_INFINITY,
      );
    },
  );

  it('returns unavailable when the Cursor ACP store is missing', async () => {
    await writeResumeStore('cursor', {
      acpSessionId: CURSOR_ACP_FIXTURE_SESSION_ID,
      acpCwd: CURSOR_ACP_FIXTURE_CWD,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      CURSOR_ACP_FIXTURE_SESSION_ID,
    );
    await writeCursorAcpSessionMetadataFixture(sessionDirectory);

    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'cursor',
      status: 'unavailable',
      reason: expect.stringContaining('store.db が見つかりません'),
      messages: [],
    });
  });

  for (const malformed of [
    {
      shape: 'empty-messages',
      expectedReason: 'user / assistant 本文がありません',
      description: 'contains no readable user or assistant text',
    },
    {
      shape: 'missing-root-blob',
      expectedReason: 'transcript blob が見つからない',
      description: 'root blob is missing',
    },
    {
      shape: 'missing-root-turns',
      expectedReason: 'root に turn 参照がありません',
      description: 'root has no turn references',
    },
    {
      shape: 'missing-turn-blob',
      expectedReason: 'transcript blob が見つからない',
      description: 'referenced turn blob is missing',
    },
    {
      shape: 'unrecognized-turn',
      expectedReason: 'turn に agent turn がありません',
      description: 'turn has no readable agent turn structure',
    },
  ] as const) {
    itWithCursorSqlite(
      `returns unavailable when the Cursor ${malformed.description}`,
      async () => {
        await writeResumeStore('cursor', {
          acpSessionId: CURSOR_ACP_FIXTURE_SESSION_ID,
          acpCwd: CURSOR_ACP_FIXTURE_CWD,
        });
        const sessionDirectory = join(
          homeRoot,
          '.cursor',
          'acp-sessions',
          CURSOR_ACP_FIXTURE_SESSION_ID,
        );
        await writeCursorAcpWorkerSessionFixture(sessionDirectory, {
          transcriptShape: malformed.shape,
        });

        const result = await readHistory();

        expect(result).toMatchObject({
          preset: 'cursor',
          status: 'unavailable',
          reason: expect.stringContaining(malformed.expectedReason),
          messages: [],
        });
      },
    );
  }

  it('returns unavailable when the Cursor ACP session metadata is missing', async () => {
    await writeResumeStore('cursor', {
      acpSessionId: CURSOR_ACP_FIXTURE_SESSION_ID,
      acpCwd: CURSOR_ACP_FIXTURE_CWD,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      CURSOR_ACP_FIXTURE_SESSION_ID,
    );
    await mkdir(sessionDirectory, { recursive: true });

    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'cursor',
      status: 'unavailable',
      reason: expect.stringContaining('meta.json が見つかりません'),
      messages: [],
    });
  });

  itWithCursorSqlite('rejects a mismatched Cursor store session ID', async () => {
    await writeResumeStore('cursor', {
      acpSessionId: CURSOR_ACP_FIXTURE_SESSION_ID,
      acpCwd: CURSOR_ACP_FIXTURE_CWD,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      CURSOR_ACP_FIXTURE_SESSION_ID,
    );
    await writeCursorAcpWorkerSessionFixture(sessionDirectory, {
      storeSessionId: 'another-cursor-session',
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'cursor',
      status: 'unavailable',
      reason: expect.stringContaining('session ID が SessionResumeStore と一致しません'),
      messages: [],
    });
  });

  itWithCursorSqlite('rejects a mismatched Cursor metadata cwd', async () => {
    await writeResumeStore('cursor', {
      acpSessionId: CURSOR_ACP_FIXTURE_SESSION_ID,
      acpCwd: CURSOR_ACP_FIXTURE_CWD,
    });
    const sessionDirectory = join(
      homeRoot,
      '.cursor',
      'acp-sessions',
      CURSOR_ACP_FIXTURE_SESSION_ID,
    );
    await writeCursorAcpWorkerSessionFixture(sessionDirectory, {
      cwd: '/tmp/another-cursor-worker',
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'cursor',
      status: 'unavailable',
      reason: expect.stringContaining('metadata の cwd'),
      messages: [],
    });
  });

  it('returns unavailable when the Codex rollout is missing', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'codex',
      status: 'unavailable',
      reason: expect.stringContaining('rollout が見つかりません'),
      messages: [],
    });
  });

  it('returns unavailable when the Codex rollout contains malformed JSONL', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    await writeCodexAcpRollout({
      content: '{"timestamp":"2026-11-09T14:03:00.000Z","type":"session_meta"',
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('不正な行'),
      messages: [],
    });
  });

  it('returns unavailable when the Codex rollout session ID differs', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    const fixture = await readFile(CODEX_FIXTURE_PATH, 'utf8');
    const mismatchedFixture = fixture.replace(
      `"id":"${CODEX_SESSION_ID}"`,
      '"id":"019a4b21-9c0e-7a44-b9ad-6a8df4fa7721"',
    );
    await writeCodexAcpRollout({ content: mismatchedFixture });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('session ID が保存状態と一致しません'),
      messages: [],
    });
  });

  it('returns unavailable when the Codex rollout cwd differs', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    const fixture = await readFile(CODEX_FIXTURE_PATH, 'utf8');
    await writeCodexAcpRollout({
      content: fixture.replaceAll(CODEX_CWD, '/tmp/codex-acp-other-cwd'),
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('cwd が保存状態と一致しません'),
      messages: [],
    });
  });

  it('returns unavailable when active and archived Codex rollouts are ambiguous', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    await writeCodexAcpRollout();
    await writeCodexAcpRollout({
      archived: true,
      fileName: `rollout-${CODEX_FILENAME_TIMESTAMP}-${CODEX_SESSION_ID}_019a4b21-9c0e-7a44-b9ad-6a8df4fa7721.jsonl`,
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('rollout が複数'),
      messages: [],
    });
  });

  it('reads an archived Codex revert rollout by its thread ID', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    await writeCodexAcpRollout({
      archived: true,
      fileName: `rollout-${CODEX_FILENAME_TIMESTAMP}-${CODEX_SESSION_ID}_019a4b21-9c0e-7a44-b9ad-6a8df4fa7721.jsonl`,
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Codex ACP fixture user message.' },
        { role: 'assistant', text: 'Codex ACP fixture assistant reply.' },
      ],
    });
  });

  it('prefers the plain Codex rollout over a compressed sibling', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    await writeCodexAcpRollout();
    const fixture = await readFile(CODEX_FIXTURE_PATH, 'utf8');
    await writeCodexAcpRollout({
      compressed: true,
      content: fixture.replace(
        'Codex ACP fixture user message.',
        'Compressed sibling must not win.',
      ),
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Codex ACP fixture user message.' },
        { role: 'assistant', text: 'Codex ACP fixture assistant reply.' },
      ],
    });
  });

  it('resolves absolute and relative CODEX_HOME values from the correct cwd', async () => {
    const workerCwd = join(tempRoot, 'worker-cwd');
    const cliCwd = process.cwd();
    const customCodexHome = join(tempRoot, 'custom-codex-home');

    await mkdir(workerCwd, { recursive: true });
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: workerCwd,
    });

    vi.stubEnv('CODEX_HOME', customCodexHome);
    const fixture = await readFile(CODEX_FIXTURE_PATH, 'utf8');
    await writeCodexAcpRollout({
      codexHome: customCodexHome,
      content: fixture.replaceAll(CODEX_CWD, workerCwd),
    });

    const configuredHomeResult = await readHistory();
    expect(configuredHomeResult.status).toBe('supported');

    const relativeCodexHome = relative(workerCwd, customCodexHome);
    expect(resolve(workerCwd, relativeCodexHome)).toBe(customCodexHome);
    expect(resolve(cliCwd, relativeCodexHome)).not.toBe(customCodexHome);
    vi.stubEnv('CODEX_HOME', relativeCodexHome);
    const relativeHomeResult = await readHistory();
    expect(relativeHomeResult).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Codex ACP fixture user message.' },
        { role: 'assistant', text: 'Codex ACP fixture assistant reply.' },
      ],
    });
  });

  it('reads compressed Codex rollouts when Node supports zstd', async () => {
    await writeResumeStore('codex', {
      acpSessionId: CODEX_SESSION_ID,
      acpCwd: CODEX_CWD,
    });
    const zlib = await import('node:zlib');
    const createZstdDecompress = (
      zlib as unknown as {
        createZstdDecompress?: () => Transform;
      }
    ).createZstdDecompress;
    const compressedPath = await writeCodexAcpRollout({ compressed: true });

    const result = await readHistory();

    if (!createZstdDecompress) {
      expect(result).toMatchObject({
        status: 'unavailable',
        reason: expect.stringContaining('zstd に対応していません'),
        messages: [],
      });
      return;
    }
    expect(compressedPath).toMatch(/\.jsonl\.zst$/u);
    expect(result).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Codex ACP fixture user message.' },
        { role: 'assistant', text: 'Codex ACP fixture assistant reply.' },
      ],
    });
  });

  it('reads user and assistant text from the active Pi branch only', async () => {
    const transcriptPath = await writePiAcpSessionMap();

    const result = await readHistory({ includeSourceFiles: true });

    expect(result).toMatchObject({
      conductorAgentId: CONDUCTOR_AGENT_ID,
      worker: WORKER_NAME,
      preset: 'pi',
      status: 'supported',
      reader: 'pi-acp-jsonl',
      messages: [
        {
          source: 'worker:implementer',
          providerId: 'root-user',
          role: 'user',
          at: 1_800_000_000_000,
          text: 'Earlier worker request remains on the active branch.',
        },
        {
          source: 'worker:implementer',
          providerId: 'current-user',
          role: 'user',
          at: 1_800_000_000_002,
          text: 'Pi ACP fixture user message.',
        },
        {
          source: 'worker:implementer',
          providerId: 'current-assistant',
          role: 'assistant',
          at: 1_800_000_000_005,
          text: 'Pi ACP fixture assistant reply.',
        },
      ],
      sourceFiles: [transcriptPath],
    });
    expect(JSON.stringify(result)).not.toContain('Abandoned branch');
    expect(JSON.stringify(result)).not.toContain('TOOL_SECRET');
    expect(JSON.stringify(result)).not.toContain('THINKING_SECRET');
  });

  it('feeds actual workers judge output into replay using the verified Pi source path', async () => {
    const entries = (await readFile(FIXTURE_PATH, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    const parent = entries.find((entry) => entry.id === 'tool-call');
    const call = parent.message.content.find((part: { type: string }) => part.type === 'toolCall');
    call.name = 'codemode'; call.arguments = { code: 'await tools.read(...)' };
    const result = entries.find((entry) => entry.id === 'tool-result');
    result.message.nestedCalls = { complete: true, calls: [{ id: 'fixture-tool-call/1', name: 'read', arguments: { path: 'file.txt' }, status: 'ok' }] };
    const transcript = `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
    const path = await writePiAcpSessionMap({ transcriptContent: transcript });
    const log = join(tempRoot, 'review.jsonl');
    const requestId = 'perm-00000000-0000-0000-0000-000000000001';
    const review = `${JSON.stringify({ event: 'permission_request.waiting', requestId, toolCallId: 'fixture-tool-call/1', toolName: 'read' })}\n${JSON.stringify({ event: 'ensemble_model_judge.defer.model_deferred', requestId })}\n`;
    await writeFile(log, review);
    const data = await readWorkerJudgeHistory({ repoRoot, conductorAgentId: CONDUCTOR_AGENT_ID, githubRepo: 'otolab/agents-ensemble', reviewLog: log });
    const calls = await selectJudgeRecords(data, { repoRoot, githubRepo: 'otolab/agents-ensemble', workerSessions: [`${WORKER_NAME}=1:${ACP_SESSION_ID}`], tool: 'read', deferReason: 'model_deferred' }, [], projectJudgeContext, readWorkerSessionHistory);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ inputSource: 'nested-request', provenance: { sessionFile: path, sessionId: ACP_SESSION_ID, requestId }, input: { nested: true, operation: { input: { path: 'file.txt' } } } });
    expect(await readFile(path, 'utf8')).toBe(transcript);
    expect(await readFile(log, 'utf8')).toBe(review);
  });

  it('keeps model defer rationales on each history row without changing request totals', async () => {
    await writePiAcpSessionMap();
    const requestId = 'perm-00000000-0000-0000-0000-000000000001';
    const event = 'ensemble_model_judge.defer.model_deferred';
    const rows = [
      { event: 'permission_request.waiting', requestId, toolCallId: 'fixture-tool-call', toolName: 'read' },
      { event, requestId, rationale: 'Needs destination approval.' },
      { event: 'ensemble_model_judge.defer.timeout', requestId, rationale: 'Not a model rationale.' },
      { event, requestId, rationale: 'Needs scope clarification.' },
      { event, requestId }, // Old model-defer log with no saved rationale.
      { event, requestId, rationale: 17 },
    ];
    const reviewLog = join(tempRoot, 'defer-rationales.jsonl');
    await writeFile(reviewLog, rows.map(row => JSON.stringify(row)).join('\n'));
    const result = await readWorkerJudgeHistory({ repoRoot, conductorAgentId: CONDUCTOR_AGENT_ID, githubRepo: 'otolab/agents-ensemble', reviewLog });
    expect(result.totals).toMatchObject({ requests: 1, defer: 1, allow: 0, deny: 0,
      deferReasons: { model_deferred: 1, timeout: 1 } });
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({ outcomes: ['defer'], deferReasons: ['model_deferred', 'timeout'], ambiguous: true });
    expect(result.records[0]!.history.map(row => row.rationale)).toEqual([
      'Needs destination approval.', null, 'Needs scope clarification.', null, null,
    ]);
    expect(JSON.stringify(result)).not.toContain('Not a model rationale.');
  });

  it('reads builtin Pi transcripts from the repo and worker scoped user path', async () => {
    const transcriptPath = await writePiAcpSessionMap({ runtime: 'builtin' });

    const result = await readHistory({ includeSourceFiles: true });

    expect(result).toMatchObject({
      preset: 'pi',
      status: 'supported',
      reader: 'pi-acp-jsonl',
      messages: [
        { role: 'user', text: 'Earlier worker request remains on the active branch.' },
        { role: 'user', text: 'Pi ACP fixture user message.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
      sourceFiles: [transcriptPath],
    });
    expect(transcriptPath).toBe(
      join(
        resolveEnsemblePaths({ repoRoot }).piWorkerSessionsDir(
          WORKER_NAME,
          ISSUE_NUMBER,
        ),
        'pi-acp-worker-session.jsonl',
      ),
    );
  });

  it('reads custom-root Issue history from the root saved with the session', async () => {
    const agentDir = join(tempRoot, 'configured-pi-root');
    const transcriptPath = await writePiAcpSessionMap({
      runtime: 'builtin',
      agentDir,
    });
    vi.stubEnv('PI_CODING_AGENT_DIR', join(tempRoot, 'changed-current-root'));

    const result = await readHistory({ includeSourceFiles: true });

    expect(result).toMatchObject({
      status: 'supported',
      messages: expect.arrayContaining([
        expect.objectContaining({ text: 'Pi ACP fixture user message.' }),
      ]),
      sourceFiles: [transcriptPath],
    });
    expect(transcriptPath).toBe(
      join(
        resolveEnsemblePaths({ repoRoot, piAgentDir: agentDir })
          .piWorkerSessionsDir(WORKER_NAME, ISSUE_NUMBER),
        'pi-acp-worker-session.jsonl',
      ),
    );
  });

  it('reads builtin Pi transcripts from workspace scoped storage', async () => {
    const issueUrl = 'workspace://test-workspace';
    const agentDir = join(tempRoot, 'workspace-pi-root');
    const paths = resolveEnsemblePaths({
      repoRoot,
      userEnsembleRoot: userRoot,
      piAgentDir: agentDir,
    });
    const workerHome = paths.piWorkspaceWorkerDir(
      WORKER_NAME,
      'test-workspace',
    );
    const transcriptPath = join(
      paths.piWorkspaceWorkerSessionsDir(WORKER_NAME, 'test-workspace'),
      'session.jsonl',
    );
    const mapPath = join(
      paths.piWorkspaceWorkerDir(WORKER_NAME, 'test-workspace'),
      '.pi', 'pi-acp', 'session-map.json',
    );
    await mkdir(dirname(transcriptPath), { recursive: true });
    await writeFile(transcriptPath, await readFile(FIXTURE_PATH));
    await mkdir(dirname(mapPath), { recursive: true });
    await writeFile(mapPath, JSON.stringify({
      version: 1,
      sessions: {
        [ACP_SESSION_ID]: {
          sessionId: ACP_SESSION_ID,
          cwd: ACP_CWD,
          sessionFile: transcriptPath,
          updatedAt: '2027-01-15T08:00:00.000Z',
        },
      },
    }));
    const store: SessionResumeStore = {
      version: 1,
      conductorAgentId: CONDUCTOR_AGENT_ID,
      issueUrl,
      repoRoot,
      profile: { workers: [{ name: WORKER_NAME, kind: 'implementer' }] },
      openQuestions: [],
      sequence: 0,
      workers: {
        [WORKER_NAME]: {
          acpSessionId: ACP_SESSION_ID,
          acpCwd: ACP_CWD,
          piWorkerHome: workerHome,
          acpSpawn: { preset: 'pi', command: 'pi-acp', args: [], piRuntime: 'builtin' },
        },
      },
      updatedAt: Date.now(),
    };
    await saveSessionResumeStore(
      paths.workspaceSessionResumeStorePath('test-workspace', CONDUCTOR_AGENT_ID),
      store,
    );
    const result = await readWorkerSessionHistory({
      repoRoot, issueUrl, conductorAgentId: CONDUCTOR_AGENT_ID, workerName: WORKER_NAME,
    });
    expect(result.status).toBe('supported');
    expect(result.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Pi ACP fixture user message.' }),
    ]));
    const current = store.workers[WORKER_NAME]!;
    store.workers[WORKER_NAME] = {
      ...current,
      acpSessionId: 'workspace-new',
      generations: [{
        acpSessionId: current.acpSessionId,
        acpCwd: current.acpCwd,
        piWorkerHome: current.piWorkerHome,
        acpSpawn: current.acpSpawn,
        repoRoot, issueUrl, replacedAt: Date.now(),
        reason: 'explicit', nextSessionId: 'workspace-new',
      }],
    };
    await saveSessionResumeStore(
      paths.workspaceSessionResumeStorePath('test-workspace', CONDUCTOR_AGENT_ID),
      store,
    );
    const old = await readWorkerSessionHistory({
      userEnsembleRoot: userRoot, issueUrl, conductorAgentId: CONDUCTOR_AGENT_ID,
      workerName: WORKER_NAME, generation: 1,
    });
    expect(old.status).toBe('supported');
    expect(old.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Pi ACP fixture user message.' }),
    ]));
  });

  it('selects a prior generation using its original repository and cwd', async () => {
    const oldRoot = join(tempRoot, 'old-clone');
    await mkdir(oldRoot, { recursive: true });
    await writePiAcpSessionMap({ runtime: 'builtin', repoRoot: oldRoot });
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const issueUrl = `https://github.com/otolab/agents-ensemble/issues/${ISSUE_NUMBER}`;
    const path = paths.canonicalSessionResumeStorePath(issueUrl, CONDUCTOR_AGENT_ID);
    const store = (await loadSessionResumeStore(path))!;
    const old = store.workers[WORKER_NAME]!;
    store.repoRoot = repoRoot;
    store.workers[WORKER_NAME] = {
      ...old,
      acpSessionId: 'new-session',
      generations: [{
        acpSessionId: old.acpSessionId, acpCwd: old.acpCwd, acpSpawn: old.acpSpawn,
        repoRoot: oldRoot, issueUrl, replacedAt: Date.now(),
        reason: 'session_load_failed', nextSessionId: 'new-session',
      }],
    };
    await saveSessionResumeStore(path, store);
    const result = await readWorkerSessionHistory({
      repoRoot, issueUrl, conductorAgentId: CONDUCTOR_AGENT_ID,
      workerName: WORKER_NAME, generation: 1,
    });
    expect(result.status).toBe('supported');
    expect(result.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Pi ACP fixture user message.' }),
    ]));
    await expect(readWorkerSessionHistory({
      repoRoot, issueUrl, conductorAgentId: CONDUCTOR_AGENT_ID,
      workerName: WORKER_NAME, generation: 3,
    })).rejects.toThrow('Unknown worker session generation');
  });

  it('reads builtin Pi worker history from the saved clone path-hash', async () => {
    const savedRepoRoot = join(tempRoot, 'saved-clone');
    await mkdir(savedRepoRoot, { recursive: true });
    const transcriptPath = await writePiAcpSessionMap({
      runtime: 'builtin',
      repoRoot: savedRepoRoot,
    });

    const result = await readHistory({ includeSourceFiles: true });

    expect(result).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Earlier worker request remains on the active branch.' },
        { role: 'user', text: 'Pi ACP fixture user message.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
      sourceFiles: [transcriptPath],
    });
  });

  it('reads same-named builtin workers from their separate Issue maps', async () => {
    const issueOne = 654;
    const issueTwo = 655;
    const sessionOne = 'pi-issue-654-session';
    const sessionTwo = 'pi-issue-655-session';
    const conductorOne = 'worker-history-issue-654';
    const conductorTwo = 'worker-history-issue-655';
    const cwdOne = join(tempRoot, 'issue-654-worktree');
    const cwdTwo = join(tempRoot, 'issue-655-worktree');

    const [transcriptOne, transcriptTwo] = await Promise.all([
      writePiAcpSessionMap({
        runtime: 'builtin',
        issueNumber: issueOne,
        conductorAgentId: conductorOne,
        acpCwd: cwdOne,
        sessionId: sessionOne,
        messageText: 'Issue 654 worker conversation.',
      }),
      writePiAcpSessionMap({
        runtime: 'builtin',
        issueNumber: issueTwo,
        conductorAgentId: conductorTwo,
        acpCwd: cwdTwo,
        sessionId: sessionTwo,
        messageText: 'Issue 655 worker conversation.',
      }),
    ]);

    const [historyOne, historyTwo] = await Promise.all([
      readHistory({
        conductorAgentId: conductorOne,
        includeSourceFiles: true,
      }),
      readHistory({
        conductorAgentId: conductorTwo,
        includeSourceFiles: true,
      }),
    ]);

    expect(historyOne).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Earlier worker request remains on the active branch.' },
        { role: 'user', text: 'Issue 654 worker conversation.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
      sourceFiles: [transcriptOne],
    });
    expect(historyTwo).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Earlier worker request remains on the active branch.' },
        { role: 'user', text: 'Issue 655 worker conversation.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
      sourceFiles: [transcriptTwo],
    });
    expect(transcriptOne).not.toBe(transcriptTwo);

    const paths = resolveEnsemblePaths({ repoRoot });
    const mapOne = JSON.parse(
      await readFile(
        paths.piWorkerSessionMapPath(WORKER_NAME, issueOne),
        'utf8',
      ),
    ) as { sessions: Record<string, unknown> };
    const mapTwo = JSON.parse(
      await readFile(
        paths.piWorkerSessionMapPath(WORKER_NAME, issueTwo),
        'utf8',
      ),
    ) as { sessions: Record<string, unknown> };
    expect(Object.keys(mapOne.sessions)).toEqual([sessionOne]);
    expect(Object.keys(mapTwo.sessions)).toEqual([sessionTwo]);
  });

  it('does not guess a builtin Pi transcript when its map is missing', async () => {
    const transcriptPath = await writePiAcpSessionMap({ runtime: 'builtin' });
    const paths = resolveEnsemblePaths({ repoRoot });
    await rm(
      paths.piWorkerSessionMapPath(WORKER_NAME, ISSUE_NUMBER),
      { force: true },
    );

    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'pi',
      status: 'unavailable',
      reason: expect.stringContaining('session map が見つかりません'),
      messages: [],
    });
    await expect(readFile(transcriptPath, 'utf8')).resolves.toContain(
      'Pi ACP fixture user message.',
    );
  });

  it('reads a legacy builtin session map before the wrapper migrates it', async () => {
    const transcriptPath = await writePiAcpSessionMap({
      runtime: 'builtin',
      legacyMap: true,
    });

    const result = await readHistory({ includeSourceFiles: true });

    expect(result).toMatchObject({
      preset: 'pi',
      status: 'supported',
      reader: 'pi-acp-jsonl',
      messages: [
        { role: 'user', text: 'Earlier worker request remains on the active branch.' },
        { role: 'user', text: 'Pi ACP fixture user message.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
      sourceFiles: [transcriptPath],
    });
    expect(transcriptPath).toBe(
      join(
        resolveEnsemblePaths({ repoRoot }).piWorkerSessionsDir(
          WORKER_NAME,
          ISSUE_NUMBER,
        ),
        'pi-acp-worker-session.jsonl',
      ),
    );
  });

  it('does not fall back to an older map when the selected map lacks the session', async () => {
    await writePiAcpSessionMap({ runtime: 'builtin' });
    const paths = resolveEnsemblePaths({ repoRoot });
    const mapPath = paths.piWorkerSessionMapPath(WORKER_NAME, ISSUE_NUMBER);
    const legacyMapPath = join(
      paths.piWorkerDir(WORKER_NAME, ISSUE_NUMBER),
      'session-map.json',
    );
    await writeFile(mapPath, JSON.stringify({ version: 1, sessions: {} }));
    await mkdir(dirname(legacyMapPath), { recursive: true });
    await writeFile(
      legacyMapPath,
      JSON.stringify({
        version: 1,
        sessions: {
          [ACP_SESSION_ID]: {
            sessionId: ACP_SESSION_ID,
            cwd: ACP_CWD,
            sessionFile: join(
              paths.piWorkerSessionsDir(WORKER_NAME, ISSUE_NUMBER),
              'pi-acp-worker-session.jsonl',
            ),
          },
        },
      }),
    );

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('選択された session map'),
      messages: [],
    });
  });

  it('rejects a builtin Pi map that points outside its worker homes', async () => {
    await writePiAcpSessionMap({ runtime: 'builtin' });
    const paths = resolveEnsemblePaths({ repoRoot });
    const mapPath = paths.piWorkerSessionMapPath(WORKER_NAME, ISSUE_NUMBER);
    const outsideTranscript = join(tempRoot, 'outside-session.jsonl');
    await writeFile(outsideTranscript, await readFile(FIXTURE_PATH));
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 1,
        sessions: {
          [ACP_SESSION_ID]: {
            sessionId: ACP_SESSION_ID,
            cwd: ACP_CWD,
            sessionFile: outsideTranscript,
          },
        },
      }),
    );

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('worker storage 外'),
      messages: [],
    });
  });

  it('reads a pre-Issue builtin map and transcript before wrapper migration', async () => {
    const sessionId = 'pre-issue-builtin-session';
    const conductorAgentId = 'worker-history-pre-issue';
    const legacyHome = resolveEnsemblePaths({
      repoRoot,
    }).legacyPiWorkerDir(WORKER_NAME);
    const transcriptPath = join(
      legacyHome,
      'sessions',
      `${sessionId}.jsonl`,
    );
    const mapPath = join(
      legacyHome,
      '.pi',
      'pi-acp',
      'session-map.json',
    );
    await writeResumeStore('pi', {
      piRuntime: 'builtin',
      issueNumber: ISSUE_NUMBER,
      conductorAgentId,
      acpSessionId: sessionId,
      acpCwd: ACP_CWD,
    });
    await mkdir(dirname(transcriptPath), { recursive: true });
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    await writeFile(
      transcriptPath,
      fixture.replaceAll(ACP_SESSION_ID, sessionId),
      'utf8',
    );
    await mkdir(dirname(mapPath), { recursive: true });
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 1,
        sessions: {
          [sessionId]: {
            sessionId,
            cwd: ACP_CWD,
            sessionFile: transcriptPath,
          },
        },
      }),
    );

    const result = await readHistory({
      conductorAgentId,
      includeSourceFiles: true,
    });

    expect(result).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Earlier worker request remains on the active branch.' },
        { role: 'user', text: 'Pi ACP fixture user message.' },
        { role: 'assistant', text: 'Pi ACP fixture assistant reply.' },
      ],
      sourceFiles: [transcriptPath],
    });
  });

  it('does not change an empty Pi transcript while reading it', async () => {
    const transcriptPath = await writePiAcpSessionMap({
      transcriptContent: '',
    });
    const before = await readFile(transcriptPath, 'utf8');

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('session header'),
      messages: [],
    });
    expect(await readFile(transcriptPath, 'utf8')).toBe(before);
  });

  it('reads a legacy Pi v1 transcript in memory without rewriting it', async () => {
    const legacyTranscript = [
      JSON.stringify({
        type: 'session',
        version: 1,
        id: ACP_SESSION_ID,
        timestamp: '2027-01-15T08:00:00.000Z',
        cwd: ACP_CWD,
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2027-01-15T08:00:01.000Z',
        message: {
          role: 'user',
          content: 'Legacy Pi user message.',
          timestamp: 1_800_000_000_001,
        },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2027-01-15T08:00:02.000Z',
        message: {
          role: 'assistant',
          content: 'Legacy Pi assistant reply.',
          timestamp: 1_800_000_000_002,
        },
      }),
    ].join('\n');
    const transcriptPath = await writePiAcpSessionMap({
      transcriptContent: legacyTranscript,
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'supported',
      messages: [
        { role: 'user', text: 'Legacy Pi user message.' },
        { role: 'assistant', text: 'Legacy Pi assistant reply.' },
      ],
    });
    expect(await readFile(transcriptPath, 'utf8')).toBe(legacyTranscript);
  });

  it('rejects a transcript whose header cwd differs from the saved cwd', async () => {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    const [headerLine, ...remainingLines] = fixture.split('\n');
    const transcriptHeader = JSON.parse(headerLine ?? '') as {
      cwd: string;
    };
    const transcript = [
      JSON.stringify({
        ...transcriptHeader,
        cwd: '/tmp/pi-acp-different-cwd',
      }),
      ...remainingLines,
    ].join('\n');
    const transcriptPath = await writePiAcpSessionMap({
      transcriptContent: transcript,
    });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('transcript header の cwd'),
      messages: [],
    });
    expect(await readFile(transcriptPath, 'utf8')).toBe(transcript);
  });

  it('returns unavailable for a malformed Pi transcript header', async () => {
    const transcriptPath = await writePiAcpSessionMap({
      transcriptContent: 'not json\n',
    });
    const before = await readFile(transcriptPath, 'utf8');

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('有効な session header'),
      messages: [],
    });
    expect(await readFile(transcriptPath, 'utf8')).toBe(before);
  });

  it('returns unavailable when the Pi ACP map has no entry for the saved session', async () => {
    const result = await readHistory();

    expect(result).toMatchObject({
      preset: 'pi',
      status: 'unavailable',
      reason: expect.stringContaining('session map が見つかりません'),
      messages: [],
    });
  });

  it('returns unavailable when the Pi ACP map cwd differs from the saved cwd', async () => {
    await writePiAcpSessionMap({ mapCwd: '/tmp/pi-acp-other-map-cwd' });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('session map の cwd'),
      messages: [],
    });
  });

  it('returns unavailable when the Pi ACP map points to a missing transcript', async () => {
    await writePiAcpSessionMap({ writeTranscript: false });

    const result = await readHistory();

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('transcript file が見つかりません'),
      messages: [],
    });
  });

  it('returns unsupported when an older or unsupported preset is saved', async () => {
    await writeResumeStore(undefined);
    const missingPreset = await readHistory();
    expect(missingPreset).toMatchObject({
      preset: null,
      status: 'unsupported',
      reason: expect.stringContaining('preset がない'),
      messages: [],
    });

    await writeResumeStore('custom');
    const customPreset = await readHistory();
    expect(customPreset).toMatchObject({
      preset: 'custom',
      status: 'unsupported',
      reason: expect.stringContaining('custom'),
      messages: [],
    });
  });

  async function readHistory(
    options: {
      conductorAgentId?: string;
      githubRepo?: string;
      includeSourceFiles?: boolean;
      workerName?: string;
    } = {},
  ) {
    return readWorkerSessionHistory({
      repoRoot,
      conductorAgentId: options.conductorAgentId ?? CONDUCTOR_AGENT_ID,
      workerName: options.workerName ?? WORKER_NAME,
      githubRepo: 'otolab/agents-ensemble',
      ...options,
    });
  }

  async function writeResumeStore(
    preset: 'pi' | 'codex' | 'cursor' | 'custom' | undefined,
    workerSession: {
      acpSessionId?: string;
      acpCwd?: string;
      conductorAgentId?: string;
      issueNumber?: number;
      piRuntime?: 'builtin';
      piWorkerHome?: string;
      repoRoot?: string;
      workerName?: string;
    } = {},
  ): Promise<void> {
    const conductorAgentId =
      workerSession.conductorAgentId ?? CONDUCTOR_AGENT_ID;
    const issueNumber = workerSession.issueNumber ?? ISSUE_NUMBER;
    const workerName = workerSession.workerName ?? WORKER_NAME;
    const resumeStore: SessionResumeStore = {
      version: 1,
      conductorAgentId,
      issueUrl: `https://github.com/otolab/agents-ensemble/issues/${issueNumber}`,
      repoRoot: workerSession.repoRoot ?? repoRoot,
      profile: {
        workers: [{ name: workerName, kind: 'implementer' }],
      },
      openQuestions: [],
      sequence: 0,
      workers: {
        [workerName]: {
          acpSessionId: workerSession.acpSessionId ?? ACP_SESSION_ID,
          acpCwd: workerSession.acpCwd ?? ACP_CWD,
          ...(workerSession.piWorkerHome
            ? { piWorkerHome: workerSession.piWorkerHome }
            : {}),
          ...(preset
            ? {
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
                  ...(workerSession.piRuntime
                    ? { piRuntime: workerSession.piRuntime }
                    : {}),
                },
              }
            : {}),
        },
      },
      updatedAt: 1_800_000_000_000,
    };
    const paths = resolveEnsemblePaths({ repoRoot, userEnsembleRoot: userRoot });
    const path = paths.canonicalSessionResumeStorePath(
      `https://github.com/otolab/agents-ensemble/issues/${issueNumber}`,
      conductorAgentId,
    );
    await mkdir(dirname(path), { recursive: true });
    await saveSessionResumeStore(path, resumeStore);
  }

  async function writeCodexAcpRollout(
    options: {
      codexHome?: string;
      archived?: boolean;
      fileName?: string;
      content?: string;
      compressed?: boolean;
    } = {},
  ): Promise<string> {
    const codexHome = options.codexHome ?? join(homeRoot, '.codex');
    const fileName =
      options.fileName ??
      `rollout-${CODEX_FILENAME_TIMESTAMP}-${CODEX_SESSION_ID}${
        options.compressed ? '.jsonl.zst' : '.jsonl'
      }`;
    const rolloutPath = join(
      codexHome,
      options.archived ? 'archived_sessions' : 'sessions',
      ...(options.archived ? [] : ['2026', '11', '09']),
      fileName,
    );
    await mkdir(dirname(rolloutPath), { recursive: true });

    const content =
      options.content ?? (await readFile(CODEX_FIXTURE_PATH, 'utf8'));
    await writeFile(
      rolloutPath,
      options.compressed ? await compressZstd(content) : content,
    );
    return rolloutPath;
  }

  async function compressZstd(content: string): Promise<Buffer> {
    const zlib = await import('node:zlib');
    const createZstdCompress = (
      zlib as unknown as {
        createZstdCompress?: () => Transform;
      }
    ).createZstdCompress;
    if (!createZstdCompress) return Buffer.from(content);

    const compressor = createZstdCompress();
    const chunks: Buffer[] = [];
    const compressed = new Promise<Buffer>((resolve, reject) => {
      compressor.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      compressor.once('error', reject);
      compressor.once('end', () => resolve(Buffer.concat(chunks)));
    });
    compressor.end(content);
    return compressed;
  }

  async function writePiAcpSessionMap(
    options: {
      acpCwd?: string;
      conductorAgentId?: string;
      issueNumber?: number;
      messageText?: string;
      mapCwd?: string;
      sessionId?: string;
      transcriptContent?: string;
      writeTranscript?: boolean;
      runtime?: 'builtin';
      legacyMap?: boolean;
      repoRoot?: string;
      agentDir?: string;
    } = {},
  ): Promise<string> {
    const issueNumber = options.issueNumber ?? ISSUE_NUMBER;
    const conductorAgentId =
      options.conductorAgentId ?? CONDUCTOR_AGENT_ID;
    const sessionId = options.sessionId ?? ACP_SESSION_ID;
    const acpCwd = options.acpCwd ?? ACP_CWD;
    if (options.runtime === 'builtin') {
      const paths = resolveEnsemblePaths({
        repoRoot: options.repoRoot ?? repoRoot,
        userEnsembleRoot: userRoot,
        ...(options.agentDir ? { piAgentDir: options.agentDir } : {}),
      });
      await writeResumeStore('pi', {
        conductorAgentId,
        issueNumber,
        acpSessionId: sessionId,
        acpCwd,
        piRuntime: 'builtin',
        ...(options.repoRoot ? { repoRoot: options.repoRoot } : {}),
        ...(options.agentDir
          ? {
              piWorkerHome: paths.piWorkerDir(WORKER_NAME, issueNumber),
            }
          : {}),
      });
    }
    const paths = resolveEnsemblePaths({
      repoRoot: options.repoRoot ?? repoRoot,
      ...(options.agentDir ? { piAgentDir: options.agentDir } : {}),
    });
    const transcriptPath =
      options.runtime === 'builtin'
        ? join(
            paths.piWorkerSessionsDir(WORKER_NAME, issueNumber),
            options.sessionId
              ? `${sessionId}.jsonl`
              : 'pi-acp-worker-session.jsonl',
          )
        : join(
            homeRoot,
            '.pi',
            'agent',
            'sessions',
            'pi-acp-worker-session.jsonl',
          );
    if (options.writeTranscript !== false) {
      await mkdir(dirname(transcriptPath), { recursive: true });
      if (options.transcriptContent === undefined) {
        const fixture = await readFile(FIXTURE_PATH, 'utf8');
        await writeFile(
          transcriptPath,
          fixture
            .replaceAll(ACP_SESSION_ID, sessionId)
            .replaceAll(ACP_CWD, acpCwd)
            .replace(
              'Pi ACP fixture user message.',
              options.messageText ?? 'Pi ACP fixture user message.',
            ),
          'utf8',
        );
      } else {
        await writeFile(transcriptPath, options.transcriptContent, 'utf8');
      }
    }

    const mapPath =
      options.runtime === 'builtin'
        ? options.legacyMap
          ? join(
              paths.piWorkerDir(WORKER_NAME, issueNumber),
              'session-map.json',
            )
          : paths.piWorkerSessionMapPath(WORKER_NAME, issueNumber)
        : join(homeRoot, '.pi', 'pi-acp', 'session-map.json');
    await mkdir(dirname(mapPath), { recursive: true });
    await writeFile(
      mapPath,
      `${JSON.stringify(
        {
          version: 1,
          sessions: {
            [sessionId]: {
              sessionId,
              cwd: options.mapCwd ?? acpCwd,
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
    return transcriptPath;
  }
});
