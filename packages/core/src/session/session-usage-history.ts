import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { RecordedUsageGroup } from '../usage/types.js';
import type { SessionModelsSummary } from './build-session-models-summary.js';
import { resolveSessionPersistenceScope, sessionDataDirForScope } from './session-persistence-scope.js';
import type { SessionOwnership, SessionWriteLease } from './session-ownership.js';

export interface RecordedUsageRun {
  runId: string;
  startedAt: number;
  snapshotAt: number;
  /** Models are configuration/observations, not worker runtime attestation. */
  models: {
    conductor: SessionModelsSummary['conductor'];
    workers: Array<Omit<SessionModelsSummary['workers'][number], 'model'> & { requestedModel?: string }>;
  };
  groups: RecordedUsageGroup[];
}

export interface RecordedUsageHistory {
  version: 1;
  runs: RecordedUsageRun[];
}

export function sessionUsageHistoryPath(input: { repoRoot: string; issueUrl: string; conductorAgentId: string }): string {
  return join(sessionDataDirForScope(input.repoRoot, resolveSessionPersistenceScope(input.issueUrl), input.conductorAgentId), 'usage.json');
}

/** Missing history is different from a recorded run with zero usage. */
export async function loadSessionUsageHistory(path: string): Promise<RecordedUsageHistory | undefined> {
  let file;
  let before;
  try {
    const dir = await lstat(dirname(path));
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('Unsafe usage directory');
    before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) throw new Error('Unsafe usage history file');
    const noFollow = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0);
    file = await open(path, constants.O_RDONLY | noFollow);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.nlink !== 1 || before.dev !== opened.dev || before.ino !== opened.ino) throw new Error('Unsafe usage history file');
    const contents = await file.readFile('utf8');
    const after = await lstat(path);
    if (after.isSymbolicLink() || !after.isFile() || after.nlink !== 1 || after.dev !== opened.dev || after.ino !== opened.ino) throw new Error('Unsafe usage history file');
    return parseHistory(JSON.parse(contents));
  } finally {
    await file.close();
  }
}

/** Idempotent per run. On failure, the old file remains intact. */
export async function saveSessionUsageRun(path: string, run: RecordedUsageRun, owner: SessionOwnership, lease: SessionWriteLease): Promise<void> {
  return owner.writeWithLease(lease, async () => {
    await owner.assertResourcePath(path, 'usage');
    const previous = await loadSessionUsageHistory(path);
    if (previous?.runs.some((entry) => entry.runId === run.runId)) return;
    const history = parseHistory({ version: 1, runs: [...(previous?.runs ?? []), run] });
    const directory = dirname(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const tempPath = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${JSON.stringify(history, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await chmod(tempPath, 0o600);
      await rename(tempPath, path);
    } catch (error) {
      await unlink(tempPath).catch(() => {});
      throw error;
    }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseHistory(value: unknown): RecordedUsageHistory {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.runs)) throw new Error('Invalid usage history');
  const ids = new Set<string>();
  for (const run of value.runs) {
    if (!isRecord(run) || typeof run.runId !== 'string' || !run.runId || ids.has(run.runId) ||
      !Number.isFinite(run.startedAt) || !Number.isFinite(run.snapshotAt) ||
      !isRecord(run.models) || !isRecord(run.models.conductor) || !Array.isArray(run.models.workers) ||
      !Array.isArray(run.groups)) throw new Error('Invalid usage history run');
    ids.add(run.runId);
    for (const group of run.groups) {
      if (!isRecord(group) || !['conductor', 'worker'].includes(String(group.agentKind)) ||
        !['sdk', 'acp', 'estimated'].includes(String(group.source)) || !isRecord(group.tokens) ||
        (group.agentKind === 'worker' && (typeof group.agentName !== 'string' || !group.agentName)) ||
        (group.modelId !== undefined && typeof group.modelId !== 'string')) throw new Error('Invalid usage history group');
      for (const key of ['inputTokens', 'outputTokens', 'totalTokens']) {
        if (typeof group.tokens[key] !== 'number' || !Number.isFinite(group.tokens[key]) || (group.tokens[key] as number) < 0) throw new Error('Invalid usage token count');
      }
    }
  }
  return value as unknown as RecordedUsageHistory;
}

/** Aggregate only what the saved runs contain; cost is intentionally unsupported. */
export function summarizeRecordedUsage(history: RecordedUsageHistory | undefined) {
  const groups = history?.runs.flatMap((run) => run.groups) ?? [];
  const byAgent = new Map<string, { agentKind: string; agentName?: string; inputTokens: number; outputTokens: number; includesEstimated: boolean }>();
  let inputTokens = 0;
  let outputTokens = 0;
  for (const group of groups) {
    const key = JSON.stringify([group.agentKind, group.agentName ?? null]);
    const agent = byAgent.get(key) ?? { agentKind: group.agentKind, ...(group.agentName ? { agentName: group.agentName } : {}), inputTokens: 0, outputTokens: 0, includesEstimated: false };
    agent.inputTokens += group.tokens.inputTokens;
    agent.outputTokens += group.tokens.outputTokens;
    agent.includesEstimated ||= group.source === 'estimated';
    byAgent.set(key, agent);
    inputTokens += group.tokens.inputTokens;
    outputTokens += group.tokens.outputTokens;
  }
  return {
    schemaVersion: 1,
    status: history ? 'recorded' : 'not-recorded',
    tokenScope: 'recorded-runs-only',
    description: '終了サマリ生成時点の記録分のみの概算です。正常停止中も snapshot 後に届いた usage や保存できなかった run は含みません。',
    cost: { status: 'unsupported', description: 'cost はこの集計に含まれません。' },
    recordedRunCount: history?.runs.length ?? 0,
    totals: groups.length ? { inputTokens, outputTokens, includesEstimated: groups.some((group) => group.source === 'estimated') } : null,
    byAgent: [...byAgent.values()],
    runs: history?.runs ?? [],
  };
}
