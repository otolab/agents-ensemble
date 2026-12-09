// Offline end-to-end checks of Pi's automatic compaction and transcript recovery.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { estimateTokens, type AgentSession } from '@earendil-works/pi-coding-agent';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { createPiTranscriptHistorySnapshot } from '../../src/conductor/pi-transcript-history.js';
import { createSessionHistoryTools } from '../../src/dispatch/session-history-tools.js';

let root = '';
let conductor: PiConductorAgent | undefined;
let history: ReturnType<typeof createSessionHistoryTools> | undefined;
afterEach(async () => {
  history?.dispose(); history = undefined;
  await conductor?.close(); conductor = undefined;
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

function textSse(text: string, stop = 'end_turn', input = 10, output = 2) {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: input, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: output } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

it.each([
  { reason: 'threshold', keep: 1, long: false, scenario: 'invalid' },
  { reason: 'overflow', keep: 1, long: false, scenario: 'invalid' },
  { reason: 'overflow', keep: 20_000, long: true, scenario: 'invalid' },
  { reason: 'threshold', keep: 1, long: false, scenario: 'oversize' },
  { reason: 'overflow', keep: 1, long: false, scenario: 'oversize' },
  { reason: 'threshold', keep: 1, long: false, scenario: 'length' },
  { reason: 'overflow', keep: 1, long: false, scenario: 'length' },
] as const)('recovers after $scenario ($reason, keep=$keep, long=$long)', async ({ reason, keep, long, scenario }) => {
  root = await mkdtemp(join(tmpdir(), 'pi-compaction-failure-recovery-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: keep, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const requests: any[] = []; const events: any[] = [];
  let mainRequests = 0; let compactionCount = 0; let beforeEstimate = 0; let afterEstimate = 0;
  let topicRequests = 0; let continuationRequests = 0; let unit = '';
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); requests.push(body);
    const content = JSON.stringify(body.messages);
    if (content.includes('Update the topic state')) {
      topicRequests++;
      if (scenario === 'invalid') {
        // A truncated, invalid Topics object must not be copied into the checkpoint.
        return new Response(textSse('{"topics":[{"text":"discard fragment', 'max_tokens'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      const state = JSON.stringify({ topics: [{ text: `topic draft ${topicRequests}`, workUnitStartEntryIds: [unit] }], cutContinuation: `cut ${topicRequests}`, activeInstructions: `instruction ${topicRequests}` });
      return new Response(textSse(state, 'end_turn', 10, scenario === 'oversize' ? 5000 + topicRequests : 2), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (content.includes('Rebuild continuation information')) {
      if (scenario !== 'length') throw new Error('Unexpected later stage');
      continuationRequests++;
      return new Response(textSse(continuationRequests === 1 ? 'old complete continuation' : 'latest truncated continuation', continuationRequests === 1 ? 'end_turn' : 'max_tokens', 10, continuationRequests === 1 ? 3001 : 9), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (content.includes('Extract explicit user instructions')) throw new Error('Unexpected later stage');
    mainRequests++;
    if (mainRequests === 2 && reason === 'overflow') return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return new Response(textSse(mainRequests === 1 ? 'first answer' : 'continued answer', 'end_turn', mainRequests === 2 && reason === 'threshold' ? 990_000 : 10), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  let main!: AgentSession;
  history = createSessionHistoryTools({ openSnapshot: async () => createPiTranscriptHistorySnapshot(structuredClone(main.sessionManager.getBranch())) });
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'off', customTools: history.tools, onCompactionEvent: event => {
    events.push(event);
    if (event.type === 'start') beforeEstimate = main.sessionManager.buildSessionProjection().messages.reduce((sum, message) => sum + estimateTokens(message), 0);
    if (event.type === 'end') afterEstimate = main.sessionManager.buildSessionProjection().messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  }, onContextCompaction: () => { compactionCount++; } });
  main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('start')).status).toBe('finished');
  const manager = main.sessionManager;
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'mark', name: 'report_session_state', arguments: { statusLine: 'work', workUnitStart: true } }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: Date.now(), usage });
  unit = manager.appendMessage({ role: 'toolResult', toolCallId: 'mark', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: Date.now() });
  const original = 'OLD_UNIQUE_HISTORY ' + 'large earlier work '.repeat(2000);
  manager.appendMessage({ role: 'user', content: original, timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'old answer' }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp: Date.now(), usage });
  main.refreshContext();
  const request = 'RETAINED_RECENT_REQUEST' + (long ? 'X'.repeat(90_000) : '');
  expect((await conductor.send(request)).status).toBe('finished');
  if (reason === 'threshold') expect((await conductor.send('AFTER_COMPACTION')).status).toBe('finished');
  const saved = manager.getBranch().filter(entry => entry.type === 'compaction').at(-1);
  expect(saved).toBeDefined();
  expect(saved!.summary).toContain('Incomplete checkpoint');
  expect(saved!.summary).toContain('list_work_units');
  expect(saved!.summary).toContain('read_session_range');
  expect(saved!.summary).not.toContain('discard fragment');
  if (scenario === 'oversize') {
    expect(saved!.summary).toContain('topic draft 3');
    expect(saved!.summary).toContain('cut 3');
    expect(saved!.summary).toContain('instruction 3');
    expect(saved!.summary).not.toContain('topic draft 2');
    expect(saved!.summary).not.toContain('(truncated)');
    expect(topicRequests).toBe(3);
  } else if (scenario === 'length') {
    expect(saved!.summary).toContain('topic draft 1');
    expect(saved!.summary).toContain('Continuation (truncated)\nlatest truncated continuation');
    expect(saved!.summary).not.toContain('old complete continuation');
    expect(continuationRequests).toBe(2);
  }
  const branch = manager.getBranch();
  const originalEntry = branch.find(entry => entry.type === 'message' && entry.message.role === 'user' && JSON.stringify(entry.message.content).includes('RETAINED_RECENT_REQUEST'));
  expect(originalEntry).toBeDefined();
  expect(branch.findIndex(entry => entry.id === originalEntry!.id)).toBeLessThan(branch.findIndex(entry => entry.id === saved!.firstKeptEntryId));
  expect(manager.getEntry(saved!.firstKeptEntryId)).toBeDefined();
  const projected = JSON.stringify(manager.buildSessionProjection().messages);
  expect(projected).not.toContain('OLD_UNIQUE_HISTORY');
  expect(projected).not.toContain('RETAINED_RECENT_REQUEST');
  expect(afterEstimate).toBeLessThan(beforeEstimate);
  const nextMainRequest = JSON.stringify(requests.at(-1));
  expect(nextMainRequest).toContain('Incomplete checkpoint');
  expect(nextMainRequest).toContain('Before resuming work, check the relevant original session records');
  expect(nextMainRequest).toContain('list_work_units');
  expect(nextMainRequest).toContain('read_session_range');
  expect(nextMainRequest).toContain(originalEntry!.id);
  expect(nextMainRequest).not.toContain('OLD_UNIQUE_HISTORY');
  expect(nextMainRequest).not.toContain('RETAINED_RECENT_REQUEST');
  const end = events.find(event => event.type === 'end' && event.reason === reason);
  expect(end).toMatchObject({ outcome: 'success', incomplete: scenario === 'invalid'
    ? { stage: 'topics', outcome: 'invalid-state' }
    : scenario === 'oversize'
      ? { stage: 'topics', outcome: 'oversize', candidate: { attempt: 3, state: 'complete', outputTokens: 5003, outputTokensSource: 'provider' } }
      : { stage: 'continuation', outcome: 'non-stop', stopReason: 'length', candidate: { attempt: 2, state: 'truncated', outputTokens: 9, outputTokensSource: 'provider' } } });
  const expectedUsage = scenario === 'invalid' ? 2 : scenario === 'oversize' ? 5001 + 5002 + 5003 : 2 + 3001 + 9;
  const expectedAttempts = scenario === 'invalid' ? 1 : 3;
  expect(end.providerUsage).toMatchObject({ startedStages: expectedAttempts, observedStages: expectedAttempts, allStartedStagesReported: true, outputTokens: expectedUsage });
  expect(end.usage.outputTokens).toBe(expectedUsage);
  expect(compactionCount).toBe(1);
  expect(mainRequests).toBe(3); // overflow retries its interrupted turn; threshold receives the next send.
  const listed = JSON.parse((await history.tools.list_work_units!.execute({ limit: 100 })).content[0]!.text);
  expect(JSON.parse(listed.fragment).units.some((item: any) => item.startEntryId === unit)).toBe(true);
  let part = JSON.parse((await history.tools.read_session_range!.execute({ snapshotId: listed.snapshotId, workUnitStartEntryId: unit, limit: 100 })).content[0]!.text);
  let page = ''; let found = false; let fragments = 0;
  while (true) {
    page += part.fragment;
    if (part.pageComplete) { found ||= JSON.stringify(JSON.parse(page)).includes('RETAINED_RECENT_REQUEST'); page = ''; }
    if (part.rangeComplete) break;
    if (++fragments > 100) throw new Error('Unexpected history fragmentation');
    part = JSON.parse((await history.tools.read_session_range!.execute({ cursor: part.cursor })).content[0]!.text);
  }
  expect(found).toBe(true);
  // The single-entry fallback also reads the request without fetching the full unit.
  part = JSON.parse((await history.tools.read_session_range!.execute({ startEntryId: originalEntry!.id, endEntryId: originalEntry!.id })).content[0]!.text);
  expect(part.fragment).toContain('RETAINED_RECENT_REQUEST');
});
