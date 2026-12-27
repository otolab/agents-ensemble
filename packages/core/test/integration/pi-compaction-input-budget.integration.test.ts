// Offline SDK lifecycle: unshortenable input must not create an empty checkpoint.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { setProjectTrust } from '../../src/project-trust.js';

let root = '';
let conductor: PiConductorAgent | undefined;
afterEach(async () => {
  await conductor?.close(); conductor = undefined;
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});
function sse(input: number) {
  return [
    { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: input, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'answer' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ].map(data => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}
it.each(['manual', 'threshold', 'overflow'] as const)('stops %s on giant structured arguments without an empty checkpoint or same-turn retry', async reason => {
  root = await mkdtemp(join(tmpdir(), 'pi-input-budget-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'), projectDir = join(root, 'project'), sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  let requests = 0;
  const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    expect(JSON.stringify(body.messages)).not.toContain('This is a checkpointing task');
    requests++;
    if (requests === 2 && reason === 'overflow') return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return new Response(sse(requests === 2 && reason === 'threshold' ? 195_000 : 10), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture system.', reasoning: 'off', onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('start')).status).toBe('finished');
  const argumentsValue = { real: 'a b '.repeat(120_000) };
  const callId = main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'real-call', name: 'fixture_tool', arguments: argumentsValue }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  main.sessionManager.appendMessage({ role: 'toolResult', toolCallId: 'real-call', toolName: 'fixture_tool', content: [{ type: 'text', text: 'real result' }], isError: false, timestamp: Date.now() });
  main.refreshContext();
  if (reason === 'manual') await expect(main.compact()).rejects.toThrow('cancelled');
  else await conductor.send('current task');
  expect(events.filter(event => event.type === 'start')).toHaveLength(1);
  const end = events.filter(event => event.type === 'end');
  expect(end).toHaveLength(1);
  expect(end[0]).toMatchObject({ outcome: 'failed', errorMessage: expect.stringContaining('Compaction input budget exceeded') });
  expect(end[0].incomplete).toBeUndefined();
  expect(events.find(event => event.type === 'stage')).toMatchObject({ diagnostic: { outcome: 'input-budget', streamInvoked: false } });
  expect(main.sessionManager.getBranch().filter(entry => entry.type === 'compaction')).toHaveLength(0);
  expect(JSON.stringify(main.sessionManager.getEntry(callId))).toContain(argumentsValue.real);
  expect(requests).toBe(reason === 'manual' ? 1 : 2);
});
