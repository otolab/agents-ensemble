// Offline only: the real PiConductorAgent and its default history-fork compaction.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent';
import type { Context } from '@earendil-works/pi-ai';

const shared = vi.hoisted(() => ({ session: undefined as AgentSession | undefined, events: [] as any[], requests: [] as Context[] }));
vi.mock('@earendil-works/pi-coding-agent', async importOriginal => {
  const actual = await importOriginal<typeof import('@earendil-works/pi-coding-agent')>();
  return { ...actual, createAgentSession: async (options?: Parameters<typeof actual.createAgentSession>[0]) => {
    const result = await actual.createAgentSession(options);
    if (options?.sessionManager && !options.sessionManager.isPersisted()) {
      const original = result.session.agent.streamFunction;
      result.session.agent.streamFunction = (model, context, streamOptions) => {
        shared.requests.push(structuredClone(context));
        return original(model, context, streamOptions);
      };
    }
    return result;
  } };
});
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { createPiTranscriptHistorySnapshot } from '../../src/conductor/pi-transcript-history.js';
import { createSessionHistoryTools } from '../../src/dispatch/session-history-tools.js';
import { loadEnsembleConfig } from '../../src/config/load-ensemble-config.js';
import { setProjectTrust } from '../../src/project-trust.js';

const agents: PiConductorAgent[] = [];
let root = '';
afterEach(async () => {
  while (agents.length) await agents.pop()!.close();
  shared.session = undefined;
  shared.events.length = 0;
  shared.requests.length = 0;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});
function sdk(agent: PiConductorAgent): AgentSession { return (agent as unknown as { session: AgentSession }).session; }
function textSse(text = 'stub section') {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function appendWork(session: AgentSession, suffix: string) {
  const manager = session.sessionManager;
  manager.appendMessage({ role: 'user', content: `private current task ${suffix}`, timestamp: 1 });
  manager.appendMessage({ role: 'assistant', content: [
    { type: 'toolCall', id: `mark-${suffix}`, name: 'report_session_state', arguments: { statusLine: `work ${suffix}`, workUnitStart: true } },
    { type: 'toolCall', id: `edit-${suffix}`, name: 'edit', arguments: { path: `new-${suffix}.ts` } },
  ], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 2, usage });
  const unit = manager.appendMessage({ role: 'toolResult', toolCallId: `mark-${suffix}`, toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 3 });
  manager.appendMessage({ role: 'toolResult', toolCallId: `edit-${suffix}`, toolName: 'edit', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 4 });
  const cut = manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: `private latest ${suffix}` }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp: 5, usage });
  return { unit, cut };
}
function capture(): Context[] {
  shared.requests.length = 0;
  return shared.requests;
}
function metadata(context: Context): any {
  const content = context.messages.at(-1)!.content;
  const prompt = typeof content === 'string' ? content : content.map(item => item.type === 'text' ? item.text : '').join('');
  const line = prompt.split('\n').find(item => item.startsWith('{"logicalPrefixMessages":'));
  expect(line).toBeTruthy();
  return JSON.parse(line!);
}
async function expectWorkUnitViaTools(branch: SessionEntry[], id: string, suffix: string): Promise<void> {
  const history = createSessionHistoryTools({ openSnapshot: async () => createPiTranscriptHistorySnapshot(branch) });
  try {
    const listed = JSON.parse((await history.tools.list_work_units!.execute({ limit: 100 })).content[0]!.text);
    expect(listed.listComplete).toBe(true);
    const units = JSON.parse(listed.fragment).units as Array<{ startEntryId: string; endEntryId: string }>;
    const unit = units.find(item => item.startEntryId === id);
    expect(unit).toBeDefined();
    const response = JSON.parse((await history.tools.read_session_range!.execute({ snapshotId: listed.snapshotId, workUnitStartEntryId: id, limit: 100 })).content[0]!.text);
    expect(response.rangeComplete).toBe(true);
    const page = JSON.parse(response.fragment);
    expect(page.logicalRange).toEqual({ startEntryId: id, endEntryId: unit!.endEntryId });
    expect(page.actualRange.startEntryId).not.toBe(id); // #988 keeps the report call/result pair.
    expect(page.messages.some((item: any) => item.entryId === id && item.toolResult?.status === 'matched')).toBe(true);
    expect(JSON.stringify(page.messages)).toContain(`private latest ${suffix}`);
    if (suffix === 'one') expect(JSON.stringify(page.messages)).not.toContain('private latest two');
  } finally { history.dispose(); }
}

