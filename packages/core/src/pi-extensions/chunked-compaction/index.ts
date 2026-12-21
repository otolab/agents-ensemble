import { type Model, type Usage } from '@earendil-works/pi-ai';
import {
  buildSessionProjection,
  type AgentSession,
  type ExtensionFactory,
  type SessionBeforeCompactEvent,
} from '@earendil-works/pi-coding-agent';
import { estimateTextTokens } from '../../token-estimation.js';
import { MIN_TOOL_RESULT_TRUNCATE_TOKENS, type CompactionStageMaxTokens } from '../../config/types.js';
import type { ConductorCompactionEvent } from '../../conductor/conductor-agent.js';
import { buildCompactionForkContext } from './fork-context.js';
import { assertCompactionBranch, buildWorkStateScope, WorkStateScopeError } from './scope.js';
import { adjustCompactionCut } from './adjust-cut.js';
import { CompactionStageError, runCompactionStateUpdate } from './state-update.js';
import { runCompactionSessionStage } from './session-stage.js';
import { disposeCompactionBranchSession } from './branch-session.js';
import { selectWorkReferences, formatWorkReferences } from './work-units.js';
import { CompactionInputBudgetError, INPUT_OMISSION_NOTICE } from './input-policy.js';

export interface ChunkedCompactionFailureState {
  errorMessage?: string;
  stages?: import('./state-update.js').CompactionStageDiagnostic[];
}

/** The NextState target is shared across sections, not an output hard limit. */
export const DEFAULT_WORK_STATE_TARGET_TOKENS = 10_000;
// Safety ceilings are approximately three times each stage target.
const WORK_STATE_STAGE_MAX_TOKENS = { topics: 15_000, continuation: 9_000, instructions: 6_000 } as const;

