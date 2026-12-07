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
  const line = prompt.split('\n').find(item => item.startsWith('{"version":1,'));
  expect(line).toBeTruthy();
  return JSON.parse(line!);
}
function topicsFromSummary(summary: string): Array<{ text: string; workUnitStartEntryIds: string[] }> {
  const json = summary.split('## Topics\n')[1]!.split('\n\n## Continuation')[0]!;
  return JSON.parse(json).topics;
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
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 } }));
  let referenceTopics: Array<{ text: string; workUnitStartEntryIds: string[] }> = [];
  const bodies: any[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const isTopics = String(init?.body).includes('Output only a JSON object');
    return new Response(textSse(isTopics ? JSON.stringify({ topics: referenceTopics, cutContinuation: 'fixture cut continuation', activeInstructions: 'fixture active instructions' }) : 'stub section'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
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
  referenceTopics = [{ text: 'work one', workUnitStartEntryIds: [first.unit] }];
  const expected = await shared.session.agent.convertToLlm(await shared.session.agent.transformContext!(manager.buildSessionProjection().messages, new AbortController().signal));
  const requests = capture();
  const beforeTokens = shared.session.getSessionStats().tokens;
  const compacted = await shared.session.compact();
  expect(compacted.firstKeptEntryId).toBe(first.cut);
  const savedFirst = manager.getBranch().reverse().find(entry => entry.type === 'compaction');
  expect(savedFirst?.summary).toBe(compacted.summary);
  const firstTopics = topicsFromSummary(savedFirst!.summary);
  expect(firstTopics).toEqual(referenceTopics);
  await expectWorkUnitViaTools(structuredClone(manager.getBranch()), firstTopics[0]!.workUnitStartEntryIds[0]!, 'one');
  expect(compacted.details).toEqual({ readFiles: ['old-read.ts'], modifiedFiles: ['new-one.ts', 'old-edit.ts'] });
  expect(compacted.summary).toContain('<read-files>\nold-read.ts\n</read-files>');
  expect(compacted.usage).toMatchObject({ input: 30, output: 6, totalTokens: 36 });
  const afterTokens = shared.session.getSessionStats().tokens;
  expect(afterTokens.input - beforeTokens.input).toBe(30);
  expect(afterTokens.output - beforeTokens.output).toBe(6);
  expect(requests).toHaveLength(3);
  const scope = metadata(requests[0]!);
  expect(scope).toMatchObject({ previousCheckpointEntryId: checkpoint, firstKeptEntryId: first.cut, splitTurn: true });
  expect(scope.turnPrefix).toBeDefined();
  expect(scope.workUnits.some((item: any) => item.startEntryId === first.unit && item.newlySummarized && !item.retained)).toBe(true);
  expect(requests[0]!.messages.slice(0, -1)).toEqual(expected.slice(0, scope.logicalPrefixMessages));
  expect(JSON.stringify(requests[0]!.messages.slice(0, -1))).not.toContain('private latest one');
  for (const request of requests.slice(1)) {
    expect(request.messages.find(message => message.role !== 'system')?.role).toBe('user');
    expect(JSON.stringify(request.messages.slice(0, -1))).toContain('private latest one');
    expect(JSON.stringify(request.messages.slice(0, -1))).not.toContain('private current task one');
    expect(JSON.stringify(request.messages.at(-1))).toContain('fixture active instructions');
  }
  for (const body of bodies.slice(2, 4)) {
    expect(body.messages[0].role).toBe('user');
    expect(JSON.stringify(body.messages[0])).toContain('marker is not a user instruction');
    expect(body.messages[1].role).toBe('assistant');
  }
  expect(shared.events.filter(event => event.type === 'stage')).toHaveLength(3);
  expect(shared.events.filter(event => event.type === 'state')).toHaveLength(1);
  await created.close();
  const resumed = await PiConductorAgent.resume(created.agentId, options);
  agents.push(resumed);
  shared.session = sdk(resumed);
  const second = appendWork(shared.session, 'two');
  referenceTopics = [...referenceTopics, { text: 'work two', workUnitStartEntryIds: [second.unit] }];
  const resumedRequests = capture();
  const beforeResumeTokens = shared.session.getSessionStats().tokens;
  const resumedResult = await shared.session.compact();
  expect(resumedResult.firstKeptEntryId).toBe(second.cut);
  const savedSecond = shared.session.sessionManager.getBranch().reverse().find(entry => entry.type === 'compaction');
  expect(savedSecond?.summary).toBe(resumedResult.summary);
  const resumedTopics = topicsFromSummary(savedSecond!.summary);
  expect(resumedTopics).toEqual(referenceTopics);
  const resumedBranch = structuredClone(shared.session.sessionManager.getBranch());
  await expectWorkUnitViaTools(resumedBranch, resumedTopics[0]!.workUnitStartEntryIds[0]!, 'one');
  await expectWorkUnitViaTools(resumedBranch, resumedTopics[1]!.workUnitStartEntryIds[0]!, 'two');
  expect(resumedResult.details).toEqual({ readFiles: ['old-read.ts'], modifiedFiles: ['new-one.ts', 'new-two.ts', 'old-edit.ts'] });
  expect(resumedResult.usage).toMatchObject({ input: 30, output: 6, totalTokens: 36 });
  const afterResumeTokens = shared.session.getSessionStats().tokens;
  expect(afterResumeTokens.input - beforeResumeTokens.input).toBe(30);
  expect(afterResumeTokens.output - beforeResumeTokens.output).toBe(6);
  expect(resumedRequests).toHaveLength(3);
  expect(metadata(resumedRequests[0]!).workUnits.some((unit: any) => unit.startEntryId === second.unit && unit.newlySummarized)).toBe(true);
  expect(shared.events.filter(event => event.type === 'state')).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(7);
});