it('resolves real create/resume cuts, split turns, work-unit IDs, file details and usage using stub requests', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-work-scope-conductor-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 6, reserveTokens: 16_384 } }));
  let topicOutput = 'legacy useful topic, in free prose';
  const bodies: any[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const isTopics = String(init?.body).includes('Summarize the topics');
    return new Response(textSse(isTopics ? topicOutput : 'stub section'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', fetch);
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'low', onCompactionEvent: (event: unknown) => shared.events.push(event) };
  const created = await PiConductorAgent.create(options);
  agents.push(created);
  shared.session = sdk(created);
  expect((await created.send('legacy synthetic task')).status).toBe('finished');
  const manager = shared.session.sessionManager;
  const oldKept = manager.appendMessage({ role: 'user', content: 'retained after legacy checkpoint', timestamp: 1 });
  const checkpoint = manager.appendCompaction('legacy checkpoint', oldKept, 100, { readFiles: ['old-read.ts'], modifiedFiles: ['old-edit.ts'] }, true);
  const first = appendWork(shared.session, 'one');
  topicOutput = 'legacy useful topic; work one [work-unit:unknown]';
  const expected = await shared.session.agent.convertToLlm(await shared.session.agent.transformContext!(manager.buildSessionProjection().messages, new AbortController().signal));
  const requests = capture();
  const beforeTokens = shared.session.getSessionStats().tokens;
  const compacted = await shared.session.compact();
  expect(compacted.firstKeptEntryId).toBe(first.cut);
  const savedFirst = manager.getBranch().reverse().find(entry => entry.type === 'compaction');
  expect(savedFirst?.summary).toBe(compacted.summary);
  expect(savedFirst!.summary).toContain(topicOutput);
  await expectWorkUnitViaTools(structuredClone(manager.getBranch()), first.unit, 'one');
  expect(compacted.details).toEqual({ readFiles: ['old-read.ts'], modifiedFiles: ['new-one.ts', 'old-edit.ts'] });
  expect(compacted.summary).toContain('<read-files>\nold-read.ts\n</read-files>');
  expect(compacted.summary).toContain(`### Work References\n- ${first.unit}: work one`);
  expect(compacted.usage).toMatchObject({ input: 30, output: 6, totalTokens: 36 });
  const afterTokens = shared.session.getSessionStats().tokens;
  expect(afterTokens.input - beforeTokens.input).toBe(30);
  expect(afterTokens.output - beforeTokens.output).toBe(6);
  expect(requests).toHaveLength(3);
  const scope = metadata(requests[0]!);
  expect(scope).toMatchObject({ previousCheckpointEntryId: checkpoint, splitTurn: true });
  expect(scope.turnPrefix).toBeDefined();
  for (const request of requests) {
    expect(request.messages.slice(0, -1)).toEqual(expected.slice(0, scope.logicalPrefixMessages));
    expect(JSON.stringify(request.messages.slice(0, -1))).toContain('legacy checkpoint');
    expect(JSON.stringify(request.messages.slice(0, -1))).toContain('private current task one');
    expect(JSON.stringify(request.messages.slice(0, -1))).not.toContain('private latest one');
  }
  expect(shared.events.filter(event => event.type === 'stage')).toHaveLength(3);
  expect(shared.events.filter(event => event.type === 'state')).toHaveLength(1);
  await created.close();
  const resumed = await PiConductorAgent.resume(created.agentId, options);
  agents.push(resumed);
  shared.session = sdk(resumed);
  const second = appendWork(shared.session, 'two');
  topicOutput = 'legacy useful topic; work one; work two';
  const resumedRequests = capture();
  const beforeResumeTokens = shared.session.getSessionStats().tokens;
  const resumedResult = await shared.session.compact();
  expect(resumedResult.firstKeptEntryId).toBe(second.cut);
  const savedSecond = shared.session.sessionManager.getBranch().reverse().find(entry => entry.type === 'compaction');
  expect(savedSecond?.summary).toBe(resumedResult.summary);
  expect(savedSecond!.summary).toContain(topicOutput);
  const resumedBranch = structuredClone(shared.session.sessionManager.getBranch());
  await expectWorkUnitViaTools(resumedBranch, first.unit, 'one');
  await expectWorkUnitViaTools(resumedBranch, second.unit, 'two');
  expect(resumedResult.details).toEqual({ readFiles: ['old-read.ts'], modifiedFiles: ['new-one.ts', 'new-two.ts', 'old-edit.ts'] });
  expect(resumedResult.summary).toContain(`### Work References\n- ${second.unit}: work two\n- ${first.unit}: work one`);
  expect(resumedResult.usage).toMatchObject({ input: 30, output: 6, totalTokens: 36 });
  const afterResumeTokens = shared.session.getSessionStats().tokens;
  expect(afterResumeTokens.input - beforeResumeTokens.input).toBe(30);
  expect(afterResumeTokens.output - beforeResumeTokens.output).toBe(6);
  expect(resumedRequests).toHaveLength(3);
  for (const request of resumedRequests) {
    expect(JSON.stringify(request.messages.slice(0, -1))).toContain('legacy useful topic; work one');
    expect(JSON.stringify(request.messages.slice(0, -1))).toContain('private latest one');
    expect(JSON.stringify(request.messages.slice(0, -1))).not.toContain('private latest two');
  }
  expect(shared.events.filter(event => event.type === 'state').map(event => event.workReferences)).toEqual([
    { outcome: 'included', count: 1 }, { outcome: 'included', count: 2 },
  ]);
  expect(fetch).toHaveBeenCalledTimes(7);
});