/** New history-fork path. It never falls back to a different summarizer. */
export function createForkedWorkStateCompactionExtension(options: {
  getSession: () => AgentSession | undefined;
  model?: Model<any>;
  createSession: (branch: SessionBeforeCompactEvent['branchEntries'], leafId: string) => Promise<AgentSession>;
  onCompactionEvent?: (event: ConductorCompactionEvent) => void;
  failureState?: ChunkedCompactionFailureState;
  stageMaxTokens?: CompactionStageMaxTokens;
  maxWorkReferences?: number;
  toolResultTruncateTokens?: number;
  historyToolsAvailable?: boolean;
}): ExtensionFactory {
  if (options.toolResultTruncateTokens !== undefined && (!Number.isSafeInteger(options.toolResultTruncateTokens) || options.toolResultTruncateTokens < MIN_TOOL_RESULT_TRUNCATE_TOKENS)) {
    throw new Error(`toolResultTruncateTokens must be a safe integer >= ${MIN_TOOL_RESULT_TRUNCATE_TOKENS}`);
  }
  const stageMaxTokens = {
    topics: options.stageMaxTokens?.topics ?? WORK_STATE_STAGE_MAX_TOKENS.topics,
    continuation: options.stageMaxTokens?.continuation ?? WORK_STATE_STAGE_MAX_TOKENS.continuation,
    instructions: options.stageMaxTokens?.instructions ?? WORK_STATE_STAGE_MAX_TOKENS.instructions,
  };
  return pi => {
    let pending: { summary: string; workReferences: { outcome: 'disabled' | 'empty' | 'unavailable' | 'included'; count: number } } | undefined;
    const emit = (event: ConductorCompactionEvent) => { try { options.onCompactionEvent?.(event); } catch { /* observational */ } };
    pi.on('session_before_compact', async (event, context) => {
      pending = undefined;
      if (options.failureState) options.failureState.stages = [];
      if (!event.preparation.messagesToSummarize.length && !event.preparation.turnPrefixMessages.length) return undefined;
      try {
        const session = options.getSession();
        if (!session) throw new Error('Missing Pi session.');
        const branch = structuredClone(event.branchEntries);
        const leafId = branch.at(-1)?.id;
        if (!leafId) throw new Error('Missing active branch leaf.');
        assertCompactionBranch(session, branch);
        const preparation = adjustCompactionCut(branch, event.preparation);
        // Used only to map Pi's cut to real branch entries, not as a substitute
        // for the forked session's request pipeline.
        const fork = await buildCompactionForkContext({ session, branch, modelRegistry: context.modelRegistry, signal: event.signal, model: options.model });
        const scope = await buildWorkStateScope({ session, branch, preparation, prefix: fork.prefix });
        const references = selectWorkReferences(branch, preparation.firstKeptEntryId, options.maxWorkReferences);
        const workReferences = formatWorkReferences(references);
        assertCompactionBranch(session, branch);
        const branchSession = await options.createSession(branch, leafId);
        let result: Awaited<ReturnType<typeof runCompactionStateUpdate>>;
        let inputOmitted = false;
        try {
          result = await runCompactionStateUpdate({
            prefix: fork.prefix, model: fork.model, stream: session.agent.streamFunction,
            options: { signal: event.signal }, targetTokens: DEFAULT_WORK_STATE_TARGET_TOKENS,
            scope: scope.text,
            ...(event.customInstructions ? { additionalInstructions: event.customInstructions } : {}),
            ...(workReferences !== undefined ? { workReferences } : {}),
            ...(references.outcome === 'included' ? { topicReferenceClues: workReferences } : {}),
            stageOptions: {
              topics: { maxTokens: stageMaxTokens.topics },
              continuation: { maxTokens: stageMaxTokens.continuation },
              instructions: { maxTokens: stageMaxTokens.instructions },
            },
            runStage: ({ prompt, followUps, onStreamInvoked, onContextExhausted, options: stageOptions }) => runCompactionSessionStage({
              session: branchSession, prompt, followUps, onStreamInvoked, onContextExhausted, options: stageOptions,
              toolResultTruncateTokens: options.toolResultTruncateTokens,
              onInputOmitted: () => { inputOmitted = true; },
              selection: { originalPrefix: fork.prefix, firstKeptMessageIndex: scope.firstKeptMessageIndex, region: 'before-cut' },
            }),
            onStage: diagnostic => {
              options.failureState?.stages?.push(diagnostic);
              emit({ type: 'stage', reason: event.reason, requestedMaxTokens: stageMaxTokens[diagnostic.stage], diagnostic });
            },
          });
        } finally {
          await disposeCompactionBranchSession(branchSession);
        }
        if (event.signal.aborted) throw new Error('Compaction aborted.');
        assertCompactionBranch(session, branch);
        const { readFiles, modifiedFiles } = getFileLists(preparation.fileOps, previousExtensionFileLists(event));
        const projected = buildSessionProjection(branch).entries;
        const cut = preparation.firstKeptEntryId === null ? projected.length : projected.findIndex(entry => entry.sourceEntry.id === preparation.firstKeptEntryId);
        const latestUserBeforeCut = cut >= 0
          ? projected.slice(0, cut).reverse().find(entry => entry.messages.some(message => message.role === 'user'))?.sourceEntry.id
          : undefined;
        const recovery = result.failure
          ? '\n\nThe current request and instructions needed to continue may be missing or outdated. Before resuming work, check the relevant original session records; do not guess from this incomplete checkpoint.' +
            (options.historyToolsAvailable
              ? ` Call list_work_units, then selectively read relevant work with read_session_range using the snapshotId and workUnitStartEntryId. Follow the returned cursors as needed.${latestUserBeforeCut ? ` For unindexed history, the latest visible user entry before the cut is ${latestUserBeforeCut}; it may not be the current request. To inspect it, use read_session_range with both startEntryId and endEntryId set to that ID.` : ''}`
              : ' Ask the operator to help recover the relevant original session records before proceeding.')
          : '';
        const summary = result.summary + (inputOmitted ? `\n\n${INPUT_OMISSION_NOTICE}` : '') + recovery + '\n\n### Files' + formatFileOperationDetails(readFiles, modifiedFiles);
        const usage = result.usages.reduce<Usage | undefined>((total, item) => combineUsage(total, item), undefined);
        pending = { summary, workReferences: { outcome: references.outcome, count: references.entries.length } };
        if (options.failureState) delete options.failureState.errorMessage;
        // Pi's extension result type requires string, but its appendCompaction
        // accepts null and persists the new compaction's own ID for an empty tail.
        const firstKeptEntryId = preparation.firstKeptEntryId as string;
        return { compaction: { summary, firstKeptEntryId, tokensBefore: preparation.tokensBefore, ...(usage ? { usage } : {}), details: { readFiles, modifiedFiles } } };
      } catch (error) {
        if (!event.signal.aborted && options.failureState) {
          options.failureState.errorMessage = error instanceof CompactionStageError || error instanceof WorkStateScopeError || error instanceof CompactionInputBudgetError ? error.message : 'Work-state compaction preparation failed.';
        }
        return { cancel: true };
      }
    });
    pi.on('session_compact', event => {
      const candidate = pending; pending = undefined;
      if (!candidate || !event.fromExtension || event.compactionEntry.summary !== candidate.summary) return;
      const estimatedTokens = estimateTextTokens(event.compactionEntry.summary);
      emit({ type: 'state', reason: event.reason, estimatedTokens, targetTokens: DEFAULT_WORK_STATE_TARGET_TOKENS, targetRatio: estimatedTokens / DEFAULT_WORK_STATE_TARGET_TOKENS, workReferences: candidate.workReferences });
    });
    pi.on('session_compact_failed', () => { pending = undefined; });
  };
}

