import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type AgentSession, type ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { createPiHighMark } from './pi-high-mark.js';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function fixture(options: { highMark?: number; extensions?: ExtensionFactory[]; enabled?: boolean } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'ensemble-high-mark-'));
  const agentDir = join(cwd, 'agent');
  const manager = SessionManager.create(cwd, join(cwd, 'sessions'));
  const runtime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = fauxProvider();
  runtime.registerNativeProvider(provider.provider);
  const model = runtime.getModel('faux', 'faux-1')!;
  const settings = SettingsManager.inMemory({ compaction: { enabled: options.enabled ?? false, keepRecentTokens: 0, reserveTokens: 100 }, retry: { enabled: true, maxRetries: 1, baseDelayMs: 1, maxDelayMs: 1 } });
  let session: AgentSession | undefined;
  const warn = vi.fn();
  const high = createPiHighMark({ highMark: options.highMark ?? 0, settings, getSession: () => session, warn });
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [high.extension, ...(options.extensions ?? [])] });
  await loader.reload();
  session = (await createAgentSession({ cwd, agentDir, sessionManager: manager, settingsManager: settings, resourceLoader: loader, modelRuntime: runtime, model, noTools: 'builtin' })).session;
  await session.bindExtensions({});
  manager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'earlier question' }], timestamp: Date.now() - 1000 });
  manager.appendMessage(fauxAssistantMessage('earlier answer'));
  manager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'another question' }], timestamp: Date.now() - 500 });
  manager.appendMessage(fauxAssistantMessage('another answer'));
  session.refreshContext();
  return { session, manager, provider, settings, high, warn, async cleanup() { session!.dispose(); await rm(cwd, { recursive: true, force: true }); } };
}

it('holds settlement until compaction completes and defers a new prompt without aborting it', async () => {
  const entered = gate(); const release = gate();
  const events: string[] = [];
  const extension: ExtensionFactory = pi => {
    pi.on('session_before_compact', async event => {
      events.push(`before:${event.reason}`);
      entered.release(); await release.promise;
      return { compaction: { summary: 'fixture summary', firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } };
    });
  };
  const f = await fixture({ extensions: [extension] });
  try {
    f.provider.setResponses([fauxAssistantMessage('first'), fauxAssistantMessage('next')]);
    f.session.subscribe(event => {
      if (event.type === 'agent_end' || event.type === 'agent_settled') events.push(event.type);
      if (event.type === 'compaction_start' || event.type === 'compaction_end') events.push(`${event.type}:${event.reason}`);
    });
    const first = f.session.prompt('first question');
    await entered.promise;
    expect(f.high.isTriggering()).toBe(true);
    const next = f.session.prompt('next question');
    await next; // Pi accepts this as a deferred settled action.
    release.release();
    await first;
    expect(f.high.isTriggering()).toBe(false);
    expect(events.slice(0, 4)).toEqual(['agent_end', 'compaction_start:manual', 'before:manual', 'compaction_end:manual']);
    expect(f.manager.getBranch().some(entry => entry.type === 'message' && entry.message.role === 'assistant' && JSON.stringify(entry.message.content).includes('next'))).toBe(true);
    expect(f.manager.getBranch().filter(entry => entry.type === 'compaction')).toHaveLength(2);
  } finally { release.release(); await f.cleanup(); }
}, 15000);

it('runs after retry and queued continuation, not on their intermediate agent_end', async () => {
  const events: string[] = [];
  const extension: ExtensionFactory = pi => {
    pi.on('agent_end', (_event, ctx) => { if (!ctx.hasPendingMessages() && events.filter(x => x === 'agent_end').length === 1) pi.sendMessage({ customType: 'follow', content: 'continue', display: false }, { triggerTurn: true }); });
    pi.on('session_before_compact', event => ({ compaction: { summary: 'summary', firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } }));
  };
  const f = await fixture({ extensions: [extension] });
  try {
    f.provider.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: '429 rate limit exceeded' }), fauxAssistantMessage('recovered'), fauxAssistantMessage('continued')]);
    f.session.subscribe(event => { if (event.type === 'agent_end' || event.type === 'agent_settled' || event.type === 'compaction_start') events.push(event.type); });
    await f.session.prompt('question');
    expect(events.filter(x => x === 'agent_end').length).toBeGreaterThanOrEqual(2);
    expect(events.filter(x => x === 'compaction_start')).toHaveLength(1);
    expect(events.indexOf('compaction_start')).toBeGreaterThan(events.lastIndexOf('agent_end'));
    expect(events.at(-1)).toBe('agent_settled');
  } finally { await f.cleanup(); }
}, 15000);

