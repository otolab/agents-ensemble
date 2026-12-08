import { contentText, normalizeContext, type AssistantMessage, type Context, type Message, type Model, type SimpleStreamOptions, type Usage } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { createCompactionProviderUsageObserver, type CompactionProviderUsage } from './provider-usage.js';
import { validateTopicReferences, type TopicReferenceContract } from './topic-references.js';
import { WorkStateScopeError } from './scope.js';

export type CompactionStage = 'topics' | 'continuation' | 'instructions';
export interface CompactionCandidateDiagnostic {
  attempt: number;
  state: 'complete' | 'truncated';
  outputTokens?: number;
  outputTokensSource?: 'provider' | 'estimate';
}
export interface CompactionStageDiagnostic {
  stage: CompactionStage;
  elapsedMs: number;
  outcome: 'success' | 'retry' | 'oversize' | 'context-exhausted' | 'aborted' | 'error' | 'non-stop' | 'tool-call' | 'empty' | 'request-constraint' | 'invalid-reference' | 'invalid-state';
  attempt?: number;
  /** Whether the provider stream function was invoked, not proof of a network request. */
  streamInvoked?: boolean;
  targetTokens?: number;
  outputTokens?: number;
  outputTokensSource?: 'provider' | 'estimate';
  /** The candidate selected when this stage ends; absent when none was usable. */
  candidate?: CompactionCandidateDiagnostic;
  stopReason?: AssistantMessage['stopReason'];
  usage?: CompactionProviderUsage;
  /** Pi-ai's context estimate, not a provider token count. */
  estimatedInputTokens?: number;
  /** Values observed in an adapter payload before sending; not provider usage. */
  request?: CompactionRequestDiagnostic;
}

export interface CompactionRequestDiagnostic {
  capField: 'max_tokens' | 'max_output_tokens' | 'omitted' | 'unknown';
  maxTokens?: number;
  thinkingBudgetTokens?: number;
}

function requestDiagnostic(payload: unknown, api: string): { diagnostic: CompactionRequestDiagnostic; invalid: boolean } {
  const object = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const token = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  const field = api === 'anthropic-messages' ? 'max_tokens' : api === 'openai-responses' || api === 'openai-codex-responses' ? 'max_output_tokens' : undefined;
  const maxTokens = field ? token(object[field]) : undefined;
  const thinking = object.thinking && typeof object.thinking === 'object' && !Array.isArray(object.thinking)
    ? object.thinking as Record<string, unknown> : undefined;
  const thinkingBudgetTokens = api === 'anthropic-messages' && thinking?.type === 'enabled' ? token(thinking.budget_tokens) : undefined;
  return {
    diagnostic: { capField: field ? maxTokens !== undefined ? field : field in object ? 'unknown' : 'omitted' : 'unknown', ...(maxTokens !== undefined ? { maxTokens } : {}), ...(thinkingBudgetTokens !== undefined ? { thinkingBudgetTokens } : {}) },
    // Only the documented legacy Anthropic constraint is checked. Other APIs,
    // adaptive thinking and absent fields remain unknown, never unsupported.
    invalid: field === 'max_tokens' && thinkingBudgetTokens !== undefined && maxTokens !== undefined && (thinkingBudgetTokens < 1024 || thinkingBudgetTokens >= maxTokens),
  };
}
export class CompactionStageError extends Error {
  constructor(readonly stage: CompactionStage, readonly outcome: CompactionStageDiagnostic['outcome']) {
    super(`Compaction stage ${stage} failed: ${outcome}`);
    this.name = 'CompactionStageError';
  }
}

// A rough fallback for missing provider usage; it is not a model tokenizer and
// cannot account for invisible reasoning. Keep this distinct from measured usage.
function estimateOutputTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of text) {
    if (character.codePointAt(0)! <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii);
}

function safeStopReason(value: unknown): AssistantMessage['stopReason'] | undefined {
  return value === 'pending' || value === 'stop' || value === 'length' || value === 'toolUse' || value === 'error' || value === 'aborted' || value === 'deferred'
    ? value : undefined;
}

