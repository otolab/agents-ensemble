import { resolve } from 'node:path';
import chalk, { Chalk } from 'chalk';
import { escapeTerminalControlCharacters } from '@agents-ensemble/core';
import {
  CONDUCTOR_MESSAGE_PAGE_DEFAULT_LIMIT,
  CONDUCTOR_PROVIDER_HISTORY_LIMIT,
  findSessionResumeStoreBySelector,
  getWorkerSessionHistoryReaderSupport,
  harnessPhaseFromLegacyLifecycle,
  listConductorProviderHistory,
  listLocatedSessionResumeStoresPage,
  loadOpenQuestionsStore,
  loadSessionStateStore,
  readWorkerSessionHistory,
  sessionSnapshotPaths,
  type ConductorBackend,
  type ConductorProviderHistoryMessage,
  type HarnessPhase,
  type LocatedSessionResumeStore,
  type SessionLifecycle,
  type SessionResumeStore,
  type SessionResumeStoreLocation,
  type WorkerSessionHistoryReaderSupport,
  type WorkerSessionHistoryResult,
  type WorkerSessionFailure,
  type WorkerSessionGeneration,
} from '@agents-ensemble/core/operator-runtime';

export interface SessionListEntry {
  conductorAgentId: string;
  issueUrl: string;
  conductorBackend: ConductorBackend;
  updatedAt: number;
  lifecycle: SessionLifecycle;
  harnessPhase: HarnessPhase | null;
  workers: string[];
  workerSummaries: SessionListWorkerSummary[];
  location: SessionResumeStoreLocation;
}

export interface SessionListWorkerSummary {
  worker: string;
  currentSessionId: string | null;
  failureCount: number;
  latestFailure: WorkerSessionFailure;
}

export interface SessionListResult {
  repoRoot: string;
  dataAsOf: string;
  total: number;
  sessions: SessionListEntry[];
  nextCursor?: string;
}

export interface SessionShowResult {
  repoRoot: string;
  session: SessionListEntry;
  workerReaders: Array<
    WorkerSessionHistoryReaderSupport & { worker: string }
  >;
  workerSessions: Array<{
    worker: string;
    currentSessionId: string | null;
    generations: WorkerSessionGeneration[];
    failures: WorkerSessionFailure[];
    processDiagnostics?: NonNullable<SessionResumeStore['workerProcessDiagnostics']>[string];
  }>;
  paths: {
    sessionResumeStore: string;
  };
  relatedData: {
    openQuestions: {
      path: string;
      found: boolean;
      summary: {
        sequence: number;
        total: number;
        open: number;
        answered: number;
      } | null;
    };
    sessionState: {
      path: string;
      found: boolean;
      summary: {
        currentReportedAt: number;
        historyCount: number;
      } | null;
    };
  };
}

export interface SessionMessagesResult {
  conductorAgentId: string;
  backend: ConductorBackend;
  messages: ConductorProviderHistoryMessage[];
  hasMore: boolean;
}

export type SessionWorkerMessagesResult = WorkerSessionHistoryResult;

export async function listSavedSessions(input: {
  repoRoot: string;
  githubRepo?: string;
  issueUrl?: string;
  conductorAgentId?: string;
  limit?: number;
  cursor?: string;
}): Promise<SessionListResult> {
  const repoRoot = resolve(input.repoRoot);
  const page = await listLocatedSessionResumeStoresPage(repoRoot, {
    githubRepo: input.githubRepo,
    issueUrl: input.issueUrl,
    conductorAgentId: input.conductorAgentId,
    limit: input.limit,
    cursor: input.cursor,
  });
  const sessions = page.sessions.map(({ resumeStore, location }) =>
    summarizeSession(resumeStore, location),
  );

  return {
    repoRoot,
    dataAsOf: new Date().toISOString(),
    total: page.total,
    sessions,
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
  };
}

