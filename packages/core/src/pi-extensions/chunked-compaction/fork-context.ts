import { DEFAULT_AGENT_IDENTITY } from '@earendil-works/pi-agent-core';
import { mergeClientIdentity, normalizeContext, uuidv7, type Context, type Model, type SimpleStreamOptions } from '@earendil-works/pi-ai';
import { buildSessionProjection, type AgentSession, type ExtensionContext, type SessionEntry } from '@earendil-works/pi-coding-agent';

/**
 * Rebuild the active logical context without invoking prepareRequest, which can
 * reroute and perform auth side effects. This is not a guarantee for arbitrary
 * stateful extension hooks or for provider cache affinity.
 */
export async function buildCompactionForkContext(input: {
  session: AgentSession;
  modelRegistry: ExtensionContext['modelRegistry'];
  signal: AbortSignal;
  /** An immutable snapshot shared with the cut/scope resolver. */
  branch?: SessionEntry[];
  /** Explicit auxiliary model; do not require a resolvable main-session model. */
  model?: Model<any>;
}): Promise<{ prefix: Context; model: Model<any>; options: SimpleStreamOptions }> {
  const { session, modelRegistry, signal } = input;
  if (signal.aborted) throw new Error('Compaction aborted before fork preparation.');
  const projection = input.branch ? buildSessionProjection(input.branch) : session.sessionManager.buildSessionProjection();
  // Overflow recovery may omit the failed response from the projection before
  // compaction. Its raw active-branch record still identifies the physical
  // model that was actually attempted, including after virtual routing.
  const branch = input.branch ?? session.sessionManager.getBranch();
  let latestCompaction = -1;
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i]?.type === 'compaction') { latestCompaction = i; break; }
  }
  const recent = branch.slice(latestCompaction + 1).reverse().find(entry => entry.type === 'message' && entry.message.role === 'assistant');
  const last = recent?.type === 'message' && recent.message.role === 'assistant'
    ? recent.message
    : [...projection.messages].reverse().find(message => message.role === 'assistant');
  // A repeated manual compaction can have only user messages since the last
  // checkpoint. Use the currently selected physical model in that case; a
  // virtual model without a recent routed response is still ambiguous.
  const model = input.model ?? (last?.role === 'assistant'
    ? modelRegistry.find(last.provider, last.model)
    : session.model);
  if (!model || model.api === 'pi-virtual') throw new Error('Cannot resolve the physical model for the compaction fork.');
  const transformed = session.agent.transformContext
    ? await session.agent.transformContext(projection.messages, signal)
    : projection.messages;
  if (signal.aborted) throw new Error('Compaction aborted while preparing the fork.');
  const prefix = normalizeContext({ messages: await session.agent.convertToLlm(transformed) });
  if (signal.aborted) throw new Error('Compaction aborted while converting the fork context.');
  const thinking = (last?.role === 'assistant' ? last.thinkingLevel : undefined) ?? session.agent.state.thinkingLevel;
  const options: SimpleStreamOptions = {
    signal,
    ...(thinking && thinking !== 'off' ? { reasoning: thinking } : {}),
    // A separate routing identity prevents the SDK stream wrapper from replacing
    // the live session's cache-warmer input. It may affect provider cache affinity.
    sessionId: uuidv7(),
    transport: session.agent.transport,
    thinkingBudgets: session.agent.thinkingBudgets,
    maxRetryDelayMs: session.agent.maxRetryDelayMs,
    onPayload: session.agent.onPayload,
    onResponse: session.agent.onResponse,
    onProviderStreamEvent: session.agent.onProviderStreamEvent,
    identity: mergeClientIdentity(DEFAULT_AGENT_IDENTITY, session.agent.identity),
    // Do not advance server-side continuation state from a speculative fork.
    disableContinuation: true,
  };
  return { prefix, model, options };
}
