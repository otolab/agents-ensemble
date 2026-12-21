import { isDeepStrictEqual } from 'node:util';
import { normalizeContext, type AssistantMessage, type Context, type Message, type SimpleStreamOptions } from '@earendil-works/pi-ai';
import { clampEstimatedMaxTokens, estimateContextTokens } from '../../token-estimation.js';
import { getCurrentTools, getToolStateChanges } from '@earendil-works/pi-ai/utils/transcript';
import { WorkStateScopeError } from './scope.js';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { CompactionInputBudgetError, prepareCompactionInput } from './input-policy.js';

/** Run one stage using the forked session's normal Pi request pipeline. */
export async function runCompactionSessionStage(input: {
  session: AgentSession;
  prompt: string;
  followUps?: Message[];
  onStreamInvoked?: () => void;
  onContextExhausted?: (estimatedInputTokens: number) => void;
  options: SimpleStreamOptions;
  toolResultTruncateTokens?: number;
  onInputOmitted?: () => void;
  selection?: { originalPrefix: Context; firstKeptMessageIndex: number; region: 'before-cut' | 'retained' };
}): Promise<{ response: AssistantMessage; estimatedInputTokens?: number }> {
  if (input.options.signal?.aborted) throw new Error('Compaction aborted.');
  const session = input.session;
  const stream = session.agent.streamFunction;
  const leafId = session.sessionManager.getLeafId();
  if (!leafId) throw new Error('Compaction fork has no leaf.');
  const abort = () => { void session.abort().catch(() => {}); };
  input.options.signal?.addEventListener('abort', abort, { once: true });
  let selectionError: WorkStateScopeError | undefined;
  let inputBudgetError: CompactionInputBudgetError | undefined;
  try {
    if (input.options.signal?.aborted) throw new Error('Compaction aborted.');
    session.setAutoRetryEnabled(false);
    let responsePromise: Promise<AssistantMessage> | undefined;
    let estimatedInputTokens: number | undefined;
    session.agent.streamFunction = async (model, context, options) => {
      if (responsePromise) throw new Error('Unexpected compaction follow-up request.');
      if (input.selection) {
        const { originalPrefix, firstKeptMessageIndex, region } = input.selection;
        const actualPrefix = context.messages.slice(0, -1);
        const originalLength = originalPrefix.messages.length;
        const systemUpdates = actualPrefix.slice(originalLength);
        if (!isDeepStrictEqual(actualPrefix.slice(0, originalLength), originalPrefix.messages) || firstKeptMessageIndex < 0 || firstKeptMessageIndex > originalLength || systemUpdates.some(message => message.role !== 'system')) {
          selectionError = new WorkStateScopeError('prefix-mapping');
          throw selectionError;
        }
        if (systemUpdates.length) {
          // Pi can record a new system/tool snapshot when a legacy branch has
          // none or the fork's runtime state differs. Accept only snapshots
          // recorded on this fork, not arbitrary context-hook additions.
          const recorded = normalizeContext({ messages: await session.agent.convertToLlm(session.sessionManager.buildSessionProjection().messages) }).messages;
          if (!isDeepStrictEqual(recorded.slice(originalLength), context.messages.slice(originalLength))) {
            selectionError = new WorkStateScopeError('prefix-mapping');
            throw selectionError;
          }
        }
        const selected = region === 'before-cut'
          ? [...actualPrefix.slice(0, firstKeptMessageIndex), ...systemUpdates]
          : [...actualPrefix.slice(0, firstKeptMessageIndex).filter(message => message.role === 'system'), ...actualPrefix.slice(firstKeptMessageIndex, originalLength), ...systemUpdates];
        // A Pi split turn can retain an assistant as its first conversation
        // message. Give providers a user boundary without inventing source work.
        const firstConversation = selected.findIndex(message => message.role !== 'system');
        if (firstConversation >= 0 && selected[firstConversation]!.role === 'assistant') {
          selected.splice(firstConversation, 0, { role: 'user', content: `[Selected ${region === 'retained' ? 'retained' : 'earlier'} conversation begins here; this marker is not a user instruction.]`, timestamp: 0 });
        }
        // Tool declarations can occur after the cut in Pi's transcript. Replay
        // the full fork's current tool state after selection without importing
        // any omitted conversation or enabling execution in the fork.
        const changes = getToolStateChanges(getCurrentTools(selected), getCurrentTools(actualPrefix));
        if (changes.toolsAdded.length || changes.toolsRemoved.length) {
          selected.push({ role: 'system', content: '', timestamp: 0, ...changes });
        }
        // Usage is evidence about the original full history, not this edited
        // context. Invalidate it in the request copy so the SDK estimates the
        // selected system, messages and stage instruction instead.
        const messages = [...selected, context.messages.at(-1)!].map(message => message.role === 'assistant'
          ? { ...message, usage: { ...message.usage, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } }
          : message);
        context = { ...context, messages };
      }
      // Keep the selected source and initial prompt unchanged; only append the
      // previous drafts and rewrite instructions for this stage.
      if (input.followUps?.length) {
        const followUps = input.followUps.map(message => message.role === 'assistant'
          ? { ...message, usage: { ...message.usage, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } }
          : message);
        context = normalizeContext({ ...context, messages: [...context.messages, ...followUps] });
      }
      try {
        const prepared = prepareCompactionInput({
          context, model, options: { ...options, ...input.options },
          sourceEnd: context.messages.length - 1 - (input.followUps?.length ?? 0),
          toolResultTruncateTokens: input.toolResultTruncateTokens,
        });
        context = normalizeContext(prepared.context);
        if (prepared.omitted) input.onInputOmitted?.();
      } catch (error) {
        // Keep the existing retry-exhaustion diagnostic when only accumulated
        // drafts/instructions exhausted the window. Other budget failures are
        // preparation failures, never user aborts.
        if (error instanceof CompactionInputBudgetError && input.followUps?.length &&
            estimateContextTokens({ messages: input.followUps }) >= model.contextWindow) {
          input.onContextExhausted?.(estimateContextTokens(context));
          throw new Error('Compaction retry context is exhausted.');
        }
        if (error instanceof CompactionInputBudgetError) inputBudgetError = error;
        throw error;
      }
      // Estimate the complete selected context, then retain Pi's margin and clamp.
      // The adapter may further adjust the cap for thinking.
      estimatedInputTokens = estimateContextTokens(context);
      if (input.followUps?.length && model.contextWindow > 0 && estimatedInputTokens >= model.contextWindow) {
        input.onContextExhausted?.(estimatedInputTokens);
        throw new Error('Compaction retry context is exhausted.');
      }
      const requested = Math.min(input.options.maxTokens ?? model.maxTokens, model.maxTokens);
      const maxTokens = clampEstimatedMaxTokens(model, estimatedInputTokens, requested);
      input.onStreamInvoked?.();
      const next = await stream(model, context, {
        ...options,
        maxTokens,
        maxRetries: 0,
        disableContinuation: true,
        onPayload: async (payload, selectedModel) => {
          const first = await options?.onPayload?.(payload, selectedModel);
          const value = first === undefined ? payload : first;
          const second = await input.options.onPayload?.(value, selectedModel);
          return second === undefined ? first : second;
        },
        onProviderStreamEvent: async (event, selectedModel) => {
          await options?.onProviderStreamEvent?.(event, selectedModel);
          await input.options.onProviderStreamEvent?.(event, selectedModel);
        },
      });
      responsePromise = next.result();
      return next;
    };
    await session.prompt(input.prompt);
    if (selectionError) throw selectionError;
    if (inputBudgetError) throw inputBudgetError;
    if (!responsePromise) throw new Error('Compaction did not issue a request.');
    const response = await responsePromise;
    return { response, ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}) };
  } catch (error) {
    if (selectionError) throw selectionError;
    if (inputBudgetError) throw inputBudgetError;
    throw error;
  } finally {
    input.options.signal?.removeEventListener('abort', abort);
    session.agent.streamFunction = stream;
    // Later stages start from the same official fork leaf, not a prior draft.
    session.sessionManager.branch(leafId);
    session.refreshContext();
  }
}