export async function showSavedSession(input: {
  repoRoot: string;
  conductorAgentId: string;
  githubRepo?: string;
  issueUrl?: string;
}): Promise<SessionShowResult> {
  const repoRoot = resolve(input.repoRoot);
  const conductorAgentId = requireNonEmpty(
    input.conductorAgentId,
    'conductorAgentId',
  );
  const located = await findSessionResumeStoreBySelector(repoRoot, {
    githubRepo: input.githubRepo,
    issueUrl: input.issueUrl,
    conductorAgentId,
  });
  if (!located) {
    throw new Error(`No saved session found for ${conductorAgentId}.`);
  }

  const [openQuestions, sessionState] = await Promise.all([
    loadOpenQuestionsSummary(repoRoot, located),
    loadSessionStateSummary(repoRoot, located),
  ]);
  const workerReaders = Object.entries(located.resumeStore.workers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([worker, workerResumeStore]) => ({
      worker,
      ...getWorkerSessionHistoryReaderSupport(
        workerResumeStore.acpSpawn?.preset,
      ),
    }));
  const workerNames = [
    ...new Set([
      ...Object.keys(located.resumeStore.workers),
      ...Object.keys(located.resumeStore.workerFailures ?? {}),
      ...Object.keys(located.resumeStore.workerProcessDiagnostics ?? {}),
    ]),
  ].sort((left, right) => left.localeCompare(right));
  const workerSessions = workerNames.map((worker) => {
    const workerResumeStore = located.resumeStore.workers[worker];
    return {
      worker,
      currentSessionId: workerResumeStore?.acpSessionId ?? null,
      generations: workerResumeStore?.generations ?? [],
      failures: located.resumeStore.workerFailures?.[worker] ?? [],
      ...(located.resumeStore.workerProcessDiagnostics?.[worker]
        ? { processDiagnostics: located.resumeStore.workerProcessDiagnostics[worker] }
        : {}),
    };
  });

  return {
    repoRoot,
    session: summarizeSession(located.resumeStore, located.location),
    workerReaders,
    workerSessions,
    paths: {
      sessionResumeStore: located.path,
    },
    relatedData: {
      openQuestions,
      sessionState,
    },
  };
}

export async function readSavedSessionWorkerMessages(input: {
  repoRoot: string;
  conductorAgentId: string;
  workerName: string;
  githubRepo?: string;
  issueUrl?: string;
  generation?: number;
}): Promise<SessionWorkerMessagesResult> {
  return readWorkerSessionHistory({
    repoRoot: input.repoRoot,
    conductorAgentId: input.conductorAgentId,
    workerName: input.workerName,
    githubRepo: input.githubRepo,
    issueUrl: input.issueUrl,
    generation: input.generation,
  });
}

export async function listSavedWorkerGenerations(input: {
  repoRoot: string;
  conductorAgentId: string;
  workerName: string;
  githubRepo?: string;
  issueUrl?: string;
}) {
  const located = await findSessionResumeStoreBySelector(input.repoRoot, input);
  if (!located) throw new Error(`No saved session found for ${input.conductorAgentId}.`);
  const worker = located.resumeStore.workers[input.workerName];
  if (!worker) throw new Error(`No saved worker session found for ${input.workerName}.`);
  const previous = (worker.generations ?? []).map((generation, index) => ({
    generation: index + 1,
    current: false,
    ...generation,
  }));
  return [...previous, {
    generation: previous.length + 1,
    current: true,
    acpSessionId: worker.acpSessionId,
    acpCwd: worker.acpCwd,
    acpSpawn: worker.originAcpSpawn,
    repoRoot: worker.repoRoot ?? located.resumeStore.repoRoot,
    issueUrl: worker.issueUrl ?? located.resumeStore.issueUrl,
  }];
}

export async function listSavedSessionMessages(input: {
  repoRoot: string;
  conductorAgentId: string;
  githubRepo?: string;
  issueUrl?: string;
  limit?: number;
  order?: 'asc' | 'desc';
  cursor?: string;
}): Promise<SessionMessagesResult> {
  const repoRoot = resolve(input.repoRoot);
  const conductorAgentId = requireNonEmpty(
    input.conductorAgentId,
    'conductorAgentId',
  );
  const limit = input.limit ?? CONDUCTOR_MESSAGE_PAGE_DEFAULT_LIMIT;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > CONDUCTOR_PROVIDER_HISTORY_LIMIT
  ) {
    throw new Error(
      `limit must be an integer between 1 and ${CONDUCTOR_PROVIDER_HISTORY_LIMIT}.`,
    );
  }
  const order = input.order ?? 'desc';
  if (order !== 'asc' && order !== 'desc') {
    throw new Error('order must be asc or desc.');
  }
  const cursor =
    input.cursor === undefined
      ? undefined
      : requireNonEmpty(input.cursor, 'cursor');

  const located = await findSessionResumeStoreBySelector(repoRoot, {
    githubRepo: input.githubRepo,
    issueUrl: input.issueUrl,
    conductorAgentId,
  });
  if (!located) {
    throw new Error(`No saved session found for ${conductorAgentId}.`);
  }

  const resumeStore = located.resumeStore;
  const backend = resumeStore.conductorBackend ?? 'cursor';
  const history = await listConductorProviderHistory({
    backend,
    conductorAgentId,
    cwd: resumeStore.conductorCwd ?? resumeStore.repoRoot,
    repoRoot,
    issueUrl: resumeStore.issueUrl,
    ...(backend === 'pi'
      ? {
          resumeCwds: [
            resumeStore.conductorCwd,
            resumeStore.repoRoot,
          ].filter((cwd): cwd is string => Boolean(cwd)),
        }
      : {}),
    ...(resumeStore.cursorBootstrapRunId
      ? { cursorBootstrapRunId: resumeStore.cursorBootstrapRunId }
      : {}),
    query: {
      limit,
      order,
      ...(cursor ? { cursor } : {}),
    },
  });

  return {
    conductorAgentId,
    backend,
    ...history,
  };
}

