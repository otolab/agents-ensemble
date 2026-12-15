import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from '@earendil-works/pi-coding-agent';

// Direct AgentSession, file-backed SessionManager and a deterministic faux provider.
// These are controlled observations, not an implementation-equivalence or durability test.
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
  const { session } = await createAgentSession({ cwd, agentDir, sessionManager: manager, settingsManager: settings, resourceLoader: loader, modelRuntime: runtime, model, noTools: 'builtin' });
  await session.bindExtensions({});
  return { manager, session, provider, async cleanup() { session.dispose(); await rm(cwd, { recursive: true, force: true }); } };
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

it('observes normal prompt settlement, message append, reopen and a subsequent awaited prompt', async () => {
  const f = await fixture();
  try {
    f.provider.setResponses([fauxAssistantMessage('answer one'), fauxAssistantMessage('answer two')]);
    const events: string[] = [];
    const endsBeforeAppend: string[] = [];
    let settledIdle: boolean | undefined;
    let settledRoles: string[] = [];
    f.session.subscribe((event) => {
      if (event.type === 'message_end') {
        endsBeforeAppend.push(`${event.message.role}:${f.manager.getBranch().some((entry) => entry.type === 'message' && entry.message === event.message)}`);
      }
      if (event.type === 'agent_end') events.push('agent_end');
      if (event.type === 'agent_settled') {
        events.push('agent_settled');
        settledIdle = f.session.isIdle;
        settledRoles = SessionManager.open(f.manager.getSessionFile()!).getBranch().flatMap((entry) => entry.type === 'message' ? [entry.message.role] : []);
      }
    });
    const result = await f.session.prompt('question one');
    events.push('prompt_resolved');
    expect(result).toBeUndefined();
    expect(events).toEqual(['agent_end', 'agent_settled', 'prompt_resolved']);
    expect(settledIdle).toBe(true);
    expect(settledRoles).toEqual(expect.arrayContaining(['user', 'assistant']));
    expect(endsBeforeAppend).toContain('user:false');
    expect(endsBeforeAppend).toContain('assistant:false');
    expect(f.session.isIdle).toBe(true);
    const leaf = f.manager.getLeafId();
    const firstBranch = f.manager.getBranch();
    expect(firstBranch.at(-1)?.id).toBe(leaf);
    expect(SessionManager.open(f.manager.getSessionFile()!).getBranch().map((entry) => entry.id)).toEqual(firstBranch.map((entry) => entry.id));

    await f.session.prompt('question two');
    const branch = f.manager.getBranch();
    const firstNew = branch.find((entry) => entry.parentId === leaf);
    expect(firstNew).toBeDefined();
    expect(f.manager.getEntry(firstNew!.id)).toEqual(firstNew);
    expect(f.manager.getBranch(firstNew!.id).at(-1)?.id).toBe(firstNew!.id);
    expect(f.session.isIdle).toBe(true);
  } finally { await f.cleanup(); }
});

it('waits through retry continuation and multiple agent_end events before the original prompt resolves', async () => {
  const f = await fixture({ retry: true });
  const entered = gate(); const release = gate();
  try {
    f.provider.setResponses([
      fauxAssistantMessage('', { stopReason: 'error', errorMessage: '429 rate limit exceeded' }),
      async () => { entered.release(); await release.promise; return fauxAssistantMessage('recovered'); },
    ]);
    const events: string[] = [];
    f.session.subscribe((event) => {
      if (event.type === 'agent_end') events.push(`agent_end:${event.willRetry}`);
      if (event.type === 'auto_retry_start' || event.type === 'auto_retry_end' || event.type === 'agent_settled') events.push(event.type);
    });
    let resolved = false;
    const prompt = f.session.prompt('retry').then(() => { resolved = true; });
    await entered.promise;
    expect(resolved).toBe(false);
    expect(f.session.isStreaming).toBe(true);
    expect(events).toEqual(['agent_end:true', 'auto_retry_start']);
    release.release();
    await prompt;
    expect(events).toEqual(['agent_end:true', 'auto_retry_start', 'auto_retry_end', 'agent_end:false', 'agent_settled']);
    expect(f.session.isIdle).toBe(true);
    const reopened = SessionManager.open(f.manager.getSessionFile()!);
    expect(reopened.getBranch().some((entry) => entry.type === 'context_edit')).toBe(true);
    expect(reopened.getBranch().some((entry) => entry.type === 'message' && entry.message.role === 'assistant' && entry.message.stopReason === 'error')).toBe(true);
    expect(reopened.buildSessionProjection().messages.some((message) => message.role === 'assistant' && message.stopReason === 'error')).toBe(false);
  } finally { release.release(); await f.cleanup(); }
});

