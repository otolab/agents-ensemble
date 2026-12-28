import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { setProjectTrust } from '../../src/project-trust.js';
import { formatIssueContextForPrompt } from '../../src/github/format-issue-context-prompt.js';
import { compileConductorSystemPrompt } from '../../src/prompt/compile-system-prompt.js';
import { TEST_PROFILE } from '../../src/prompt/testing/test-profile.js';

let root = '';
let conductor: PiConductorAgent | undefined;
afterEach(async () => {
  await conductor?.close();
  conductor = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

function response(text: string): Response {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

it('does not create a resumable transcript when a new Pi session has no conversation', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-issue-material-unsent-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const agentDir = join(root, 'agent');
  const projectDir = join(root, 'project');
  const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'role instructions', reasoning: 'off' as const };
  conductor = await PiConductorAgent.create(options);
  const id = conductor.agentId;
  await conductor.close();
  conductor = undefined;
  await expect(PiConductorAgent.resume(id, options)).rejects.toThrow();
});

it('retains a started initial input after provider failure without reinjecting it on resume', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-issue-material-failure-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const agentDir = join(root, 'agent');
  const projectDir = join(root, 'project');
  const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  let calls = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {
    calls++;
    return calls === 1 ? new Response('fixture invalid request', { status: 400 }) : response('resumed');
  }));
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'role instructions', reasoning: 'off' as const };
  conductor = await PiConductorAgent.create(options);
  expect((await conductor.send('ISSUE_MATERIAL_SENTINEL')).status).toBe('error');
  const id = conductor.agentId;
  await conductor.close();
  conductor = await PiConductorAgent.resume(id, options);
  const session = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Resume instruction.')).status).toBe('finished');
  const userText = JSON.stringify(session.sessionManager.buildSessionProjection().messages.filter(message => message.role === 'user'));
  expect(userText.match(/ISSUE_MATERIAL_SENTINEL/g)).toHaveLength(1);
  expect(userText).toContain('Resume instruction.');
});

it.each(['standard', 'forked'] as const)('keeps new Issue material in %s compaction conversation and out of restored system', async mode => {
  root = await mkdtemp(join(tmpdir(), 'pi-issue-material-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent');
  const projectDir = join(root, 'project');
  const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const index = bodies.length;
    const text = mode === 'forked' && index === 3
      ? JSON.stringify({ topics: [{ text: 'fixture topic', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'fixture continuation', activeInstructions: 'fixture instructions' })
      : `fixture response ${index}`;
    return response(text);
  }));
  const url = 'https://github.com/org/repo/issues/42';
  const systemPrompt = compileConductorSystemPrompt({ issueUrl: url, profile: TEST_PROFILE });
  const material = formatIssueContextForPrompt({
    issue: { owner: 'org', repo: 'repo', number: 42, url },
    title: 'fixture', body: 'ISSUE_MATERIAL_SENTINEL', state: 'OPEN', labels: [], comments: [],
  });
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt, reasoning: 'off' as const, piCompaction: { enabled: mode !== 'standard' } };
  conductor = await PiConductorAgent.create(options);
  let session = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send(`${material}\n\nStart the conductor workflow.`)).status).toBe('finished');
  expect((await conductor.send('Later operator instruction.')).status).toBe('finished');
  expect(JSON.stringify(bodies[0].system)).not.toContain('ISSUE_MATERIAL_SENTINEL');
  expect(JSON.stringify(bodies[0].messages)).toContain('ISSUE_MATERIAL_SENTINEL');
  await session.compact();
  const compactionRequests = mode === 'forked' ? bodies.slice(2, 5) : bodies.slice(2, 3);
  expect(compactionRequests.length).toBe(mode === 'forked' ? 3 : 1);
  expect(JSON.stringify(compactionRequests[0])).toContain('ISSUE_MATERIAL_SENTINEL');
  const saved = session.sessionManager.getBranch().findLast(entry => entry.type === 'compaction');
  expect(saved?.type).toBe('compaction');
  expect(JSON.stringify(saved?.type === 'compaction' ? saved.systemMessage : undefined)).not.toContain('ISSUE_MATERIAL_SENTINEL');
  const agentId = conductor.agentId;
  await conductor.close();
  conductor = await PiConductorAgent.resume(agentId, options);
  session = (conductor as unknown as { session: AgentSession }).session;
  expect(JSON.stringify(session.sessionManager.buildSessionProjection().messages.filter(message => message.role === 'system'))).not.toContain('ISSUE_MATERIAL_SENTINEL');
  const regenerated = compileConductorSystemPrompt({
    issueUrl: url, profile: TEST_PROFILE,
    userInstructions: { id: 'reload-test', title: 'Reload fixture', content: 'REGENERATED_SYSTEM_SENTINEL' },
  });
  expect(regenerated).not.toContain('ISSUE_MATERIAL_SENTINEL');
  await conductor.setSystemPrompt(regenerated);
  await conductor.reload();
  expect((await conductor.send('Resume instruction after reload.')).status).toBe('finished');
  expect(JSON.stringify(bodies.at(-1).system)).toContain('REGENERATED_SYSTEM_SENTINEL');
  expect(JSON.stringify(bodies.at(-1).system)).not.toContain('ISSUE_MATERIAL_SENTINEL');
  expect(JSON.stringify(bodies.at(-1).messages)).not.toContain('ISSUE_MATERIAL_SENTINEL');
  const savedUserMessages = session.sessionManager.getBranch().filter(
    entry => entry.type === 'message' && entry.message.role === 'user',
  );
  expect(JSON.stringify(savedUserMessages).match(/ISSUE_MATERIAL_SENTINEL/g)).toHaveLength(1);
  expect(JSON.stringify(savedUserMessages)).toContain('Resume instruction after reload.');
});