export function formatSessionListText(result: SessionListResult): string {
  if (result.sessions.length === 0) {
    return '保存済み session はありません。';
  }

  const color = outputChalk();
  const text = result.sessions
    .map((session) => {
      const lines = [
        `${color.bold(session.conductorAgentId)} (${color.cyan(session.conductorBackend)})`,
        `  Issue: ${session.issueUrl}`,
        `  更新: ${formatTimestamp(session.updatedAt)}`,
        `  状態: ${session.harnessPhase ?? session.lifecycle}`,
        `  workers: ${
          session.workers.length > 0 ? session.workers.join(', ') : 'なし'
        }`,
      ];
      const failureSummaries = session.workerSummaries.filter(
        (worker) => worker.failureCount > 0,
      );
      if (failureSummaries.length > 0) {
        lines.push('  worker の保存済み失敗履歴:');
        for (const worker of failureSummaries) {
          const failure = worker.latestFailure;
          lines.push(
            `    ${worker.worker}: 保存済み ${worker.failureCount} 件（最新: ${formatTimestamp(failure.failedAt)} ${failure.stage}/${failure.scope}）`,
            `      current / restart 対象 ID: ${worker.currentSessionId === null ? 'なし（未確定）' : escapeTerminalControlCharacters(worker.currentSessionId)}`,
            `      失敗記録の ACP session ID（restart 対象は current ID で判定）: ${failure.acpSessionId === undefined ? '記録なし' : escapeTerminalControlCharacters(failure.acpSessionId)}`,
            `      失敗時の restart 対象 ID: ${failure.restartSessionId === undefined ? '記録なし' : escapeTerminalControlCharacters(failure.restartSessionId)}`,
            `      理由: ${truncateSessionListFailureReason(failure.error)}`,
          );
        }
      }
      return lines.join('\n');
    })
    .join('\n\n');
  return result.nextCursor
    ? `${text}\n\n次のページ: --cursor ${result.nextCursor}`
    : text;
}

export function formatSessionShowText(result: SessionShowResult): string {
  const color = outputChalk();
  const session = result.session;
  const questions = result.relatedData.openQuestions;
  const state = result.relatedData.sessionState;
  return [
    `${color.bold(session.conductorAgentId)} (${color.cyan(session.conductorBackend)})`,
    `Issue: ${session.issueUrl}`,
    `更新: ${formatTimestamp(session.updatedAt)}`,
    `状態: ${session.harnessPhase ?? session.lifecycle}`,
    formatWorkerReaders(result.workerReaders),
    formatWorkerSessionTracking(result.workerSessions),
    `SessionResumeStore: ${result.paths.sessionResumeStore}`,
    formatOpenQuestionsSummary(questions),
    formatSessionStateSummary(state),
  ].join('\n');
}

export function formatSessionMessagesText(
  result: SessionMessagesResult,
): string {
  if (result.messages.length === 0) {
    return `${result.conductorAgentId} (${result.backend}): 表示できる会話履歴はありません。`;
  }

  const color = outputChalk();
  const lines = [
    `${color.bold(result.conductorAgentId)} (${color.cyan(result.backend)})`,
  ];
  for (const message of result.messages) {
    lines.push(
      '',
      `${color.dim(formatTimestamp(message.at))}  providerId: ${
        message.providerId
      }`,
      '  operator → conductor:',
      ...indentLines(message.inbound),
      '  conductor → operator:',
      ...indentLines(message.text),
    );
  }
  if (result.hasMore) {
    lines.push(
      '',
      'さらに古い履歴があります。表示した providerId を --cursor に指定してください。',
    );
  }
  return lines.join('\n');
}

