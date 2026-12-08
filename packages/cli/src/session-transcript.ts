import { resolve } from 'node:path';
import {
  escapeTerminalControlCharacters,
  openPiTranscriptHistorySnapshot,
  type PiTranscriptReadableSnapshot,
  type PiTranscriptCompaction,
  type PiTranscriptPage,
  type PiTranscriptSelection,
  type PiTranscriptWorkUnit,
} from '@agents-ensemble/core';
import { findSessionResumeStoreBySelector } from '@agents-ensemble/core/operator-runtime';

export interface SavedTranscriptSelector {
  repoRoot: string;
  conductorAgentId: string;
  githubRepo?: string;
  issueUrl?: string;
}

export interface TranscriptOptions {
  workUnit?: string;
  start?: string;
  end?: string;
  limit?: string;
  allPages?: boolean;
  pageSize?: string;
}

export interface TranscriptOutputPage extends Omit<PiTranscriptPage, 'cursor'> {
  conductorAgentId: string;
  page: number;
  hasMore: boolean;
  complete: boolean;
}

const DEFAULT_PAGE_SIZE = 100;

function nonEmpty(value: string, name: string): string {
  const result = value.trim();
  if (!result) throw new Error(`${name} must be a non-empty string.`);
  return result;
}

function positiveInteger(value: string | undefined, option: string): number {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (!/^[0-9]+$/u.test(value)) throw new Error(`${option} must be a positive integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${option} must be a positive integer.`);
  return parsed;
}

export function parseTranscriptOptions(options: TranscriptOptions): {
  selection: PiTranscriptSelection;
  limit: number;
  allPages: boolean;
} {
  const hasUnit = options.workUnit !== undefined;
  const hasStart = options.start !== undefined;
  const hasEnd = options.end !== undefined;
  if ((hasUnit && (hasStart || hasEnd)) || (!hasUnit && (!hasStart || !hasEnd))) {
    throw new Error('Specify either --work-unit or both --start and --end.');
  }
  if (options.allPages && options.limit !== undefined) throw new Error('--limit cannot be used with --all-pages; use --page-size.');
  if (!options.allPages && options.pageSize !== undefined) throw new Error('--page-size requires --all-pages.');
  return {
    selection: hasUnit
      ? { kind: 'workUnit', startEntryId: nonEmpty(options.workUnit!, '--work-unit') }
      : { kind: 'entries', startEntryId: nonEmpty(options.start!, '--start'), endEntryId: nonEmpty(options.end!, '--end') },
    limit: positiveInteger(options.allPages ? options.pageSize : options.limit, options.allPages ? '--page-size' : '--limit'),
    allPages: Boolean(options.allPages),
  };
}

export async function openSavedTranscript(input: SavedTranscriptSelector): Promise<PiTranscriptReadableSnapshot> {
  const repoRoot = resolve(input.repoRoot);
  const conductorAgentId = nonEmpty(input.conductorAgentId, 'conductorAgentId');
  const located = await findSessionResumeStoreBySelector(repoRoot, {
    conductorAgentId, githubRepo: input.githubRepo, issueUrl: input.issueUrl,
  });
  if (!located) throw new Error(`No saved session found for ${conductorAgentId}.`);
  const store = located.resumeStore;
  const backend = store.conductorBackend ?? 'cursor';
  if (backend !== 'pi') throw new Error(`Pi transcript history is unavailable for conductor backend ${backend}.`);
  return openPiTranscriptHistorySnapshot({
    conductorAgentId,
    cwd: store.conductorCwd ?? store.repoRoot,
    repoRoot,
    issueUrl: store.issueUrl,
    resumeCwds: [store.conductorCwd, store.repoRoot].filter((cwd): cwd is string => Boolean(cwd)),
  });
}

export function formatWorkUnitsText(conductorAgentId: string, units: PiTranscriptWorkUnit[]): string {
  if (units.length === 0) return `${escapeTerminalControlCharacters(conductorAgentId)}: 作業単位はありません。`;
  return units.map((unit) =>
    `${escapeTerminalControlCharacters(unit.startEntryId)} → ${escapeTerminalControlCharacters(unit.endEntryId)}  ${escapeTerminalControlCharacters(unit.startedAt)}  ${unit.messageCount} messages (message + custom_message)  ${escapeTerminalControlCharacters(unit.statusLine)}`,
  ).join('\n');
}

export function formatCompactionsText(conductorAgentId: string, compactions: PiTranscriptCompaction[]): string {
  if (compactions.length === 0) return `${escapeTerminalControlCharacters(conductorAgentId)}: compaction はありません。`;
  return compactions.map((item) => `${escapeTerminalControlCharacters(item.entryId)}  ${escapeTerminalControlCharacters(item.timestamp)}  first=${escapeTerminalControlCharacters(item.firstEntryId)}  previous=${item.previousEntryId ? escapeTerminalControlCharacters(item.previousEntryId) : '—'}`).join('\n');
}

/** One captured snapshot and one cursor chain per invocation. */
export async function* readSavedTranscriptPages(input: SavedTranscriptSelector, options: TranscriptOptions): AsyncGenerator<TranscriptOutputPage> {
  const { selection, limit, allPages } = parseTranscriptOptions(options);
  const snapshot = await openSavedTranscript(input);
  let result = snapshot.readRange({ selection, limit });
  let page = 1;
  while (true) {
    const { cursor, ...content } = result;
    yield { conductorAgentId: input.conductorAgentId, page, ...content, hasMore: cursor !== undefined, complete: cursor === undefined };
    if (!allPages || cursor === undefined) return;
    result = snapshot.readRange({ cursor, limit });
    page++;
  }
}