it('distinguishes a prompt called in agent_settled from one submitted after awaiting the original', async () => {
  const f = await fixture();
  const entered = gate(); const release = gate();
  try {
    f.provider.setResponses([
      fauxAssistantMessage('first answer'),
      async () => { entered.release(); await release.promise; return fauxAssistantMessage('deferred answer'); },
    ]);
    let nested: Promise<void> | undefined;
    let settledIdle: boolean | undefined;
    let firstResolved = false;
    f.session.subscribe((event) => {
      if (event.type === 'agent_settled' && !nested) {
        settledIdle = f.session.isIdle;
        nested = f.session.prompt('deferred');
      }
    });
    const first = f.session.prompt('first').then(() => { firstResolved = true; });
    await entered.promise;
    expect(nested).toBeDefined();
    await nested;
    expect(settledIdle).toBe(true);
    expect(firstResolved).toBe(false);
    expect(f.session.isStreaming).toBe(true);
    expect(f.manager.getBranch().some((entry) => entry.type === 'message' && entry.message.role === 'assistant' && JSON.stringify(entry.message.content).includes('deferred answer'))).toBe(false);
    release.release();
    await first;
    expect(f.session.isIdle).toBe(true);
    expect(SessionManager.open(f.manager.getSessionFile()!).getBranch().some((entry) => entry.type === 'message' && entry.message.role === 'assistant' && JSON.stringify(entry.message.content).includes('deferred answer'))).toBe(true);
  } finally { release.release(); await f.cleanup(); }
});

it('observes transform and message replacement without treating text or role as a public entry ID', async () => {
  const extensions: ExtensionFactory[] = [(pi) => {
    pi.on('input', async (event) => event.text === 'original' ? { action: 'transform', text: 'transformed' } : { action: 'continue' });
    pi.on('message_end', async (event) => {
      if (event.message.role === 'user' && JSON.stringify(event.message.content).includes('transformed')) {
        return { message: { ...event.message, content: [{ type: 'text', text: 'replacement' }] } };
      }
    });
  }];
  const f = await fixture({ extensions });
  try {
    f.provider.setResponses([fauxAssistantMessage('old answer'), fauxAssistantMessage('new answer')]);
    await f.session.prompt('old');
    const oldIds = new Set(f.manager.getEntries().map((entry) => entry.id));
    const oldLeaf = f.manager.getLeafId();
    let observedUser: unknown;
    let eventKeys: string[] = [];
    let presentAtEvent = true;
    f.session.subscribe((event) => {
      if (event.type === 'message_end' && event.message.role === 'user') {
        observedUser = event.message;
        eventKeys = Object.keys(event);
        presentAtEvent = f.manager.getBranch().some((entry) => entry.type === 'message' && entry.message === event.message);
      }
    });
    expect(await f.session.prompt('original')).toBeUndefined();
    const added = f.manager.getBranch().filter((entry) => !oldIds.has(entry.id));
    const entry = added.find((item) => item.type === 'message' && item.message === observedUser);
    expect(eventKeys.sort()).toEqual(['message', 'type']);
    expect(presentAtEvent).toBe(false);
    expect(entry).toBeDefined();
    expect(entry?.parentId).toBe(oldLeaf);
    expect(entry?.type === 'message' && entry.message.content).toEqual([{ type: 'text', text: 'replacement' }]);
    const reopened = SessionManager.open(f.manager.getSessionFile()!);
    expect(reopened.getEntry(entry!.id)).toEqual(entry);
    expect(reopened.getBranch().map((item) => item.id)).toEqual(f.manager.getBranch().map((item) => item.id));
    // Object identity is an in-process observation, not a promised public event-to-entry ID mapping.
  } finally { await f.cleanup(); }
});

