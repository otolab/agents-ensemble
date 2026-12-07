import { normalizeContext, type AssistantMessage, type Model, type SimpleStreamOptions } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { runCompactionStateUpdate, type CompactionStageDiagnostic } from './state-update.js';

const model = { api: 'openai-responses', provider: 'fixture', id: 'fixture' } as Model<any>;
const prefix = normalizeContext({ messages: [{ role: 'system', content: 'private-prefix', timestamp: 0 }, { role: 'user', content: 'private-history', timestamp: 1 }] });
const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function response(text: string, stopReason: AssistantMessage['stopReason'] = 'stop'): AssistantMessage {
  return { role: 'assistant', content: [{ type: 'text', text }], stopReason, api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, timestamp: 1 };
}
function setup(results: Array<AssistantMessage | Error>, signal = new AbortController().signal) {
  const diagnostics: CompactionStageDiagnostic[] = [];
  const requests: Array<{ context: unknown; options: SimpleStreamOptions | undefined }> = [];
  const stream = vi.fn(async (_model, context, options: SimpleStreamOptions | undefined) => {
    requests.push({ context, options });
    await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 3, input_tokens_details: { cached_tokens: 0 } }, secret: 'private' } }, model);
    const value = results.shift();
    if (value instanceof Error) throw value;
    if (!value) throw new Error('unexpected stage');
    return { result: async () => value };
  }) as unknown as AgentSession['agent']['streamFunction'];
  const input = { prefix, model, stream, options: { signal, disableContinuation: true, sessionId: 'fork' }, stageOptions: { topics: { maxTokens: 100 }, continuation: { maxTokens: 200 }, instructions: { maxTokens: 300 } }, targetTokens: 600, scope: 'synthetic work-unit metadata', onStage: (item: CompactionStageDiagnostic) => diagnostics.push(item) };
  return { input, diagnostics, requests };
}