it.each([0, 20])('persists and resumes an empty tail after a large tool result (keep=%s)', async keep => {
  root = await mkdtemp(join(tmpdir(), 'pi-empty-retained-tail-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: keep, reserveTokens: 16384 }, cacheWarming: 'off' }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(textSse('stub section'), { status: 200, headers: { 'content-type': 'text/event-stream' } })));
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'low' };
  const created = await PiConductorAgent.create(options); agents.push(created);
  expect((await created.send('initial task')).status).toBe('finished');
  const session = sdk(created); const manager = session.sessionManager;
  manager.appendMessage({ role: 'user', content: 'work before oversized result', timestamp: 1 });
  manager.appendMessage({ role: 'assistant', content: [
    { type: 'toolCall', id: 'mark-empty', name: 'report_session_state', arguments: { statusLine: 'empty tail work', workUnitStart: true } },
    { type: 'toolCall', id: 'edit-empty', name: 'edit', arguments: { path: 'empty-tail.ts' } },
  ], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 2, usage });
  const unit = manager.appendMessage({ role: 'toolResult', toolCallId: 'mark-empty', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 3 });
  manager.appendMessage({ role: 'toolResult', toolCallId: 'edit-empty', toolName: 'edit', content: [{ type: 'text', text: `LARGE_RESULT_MARKER${'x'.repeat(5000)}` }], isError: false, timestamp: 4 });
  const requests = capture();
  const compacted = await session.compact();
  const saved = manager.getBranch().findLast(entry => entry.type === 'compaction')!;
  expect(compacted.firstKeptEntryId).toBe(saved.id);
  expect(saved.firstKeptEntryId).toBe(saved.id);
  expect(compacted.details).toEqual({ readFiles: [], modifiedFiles: ['empty-tail.ts'] });
  expect(compacted.summary).toContain(`- ${unit}: empty tail work`);
  expect(requests).toHaveLength(3);
  for (const request of requests) expect(JSON.stringify(request.messages.slice(0, -1))).toContain('LARGE_RESULT_MARKER');
  expect(JSON.stringify(manager.buildSessionProjection().messages)).not.toContain('LARGE_RESULT_MARKER');
  await created.close();
  const resumed = await PiConductorAgent.resume(created.agentId, options); agents.push(resumed);
  const nextSession = sdk(resumed); const nextManager = nextSession.sessionManager;
  const reopened = nextManager.getBranch().findLast(entry => entry.type === 'compaction')!;
  expect(reopened.firstKeptEntryId).toBe(reopened.id);
  expect(JSON.stringify(nextManager.buildSessionProjection().messages)).not.toContain('LARGE_RESULT_MARKER');
  expect(createPiTranscriptHistorySnapshot(nextManager.getBranch()).listWorkUnits().some(item => item.startEntryId === unit)).toBe(true);
  appendWork(nextSession, 'after-resume');
  const next = await nextSession.compact();
  expect(next.summary).toContain('stub section');
  expect(nextManager.getBranch().filter(entry => entry.type === 'compaction')).toHaveLength(2);
});

it('feeds a new-format checkpoint to every stage on a later compaction', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-work-state-repeat-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 6, reserveTokens: 16384 }, cacheWarming: 'off' }));
  let topics = 'first free-form topic';
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const prompt = String(init?.body);
    const output = prompt.includes('Summarize the topics') ? topics : prompt.includes('Describe the goal, progress') ? 'cut continuation' : prompt.includes('Extract explicit user instructions') ? 'cut instruction' : 'initial';
    return new Response(textSse(output), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const created = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'low' });
  agents.push(created);
  expect((await created.send('initial task')).status).toBe('finished');
  const session = sdk(created);
  const first = appendWork(session, 'one');
  const firstResult = await session.compact();
  expect(firstResult.firstKeptEntryId).toBe(first.cut);
  expect(firstResult.summary).toContain('> first free-form topic');
  topics = 'first free-form topic plus second topic';
  const second = appendWork(session, 'two');
  const requests = capture();
  const secondResult = await session.compact();
  expect(secondResult.firstKeptEntryId).toBe(second.cut);
  expect(secondResult.summary).toContain('> first free-form topic plus second topic');
  expect(requests).toHaveLength(3);
  for (const request of requests) {
    const source = JSON.stringify(request.messages.slice(0, -1));
    expect(source).toContain('first free-form topic');
    expect(source).toContain('cut continuation');
    expect(source).toContain('cut instruction');
    expect(source).toContain('private current task two');
    expect(source).not.toContain('private latest two');
  }
});