it('observes a user append failure, error assistant, state/branch divergence and reopen', async () => {
  const f = await fixture();
  try {
    f.provider.setResponses([fauxAssistantMessage('baseline')]);
    await f.session.prompt('baseline');
    const oldLeaf = f.manager.getLeafId();
    const events: string[] = [];
    const original = f.manager.appendMessage.bind(f.manager);
    const fault = vi.spyOn(f.manager, 'appendMessage').mockImplementation((message) => {
      if (message.role === 'user') { events.push('user_append_failed'); throw new Error('injected append failure'); }
      return original(message);
    });
    f.session.subscribe((event) => {
      if (event.type === 'message_end') events.push(`message_end:${event.message.role}`);
      if (event.type === 'agent_end' || event.type === 'agent_settled') events.push(event.type);
    });
    const result = await f.session.prompt('write fails');
    events.push('prompt_resolved');
    expect(result).toBeUndefined();
    expect(events).toEqual(['message_end:user', 'user_append_failed', 'message_end:assistant', 'agent_end', 'agent_settled', 'prompt_resolved']);
    expect(f.session.isIdle).toBe(true);
    expect(f.session.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('write fails'))).toBe(true);
    const branch = f.manager.getBranch();
    expect(branch.some((entry) => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('write fails'))).toBe(false);
    const failure = branch.at(-1);
    expect(failure).toMatchObject({ type: 'message', parentId: oldLeaf, message: { role: 'assistant', stopReason: 'error', errorMessage: 'injected append failure' } });
    expect(f.manager.getLeafId()).toBe(failure?.id);
    expect(SessionManager.open(f.manager.getSessionFile()!).getBranch()).toEqual(branch);
    fault.mockRestore();
    let nextContextUsers: string[] | undefined;
    f.provider.setResponses([(context) => {
      nextContextUsers = context.messages.filter((message) => message.role === 'user').map((message) => JSON.stringify(message.content));
      return fauxAssistantMessage('after failure');
    }]);
    await f.session.prompt('next');
    expect(nextContextUsers).toBeDefined();
    expect(nextContextUsers?.some((content) => content.includes('next'))).toBe(true);
    expect(nextContextUsers?.some((content) => content.includes('write fails'))).toBe(false);
  } finally { await f.cleanup(); }
});

it('rejects when both the input and failure-assistant persistence attempts fail', async () => {
  const f = await fixture();
  try {
    f.provider.setResponses([fauxAssistantMessage('baseline')]);
    await f.session.prompt('baseline');
    const before = f.manager.getBranch();
    const oldLeaf = f.manager.getLeafId();
    // Inject before the physical write, after _appendEntry has tentatively advanced its leaf.
    const internal = f.manager as unknown as { _persist: (entry: { type: string; message?: { role: string } }) => void };
    const original = internal._persist.bind(internal);
    const attemptedLeaves: Array<string | null> = [];
    const fault = vi.spyOn(internal, '_persist').mockImplementation((entry) => {
      if (entry.type === 'message' && (entry.message?.role === 'user' || entry.message?.role === 'assistant')) {
        attemptedLeaves.push(f.manager.getLeafId());
        throw new Error('injected persistence failure');
      }
      return original(entry);
    });
    const events: string[] = [];
    f.session.subscribe((event) => {
      if (event.type === 'message_end') events.push(`message_end:${event.message.role}`);
      if (event.type === 'agent_end' || event.type === 'agent_settled') events.push(event.type);
    });
    await expect(f.session.prompt('write fails twice')).rejects.toThrow('injected persistence failure');
    expect(events).toEqual(['message_end:user', 'message_end:assistant', 'agent_settled']);
    expect(attemptedLeaves).toHaveLength(2);
    expect(attemptedLeaves.every((id) => id !== oldLeaf)).toBe(true);
    expect(f.manager.getLeafId()).toBe(oldLeaf);
    expect(f.manager.getBranch()).toEqual(before);
    expect(SessionManager.open(f.manager.getSessionFile()!).getBranch()).toEqual(before);
    expect(f.session.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('write fails twice'))).toBe(true);
    expect(f.session.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'error' });
    expect(f.session.isIdle).toBe(true);
    fault.mockRestore();
  } finally { await f.cleanup(); }
});