export function formatSessionWorkerMessagesText(
  result: SessionWorkerMessagesResult,
): string {
  const color = outputChalk();
  const title = `${result.conductorAgentId} / ${result.worker} (${
    result.preset ?? 'preset不明'
  })`;
  if (result.status !== 'supported') {
    return [
      `${color.bold(title)} — ${formatWorkerHistoryStatus(result.status)}`,
      ...(result.reason ? [`理由: ${result.reason}`] : []),
    ].join('\n');
  }
  if (result.messages.length === 0) {
    return `${color.bold(title)}: 表示できる会話履歴はありません。`;
  }

  const lines = [
    `${color.bold(title)} (${result.reader ?? 'reader不明'})`,
  ];
  for (const message of result.messages) {
    lines.push(
      '',
      `${color.dim(
        message.at === undefined ? '時刻不明' : formatTimestamp(message.at),
      )}  ${message.role}  providerId: ${message.providerId}`,
      ...indentLines(message.text),
    );
  }
  return lines.join('\n');
}

function summarizeSession(
  resumeStore: SessionResumeStore,
  location: SessionResumeStoreLocation,
): SessionListEntry {
  const lifecycle = resumeStore.lifecycle ?? 'unknown';
  const workerNames = [
    ...new Set([
      ...Object.keys(resumeStore.workers),
      ...Object.keys(resumeStore.workerProcessDiagnostics ?? {}),
      ...Object.entries(resumeStore.workerFailures ?? {})
        .filter(([, failures]) => failures.length > 0)
        .map(([worker]) => worker),
    ]),
  ].sort();
  const workerSummaries = workerNames.flatMap((worker) => {
    const failures = resumeStore.workerFailures?.[worker] ?? [];
    if (failures.length === 0) return [];
    return [{
      worker,
      currentSessionId: resumeStore.workers[worker]?.acpSessionId ?? null,
      failureCount: failures.length,
      latestFailure: latestWorkerFailure(failures),
    }];
  });
  return {
    conductorAgentId: resumeStore.conductorAgentId,
    issueUrl: resumeStore.issueUrl,
    conductorBackend: resumeStore.conductorBackend ?? 'cursor',
    updatedAt: resumeStore.updatedAt,
    lifecycle,
    harnessPhase:
      resumeStore.harnessPhase ??
      harnessPhaseFromLegacyLifecycle(lifecycle),
    workers: workerNames,
    workerSummaries,
    location,
  };
}

function latestWorkerFailure(
  failures: readonly WorkerSessionFailure[],
): WorkerSessionFailure {
  const [first, ...remaining] = failures;
  if (first === undefined) {
    throw new Error('Cannot select a latest failure from empty history.');
  }
  return remaining.reduce(
    (latest, failure) =>
      failure.failedAt >= latest.failedAt ? failure : latest,
    first,
  );
}

const SESSION_LIST_FAILURE_REASON_MAX_LENGTH = 160;

function truncateSessionListFailureReason(reason: string): string {
  const escaped = escapeTerminalControlCharacters(reason);
  const characters = [...escaped];
  if (characters.length <= SESSION_LIST_FAILURE_REASON_MAX_LENGTH) {
    return escaped;
  }
  return `${characters.slice(0, SESSION_LIST_FAILURE_REASON_MAX_LENGTH).join('')}…`;
}

function formatWorkerSessionTracking(
  workers: SessionShowResult['workerSessions'],
): string {
  if (workers.length === 0) return 'worker sessions: なし';
  const lines = ['worker sessions:'];
  for (const worker of workers) {
    lines.push(
      `  ${worker.worker}: restart 対象 current ID=${worker.currentSessionId === null ? 'なし（未確定）' : escapeTerminalControlCharacters(worker.currentSessionId)}`,
    );
    worker.generations.forEach((generation, index) => {
      lines.push(
        `    過去世代 ${index + 1}: ID=${escapeTerminalControlCharacters(generation.acpSessionId)} reason=${generation.reason} next=${escapeTerminalControlCharacters(generation.nextSessionId)}`,
      );
    });
    worker.failures.forEach((failure) => {
      const sessionId = failure.acpSessionId
        ? ` ACP ID=${escapeTerminalControlCharacters(failure.acpSessionId)}`
        : '';
      const restartId = failure.restartSessionId
        ? ` restart 対象=${escapeTerminalControlCharacters(failure.restartSessionId)}`
        : '';
      const attempt = failure.processAttemptId ? ` process 試行=${escapeTerminalControlCharacters(failure.processAttemptId)}` : '';
      lines.push(
        `    失敗 ${formatTimestamp(failure.failedAt)} scope=${failure.scope} stage=${failure.stage}${sessionId}${restartId}${attempt} error=${escapeTerminalControlCharacters(failure.error)}`,
      );
    });
    for (const diagnostic of worker.processDiagnostics ?? []) {
      lines.push(`    process ${formatTimestamp(diagnostic.observedAt)} 試行=${diagnostic.attemptId}: ${diagnostic.identity} ${diagnostic.outcome} code=${diagnostic.exitCode ?? '不明'} signal=${diagnostic.signal ?? 'なし'} stderr=${diagnostic.stderr.state} truncated=${diagnostic.stderr.truncated}`);
      if (diagnostic.stderr.tail !== undefined) {
        lines.push(`      stderr 末尾: ${escapeTerminalControlCharacters(diagnostic.stderr.tail)}`);
      }
    }
  }
  return lines.join('\n');
}

