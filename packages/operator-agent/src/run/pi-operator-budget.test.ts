import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi, describe } from 'vitest';
import type { AgentSession } from '../../../core/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
import { PiConductorAgent } from '../../../core/src/conductor/pi-conductor-agent.js';
import { createFakeAgent, createOutput } from '../../test/support/operator-fixtures.js';
import { createInteractiveInput } from '../../test/support/interactive-input.js';
import { setupRunnerSuite } from '../../test/support/runner-suite.js';
import { runOperatorAgent } from '../run-operator-agent.js';

function textSse(text: string, stopReason = 'end_turn') {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

describe('operator compaction budgets from configuration to provider request', () => {
  const fixture = setupRunnerSuite({ pending: new Set(), onCompleted: undefined, onAcknowledged: undefined });

  it.each([
    { length: false, partial: false },
    { length: true, partial: false },
    { length: false, partial: true },
  ])('uses merged limits and completes with an incomplete checkpoint on length ($length length, $partial partial)', async ({ length, partial }) => {
    const userRoot = join(fixture.repoRoot, '.ensemble');
    await writeFile(join(userRoot, 'operator-agents.config.yaml'), [
      'version: 1', 'defaultProfile: smoke', 'common:', '  conductor:',
      '    backend: pi', '    model: anthropic/claude-sonnet-4-6', '    reasoning: off',
      '  pi:', '    agentDir: pi-user', '    compaction:', '      toolResultTruncateTokens: 512', '      stageMaxTokens:',
      '        topics: 10000', '        continuation: 3000', 'profiles:', '  smoke:',
      '    pi:', '      projectDir: pi-project', '      compaction:',
      ...(partial ? [] : ['        toolResultTruncateTokens: 64']),
      '        stageMaxTokens:', '          continuation: 5000',
      ...(partial ? [] : ['          instructions: 3000']), '',
    ].join('\n'));
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)); bodies.push(body);
      if (bodies.length > 4) throw new Error('Unexpected request');
      const text = bodies.length === 1 ? 'Initial response.' : bodies.length === 2
        ? 'Topic.'
        : bodies.length === 3 ? 'Continuation.' : 'Instructions.';
      return new Response(textSse(text, length && bodies.length === 3 ? 'max_tokens' : 'end_turn'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }));
    const input = createInteractiveInput();
    const output = createOutput();
    const run = runOperatorAgent({ repoRoot: fixture.repoRoot, newSession: true }, {
      stdin: input, stdout: output, userEnsembleRoot: userRoot, autoDiscoverSessions: false,
      agentFactory: {
        create: async options => {
          expect(options.piCompaction?.toolResultTruncateTokens).toBe(partial ? 512 : 64);
          expect(options.piCompaction?.stageMaxTokens).toEqual({ topics: 10000, continuation: 5000, ...(partial ? {} : { instructions: 3000 }) });
          await mkdir(options.pi!.projectDir!, { recursive: true });
          await writeFile(join(options.pi!.projectDir!, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16384 }, cacheWarming: 'off' }));
          const agent = await PiConductorAgent.create({ ...options, apiKey: 'fixture-only' });
          try {
            const session = (agent as unknown as { session: AgentSession }).session;
            await agent.send('Initial task.');
            const manager = session.sessionManager;
            const timestamp = Date.now();
            manager.appendMessage({ role: 'user', content: 'Earlier work.', timestamp });
            manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Earlier response.' }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp, usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
            manager.appendMessage({ role: 'user', content: 'Recent work.', timestamp });
            session.refreshContext();
            const before = structuredClone(manager.getBranch());
            const result = await session.compact();
            expect(result.summary).toContain('Continuation.');
            if (length) {
              const after = manager.getBranch();
              expect(after.slice(0, before.length)).toEqual(before);
              expect(after).toHaveLength(before.length + 1);
              expect(after.at(-1)).toMatchObject({ type: 'compaction', summary: result.summary, firstKeptEntryId: result.firstKeptEntryId });
              expect(manager.getEntry(result.firstKeptEntryId)).toBeDefined();
              expect(result.summary).toContain('**Incomplete checkpoint:**');
              expect(result.summary).toContain('continuation stage failed (non-stop; stop reason: length)');
              expect(result.summary).toContain('## Topics');
              expect(result.summary).toContain('> Topic.');
              expect(result.summary).toContain('## Continuation\n> Continuation.');
              expect(result.summary).toContain('### Explicit Instructions\n(unavailable)');
              expect(result.summary).toContain('current request and instructions needed to continue may be missing or outdated');
              expect(result.summary).toContain('Before resuming work, check the relevant original session records; do not guess');
              expect(result.summary).toContain('Ask the operator');
              expect(result.summary).not.toContain('## Instructions\nInstructions.');
            }
          } finally {
            await agent.close();
          }
          return createFakeAgent({ send: async () => ({ runId: 'unused', status: 'completed', result: '' }) });
        },
        resume: async () => { throw new Error('not used'); },
      },
    });
    try {
      await vi.waitFor(() => expect(output.capturedText()).toContain('user>'));
      input.write('/exit\r');
      await run;
      expect(bodies.slice(1).map(body => body.max_tokens)).toEqual(length ? [10000, 5000] : [10000, 5000, partial ? 6000 : 3000]);
      expect(output.capturedText()).toContain(`stopReason=${length ? 'length' : 'stop'}`);
      if (length) {
        expect(output.capturedText()).toContain('compaction 完了。ただし continuation 段が失敗し checkpoint');
        expect(output.capturedText()).toContain('は不完全です（non-stop, length, candidateAttempt=1, candidateState=truncated,');
        expect(output.capturedText()).toContain('candidateOutputTokens=2, candidateOutputTokensSource=provider');
      }
    } finally {
      input.destroy();
      vi.unstubAllGlobals();
    }
  }, 30000);

  it('propagates merged thresholds through operator config to a real highMark compaction', async () => {
    const userRoot = join(fixture.repoRoot, '.ensemble');
    await writeFile(join(userRoot, 'operator-agents.config.yaml'), [
      'version: 1', 'defaultProfile: smoke', 'common:', '  conductor:',
      '    backend: pi', '    model: anthropic/claude-sonnet-4-6', '    reasoning: off',
      '  pi:', '    agentDir: pi-user', '    compaction:', '      thresholds:', '        highMark: 1',
      'profiles:', '  smoke:', '    pi:', '      projectDir: pi-project', '      compaction:',
      '        thresholds:', '          lowMark: 0', '',
    ].join('\n'));
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length > 4) throw new Error('Unexpected request');
      return new Response(textSse(['answer', 'topics', 'continuation', 'instructions'][bodies.length - 1]!), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }));
    const input = createInteractiveInput(); const output = createOutput();
    const run = runOperatorAgent({ repoRoot: fixture.repoRoot, newSession: true }, {
      stdin: input, stdout: output, userEnsembleRoot: userRoot, autoDiscoverSessions: false,
      agentFactory: {
        create: async options => {
          expect(options.piCompaction?.thresholds).toEqual({ highMark: 1, lowMark: 0 });
          await mkdir(options.pi!.projectDir!, { recursive: true });
          await writeFile(join(options.pi!.projectDir!, 'settings.json'), JSON.stringify({ compaction: { enabled: false, reserveTokens: 100, keepRecentTokens: 999, modelOverrides: { 'anthropic/claude-sonnet-4-6': { reserveTokens: 200, keepRecentTokens: 888 } } } }));
          const agent = await PiConductorAgent.create({ ...options, apiKey: 'fixture-only' });
          try {
            const session = (agent as unknown as { session: AgentSession }).session;
            expect(session.settingsManager.getCompactionSettings(session.model)).toMatchObject({ reserveTokens: 200, keepRecentTokens: 0 });
            session.sessionManager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'earlier question' }], timestamp: Date.now() - 1000 });
            session.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() - 900 });
            session.sessionManager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'more history' }], timestamp: Date.now() - 800 });
            session.refreshContext();
            expect(await agent.send('question')).toMatchObject({ status: 'finished', result: 'answer' });
            expect(session.sessionManager.getEntries().filter(entry => entry.type === 'compaction')).toHaveLength(1);
          } finally { await agent.close(); }
          return createFakeAgent({ send: async () => ({ runId: 'unused', status: 'completed', result: '' }) });
        },
        resume: async () => { throw new Error('not used'); },
      },
    });
    try {
      await vi.waitFor(() => expect(output.capturedText()).toContain('user>'));
      input.write('/exit\r'); await run;
      expect(bodies).toHaveLength(4);
      expect(output.capturedText()).toContain('highMark による自動発動');
    } finally { input.destroy(); vi.unstubAllGlobals(); }
  }, 30000);
});
