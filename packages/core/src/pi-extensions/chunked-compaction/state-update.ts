import { contentText, normalizeContext, type AssistantMessage, type Context, type Message, type Model, type SimpleStreamOptions, type Usage } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { estimateContextTokens } from '../../token-estimation.js';
import { createCompactionProviderUsageObserver, type CompactionProviderUsage } from './provider-usage.js';
import { WorkStateScopeError } from './scope.js';
import { CompactionInputBudgetError } from './input-policy.js';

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
  outcome: 'success' | 'retry' | 'oversize' | 'context-exhausted' | 'input-budget' | 'aborted' | 'error' | 'non-stop' | 'tool-call' | 'empty' | 'request-constraint';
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
  /** Shared context estimate, not a provider token count. */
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

// Quoting bounds model-written Markdown to its section, even if it contains an
// unclosed fence. Escape headings inside the quote so they cannot become peers
// of the mechanically generated Work References heading.
function boundedSection(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => {
    const safe = line.replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
      .replace(/^(\s*)(=+|-+)(\s*)$/, '$1\\$2$3');
    return `> ${safe}`;
  }).join('\n');
}

function safeStopReason(value: unknown): AssistantMessage['stopReason'] | undefined {
  return value === 'pending' || value === 'stop' || value === 'length' || value === 'toolUse' || value === 'error' || value === 'aborted' || value === 'deferred'
    ? value : undefined;
}