it('excludes a work unit whose start call and result are retained at the real cut', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-work-references-boundary-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 4000, reserveTokens: 16384 }, cacheWarming: 'off' }));
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const text = String(init?.body).includes('Summarize the topics') ? 'earlier free-form work' : 'stub section';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const created = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'low', onCompactionEvent: event => shared.events.push(event) });
  agents.push(created);
  expect((await created.send('initial task')).status).toBe('finished');
  const session = sdk(created); const manager = session.sessionManager;
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'previous-large', name: 'read', arguments: { path: 'before.ts' } }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 1, usage });
  manager.appendMessage({ role: 'toolResult', toolCallId: 'previous-large', toolName: 'read', content: [{ type: 'text', text: 'x'.repeat(20_000) }], isError: false, timestamp: 2 });
  const cut = manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'retained-start', name: 'report_session_state', arguments: { statusLine: 'future start', workUnitStart: true, padding: 'x'.repeat(12_000) } }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 1, usage });
  const resultId = manager.appendMessage({ role: 'toolResult', toolCallId: 'retained-start', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
  manager.appendMessage({ role: 'user', content: 'retained tail', timestamp: 3 });
  const result = await session.compact();
  expect(result.firstKeptEntryId).toBe(cut);
  expect(result.summary).toContain('### Work References\n(none)');
  expect(result.summary).not.toContain(resultId);
  expect(shared.events.find(event => event.type === 'state')?.workReferences).toEqual({ outcome: 'empty', count: 0 });
});