describe('three-stage compaction state update', () => {
  it('returns a single checkpoint only after all stages and reports raw provider usage without text', async () => {
    const f = setup([response('topic [work-unit:abc]'), response('continuation-result-UNIQUE'), response('instruction')]);
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toBe('## Topics\ntopic [work-unit:abc]\n\n## Continuation\ncontinuation-result-UNIQUE\n\n## Explicit Instructions\ninstruction');
    expect(result.usages).toHaveLength(3);
    expect(f.requests).toHaveLength(3);
    for (const request of f.requests) {
      expect((request.context as typeof prefix).messages.slice(0, prefix.messages.length)).toEqual(prefix.messages);
      expect(request.options).toMatchObject({ disableContinuation: true, sessionId: 'fork' });
    }
    expect(f.requests.map(request => request.options?.maxTokens)).toEqual([100, 200, 300]);
    const prompts = f.requests.map(request => String((request.context as typeof prefix).messages.at(-1)!.content));
    expect(prompts.every(prompt => prompt.includes('synthetic work-unit metadata'))).toBe(true);
    expect(prompts[0]).toContain('previous checkpoint');
    expect(prompts[1]).toContain('previous checkpoint and subsequent work');
    expect(prompts[1]).toContain('current goal, progress, blockers, next steps');
    expect(prompts[2]).toContain('still-active user instructions recorded in the previous checkpoint');
    expect(prompts[2]).toContain('Resolve superseded instructions');
    expect(prompts[1]).not.toContain('topic [work-unit:abc]');
    expect(prompts[2]).not.toContain('topic [work-unit:abc]');
    expect(prompts[2]).not.toContain('continuation-result-UNIQUE');
    expect(f.diagnostics.map(item => [item.stage, item.outcome])).toEqual([['topics', 'success'], ['continuation', 'success'], ['instructions', 'success']]);
    expect(f.diagnostics[0]!.usage).toEqual({ inputSemantics: 'total', inputTokens: 10, outputTokens: 3, cacheReadTokens: 0 });
    expect(JSON.stringify(f.diagnostics)).not.toContain('private');
    expect(JSON.stringify(f.diagnostics)).not.toContain('continuation\"}');
  });

  it('keeps the prior checkpoint and later work available to every independent stage', async () => {
    const f = setup([response('merged topic'), response('latest continuation'), response('active instruction')]);
    const shared = normalizeContext({ messages: [
      { role: 'system', content: 'fixture system', timestamp: 0 },
      { role: 'user', content: 'Previous checkpoint: topic A has a decision; active user instruction: retain A.', timestamp: 1 },
      { role: 'user', content: 'Later work: topic A progressed; current goal, blocker, and next step changed.', timestamp: 2 },
    ] });
    f.input.prefix = shared;
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toContain('merged topic');
    expect(result.summary).toContain('latest continuation');
    expect(result.summary).toContain('active instruction');
    for (const request of f.requests) {
      const context = request.context as typeof shared;
      expect(context.messages.slice(0, shared.messages.length)).toEqual(shared.messages);
    }
    expect(JSON.stringify(f.requests[1]!.context)).not.toContain('merged topic');
    expect(JSON.stringify(f.requests[2]!.context)).not.toContain('latest continuation');
  });

  it.each([0, 1, 2])('fails without returning any partial checkpoint when stage %i does not stop', async index => {
    for (const failure of [response('partial', 'length'), response('aborted', 'aborted'), new Error('secret error'), { ...response('tool'), content: [{ type: 'toolCall', id: 'x', name: 'bad', arguments: {} }] } as AssistantMessage, response('')]) {
      const results: Array<AssistantMessage | Error> = [response('first'), response('second'), response('third')];
      results[index] = failure;
      const f = setup(results);
      await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('Compaction stage');
      expect(f.requests).toHaveLength(index + 1);
      expect(f.diagnostics.at(-1)?.outcome).not.toBe('success');
      expect(JSON.stringify(f.diagnostics)).not.toContain('secret error');
    }
  });

  it('passes the cut state, including newly summarized instructions, to both later stages', async () => {
    const state = { topics: [{ text: 'topic', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'old continuation', activeInstructions: 'old safety; new strict' };
    const f = setup([response(JSON.stringify(state)), response('latest continuation'), response('latest instructions')]);
    const references = { allowedIds: [], requiredIds: [], allowUnindexed: true, units: [] };
    const result = await runCompactionStateUpdate({ ...f.input, selectedTopicsScope: 'cut prefix metadata', topicReferences: references });
    expect(result.summary).toContain('{"topics":[{"text":"topic"');
    expect(result.summary).not.toContain('old safety; new strict');
    for (const request of f.requests.slice(1)) {
      expect(JSON.stringify(request.context)).toContain('old safety; new strict');
      expect(JSON.stringify(request.context)).toContain('old continuation');
    }
    expect(JSON.stringify(f.requests[2]!.context)).not.toContain('latest continuation');
  });

  it('cancels if the cut state lacks the explicit-instructions carrier', async () => {
    const f = setup([response(JSON.stringify({ topics: [{ text: 'topic', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'old continuation' }))]);
    await expect(runCompactionStateUpdate({ ...f.input, selectedTopicsScope: 'cut prefix metadata', topicReferences: { allowedIds: [], requiredIds: [], allowUnindexed: true, units: [] } })).rejects.toThrow('invalid-state');
    expect(f.requests).toHaveLength(1);
    expect(f.diagnostics[0]?.outcome).toBe('invalid-state');
  });

  it('checks the final adapter payload after the inherited payload hook and reports only safe fields', async () => {
    const f = setup([response('unused')]);
    f.input.model = { ...model, api: 'anthropic-messages' };
    const hook = vi.fn((payload: unknown) => ({ ...(payload as object), thinking: { type: 'enabled', budget_tokens: 476 } }));
    Object.assign(f.input.options, { onPayload: hook });
    f.input.stream = (async (_model, _context, options) => {
      await options?.onPayload?.({ max_tokens: 1500, thinking: { type: 'enabled', budget_tokens: 1024 }, secret: 'private-payload' }, f.input.model);
      return { result: async () => response('must not run') };
    }) as unknown as AgentSession['agent']['streamFunction'];
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('request-constraint');
    expect(hook).toHaveBeenCalledOnce();
    expect(f.diagnostics[0]).toMatchObject({ outcome: 'request-constraint', request: { capField: 'max_tokens', maxTokens: 1500, thinkingBudgetTokens: 476 } });
    expect(JSON.stringify(f.diagnostics)).not.toContain('private-payload');
  });

  it('does not copy a nonstandard provider stop reason into diagnostics', async () => {
    const malformed = { ...response('partial'), stopReason: 'private-provider-payload' } as unknown as AssistantMessage;
    const f = setup([malformed]);
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('non-stop');
    expect(f.diagnostics[0]).toMatchObject({ stage: 'topics', outcome: 'non-stop' });
    expect(f.diagnostics[0]).not.toHaveProperty('stopReason');
    expect(JSON.stringify(f.diagnostics)).not.toContain('private-provider-payload');
  });

  it('reports an already aborted run without calling the model', async () => {
    const controller = new AbortController();
    controller.abort();
    const f = setup([], controller.signal);
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('aborted');
    expect(f.requests).toHaveLength(0);
    expect(f.diagnostics).toEqual([{ stage: 'topics', outcome: 'aborted', elapsedMs: 0 }]);
  });
});