/**
 * Execute independent forks. A generation failure ends the sequence, but the
 * usable results so far remain available for a partial checkpoint.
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
  additionalInstructions?: string;
  /** Mechanical work-reference body, omitted when disabled. */
  workReferences?: string;
  /** Optional start IDs and start-time status lines as non-exhaustive topic clues. */
  topicReferenceClues?: string;
  onStage?: (diagnostic: CompactionStageDiagnostic) => void;
}): Promise<{ summary: string; usages: Usage[]; failure?: { stage: CompactionStage; outcome: CompactionStageDiagnostic['outcome']; stopReason?: AssistantMessage['stopReason']; candidate?: CompactionCandidateDiagnostic } }> {
  const stages: CompactionStage[] = ['topics', 'continuation', 'instructions'];
  const outputs: Partial<Record<CompactionStage, string>> = {};
  const usages: Usage[] = [];
  let failure: { stage: CompactionStage; outcome: CompactionStageDiagnostic['outcome']; stopReason?: AssistantMessage['stopReason']; candidate?: CompactionCandidateDiagnostic } | undefined;
  for (const stage of stages) {
    if (input.options.signal?.aborted) {
      try { input.onStage?.({ stage, streamInvoked: false, outcome: 'aborted', elapsedMs: 0 }); } catch { /* observational only */ }
      throw new CompactionStageError(stage, 'aborted');
    }
    const sectionTarget = Math.round(input.targetTokens * (stage === 'topics' ? 0.5 : stage === 'continuation' ? 0.3 : 0.2));
    const instructions = stage === 'topics'
      ? 'Summarize the topics, decisions, and rationale from the previous checkpoint and newly summarized work. Merge related topics; preserve useful prior topics. Where useful, include work-unit start IDs as clues for finding details; do not invent IDs. Write free-form prose or Markdown. Do not add a section heading.'
      : stage === 'continuation'
        ? 'Describe the goal, progress, blockers, next steps, and exact paths or errors as of the cut. Carry forward useful context from the previous checkpoint and account for subsequent changes before the cut. Do not add a section heading.'
        : 'Extract explicit user instructions, constraints and preferences active as of the cut. Preserve still-active instructions in the previous checkpoint and resolve superseded instructions and cancellations using later explicit user direction before the cut. Do not infer instructions or add a section heading.';
    const prompt = [
      'This is a checkpointing task, not a continuation of the conversation. Do not use tools. Output only the requested section.',
      input.scope,
      ...(input.additionalInstructions ? [`Additional compaction instructions:\n${input.additionalInstructions}`] : []),
      ...(stage === 'topics' && input.topicReferenceClues ? [`Available work-unit start IDs and start-time status lines (not necessarily current):\n${input.topicReferenceClues}`] : []),
      instructions,
      `Aim for at most ${sectionTarget} tokens for this section within the ${input.targetTokens}-token total checkpoint goal. Preserve the most important information within this goal.`,
    ].join('\n\n');
    const followUps: Message[] = [];
    let candidate: { text: string; diagnostic: CompactionCandidateDiagnostic } | undefined;
    const initialPrompt: Message = { role: 'user', content: prompt, timestamp: Date.now() };
    for (let attempt = 1; attempt <= 3; attempt++) {
      const context = normalizeContext({ messages: [...input.prefix.messages, initialPrompt, ...followUps] });
      let estimatedInputTokens: number | undefined;
      if (!input.runStage) {
        try {
          const estimate = estimateContextTokens(context);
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
          // Keep the latest usable result, including a length-truncated one.
          candidate = { text, diagnostic: { attempt, state: response.stopReason === 'length' ? 'truncated' : 'complete', ...(outputTokens !== undefined ? { outputTokens, outputTokensSource } : {}) } };
          if (response.stopReason === 'length') outcome = 'non-stop';
          else if (outputTokens! > sectionTarget) {
            outcome = attempt < 3 ? 'retry' : 'oversize';
            if (outcome === 'retry') {
              const measurement = outputTokensSource === 'provider' ? 'provider-reported output tokens, which may include reasoning' : 'estimated visible-text tokens';
              followUps.push(response, { role: 'user', content: `The previous attempt measured ${outputTokens} tokens (${measurement}); it exceeds the ${sectionTarget}-token goal. Rewrite it more concisely, preserving the most important information.`, timestamp: Date.now() });
            }
          } else outcome = 'success';
        }
      } catch (error) {
        if (error instanceof WorkStateScopeError) { integrityError = true; throw error; }
        outcome = input.options.signal?.aborted ? 'aborted' : error instanceof CompactionInputBudgetError ? 'input-budget' : contextExhausted ? 'context-exhausted' : requestConstraint ? 'request-constraint' : 'error';
        if (outcome === 'input-budget' && !candidate && !Object.keys(outputs).length) throw error;
      } finally {
        const usage = observer.get();
        try { input.onStage?.({ stage, attempt, streamInvoked, targetTokens: sectionTarget, outcome, elapsedMs: Math.max(0, Date.now() - started), ...(outputTokens !== undefined ? { outputTokens, outputTokensSource } : {}), ...(!integrityError && outcome !== 'aborted' && outcome !== 'retry' && candidate ? { candidate: candidate.diagnostic } : {}), ...(stopReason ? { stopReason } : {}), ...(usage ? { usage } : {}), ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}), ...(request ? { request } : {}) }); } catch { /* observational only */ }
      }
      if (outcome === 'aborted') throw new CompactionStageError(stage, outcome);
      if (outcome !== 'retry') {
        if (candidate) {
          outputs[stage] = candidate.text;
        }
        if (outcome !== 'success') failure = { stage, outcome, ...(stopReason ? { stopReason } : {}), ...(candidate ? { candidate: candidate.diagnostic } : {}) };
        break;
      }
    }
    if (failure) break;
  }
  const sections = [
    ...(failure ? [`**Incomplete checkpoint:** The ${failure.stage} stage failed (${failure.outcome}${failure.stopReason ? `; stop reason: ${failure.stopReason}` : ''}). Some earlier context is not summarized. Later stages were not run. Treat truncated text as incomplete.${failure.candidate ? ` The ${failure.stage} candidate is from attempt ${failure.candidate.attempt} and is ${failure.candidate.state}.` : ''}`] : []),
    `## Topics\n${outputs.topics ? boundedSection(outputs.topics) : '(unavailable)'}`,
    `## Continuation\n${outputs.continuation ? boundedSection(outputs.continuation) : '(unavailable)'}`,
    ...(input.workReferences !== undefined ? [`### Work References\n${input.workReferences}`] : []),
    `### Explicit Instructions\n${outputs.instructions ? boundedSection(outputs.instructions) : '(unavailable)'}`,
  ];
  return { summary: sections.join('\n\n'), usages, ...(failure ? { failure } : {}) };
}
