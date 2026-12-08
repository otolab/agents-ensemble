import { DEFAULT_AGENT_IDENTITY } from '@earendil-works/pi-agent-core';
import type { AgentSession, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { buildCompactionForkContext } from './fork-context.js';

function fixture(messages: object[]) {
  const model = { id: 'physical', provider: 'test', api: 'openai-responses' };
  const find = vi.fn((provider: string, id: string) => provider === 'test' && id === 'physical' ? model : undefined);
  const transformContext = vi.fn(async (value: object[]) => value);
  const convertToLlm = vi.fn(async (value: object[]) => value);
  const prepareRequest = vi.fn();
  const session = {
    sessionManager: { buildSessionProjection: () => ({ messages }), getBranch: () => messages.map(message => ({ type: 'message', message })) },
    agent: { transformContext, convertToLlm, prepareRequest, state: { thinkingLevel: 'medium' }, sessionId: 'live', transport: 'auto' },
  } as unknown as AgentSession;
  return { session, model, find, transformContext, convertToLlm, prepareRequest, modelRegistry: { find } as unknown as ExtensionContext['modelRegistry'] };
}
function assistant(stopReason: string, model = 'physical') {
  return { role: 'assistant', stopReason, provider: 'test', model, content: [], thinkingLevel: 'low' };
}

describe('compaction fork context', () => {
  it('rebuilds the projection with an isolated routing identity and no continuation', async () => {
    const messages = [{ role: 'system', content: 'system', timestamp: 0 }, assistant('toolUse')];
    const f = fixture(messages);
    const signal = new AbortController().signal;
    const fork = await buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal });
    expect(fork.prefix.messages).toEqual(messages);
    expect(fork.model).toBe(f.model);
    expect(fork.options).toMatchObject({ signal, reasoning: 'low', transport: 'auto', disableContinuation: true, identity: DEFAULT_AGENT_IDENTITY });
    expect(fork.options.sessionId).toBeTruthy();
    expect(fork.options.sessionId).not.toBe('live');
    expect(f.prepareRequest).not.toHaveBeenCalled();
    expect(f.transformContext).toHaveBeenCalledOnce();
    expect(f.convertToLlm).toHaveBeenCalledOnce();
  });

  it('uses the latest physical response even when overflow recovery follows an error', async () => {
    const f = fixture([assistant('stop', 'old'), assistant('error')]);
    const fork = await buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: new AbortController().signal });
    expect(fork.model).toBe(f.model);
    expect(f.find).toHaveBeenCalledWith('test', 'physical');
  });

  it('uses a failed raw response omitted from the projection for overflow recovery', async () => {
    const f = fixture([assistant('stop', 'old')]);
    vi.spyOn(f.session.sessionManager, 'getBranch').mockReturnValue([
      { type: 'message', id: 'error', parentId: null, timestamp: '2027-01-01T00:00:00.000Z', message: assistant('error') },
    ] as ReturnType<AgentSession['sessionManager']['getBranch']>);
    const fork = await buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: new AbortController().signal });
    expect(fork.model).toBe(f.model);
    expect(f.find).toHaveBeenCalledWith('test', 'physical');
  });

  it('uses the selected physical model when no assistant remains after a checkpoint', async () => {
    const f = fixture([{ role: 'user', content: 'follow-up', timestamp: 1 }]);
    Object.defineProperty(f.session, 'model', { value: f.model });
    const fork = await buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: new AbortController().signal });
    expect(fork.model).toBe(f.model);
    expect(fork.options.reasoning).toBe('medium');
    expect(f.find).not.toHaveBeenCalled();
    expect(f.prepareRequest).not.toHaveBeenCalled();
  });

  it('rejects a virtual model when no recent physical response identifies the route', async () => {
    const f = fixture([{ role: 'user', content: 'follow-up', timestamp: 1 }]);
    Object.defineProperty(f.session, 'model', { value: { api: 'pi-virtual' } });
    await expect(buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: new AbortController().signal })).rejects.toThrow('physical model');
    expect(f.prepareRequest).not.toHaveBeenCalled();
  });

  it('uses the explicit auxiliary model even when the previous physical model is unavailable', async () => {
    const f = fixture([assistant('stop', 'unknown')]);
    const fork = await buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: new AbortController().signal, model: f.model as any });
    expect(fork.model).toBe(f.model);
    expect(f.find).not.toHaveBeenCalled();
  });

  it('rejects missing physical models and aborts without requesting a model', async () => {
    const f = fixture([assistant('stop', 'unknown')]);
    await expect(buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: new AbortController().signal })).rejects.toThrow('physical model');
    const controller = new AbortController();
    controller.abort();
    f.find.mockClear();
    await expect(buildCompactionForkContext({ session: f.session, modelRegistry: f.modelRegistry, signal: controller.signal })).rejects.toThrow('aborted');
    expect(f.find).not.toHaveBeenCalled();
  });
});
