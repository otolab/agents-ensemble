import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { PiConductorAgent, PI_CONDUCTOR_MESSAGE_HISTORY_ENTRY_TYPE } from './pi-conductor-agent.js';
import { toPiCodingAgentTools } from './conductor-tool-pi-adapter.js';

// Real Pi session + file-backed SessionManager, but a deterministic faux provider.
// This bypasses the production factory's configuration, extensions and resume path.
async function fixture(options: { extensions?: ExtensionFactory[]; retry?: boolean } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'ensemble-pi-boundary-'));
  const agentDir = join(cwd, 'agent');
  const manager = SessionManager.create(cwd, join(cwd, 'sessions'));
  const runtime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = fauxProvider();
  runtime.registerNativeProvider(provider.provider);
  const model = runtime.getModel('faux', 'faux-1')!;
  const settings = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: options.retry ?? false, maxRetries: 1, baseDelayMs: 1, maxDelayMs: 1 },
  });
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: options.extensions ?? [] });
  await loader.reload();
  const customTools = toPiCodingAgentTools({ ping: {
    name: 'ping', description: 'probe tool', inputSchema: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text' as const, text: 'pong' }] }),
  } });
  const { session } = await createAgentSession({ cwd, agentDir, sessionManager: manager, settingsManager: settings, resourceLoader: loader, modelRuntime: runtime, model, noTools: 'builtin', customTools: customTools as ToolDefinition[] });
  await session.bindExtensions({});
  const retryEvents: string[] = [];
  const agent = new PiConductorAgent(session, {} as never, settings, {}, { value: '' }, 'probe', 'faux-1', { enabled: false } as never, { active: false }, false, false, undefined, undefined, (e) => retryEvents.push(e.type));
  return { cwd, manager, session, provider, agent, retryEvents, async cleanup() { await agent.close(); await rm(cwd, { recursive: true, force: true }); } };
}

it('persists a real tool turn and adapter metadata before finished', async () => {
  const f = await fixture();
  try {
    f.provider.setResponses([fauxAssistantMessage([fauxToolCall('ping', {}, { id: 'call-1' })], { stopReason: 'toolUse' }), fauxAssistantMessage('answer')]);
    const started = vi.fn(); const completed = vi.fn();
    const result = await f.agent.send('question', { history: { sendCount: 1, dispatchSource: 'operator' }, onToolCallStarted: started, onToolCallCompleted: completed });
    expect(result).toMatchObject({ status: 'finished', result: 'answer' });
    const entries = SessionManager.open(f.manager.getSessionFile()!).getBranch();
    expect(entries.filter((e) => e.type === 'message').map((e) => e.type === 'message' && e.message.role)).toEqual(expect.arrayContaining(['user', 'assistant', 'toolResult']));
    expect(entries.some((e) => e.type === 'custom' && e.customType === PI_CONDUCTOR_MESSAGE_HISTORY_ENTRY_TYPE)).toBe(true);
    expect(started).toHaveBeenCalledOnce(); expect(completed).toHaveBeenCalledOnce();
  } finally { await f.cleanup(); }
});

it('handled input can reuse a previous answer without writing the new input', async () => {
  const f = await fixture({ extensions: [(pi) => { pi.on('input', async (event) => event.text === 'handled' ? { action: 'handled' } : { action: 'continue' }); }] });
  try {
    f.provider.setResponses([fauxAssistantMessage('old answer')]);
    expect(await f.agent.send('first')).toMatchObject({ status: 'finished', result: 'old answer' });
    const before = f.manager.getBranch().length;
    expect(await f.agent.send('handled')).toMatchObject({ status: 'finished', result: 'old answer' });
    expect(f.manager.getBranch()).toHaveLength(before);
  } finally { await f.cleanup(); }
});

it('handled input in a fresh session can finish without a response', async () => {
  const f = await fixture({ extensions: [(pi) => { pi.on('input', async () => ({ action: 'handled' })); }] });
  try {
    const result = await f.agent.send('handled');
    expect(result.status).toBe('finished');
    expect(result.result).toBeUndefined();
    expect(f.manager.getBranch().some((e) => e.type === 'message' && e.message.role === 'user')).toBe(false);
  } finally { await f.cleanup(); }
});

it('reports an injected user-message persistence failure rather than a normal completion', async () => {
  const f = await fixture();
  try {
    const original = f.manager.appendMessage.bind(f.manager);
    const fault = vi.spyOn(f.manager, 'appendMessage').mockImplementation((message) => {
      if (message.role === 'user') throw new Error('injected write failure');
      return original(message);
    });
    f.provider.setResponses([fauxAssistantMessage('unused')]);
    const result = await f.agent.send('write fails');
    expect(result.status).toBe('error');
    expect(f.manager.getBranch().some((e) => e.type === 'message' && e.message.role === 'user')).toBe(false);
    fault.mockRestore();
  } finally { await f.cleanup(); }
});

it('cancels an active stream and can send again in the same session', async () => {
  const f = await fixture();
  try {
    let entered!: () => void; const started = new Promise<void>((r) => { entered = r; });
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    f.provider.setResponses([async () => { entered(); await gate; return fauxAssistantMessage('interrupted'); }, fauxAssistantMessage('next answer')]);
    const send = f.agent.send('first'); await started;
    const cancel = f.agent.cancel(); release(); await cancel;
    expect(await send).toMatchObject({ status: 'cancelled' });
    expect(await f.agent.send('next')).toMatchObject({ status: 'finished', result: 'next answer' });
    expect(SessionManager.open(f.manager.getSessionFile()!).getBranch().some((e) => e.type === 'message' && e.message.role === 'assistant' && e.message.stopReason === 'aborted')).toBe(true);
  } finally { await f.cleanup(); }
});

it('preflight cancel does not cancel a later run held in an input hook', async () => {
  let entered!: () => void; const started = new Promise<void>((r) => { entered = r; });
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  const f = await fixture({ extensions: [(pi) => { pi.on('input', async (event) => { if (event.text === 'held') { entered(); await gate; } return { action: 'continue' }; }); }] });
  try {
    f.provider.setResponses([fauxAssistantMessage('after cancel'), fauxAssistantMessage('subsequent')]);
    const send = f.agent.send('held'); await started;
    await f.agent.cancel(); release();
    expect(await send).toMatchObject({ status: 'finished', result: 'after cancel' });
    expect(await f.agent.send('next')).toMatchObject({ status: 'finished', result: 'subsequent' });
  } finally { await f.cleanup(); }
});

it('observes a retry separately from its final send result', async () => {
  const f = await fixture({ retry: true });
  try {
    f.provider.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: '429 rate limit exceeded' }), fauxAssistantMessage('recovered')]);
    expect(await f.agent.send('retry')).toMatchObject({ status: 'finished', result: 'recovered' });
    expect(f.retryEvents).toEqual(['auto_retry_start', 'auto_retry_end']);
    const reopened = SessionManager.open(f.manager.getSessionFile()!);
    const entries = reopened.getBranch();
    expect(entries.some((e) => e.type === 'context_edit')).toBe(true);
    expect(entries.some((e) => e.type === 'message' && e.message.role === 'assistant' && e.message.stopReason === 'error')).toBe(true);
    expect(reopened.buildSessionContext().messages.some((message) => message.role === 'assistant' && message.stopReason === 'error')).toBe(false);
  } finally { await f.cleanup(); }
});