it('retains the input when assistant persistence fails, whether the error assistant is saved or rejects', async () => {
  const f = await fixture();
  try {
    f.provider.setResponses([fauxAssistantMessage('lost first answer'), fauxAssistantMessage('lost second answer')]);
    const original = f.manager.appendMessage.bind(f.manager);
    let failErrorAssistant = false;
    const fault = vi.spyOn(f.manager, 'appendMessage').mockImplementation((message) => {
      if (message.role === 'assistant' && (message.stopReason !== 'error' || failErrorAssistant)) {
        throw new Error('assistant persistence failure');
      }
      return original(message);
    });
    expect(await f.session.prompt('first input')).toBeUndefined();
    const afterFirst = f.manager.getBranch();
    expect(afterFirst.some((entry) => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('first input'))).toBe(true);
    expect(afterFirst.some((entry) => entry.type === 'message' && entry.message.role === 'assistant' && entry.message.stopReason === 'error')).toBe(true);
    expect(JSON.stringify(afterFirst)).not.toContain('lost first answer');

    failErrorAssistant = true;
    await expect(f.session.prompt('second input')).rejects.toThrow('assistant persistence failure');
    const afterReject = f.manager.getBranch();
    expect(afterReject.slice(0, afterFirst.length)).toEqual(afterFirst);
    expect(afterReject.some((entry) => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('second input'))).toBe(true);
    expect(JSON.stringify(afterReject)).not.toContain('lost second answer');
    fault.mockRestore();
  } finally { await f.cleanup(); }
});

it('can retry a user persistence error to final stop without the current user in the branch', async () => {
  const f = await fixture({ retry: true });
  try {
    const original = f.manager.appendMessage.bind(f.manager);
    f.provider.setResponses([fauxAssistantMessage('lost prior answer')]);
    const fault = vi.spyOn(f.manager, 'appendMessage').mockImplementation((message) => {
      if (message.role === 'assistant') throw new Error('prior assistant persistence failure');
      return original(message);
    });
    await expect(f.session.prompt('prior user')).rejects.toThrow('prior assistant persistence failure');
    expect(f.manager.getBranch().some((entry) => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('prior user'))).toBe(true);

    let failedUser = false;
    fault.mockImplementation((message) => {
      if (message.role === 'user' && !failedUser) {
        failedUser = true;
        throw new Error('429 rate limit persistence failure');
      }
      return original(message);
    });
    const contextUsers: string[][] = [];
    f.provider.setResponses([(context) => {
      contextUsers.push(context.messages.filter((message) => message.role === 'user').map((message) => JSON.stringify(message.content)));
      return fauxAssistantMessage('recovered answer');
    }]);
    const events: string[] = [];
    f.session.subscribe((event) => {
      if (event.type === 'auto_retry_start' || event.type === 'auto_retry_end') events.push(event.type);
    });
    expect(await f.session.prompt('current user')).toBeUndefined();
    expect(failedUser).toBe(true);
    expect(events).toEqual(['auto_retry_start', 'auto_retry_end']);
    const branch = f.manager.getBranch();
    expect(JSON.stringify(branch)).not.toContain('current user');
    expect(branch.some((entry) => entry.type === 'message' && entry.message.role === 'assistant' && entry.message.stopReason === 'error' && entry.message.errorMessage === '429 rate limit persistence failure')).toBe(true);
    expect(branch.at(-1)).toMatchObject({ type: 'message', message: { role: 'assistant', stopReason: 'stop' } });
    expect(contextUsers).toHaveLength(1);
    expect(contextUsers[0]?.some((content) => content.includes('prior user'))).toBe(true);
    expect(contextUsers[0]?.some((content) => content.includes('current user'))).toBe(false);
    fault.mockRestore();
  } finally { await f.cleanup(); }
});