/**
 * Execute independent forks. A generation failure ends the sequence, but the
 * validated results so far remain available for a partial checkpoint.
 * Diagnostic callbacks receive no model text.
 */
export async function runCompactionStateUpdate(input: {
  prefix: Context;
  model: Model<any>;
  stream: AgentSession['agent']['streamFunction'];
  /** When supplied, the request is sent by a history-forked Pi session. */
  runStage?: (input: { stage: CompactionStage; prompt: string; followUps: Message[]; onStreamInvoked: () => void; onContextExhausted: (estimatedInputTokens: number) => void; options: SimpleStreamOptions }) => Promise<{ response: AssistantMessage; estimatedInputTokens?: number }>;
  options: SimpleStreamOptions;
  stageOptions: Record<CompactionStage, Pick<SimpleStreamOptions, 'maxTokens' | 'thinkingBudgets'>>;
  targetTokens: number;
  scope: string;
  /** When present, Topics reads only the cut prefix and carries state to later stages. */
  selectedTopicsScope?: string;
  additionalInstructions?: string;
  /** Omitted only for isolated synthetic runner tests. */
  topicReferences?: TopicReferenceContract;
  onStage?: (diagnostic: CompactionStageDiagnostic) => void;
}): Promise<{ summary: string; usages: Usage[]; failure?: { stage: CompactionStage; outcome: CompactionStageDiagnostic['outcome']; stopReason?: AssistantMessage['stopReason']; candidate?: CompactionCandidateDiagnostic } }> {
  if (input.selectedTopicsScope && !input.topicReferences) throw new Error('Selected compaction requires a topic reference contract.');
  const stages: CompactionStage[] = ['topics', 'continuation', 'instructions'];
  const outputs: Partial<Record<CompactionStage, string>> = {};
  const usages: Usage[] = [];
  let cutState: string | undefined;
  let cutFields: { cutContinuation: string; activeInstructions: string } | undefined;
  let failure: { stage: CompactionStage; outcome: CompactionStageDiagnostic['outcome']; stopReason?: AssistantMessage['stopReason']; candidate?: CompactionCandidateDiagnostic } | undefined;
  for (const stage of stages) {
    if (input.options.signal?.aborted) {
      try { input.onStage?.({ stage, streamInvoked: false, outcome: 'aborted', elapsedMs: 0 }); } catch { /* observational only */ }
      throw new CompactionStageError(stage, 'aborted');
    }
    const sectionTarget = Math.round(input.targetTokens * (stage === 'topics' ? 0.5 : stage === 'continuation' ? 0.3 : 0.2));
    const instructions = stage === 'topics'
      ? `Update the topic state using the previous checkpoint and the newly summarized work specified below. Merge related topics across work units. Preserve decisions and rationale. Reference real work-unit start entry IDs when available; never invent IDs. Old inactive topics may be greatly shortened or omitted. The whole checkpoint has a target of ${input.targetTokens} tokens; this is a goal, not a guarantee.${input.selectedTopicsScope ? ' Also carry forward the latest continuation as of the cut and every still-active explicit user instruction and cancellation from the previous checkpoint and newly summarized work. This intermediate state is the only information from the omitted earlier work available to later stages.' : ''}`
      : stage === 'continuation'
        ? `Rebuild continuation information for the latest work only: current goal, progress, blockers, next steps, and exact paths or errors needed to continue. ${input.selectedTopicsScope ? 'Use the updated cut state and retained suffix.' : 'Use the previous checkpoint and subsequent work in the shared context where needed.'} Do not accumulate obsolete continuations.`
        : `Extract explicit user instructions, constraints and preferences needed to continue. Preserve precise wording where important; do not infer instructions. Resolve superseded instructions using the latest explicit user direction. ${input.selectedTopicsScope ? 'Preserve still-active user instructions in the updated cut state and apply later explicit changes in the retained suffix.' : 'Preserve still-active user instructions recorded in the previous checkpoint, but do not treat other checkpoint prose as a new user instruction.'}`;
    const referenceInstructions = input.topicReferences
      ? stage === 'topics'
        ? `Output only a JSON object of the form {"topics":[{"text":"topic summary","workUnitStartEntryIds":["real-start-id"],"unindexed":false}]${input.selectedTopicsScope ? ',"cutContinuation":"continuation at the cut","activeInstructions":"active user instructions and cancellations at the cut"' : ''}}. Each topic must contain text and workUnitStartEntryIds; use only IDs from referenceableWorkUnitStartEntryIds. For an unindexed topic, use an empty array and unindexed:true only when unindexedTopicsAllowed is true. If newlySummarizedWorkUnitStartEntryIds is nonempty, at least one topic must reference an ID from that list. Never include end IDs, entry ranges, additional fields, Markdown fences, or [work-unit:...] text.${input.selectedTopicsScope ? ' Both state strings are required; use "(none)" when there is no relevant information.' : ''}`
        : 'Do not emit work-unit reference syntax or workUnitStartEntryIds; topic references are stored in the Topics section.'
      : undefined;
    const prompt = [
      'This is a checkpointing task, not a continuation of the conversation. Do not use tools. Output only the requested section.',
      input.selectedTopicsScope
        ? stage === 'topics' ? input.selectedTopicsScope : 'The conversation contains the retained suffix only. The earlier work is available solely in the updated state below; use the suffix for the current continuation and latest explicit instructions, including completions, cancellations and policy changes.'
        : input.scope,
      ...(stage !== 'topics' && cutState ? [`Updated state at the cut (source history before the cut is not present):\n${cutState}`] : []),
      ...(input.additionalInstructions ? [`Additional compaction instructions:\n${input.additionalInstructions}`] : []),
      instructions,
      input.selectedTopicsScope && stage === 'topics'
        ? `Aim for at most ${sectionTarget} tokens for the entire output, including topics, cutContinuation and activeInstructions. Preserve the most important information within this goal.`
        : `Aim for at most ${sectionTarget} tokens for this section within the ${input.targetTokens}-token total checkpoint goal. Preserve the most important information within this goal.`,
      ...(referenceInstructions ? [referenceInstructions] : []),
    ].join('\n\n');
    const followUps: Message[] = [];
    // A Topics candidate and both cut-time carriers must come from the same attempt.
    let candidate: { text: string; diagnostic: CompactionCandidateDiagnostic; cutState?: string; cutFields?: typeof cutFields } | undefined;
    const initialPrompt: Message = { role: 'user', content: prompt, timestamp: Date.now() };
    for (let attempt = 1; attempt <= 3; attempt++) {
      const context = normalizeContext({ messages: [...input.prefix.messages, initialPrompt, ...followUps] });
      let estimatedInputTokens: number | undefined;
      if (!input.runStage) {
        try {
          const estimate = estimateContextTokens(context).tokens;
          if (Number.isFinite(estimate) && estimate >= 0) estimatedInputTokens = estimate;
        } catch { /* observational only */ }
      }
      const observer = createCompactionProviderUsageObserver();
      const originalObserver = input.options.onProviderStreamEvent;
      const originalOnPayload = input.options.onPayload;
      let request: CompactionRequestDiagnostic | undefined;
      let requestConstraint = false;
      const options: SimpleStreamOptions = {
        ...input.options,
        ...input.stageOptions[stage],
        onPayload: async (payload, model) => {
          const replacement = await originalOnPayload?.(payload, model);
          const finalPayload = replacement === undefined ? payload : replacement;
          const inspected = requestDiagnostic(finalPayload, model.api);
          request = inspected.diagnostic;
          if (inspected.invalid) {
            requestConstraint = true;
            // SDKs may convert a callback throw into a stream error. The flag is
            // retained separately so the failure reason survives that conversion.
            throw new Error('Compaction request violates a known provider constraint.');
          }
          return replacement;
        },
        onProviderStreamEvent: async (event, model) => {
          try { observer.observe(event, model); } catch { /* observational only */ }
          await originalObserver?.(event, model);
        },
      };
      const started = Date.now();
      let outcome: CompactionStageDiagnostic['outcome'] = 'error';
      let stopReason: AssistantMessage['stopReason'] | undefined;
      let outputTokens: number | undefined;
      let outputTokensSource: 'provider' | 'estimate' | undefined;
      let streamInvoked = false;
      let contextExhausted = false;
      let integrityError = false;
      try {
        let dispatched: { response: AssistantMessage; estimatedInputTokens?: number };
        if (input.runStage) {
          dispatched = await input.runStage({ stage, prompt, followUps: [...followUps], options, onStreamInvoked: () => { streamInvoked = true; }, onContextExhausted: estimate => { contextExhausted = true; estimatedInputTokens = estimate; } });
        } else {
          streamInvoked = true;
          dispatched = { response: await (await input.stream(input.model, context, options)).result() };
        }
        if (dispatched.estimatedInputTokens !== undefined) estimatedInputTokens = dispatched.estimatedInputTokens;
        const response = dispatched.response;
        if (response.usage) usages.push(response.usage);
        const text = contentText(response.content);
        const measured = observer.get()?.outputTokens;
        if (measured !== undefined) {
          outputTokens = measured;
          outputTokensSource = 'provider';
        } else if (text.trim()) {
          outputTokens = estimateOutputTokens(text);
          outputTokensSource = 'estimate';
        }
        // A custom provider can violate its TypeScript contract. Never copy an
        // arbitrary string from it into body-free production diagnostics.
        stopReason = safeStopReason(response.stopReason);
        if (input.options.signal?.aborted || response.stopReason === 'aborted') outcome = 'aborted';
        else if (requestConstraint) outcome = 'request-constraint';
        else if (response.content.some(block => block.type === 'toolCall')) outcome = 'tool-call';
        else if (response.stopReason === 'error') outcome = 'error';
        else if (response.stopReason !== 'stop' && response.stopReason !== 'length') outcome = 'non-stop';
        else if (!text.trim()) outcome = response.stopReason === 'length' ? 'non-stop' : 'empty';
        else {
          let topics = text;
          let nextCutState: string | undefined;
          let nextCutFields: typeof cutFields;
          let invalidCutState = false;
          if (stage === 'topics' && input.topicReferences && input.selectedTopicsScope) {
            try {
              const state = JSON.parse(text) as Record<string, unknown>;
              if (!state || typeof state !== 'object' || Array.isArray(state) || Object.keys(state).sort().join(',') !== 'activeInstructions,cutContinuation,topics' ||
                  typeof state.cutContinuation !== 'string' || !state.cutContinuation.trim() || typeof state.activeInstructions !== 'string' || !state.activeInstructions.trim()) throw new Error('Invalid cut state.');
              topics = JSON.stringify({ topics: state.topics });
              nextCutState = JSON.stringify({ topics: state.topics, cutContinuation: state.cutContinuation, activeInstructions: state.activeInstructions });
              nextCutFields = { cutContinuation: state.cutContinuation, activeInstructions: state.activeInstructions };
            } catch { invalidCutState = true; }
          }
          if (invalidCutState) outcome = 'invalid-state';
          else if (input.topicReferences && (stage === 'topics'
            ? !validateTopicReferences(topics, input.topicReferences)
            : /\[work-unit\s*:|"workUnitStartEntryIds"\s*:/i.test(text))) outcome = 'invalid-reference';
          else {
            // Keep the latest usable result, not necessarily the smallest one.
            // Unvalidated length-stopped Topics are never eligible.
            if (stage !== 'topics' || input.topicReferences || response.stopReason !== 'length') {
              candidate = {
                text: stage === 'topics' && input.topicReferences ? JSON.stringify(JSON.parse(topics)) : text,
                diagnostic: { attempt, state: response.stopReason === 'length' ? 'truncated' : 'complete', ...(outputTokens !== undefined ? { outputTokens, outputTokensSource } : {}) },
                ...(nextCutState ? { cutState: nextCutState } : {}),
                ...(nextCutFields ? { cutFields: nextCutFields } : {}),
              };
            }
            if (response.stopReason === 'length') outcome = 'non-stop';
            else if (outputTokens! > sectionTarget) {
              outcome = attempt < 3 ? 'retry' : 'oversize';
              if (outcome === 'retry') {
                const measurement = outputTokensSource === 'provider' ? 'provider-reported output tokens, which may include reasoning' : 'estimated visible-text tokens';
                followUps.push(response, { role: 'user', content: `The previous attempt measured ${outputTokens} tokens (${measurement}); it exceeds the ${sectionTarget}-token goal. Rewrite it more concisely, preserving the most important information, all required state fields and the required output format.`, timestamp: Date.now() });
              }
            } else outcome = 'success';
          }
        }
      } catch (error) {
        if (error instanceof WorkStateScopeError) { integrityError = true; throw error; }
        outcome = input.options.signal?.aborted ? 'aborted' : contextExhausted ? 'context-exhausted' : requestConstraint ? 'request-constraint' : 'error';
      } finally {
        const usage = observer.get();
        try { input.onStage?.({ stage, attempt, streamInvoked, targetTokens: sectionTarget, outcome, elapsedMs: Math.max(0, Date.now() - started), ...(outputTokens !== undefined ? { outputTokens, outputTokensSource } : {}), ...(!integrityError && outcome !== 'aborted' && outcome !== 'retry' && candidate ? { candidate: candidate.diagnostic } : {}), ...(stopReason ? { stopReason } : {}), ...(usage ? { usage } : {}), ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}), ...(request ? { request } : {}) }); } catch { /* observational only */ }
      }
      if (outcome === 'aborted') throw new CompactionStageError(stage, outcome);
      if (outcome !== 'retry') {
        if (candidate) {
          outputs[stage] = candidate.text;
          if (candidate.cutState) cutState = candidate.cutState;
          if (candidate.cutFields) cutFields = candidate.cutFields;
        }
        if (outcome !== 'success') failure = { stage, outcome, ...(stopReason ? { stopReason } : {}), ...(candidate ? { candidate: candidate.diagnostic } : {}) };
        break;
      }
    }
    if (failure) break;
  }
  if (!failure) return { summary: `## Topics\n${outputs.topics}\n\n## Continuation\n${outputs.continuation}\n\n## Explicit Instructions\n${outputs.instructions}`, usages };
  const sections = [
    `## Incomplete checkpoint\nCompaction completed, but the ${failure.stage} stage failed (${failure.outcome}${failure.stopReason ? `; stop reason: ${failure.stopReason}` : ''}). Some earlier context is not summarized. Later stages were not run. Treat any truncated text as incomplete.${failure.candidate ? ` The ${failure.stage} candidate is from attempt ${failure.candidate.attempt} and is ${failure.candidate.state}.` : ''}`,
    // Keep the canonical Topics heading for reference recovery on the next compaction.
    ...(outputs.topics ? [`## Topics\n${outputs.topics}`] : []),
    ...(outputs.continuation ? [`## Continuation${failure.stage === 'continuation' && failure.candidate?.state === 'truncated' ? ' (truncated)' : ''}\n${outputs.continuation}`] : []),
    ...(outputs.instructions ? [`## Explicit Instructions${failure.stage === 'instructions' && failure.candidate?.state === 'truncated' ? ' (truncated)' : ''}\n${outputs.instructions}`] : []),
  ];
  // These cut-time carriers are the only known source of earlier continuation
  // and instructions when their later stage never produced a complete result.
  if (cutFields) {
    const missing: string[] = [];
    if (cutFields.cutContinuation !== '(none)') missing.push(`Continuation at the cut:\n${cutFields.cutContinuation}`);
    if (cutFields.activeInstructions !== '(none)') missing.push(`Instructions at the cut:\n${cutFields.activeInstructions}`);
    if (missing.length) sections.push(`## Earlier state at the cut\nThese are from the Topics stage at the cut, not necessarily current; check the retained conversation for later changes.\n${missing.join('\n\n')}`);
  }
  return { summary: sections.join('\n\n'), usages, failure };
}