it.each([false, true])('does not immediately retry standard compaction (cancelled: %s)', async cancelled => {
  const calls: string[] = [];
  let settings: SettingsManager;
  const f = await fixture({ enabled: true, extensions: [pi => {
    pi.on('agent_end', () => settings.applyOverrides({ compaction: { reserveTokens: 99999999 } }));
    pi.on('session_before_compact', event => {
      calls.push(event.reason);
      return cancelled ? { cancel: true } : { compaction: { summary: 'standard summary', firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } };
    });
  }] });
  settings = f.settings;
  try {
    f.provider.setResponses([fauxAssistantMessage('answer')]);
    await f.session.prompt('question');
    expect(calls).toEqual(['threshold']);
    expect(f.high.isTriggering()).toBe(false);
  } finally { await f.cleanup(); }
});

it('settles an aborted run without losing a queued follow-up', async () => {
  const entered = gate(); const release = gate();
  const f = await fixture({ extensions: [pi => {
    pi.on('session_before_compact', event => ({ compaction: { summary: 'summary', firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } }));
  }] });
  try {
    f.provider.setResponses([async () => { entered.release(); await release.promise; return fauxAssistantMessage('aborted'); }, fauxAssistantMessage('next'), fauxAssistantMessage('queued')]);
    const run = f.session.prompt('first');
    await entered.promise;
    await f.session.followUp('queued');
    const abort = f.session.abort();
    release.release();
    await Promise.all([run, abort]);
    expect(f.high.isTriggering()).toBe(false);
    expect(f.session.getFollowUpMessages()).toEqual(['queued']);
    await f.session.prompt('next');
    expect(f.session.getFollowUpMessages()).toEqual([]);
    expect(JSON.stringify(f.manager.getBranch())).toContain('queued');
  } finally { release.release(); await f.cleanup(); }
}, 15000);

it('releases the in-flight guard after a failure and tries again only on a later run', async () => {
  const calls: string[] = [];
  const f = await fixture({ extensions: [pi => {
    pi.on('session_before_compact', event => { calls.push(event.reason); return { cancel: true }; });
  }] });
  try {
    f.provider.setResponses([fauxAssistantMessage('one'), fauxAssistantMessage('two')]);
    await f.session.prompt('one');
    expect(calls).toEqual(['manual']);
    expect(f.high.isTriggering()).toBe(false);
    await f.session.prompt('two');
    expect(calls).toEqual(['manual', 'manual']);
    expect(f.high.isTriggering()).toBe(false);
  } finally { await f.cleanup(); }
});

it('warns once per selected and routed model wall using the selected model reserve override', async () => {
  const f = await fixture({ highMark: 900 });
  try {
    const model = f.session.model!;
    const selected = { ...model, provider: 'virtual', id: 'router' };
    let routed = { ...model, provider: 'physical', id: 'small', contextWindow: 1000 };
    vi.spyOn(f.session, 'model', 'get').mockReturnValue(selected);
    vi.spyOn(f.session, 'routedModel', 'get').mockImplementation(() => ({ model: routed, thinkingLevel: undefined }));
    vi.spyOn(f.session, 'getContextUsage').mockImplementation(() => ({ tokens: 0, contextWindow: routed.contextWindow, percent: 0 }));
    f.settings.applyOverrides({ compaction: { reserveTokens: 1, modelOverrides: { 'virtual/router': { reserveTokens: 100 }, 'physical/small': { reserveTokens: 10 } } } });
    f.high.checkWall(); f.high.checkWall();
    expect(f.warn).toHaveBeenCalledTimes(1);
    expect(f.warn.mock.calls[0][0]).toContain('physical/small');
    expect(f.warn.mock.calls[0][0]).toContain('reserveTokens=100');
    routed = { ...routed, id: 'large', contextWindow: 2000 };
    f.high.checkWall();
    expect(f.warn).toHaveBeenCalledTimes(1);
    routed = { ...routed, id: 'other', contextWindow: 950 };
    f.high.checkWall(); f.high.checkWall();
    expect(f.warn).toHaveBeenCalledTimes(2);
  } finally { await f.cleanup(); }
});

it('does not compact at equality or when usage is unknown', async () => {
  const f = await fixture({ highMark: 100 });
  try {
    const getUsage = vi.spyOn(f.session, 'getContextUsage');
    const events: string[] = [];
    f.session.subscribe(event => { if (event.type === 'compaction_start') events.push(event.type); });
    f.provider.setResponses([fauxAssistantMessage('one'), fauxAssistantMessage('two')]);
    getUsage.mockReturnValue({ tokens: 100, contextWindow: 100000, percent: 0.1 });
    await f.session.prompt('one');
    getUsage.mockReturnValue({ tokens: null, contextWindow: 100000, percent: null });
    await f.session.prompt('two');
    expect(events).toEqual([]);
  } finally { await f.cleanup(); }
});
