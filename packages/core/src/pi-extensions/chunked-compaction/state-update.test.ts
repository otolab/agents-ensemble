import { normalizeContext, type AssistantMessage, type Model, type SimpleStreamOptions } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { runCompactionStateUpdate, type CompactionStageDiagnostic } from './state-update.js';
import { WorkStateScopeError } from './scope.js';
import { CompactionInputBudgetError } from './input-policy.js';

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
  it('propagates a budget failure with no usable candidate instead of saving an empty checkpoint', async () => {
    const f = setup([new CompactionInputBudgetError('insufficient-room')]);
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow(CompactionInputBudgetError);
    expect(f.diagnostics[0]).toMatchObject({ outcome: 'input-budget' });
    expect(f.requests).toHaveLength(1);
  });

  it('retains earlier stages on a later input-budget failure', async () => {
    const f = setup([response('real topic'), new CompactionInputBudgetError('insufficient-room')]);
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toContain('real topic');
    expect(result.failure).toMatchObject({ stage: 'continuation', outcome: 'input-budget' });
    expect(f.requests).toHaveLength(2);
  });

  it('retains a usable current candidate on a retry input-budget failure', async () => {
    const f = setup([]);
    let attempt = 0;
    const result = await runCompactionStateUpdate({ ...f.input, runStage: async () => {
      if (++attempt === 1) return { response: response('word '.repeat(1000)) };
      throw new CompactionInputBudgetError('insufficient-room');
    } });
    expect(result.failure).toMatchObject({ stage: 'topics', outcome: 'input-budget', candidate: { attempt: 1, state: 'complete' } });
    expect(result.summary).toContain('word');
    expect(attempt).toBe(2);
  });
  it('returns a single checkpoint only after all stages and reports raw provider usage without text', async () => {
    const f = setup([response('topic [work-unit:abc]'), response('continuation-result-UNIQUE'), response('instruction')]);
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toBe('## Topics\n> topic [work-unit:abc]\n\n## Continuation\n> continuation-result-UNIQUE\n\n### Explicit Instructions\n> instruction');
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
    expect(prompts[1]).toContain('previous checkpoint');
    expect(prompts[1]).toContain('goal, progress, blockers, next steps');
    expect(prompts[2]).toContain('still-active instructions in the previous checkpoint');
    expect(prompts[2]).toContain('resolve superseded instructions');
    expect(prompts[1]).not.toContain('topic [work-unit:abc]');
    expect(prompts[2]).not.toContain('topic [work-unit:abc]');
    expect(prompts[2]).not.toContain('continuation-result-UNIQUE');
    expect(f.diagnostics.map(item => [item.stage, item.outcome])).toEqual([['topics', 'success'], ['continuation', 'success'], ['instructions', 'success']]);
    expect(f.diagnostics[0]!.usage).toEqual({ inputSemantics: 'total', inputTokens: 10, outputTokens: 3, cacheReadTokens: 0 });
    expect(JSON.stringify(f.diagnostics)).not.toContain('private');
    expect(JSON.stringify(f.diagnostics)).not.toContain('continuation\"}');
  });

  it('bounds model headings and unclosed fences before mechanical work references', async () => {
    const f = setup([response('topic'), response('## Continuation\nTitle\n-----\n```\nunclosed'), response('### Work References\nnot an index')]);
    const result = await runCompactionStateUpdate({ ...f.input, workReferences: '- abc: start' });
    expect(result.summary).toContain('## Continuation\n> \\## Continuation');
    expect(result.summary).toContain('> \\-----');
    expect(result.summary).toContain('> ```\n> unclosed\n\n### Work References\n- abc: start\n\n### Explicit Instructions');
    expect(result.summary.match(/^### Work References$/gm)).toHaveLength(1);
  });

  it('retains mechanical references in an incomplete checkpoint when the first stage fails', async () => {
    const f = setup([response('', 'stop')]);
    const result = await runCompactionStateUpdate({ ...f.input, workReferences: '- abc: start' });
    expect(result.failure?.stage).toBe('topics');
    expect(result.summary).toContain('## Continuation\n(unavailable)\n\n### Work References\n- abc: start');
  });

  it('bounds Topics headings even in an incomplete checkpoint', async () => {
    const f = setup([response('## fake\n### Work References'), response('', 'stop')]);
    const result = await runCompactionStateUpdate({ ...f.input, workReferences: '- abc: start' });
    expect(result.summary.match(/^### Work References$/gm)).toHaveLength(1);
    expect(result.summary).toContain('> \\### Work References');
  });

  it('retries a one-token excess while preserving the initial context and accounting for every attempt', async () => {
    const f = setup([]);
    const results = [response('first topic'), response('smaller topic'), response('continuation'), response('instructions')];
    const counts = [301, 300, 180, 120];
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      const output = counts.shift()!;
      await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: output, output_tokens_details: { reasoning_tokens: 50 } } } }, model);
      return { result: async () => results.shift()! };
    }) as AgentSession['agent']['streamFunction'];
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toContain('smaller topic');
    expect(result.usages).toHaveLength(4);
    expect(f.diagnostics.map(d => [d.stage, d.attempt, d.outcome, d.outputTokens, d.outputTokensSource])).toEqual([
      ['topics', 1, 'retry', 301, 'provider'], ['topics', 2, 'success', 300, 'provider'],
      ['continuation', 1, 'success', 180, 'provider'], ['instructions', 1, 'success', 120, 'provider'],
    ]);
    const first = f.requests[0]!.context as typeof prefix;
    const second = f.requests[1]!.context as typeof prefix;
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(second.messages.at(-2)).toEqual(response('first topic'));
    expect(JSON.stringify(second.messages.at(-1))).toContain('301 tokens');
    expect(JSON.stringify(f.requests[2]!.context)).not.toContain('first topic');
  });

  it('accepts the third valid attempt and keeps both previous drafts in order', async () => {
    const f = setup([]);
    const results = [response('draft one'), response('draft two'), response('draft three'), response('continuation'), response('instructions')];
    const counts = [301, 302, 300, 180, 120];
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: counts.shift() } } }, model);
      return { result: async () => results.shift()! };
    }) as AgentSession['agent']['streamFunction'];
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toContain('draft three');
    expect(result.usages).toHaveLength(5);
    const messages = (f.requests[2]!.context as typeof prefix).messages;
    expect(messages.slice(-4).map(m => m.role)).toEqual(['assistant', 'user', 'assistant', 'user']);
    expect(JSON.stringify(messages.slice(-4))).toContain('draft one');
    expect(JSON.stringify(messages.slice(-4))).toContain('draft two');
  });

  it('retains the third oversized valid result in an incomplete checkpoint', async () => {
    const f = setup([response('one'), response('two'), response('three')]);
    f.input.targetTokens = 4; // topics target 2; observed provider output is 3
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toMatchObject({ stage: 'topics', outcome: 'oversize', candidate: { attempt: 3, state: 'complete', outputTokens: 3, outputTokensSource: 'provider' } });
    expect(result.summary).toContain('## Topics\n> three');
    expect(result.summary).not.toContain('(truncated)');
    expect(result.usages).toHaveLength(3);
    expect(f.requests).toHaveLength(3);
    expect(f.diagnostics.map(d => d.outcome)).toEqual(['retry', 'retry', 'oversize']);
    const messages = (f.requests[2]!.context as typeof prefix).messages;
    expect(messages.slice(-4).map(m => m.role)).toEqual(['assistant', 'user', 'assistant', 'user']);
  });

  it('does not convert a provider aborted response into a completed checkpoint', async () => {
    const f = setup([response('aborted', 'aborted')]);
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('aborted');
    expect(f.diagnostics[0]?.outcome).toBe('aborted');
  });

  it('respects an explicit abort during a retry instead of producing an incomplete checkpoint', async () => {
    const controller = new AbortController();
    const f = setup([], controller.signal);
    let calls = 0;
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      calls++;
      if (calls === 1) {
        await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: 301 } } }, model);
        return { result: async () => response('first draft') };
      }
      controller.abort();
      return { result: async () => response('aborted draft', 'aborted') };
    }) as AgentSession['agent']['streamFunction'];
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('aborted');
    expect(f.diagnostics.map(d => d.outcome)).toEqual(['retry', 'aborted']);
    expect(f.requests).toHaveLength(2);
  });

  it('uses an explicitly labelled Japanese-aware estimate if provider output is absent', async () => {
    const f = setup([response('日本語'), response('done'), response('done')]);
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { input_tokens: 4 } } }, model);
      return { result: async () => [response('日本語'), response('done'), response('done')][f.requests.length - 1]! };
    }) as AgentSession['agent']['streamFunction'];
    await runCompactionStateUpdate(f.input);
    expect(f.diagnostics[0]).toMatchObject({ outputTokens: 3, outputTokensSource: 'estimate' });
    expect(f.diagnostics[0]!.usage).not.toHaveProperty('outputTokens');
  });

  it('falls back to estimation when Anthropic only reports initial output zero', async () => {
    const f = setup([]);
    const anthropic = { ...model, api: 'anthropic-messages' } as Model<any>;
    f.input.model = anthropic;
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      await options?.onProviderStreamEvent?.({ type: 'message_start', message: { usage: { output_tokens: 0 } } }, anthropic);
      await options?.onProviderStreamEvent?.({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} }, anthropic);
      return { result: async () => response('日本語') };
    }) as AgentSession['agent']['streamFunction'];
    await runCompactionStateUpdate(f.input);
    expect(f.diagnostics[0]).toMatchObject({ outputTokens: 3, outputTokensSource: 'estimate' });
    expect(f.diagnostics[0]!.usage).not.toHaveProperty('outputTokens');
  });

  it('distinguishes a retry stopped before stream invocation', async () => {
    const f = setup([]);
    let calls = 0;
    const result = await runCompactionStateUpdate({ ...f.input, runStage: async ({ options, onStreamInvoked, onContextExhausted }) => {
      calls++;
      if (calls === 1) {
        onStreamInvoked();
        await options.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: 301 } } }, model);
        return { response: response('first') };
      }
      onContextExhausted(128000);
      throw new Error('no room');
    } });
    expect(result.failure).toMatchObject({ stage: 'topics', outcome: 'context-exhausted', candidate: { attempt: 1, state: 'complete', outputTokens: 301, outputTokensSource: 'provider' } });
    expect(result.summary).toContain('## Topics\n> first');
    expect(result.usages).toHaveLength(1);
    expect(f.diagnostics.map(d => [d.attempt, d.outcome, d.streamInvoked])).toEqual([[1, 'retry', true], [2, 'context-exhausted', false]]);
    expect(f.diagnostics[1]).toMatchObject({ estimatedInputTokens: 128000, candidate: { attempt: 1, state: 'complete' } });
    expect(f.diagnostics[1]).not.toHaveProperty('usage');
  });

  it.each([
    ['provider error', response('provider partial must not be adopted', 'error'), 'error'],
    ['empty', response(''), 'empty'],
  ] as const)('keeps the previous Topics candidate after %s', async (_label, failed, outcome) => {
    const f = setup([response('old topic'), failed]);
    f.input.targetTokens = 4;
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toMatchObject({ stage: 'topics', outcome, candidate: { attempt: 1, state: 'complete', outputTokens: 3 } });
    expect(result.summary).toContain('old topic');
    expect(result.summary).not.toContain('provider partial');
    expect(f.requests).toHaveLength(2);
  });

  it.each(['free prose', '{invalid json', '[work-unit:unknown]', '{"workUnitStartEntryIds":["unknown"]}'])('accepts free-form Topics: %s', async text => {
    const f = setup([response(text), response('continuation'), response('instructions')]);
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toBeUndefined();
    expect(result.summary).toContain(text);
    expect(f.requests).toHaveLength(3);
  });

  it('keeps an earlier successful stage and the third oversized continuation', async () => {
    const f = setup([]);
    const results = [response('successful topics'), response('draft one'), response('draft two'), response('draft three')];
    const counts = [3, 181, 182, 183];
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: counts.shift() } } }, model);
      return { result: async () => results.shift()! };
    }) as AgentSession['agent']['streamFunction'];
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toMatchObject({ stage: 'continuation', outcome: 'oversize', candidate: { attempt: 3, state: 'complete', outputTokens: 183 } });
    expect(result.summary).toContain('successful topics');
    expect(result.summary).toContain('## Continuation\n> draft three');
    expect(result.summary).not.toContain('(truncated)');
    expect(result.summary).not.toContain('draft two');
    expect(result.usages).toHaveLength(4);
    expect(f.requests).toHaveLength(4);
  });

  it('keeps a complete continuation after a retry provider error without calling it truncated', async () => {
    const f = setup([]);
    const results = [response('successful topics'), response('complete continuation'), response('', 'error')];
    const counts = [3, 181, 0];
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: counts.shift() } } }, model);
      return { result: async () => results.shift()! };
    }) as AgentSession['agent']['streamFunction'];
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toMatchObject({ stage: 'continuation', outcome: 'error', candidate: { attempt: 1, state: 'complete', outputTokens: 181 } });
    expect(result.summary).toContain('## Continuation\n> complete continuation');
    expect(result.summary).not.toContain('(truncated)');
    expect(result.summary).toContain('successful topics');
    expect(result.usages).toHaveLength(3);
  });

  it('keeps the latest length text rather than an older complete draft', async () => {
    const f = setup([]);
    const results = [response('successful topics'), response('old complete continuation'), response('new truncated continuation', 'length')];
    const counts = [3, 181, 5];
    f.input.stream = (async (_model, context, options) => {
      f.requests.push({ context, options });
      await options?.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: counts.shift() } } }, model);
      return { result: async () => results.shift()! };
    }) as AgentSession['agent']['streamFunction'];
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toMatchObject({ stage: 'continuation', outcome: 'non-stop', stopReason: 'length', candidate: { attempt: 2, state: 'truncated', outputTokens: 5 } });
    expect(result.summary).toContain('successful topics');
    expect(result.summary).toContain('## Continuation\n> new truncated continuation');
    expect(result.summary).not.toContain('old complete continuation');
    expect(result.usages).toHaveLength(3);
    expect(f.requests).toHaveLength(3);
  });

  it('keeps preceding successful stages when the current stage has no candidate', async () => {
    const f = setup([response('successful topics'), response('private error body', 'error')]);
    const result = await runCompactionStateUpdate(f.input);
    expect(result.failure).toMatchObject({ stage: 'continuation', outcome: 'error' });
    expect(result.failure).not.toHaveProperty('candidate');
    expect(result.summary).toContain('successful topics');
    expect(result.summary).not.toContain('private error body');
    expect(result.summary).toContain('## Continuation\n(unavailable)');
  });

  it('does not rescue a scope error after a usable draft', async () => {
    const f = setup([]);
    let calls = 0;
    await expect(runCompactionStateUpdate({ ...f.input, runStage: async ({ options, onStreamInvoked }) => {
      if (++calls === 1) {
        onStreamInvoked();
        await options.onProviderStreamEvent?.({ type: 'response.completed', response: { usage: { output_tokens: 301 } } }, model);
        return { response: response('valid draft') };
      }
      throw new WorkStateScopeError('prefix-mapping');
    } })).rejects.toThrow('prefix-mapping');
    expect(f.diagnostics.at(-1)).not.toHaveProperty('candidate');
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

  it.each([0, 1, 2])('retains preceding stages and stops after a failure at stage %i', async index => {
    for (const failed of [response('partial', 'length'), new Error('secret error'), { ...response('tool'), content: [{ type: 'toolCall', id: 'x', name: 'bad', arguments: {} }] } as AssistantMessage, response('')]) {
      const results: Array<AssistantMessage | Error> = [response('first'), response('second'), response('third')];
      results[index] = failed;
      const f = setup(results);
      const result = await runCompactionStateUpdate(f.input);
      expect(result.summary).toContain('Incomplete checkpoint');
      if (index >= 1) expect(result.summary).toContain('first');
      if (index >= 2) expect(result.summary).toContain('second');
      if (!(failed instanceof Error) && failed.stopReason === 'length') expect(result.summary).toContain('partial');
      else expect(result.summary).not.toContain('partial');
      expect(f.requests).toHaveLength(index + 1);
      expect(f.diagnostics.at(-1)?.outcome).not.toBe('success');
      expect(JSON.stringify(f.diagnostics)).not.toContain('secret error');
    }
  });

  it('keeps free-form length-stopped Topics as explicitly truncated', async () => {
    const f = setup([response('partial free-form [work-unit:unknown]', 'length')]);
    const result = await runCompactionStateUpdate(f.input);
    expect(result.summary).toContain('partial free-form [work-unit:unknown]');
    expect(result.summary).toContain('candidate is from attempt 1 and is truncated');
    expect(result.failure?.outcome).toBe('non-stop');
    expect(f.requests).toHaveLength(1);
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
    expect((await runCompactionStateUpdate(f.input)).failure?.outcome).toBe('request-constraint');
    expect(hook).toHaveBeenCalledOnce();
    expect(f.diagnostics[0]).toMatchObject({ outcome: 'request-constraint', request: { capField: 'max_tokens', maxTokens: 1500, thinkingBudgetTokens: 476 } });
    expect(JSON.stringify(f.diagnostics)).not.toContain('private-payload');
  });

  it('does not copy a nonstandard provider stop reason into diagnostics', async () => {
    const malformed = { ...response('partial'), stopReason: 'private-provider-payload' } as unknown as AssistantMessage;
    const f = setup([malformed]);
    expect((await runCompactionStateUpdate(f.input)).failure?.outcome).toBe('non-stop');
    expect(f.diagnostics[0]).toMatchObject({ stage: 'topics', outcome: 'non-stop' });
    expect(f.diagnostics[0]).not.toHaveProperty('stopReason');
    expect(JSON.stringify(f.diagnostics)).not.toContain('private-provider-payload');
  });

  it('does not turn a fork selection integrity error into a completed checkpoint', async () => {
    const f = setup([]);
    await expect(runCompactionStateUpdate({ ...f.input, runStage: async () => { throw new WorkStateScopeError('prefix-mapping'); } })).rejects.toThrow('prefix-mapping');
  });

  it('reports an already aborted run without calling the model', async () => {
    const controller = new AbortController();
    controller.abort();
    const f = setup([], controller.signal);
    await expect(runCompactionStateUpdate(f.input)).rejects.toThrow('aborted');
    expect(f.requests).toHaveLength(0);
    expect(f.diagnostics).toEqual([{ stage: 'topics', streamInvoked: false, outcome: 'aborted', elapsedMs: 0 }]);
  });
});
