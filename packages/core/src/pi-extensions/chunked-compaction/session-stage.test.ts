import { type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { runCompactionSessionStage } from './session-stage.js';
import { clampEstimatedMaxTokens, estimateContextTokens } from '../../token-estimation.js';

function fixture(mode: 'recorded' | 'unrecorded' | 'changed-prefix' | 'extra-user', contextWindow = 128_000) {
  const source = [
    { role: 'user' as const, content: 'earlier work', timestamp: 1 },
    { role: 'user' as const, content: 'retained work', timestamp: 2 },
  ];
  const snapshot = { role: 'system' as const, content: 'fork system snapshot', timestamp: 3 };
  const prompt = { role: 'user' as const, content: 'stage prompt', timestamp: 4 };
  const added = mode === 'extra-user' ? { role: 'user' as const, content: 'unexpected', timestamp: 3 } : snapshot;
  const sentSource = mode === 'changed-prefix' ? [{ ...source[0], content: 'changed' }, source[1]] : source;
  const context: Context = { messages: [...sentSource, added, prompt] };
  const recorded = mode === 'unrecorded' ? [...source, prompt] : [...source, added, prompt];
  const response = { role: 'assistant', content: [{ type: 'text', text: 'result' }], stopReason: 'stop' } as AssistantMessage;
  const stream = vi.fn(async (_model: unknown, _context: Context, _options: unknown) => ({ result: async () => response }));
  const branch = vi.fn();
  const refreshContext = vi.fn();
  const agent = { streamFunction: stream, convertToLlm: vi.fn(async (messages: typeof recorded) => messages) };
  const session = {
    agent,
    sessionManager: { getLeafId: () => 'leaf', branch, buildSessionProjection: () => ({ messages: recorded }) },
    setAutoRetryEnabled: vi.fn(), refreshContext,
    prompt: async () => { await agent.streamFunction({ id: 'fixture', provider: 'fixture', api: 'openai-completions', contextWindow, maxTokens: 4_096 }, context, {}); },
  } as unknown as AgentSession;
  return { session, source, snapshot, prompt, context, stream, branch, refreshContext, response };
}

describe('compaction fork selected context', () => {
  it.each(['before-cut', 'retained'] as const)('retains only a recorded fork system snapshot with %s history', async region => {
    const f = fixture('recorded');
    const result = await runCompactionSessionStage({
      session: f.session, prompt: 'stage prompt', options: { maxTokens: 100 },
      selection: { originalPrefix: { messages: f.source }, firstKeptMessageIndex: 1, region },
    });
    expect(result.response).toBe(f.response);
    expect(f.stream).toHaveBeenCalledOnce();
    const context = f.stream.mock.calls[0]![1] as Context;
    expect(context.messages).toEqual([f.source[region === 'before-cut' ? 0 : 1], f.snapshot, f.prompt]);
    expect(f.branch).toHaveBeenCalledWith('leaf');
    expect(f.refreshContext).toHaveBeenCalledOnce();
  });

  it('stops an exhausted retry before invoking the stream', async () => {
    const f = fixture('recorded', 5_000);
    const onContextExhausted = vi.fn();
    const onStreamInvoked = vi.fn();
    await expect(runCompactionSessionStage({
      session: f.session, prompt: 'stage prompt', options: { maxTokens: 100 },
      followUps: [{ role: 'user', content: 'x'.repeat(60_000), timestamp: 5 }],
      onContextExhausted, onStreamInvoked,
      selection: { originalPrefix: { messages: f.source }, firstKeptMessageIndex: 1, region: 'before-cut' },
    })).rejects.toThrow('context is exhausted');
    expect(onContextExhausted).toHaveBeenCalledOnce();
    expect(onStreamInvoked).not.toHaveBeenCalled();
    expect(f.stream).not.toHaveBeenCalled();
    expect(f.branch).toHaveBeenCalledWith('leaf');
  });

  it('applies the shared selected-context estimate to the existing SDK output clamp', async () => {
    const f = fixture('recorded', 5_000);
    f.source[0].content = '日本語の作業内容。'.repeat(100);
    const result = await runCompactionSessionStage({
      session: f.session, prompt: 'stage prompt', options: { maxTokens: 1_000 },
      selection: { originalPrefix: { messages: f.source }, firstKeptMessageIndex: 1, region: 'before-cut' },
    });
    const context = f.stream.mock.calls[0]![1] as Context;
    const options = f.stream.mock.calls[0]![2] as { maxTokens: number };
    const estimate = estimateContextTokens(context);
    expect(result.estimatedInputTokens).toBe(estimate);
    expect(options.maxTokens).toBe(clampEstimatedMaxTokens({ id: 'fixture', provider: 'fixture', api: 'openai-completions', contextWindow: 5_000, maxTokens: 4_096 } as never, estimate, 1_000));
    expect(options.maxTokens).toBeLessThan(1_000);
  });

  it.each(['unrecorded', 'changed-prefix', 'extra-user'] as const)('rejects %s context without streaming or keeping the fork draft', async mode => {
    const f = fixture(mode);
    await expect(runCompactionSessionStage({
      session: f.session, prompt: 'stage prompt', options: { maxTokens: 100 },
      selection: { originalPrefix: { messages: f.source }, firstKeptMessageIndex: 1, region: 'before-cut' },
    })).rejects.toThrow('Work-state scope mismatch: prefix-mapping');
    expect(f.stream).not.toHaveBeenCalled();
    expect(f.branch).toHaveBeenCalledWith('leaf');
    expect(f.refreshContext).toHaveBeenCalledOnce();
  });
});