it('observes a handled input without a normal run or new message entries', async () => {
  const f = await fixture({ extensions: [(pi) => { pi.on('input', async () => ({ action: 'handled' })); }] });
  try {
    const before = f.manager.getEntries();
    const events: string[] = [];
    f.session.subscribe((event) => events.push(event.type));
    expect(await f.session.prompt('handled')).toBeUndefined();
    expect(events).toEqual([]);
    expect(f.manager.getEntries()).toEqual(before);
    expect(f.session.isIdle).toBe(true);
  } finally { await f.cleanup(); }
});

it('allows a handled extension to add a custom message without starting a normal run', async () => {
  const f = await fixture({ extensions: [(pi) => {
    pi.on('input', async () => {
      pi.sendMessage({ customType: 'handled-note', content: 'extension note', display: true }, { triggerTurn: false });
      return { action: 'handled' };
    });
  }] });
  try {
    const events: string[] = [];
    f.session.subscribe((event) => events.push(event.type));
    expect(await f.session.prompt('handled with side effect')).toBeUndefined();
    expect(events).not.toContain('agent_start');
    expect(f.manager.getBranch().some((entry) => entry.type === 'custom_message' && entry.content === 'extension note')).toBe(true);
    expect(f.manager.getBranch().some((entry) => entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'assistant'))).toBe(false);
    // Before any user/assistant entry, this branch observation does not imply a file flush.
  } finally { await f.cleanup(); }
});

it('observes active-stream abort, retained queue and a subsequent prompt on the same session', async () => {
  const f = await fixture();
  const entered = gate(); const release = gate();
  try {
    f.provider.setResponses([
      async () => { entered.release(); await release.promise; return fauxAssistantMessage('interrupted'); },
      fauxAssistantMessage('next answer'), fauxAssistantMessage('queued answer'),
    ]);
    const events: string[] = [];
    let settledAborted: boolean | undefined;
    f.session.subscribe((event) => {
      if (event.type === 'agent_settled') { events.push('agent_settled'); settledAborted = event.aborted; }
    });
    const prompt = f.session.prompt('first').then((result) => { events.push('prompt_resolved'); return result; });
    await entered.promise;
    expect(f.session.isStreaming).toBe(true);
    expect(await f.session.followUp('queued')).toBe('queued');
    const abort = f.session.abort().then(() => { events.push('abort_resolved'); });
    release.release();
    await abort;
    expect(f.session.isIdle).toBe(true);
    expect(await prompt).toBeUndefined();
    expect(f.session.isIdle).toBe(true);
    expect(events[0]).toBe('agent_settled');
    expect(settledAborted).toBe(true);
    expect(events).toEqual(expect.arrayContaining(['prompt_resolved', 'abort_resolved']));
    expect(f.session.getFollowUpMessages()).toEqual(['queued']);
    const branch = SessionManager.open(f.manager.getSessionFile()!).getBranch();
    expect(branch.some((entry) => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('first'))).toBe(true);
    expect(branch.some((entry) => entry.type === 'message' && entry.message.role === 'assistant' && entry.message.stopReason === 'aborted')).toBe(true);
    expect(await f.session.prompt('next')).toBeUndefined();
    expect(f.session.isIdle).toBe(true);
    expect(f.session.getFollowUpMessages()).toEqual([]);
    const after = SessionManager.open(f.manager.getSessionFile()!).getBranch();
    expect(after.some((entry) => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('queued'))).toBe(true);
    // This fixture's sequence is not a general delivery or tool-grammar guarantee.
    const conversation = after.flatMap((entry) => entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'assistant')
      ? [`${entry.message.role}:${entry.message.role === 'assistant' ? entry.message.stopReason : JSON.stringify(entry.message.content)}`] : []);
    expect(conversation).toEqual([
      'user:[{"type":"text","text":"first"}]', 'assistant:aborted',
      'user:[{"type":"text","text":"next"}]', 'assistant:stop',
      'user:[{"type":"text","text":"queued"}]', 'assistant:stop',
    ]);
    const stopAnswers = after.flatMap((entry) => entry.type === 'message' && entry.message.role === 'assistant' && entry.message.stopReason === 'stop'
      ? [entry.message.content] : []);
    expect(stopAnswers).toEqual([
      [{ type: 'text', text: 'next answer' }], [{ type: 'text', text: 'queued answer' }],
    ]);
  } finally { release.release(); await f.cleanup(); }
});