it.each(['included', 'disabled', 'empty', 'unavailable'] as const)('saves work-reference outcome %s on the real compaction path', async outcome => {
  root = await mkdtemp(join(tmpdir(), 'pi-work-references-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 4000, reserveTokens: 16384 }, cacheWarming: 'off' }));
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = String(init?.body);
    const text = body.includes('Summarize the topics') ? '## model Topics\n[work-unit:unknown]' : '## model heading\n```\nunclosed';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const userRoot = join(root, 'user');
  await Promise.all([mkdir(userRoot, { recursive: true }), mkdir(join(root, '.ensemble'))]);
  await writeFile(join(userRoot, 'config.yaml'), 'conductor:\n  pi:\n    compaction:\n      maxWorkReferences: 5\n');
  await writeFile(join(root, '.ensemble', 'config.yaml'), `conductor:\n  pi:\n    compaction:\n      maxWorkReferences: ${outcome === 'disabled' ? 0 : 2}\n`);
  const config = await loadEnsembleConfig(root, { userEnsembleRoot: userRoot, writeStderr: () => {} });
  const created = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, piCompaction: config.conductor.pi?.compaction, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'low', onCompactionEvent: event => shared.events.push(event) });
  agents.push(created);
  const session = sdk(created);
  expect((await created.send('initial task')).status).toBe('finished');
  const manager = session.sessionManager;
  const units = outcome === 'empty' ? [] : ['one', 'two', 'three'].map(suffix => appendWork(session, suffix).unit);
  if (outcome === 'unavailable') {
    manager.appendMessage({ role: 'assistant', content: [
      { type: 'toolCall', id: 'duplicate', name: 'report_session_state', arguments: { statusLine: 'ambiguous one', workUnitStart: true } },
      { type: 'toolCall', id: 'duplicate', name: 'report_session_state', arguments: { statusLine: 'ambiguous two', workUnitStart: true } },
    ], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 1, usage });
    manager.appendMessage({ role: 'toolResult', toolCallId: 'duplicate', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
  }
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'previous-large', name: 'read', arguments: { path: 'before.ts' } }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 1, usage });
  manager.appendMessage({ role: 'toolResult', toolCallId: 'previous-large', toolName: 'read', content: [{ type: 'text', text: 'x'.repeat(20_000) }], isError: false, timestamp: 2 });
  const cut = manager.appendMessage({ role: 'user', content: `retained marker ${'x'.repeat(12_000)}`, timestamp: 3 });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'later-update', name: 'report_session_state', arguments: { statusLine: 'future update', workUnitStart: false } }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: 4, usage });
  manager.appendMessage({ role: 'toolResult', toolCallId: 'later-update', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 5 });
  const future = appendWork(session, 'future').unit;
  const result = await session.compact();
  expect(result.firstKeptEntryId).toBe(cut);
  const state = shared.events.find(event => event.type === 'state');
  expect(state?.workReferences).toEqual({ outcome, count: outcome === 'included' ? 2 : 0 });
  expect(result.summary).toContain('> \\## model Topics');
  expect(result.summary).toContain('[work-unit:unknown]');
  expect(shared.requests).toHaveLength(3);
  const topicsPrompt = JSON.stringify(shared.requests[0]!.messages.at(-1));
  if (outcome === 'included') {
    expect(topicsPrompt).toContain(units[2]);
    expect(topicsPrompt).toContain(units[1]);
    expect(topicsPrompt).not.toContain(future);
  }
  if (outcome === 'disabled') {
    expect(result.summary).not.toContain('### Work References');
  } else {
    expect(result.summary.match(/^### Work References$/gm)).toHaveLength(1);
    if (outcome === 'included') {
      expect(result.summary).toContain(`### Work References\n- ${units[2]}: work three\n- ${units[1]}: work two`);
      const section = result.summary.split('### Work References\n')[1]!.split('\n\n## ')[0]!;
      expect(section).not.toContain(units[0]);
      expect(section).not.toContain(future);
      expect(section).not.toContain('future update');
    } else {
      expect(result.summary).toContain(outcome === 'empty' ? '(none)' : '(unavailable: ambiguous tool calls)');
    }
  }
});