function formatWorkerReaders(
  workers: SessionShowResult['workerReaders'],
): string {
  if (workers.length === 0) return 'workers: なし';
  const color = outputChalk();
  return [
    'workers:',
    ...workers.map((worker) => {
      const preset = worker.preset ?? 'preset不明';
      const status =
        worker.status === 'supported'
          ? `読取対応 (${worker.reader})`
          : `未対応: ${worker.reason}`;
      return `  ${color.bold(worker.worker)} (${preset}): ${status}`;
    }),
  ].join('\n');
}

function formatWorkerHistoryStatus(
  status: SessionWorkerMessagesResult['status'],
): string {
  switch (status) {
    case 'unsupported':
      return '履歴読取は未対応です';
    case 'unavailable':
      return '履歴を利用できません';
    case 'supported':
      return '履歴読取に対応しています';
  }
}

async function loadOpenQuestionsSummary(
  repoRoot: string,
  located: LocatedSessionResumeStore,
): Promise<SessionShowResult['relatedData']['openQuestions']> {
  const paths = sessionSnapshotPaths(repoRoot, located, 'open-questions');
  for (const path of paths) {
    const snapshot = await loadOpenQuestionsStore(path);
    if (!snapshot) continue;
    const open = snapshot.openQuestions.filter(
      (question) => question.status === 'open',
    ).length;
    return {
      path,
      found: true,
      summary: {
        sequence: snapshot.sequence,
        total: snapshot.openQuestions.length,
        open,
        answered: snapshot.openQuestions.length - open,
      },
    };
  }
  return {
    path: paths[0]!,
    found: false,
    summary: null,
  };
}

async function loadSessionStateSummary(
  repoRoot: string,
  located: LocatedSessionResumeStore,
): Promise<SessionShowResult['relatedData']['sessionState']> {
  const paths = sessionSnapshotPaths(repoRoot, located, 'session-state');
  for (const path of paths) {
    const state = await loadSessionStateStore(path);
    if (!state) continue;
    return {
      path,
      found: true,
      summary: {
        currentReportedAt: state.current.reportedAt,
        historyCount: state.history.length,
      },
    };
  }
  return {
    path: paths[0]!,
    found: false,
    summary: null,
  };
}

function requireNonEmpty(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`${name} must be a non-empty string.`);
  }
  return normalized;
}

function formatOpenQuestionsSummary(
  data: SessionShowResult['relatedData']['openQuestions'],
): string {
  if (!data.found || !data.summary) {
    return `open-questions: なし (${data.path})`;
  }
  return `open-questions: ${data.summary.open} 件 open / ${
    data.summary.total
  } 件 (${data.path})`;
}

function formatSessionStateSummary(
  data: SessionShowResult['relatedData']['sessionState'],
): string {
  if (!data.found || !data.summary) {
    return `session-state: なし (${data.path})`;
  }
  return `session-state: ${formatTimestamp(
    data.summary.currentReportedAt,
  )}、過去 ${data.summary.historyCount} 件 (${data.path})`;
}

function formatTimestamp(value: number | undefined): string {
  if (value === undefined) return '時刻不明';
  try {
    return new Date(value).toISOString();
  } catch {
    return String(value);
  }
}

function indentLines(text: string): string[] {
  return text.split(/\r?\n/u).map((line) => `    ${line}`);
}

function outputChalk() {
  return new Chalk({
    level: process.env.NO_COLOR ? 0 : chalk.level,
  });
}