interface FileLists {
  readFiles: string[];
  modifiedFiles: string[];
}

function previousExtensionFileLists(
  event: SessionBeforeCompactEvent,
): FileLists | undefined {
  const previous = buildSessionProjection(event.branchEntries).entries.find(
    (entry) => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0,
  )?.sourceEntry;
  // Pi already includes native details, but skips extension details (#1004).
  if (
    previous?.type !== 'compaction' ||
    !previous.fromHook ||
    previous.summary !== event.preparation.previousSummary
  ) return undefined;
  const details = previous.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const record = details as Record<string, unknown>;
  const keys = Object.keys(record);
  // Legacy entries have no extension identity. Accept only our exact file-list shape.
  if (
    keys.length !== 2 ||
    !keys.includes('readFiles') ||
    !keys.includes('modifiedFiles') ||
    !Array.isArray(record.readFiles) ||
    !record.readFiles.every((path) => typeof path === 'string') ||
    !Array.isArray(record.modifiedFiles) ||
    !record.modifiedFiles.every((path) => typeof path === 'string')
  ) return undefined;
  return { readFiles: record.readFiles, modifiedFiles: record.modifiedFiles };
}

function getFileLists(
  fileOps: SessionBeforeCompactEvent['preparation']['fileOps'],
  previous?: FileLists,
): FileLists {
  const modified = new Set([
    ...fileOps.edited, ...fileOps.written, ...(previous?.modifiedFiles ?? []),
  ]);
  return {
    readFiles: [...new Set([...fileOps.read, ...(previous?.readFiles ?? [])])]
      .filter((path) => !modified.has(path))
      .sort(),
    modifiedFiles: [...modified].sort(),
  };
}

function formatFileOperationDetails(
  readFiles: readonly string[],
  modifiedFiles: readonly string[],
): string {
  const sections: string[] = [];
  if (readFiles.length > 0) {
    sections.push(`<read-files>\n${readFiles.join('\n')}\n</read-files>`);
  }
  if (modifiedFiles.length > 0) {
    sections.push(
      `<modified-files>\n${modifiedFiles.join('\n')}\n</modified-files>`,
    );
  }
  return sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '';
}

function combineUsage(
  first: Usage | undefined,
  second: Usage | undefined,
): Usage | undefined {
  if (!first) return second;
  if (!second) return first;
  return {
    input: first.input + second.input,
    output: first.output + second.output,
    cacheRead: first.cacheRead + second.cacheRead,
    cacheWrite: first.cacheWrite + second.cacheWrite,
    ...(first.cacheWrite1h !== undefined || second.cacheWrite1h !== undefined
      ? {
          cacheWrite1h:
            (first.cacheWrite1h ?? 0) + (second.cacheWrite1h ?? 0),
        }
      : {}),
    ...(first.reasoning !== undefined || second.reasoning !== undefined
      ? { reasoning: (first.reasoning ?? 0) + (second.reasoning ?? 0) }
      : {}),
    totalTokens: first.totalTokens + second.totalTokens,
    cost: {
      input: first.cost.input + second.cost.input,
      output: first.cost.output + second.cost.output,
      cacheRead: first.cost.cacheRead + second.cost.cacheRead,
      cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
      total: first.cost.total + second.cost.total,
      totalFromProvider:
        first.cost.totalFromProvider === true &&
        second.cost.totalFromProvider === true,
    },
  };
}
