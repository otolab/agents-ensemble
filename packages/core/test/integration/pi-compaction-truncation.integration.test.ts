// Real Pi request/adapter lifecycle with synthetic inputs and offline SSE.
// Provider usage is deliberately synthetic, not measured service token counts.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { setProjectTrust } from '../../src/project-trust.js';
import { createPiTranscriptHistorySnapshot } from '../../src/conductor/pi-transcript-history.js';
import { createSessionHistoryTools } from '../../src/dispatch/session-history-tools.js';
import { estimateAgentMessageTokens } from '../../src/token-estimation.js';
import { INPUT_OMISSION_NOTICE, OMISSION_MARKER } from '../../src/pi-extensions/chunked-compaction/input-policy.js';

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
function sse(text: string, input = 10, output = 2) {
  return [
    ['message_start', { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: input, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: output } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}
function answer(text: string, input = 10, output = 2) {
  return new Response(sse(text, input, output), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

it.each([
  ['manual', 'user'], ['threshold', 'user'], ['overflow', 'user'],
  ['manual', 'tool'], ['threshold', 'tool'], ['overflow', 'tool'],
] as const)('truncates giant %s/%s input, continues and resumes with recoverable original history', async (reason, kind) => {
  root = await mkdtemp(join(tmpdir(), 'pi-truncate-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'), projectDir = join(root, 'project'), sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const requests: any[] = [], mainBodies: any[] = [], stages: any[] = [], events: any[] = [];
  let mainRequests = 0, topicRequests = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); requests.push(body);
    const serialized = JSON.stringify(body.messages);
    const prompt = serialized.slice(-10_000);
    if (prompt.includes('Summarize the topics') || prompt.includes('Describe the goal, progress') || prompt.includes('Extract explicit user instructions')) {
      stages.push(body);
      expect(serialized).toContain(OMISSION_MARKER.trim());
      expect(serialized).toContain('HEAD_SENTINEL');
      expect(serialized).toContain('TAIL_SENTINEL');
      expect(serialized.length).toBeLessThan(500_000);
      if (prompt.includes('Summarize the topics')) {
        topicRequests++;
        return answer('topic draft', 10, reason === 'manual' && topicRequests === 1 ? 5001 : 2);
      }
      return answer('section draft');
    }
    mainBodies.push(body);
    mainRequests++;
    if (mainRequests === 2 && reason === 'overflow') return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return answer('main answer', mainRequests === 2 && reason === 'threshold' ? 195_000 : 10);
  }));
  let main!: AgentSession;
  history = createSessionHistoryTools({ openSnapshot: async () => createPiTranscriptHistorySnapshot(structuredClone(main.sessionManager.getBranch())) });
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'off', piCompaction: { toolResultTruncateTokens: 2000 }, customTools: history.tools, onCompactionEvent: (event: any) => events.push(event) };
  conductor = await PiConductorAgent.create(options);
  const agentId = conductor.agentId;
  main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('start')).status).toBe('finished');
  const original = 'HEAD_SENTINEL ' + 'a b '.repeat(120_000) + ' TAIL_SENTINEL';
  let originalId: string;
  if (kind === 'tool') {
    main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'real-call', name: 'fixture_tool', arguments: { real: true } }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    originalId = main.sessionManager.appendMessage({ role: 'toolResult', toolCallId: 'real-call', toolName: 'fixture_tool', content: [{ type: 'text', text: original }], isError: false, timestamp: Date.now() });
  } else originalId = main.sessionManager.appendMessage({ role: 'user', content: original, timestamp: Date.now() });
  main.refreshContext();
  if (reason === 'manual') await main.compact();
  else expect((await conductor.send('current task')).status).toBe('finished');
  expect(stages).toHaveLength(reason === 'manual' ? 4 : 3);
  const checkpoint = main.sessionManager.getBranch().filter(entry => entry.type === 'compaction').at(-1)!;
  expect(checkpoint.summary).toContain(INPUT_OMISSION_NOTICE);
  expect(checkpoint.summary).not.toContain('Incomplete checkpoint');
  expect(events.find(event => event.type === 'end')).toMatchObject({ outcome: 'success' });
  expect(main.sessionManager.getEntry(originalId)).toBeDefined();
  expect(JSON.stringify(main.sessionManager.getEntry(originalId))).toContain(original);
  expect(JSON.stringify(main.sessionManager.buildSessionProjection().messages)).not.toContain(original);
  expect((await conductor.send('after compaction')).status).toBe('finished');
  // The first post-compaction main request carries the checkpoint. Later
  // requests may use the adapter's server-side continuation delta.
  const adopted = mainBodies.find(body => JSON.stringify(body).includes(INPUT_OMISSION_NOTICE));
  expect(adopted).toBeDefined();
  expect(JSON.stringify(adopted)).not.toContain(original);
  if (kind === 'tool') {
    for (const stage of stages) {
      const result = stage.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).find((block: any) => block.type === 'tool_result' && block.tool_use_id === 'real-call');
      expect(result).toBeDefined();
      expect(estimateAgentMessageTokens({ role: 'toolResult', toolCallId: 'real-call', toolName: 'fixture_tool', content: result.content, isError: false, timestamp: 0 })).toBeLessThanOrEqual(2000);
      const call = stage.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).find((block: any) => block.type === 'tool_use' && block.id === 'real-call');
      expect(call.input).toEqual({ real: true });
    }
  }
  await conductor.closeForResume(); conductor = undefined;
  conductor = await PiConductorAgent.resume(agentId, options);
  main = (conductor as unknown as { session: AgentSession }).session;
  expect(JSON.stringify(main.sessionManager.buildSessionProjection().messages)).toContain(INPUT_OMISSION_NOTICE);
  expect(JSON.stringify(main.sessionManager.getEntry(originalId))).toContain(original);
  expect((await conductor.send('resume task')).status).toBe('finished');
  let page = JSON.parse((await history.tools.read_session_range!.execute({ startEntryId: originalId, endEntryId: originalId, limit: 1 })).content[0]!.text);
  let combined = '', count = 0;
  while (true) {
    combined += page.fragment;
    if (page.rangeComplete) break;
    expect(page.cursor).toBeDefined();
    if (++count > 200) throw new Error('Unbounded history traversal');
    page = JSON.parse((await history.tools.read_session_range!.execute({ cursor: page.cursor })).content[0]!.text);
  }
  expect(count).toBeGreaterThan(1);
  expect(combined).toContain(original);
  expect(() => JSON.parse(combined)).not.toThrow();
});
