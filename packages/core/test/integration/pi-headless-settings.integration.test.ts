import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';

const FIXTURE_MODEL_ID = 'fixture/fixture-model';

interface PiAgentInternals {
  session: AgentSession;
}

function getSession(agent: PiConductorAgent): AgentSession {
  // PiConductorAgent intentionally exposes only the backend-neutral interface.
  // This integration test inspects the real SDK object behind that boundary.
  return (agent as unknown as PiAgentInternals).session;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function createSummaryStream(text: string) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'fixture',
    model: 'fixture-model',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: message });
    stream.push({ type: 'done', reason: 'stop', message });
  });
  return stream;
}

describe('Pi headless settings with the real SDK', () => {
  let cwd = '';
  let agentDir = '';
  let ensembleProjectDir = '';
  let piProjectDir = '';
  const agents: PiConductorAgent[] = [];

  afterEach(async () => {
    while (agents.length > 0) {
      await agents.pop()?.close();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setupFixture(): Promise<void> {
    cwd = await mkdtemp(join(tmpdir(), 'pi-headless-sdk-project-'));
    agentDir = join(cwd, 'agent-dir');
    ensembleProjectDir = join(cwd, '.ensemble', 'pi');
    piProjectDir = join(cwd, '.pi');
    await Promise.all([
      mkdir(agentDir, { recursive: true }),
      mkdir(ensembleProjectDir, { recursive: true }),
      mkdir(piProjectDir, { recursive: true }),
    ]);

    await writeJson(join(agentDir, 'settings.json'), {
      defaultProvider: 'agent-dir-provider',
      defaultModel: 'agent-dir-model',
      compaction: { enabled: true, reserveTokens: 91_001, keepRecentTokens: 92_001 },
      branchSummary: { reserveTokens: 93_001, skipPrompt: false },
      defaultThinkingLevel: 'high',
      sessionDir: '/tmp/agent-dir-transcript',
      retry: { enabled: true },
    });
    await writeJson(join(piProjectDir, 'settings.json'), {
      defaultProvider: 'pi-project-provider',
      defaultModel: 'pi-project-model',
      compaction: { enabled: true, reserveTokens: 81_001, keepRecentTokens: 82_001 },
      branchSummary: { reserveTokens: 83_001, skipPrompt: false },
      defaultThinkingLevel: 'low',
      sessionDir: '/tmp/pi-project-transcript',
      retry: { enabled: true },
    });
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      defaultProvider: 'fixture',
      defaultModel: 'fixture-model',
      compaction: {
        enabled: false,
        reserveTokens: 1_001,
        keepRecentTokens: 2_001,
        unsupportedNestedKey: 'must-not-cross-sdk-boundary',
      },
      branchSummary: {
        reserveTokens: 3_001,
        skipPrompt: true,
        unsupportedNestedKey: 'must-not-cross-sdk-boundary',
      },
      sessionDir: '/tmp/ensemble-transcript-must-not-be-used',
      retry: { enabled: false },
    });
    await writeJson(join(ensembleProjectDir, 'models.json'), {
      providers: {
        fixture: {
          api: 'openai-completions',
          baseUrl: 'http://127.0.0.1:1/v1',
          models: [
            {
              id: 'fixture-model',
              name: 'Fixture model',
              contextWindow: 128_000,
              maxTokens: 4_096,
            },
          ],
        },
      },
    });
  }

  function createOptions() {
    return {
      cwd,
      issueUrl: 'https://github.com/org/repo/issues/1',
      pi: { agentDir, projectDir: ensembleProjectDir },
      modelId: FIXTURE_MODEL_ID,
      apiKey: 'fixture-api-key',
      systemPrompt: 'deterministic integration system prompt',
    };
  }

  function expectSettings(
    session: AgentSession,
    reserveTokens: number,
    keepRecentTokens: number,
    branchReserveTokens: number,
    compactionEnabled = false,
    branchSkipPrompt = true,
  ): void {
    expect(session).toBeInstanceOf(AgentSession);
    expect(session.resourceLoader).toBeInstanceOf(DefaultResourceLoader);
    expect(session.settingsManager).toBeInstanceOf(SettingsManager);

    const settingsManager = session.settingsManager;
    expect(settingsManager.getGlobalSettings()).toEqual({});
    expect(settingsManager.getProjectSettings()).toEqual({});
    expect(settingsManager.getSettings()).toEqual({
      compaction: {
        enabled: compactionEnabled,
        reserveTokens,
        keepRecentTokens,
      },
      branchSummary: {
        reserveTokens: branchReserveTokens,
        skipPrompt: branchSkipPrompt,
      },
    });
    expect(settingsManager.getCompactionSettings(session.model)).toEqual({
      enabled: compactionEnabled,
      reserveTokens,
      keepRecentTokens,
    });
    expect(settingsManager.getBranchSummarySettings()).toEqual({
      reserveTokens: branchReserveTokens,
      skipPrompt: branchSkipPrompt,
    });
    expect(session.autoCompactionEnabled).toBe(compactionEnabled);
    expect(settingsManager.getSettings()).not.toHaveProperty('defaultProvider');
    expect(settingsManager.getSettings()).not.toHaveProperty('defaultThinkingLevel');
    expect(settingsManager.getSettings()).not.toHaveProperty('sessionDir');
    expect(settingsManager.getSettings()).not.toHaveProperty('retry');
  }

  it('keeps create, reload, and resume on the ensemble snapshot across real SDK sessions', async () => {
    await setupFixture();

    const created = await PiConductorAgent.create(createOptions());
    agents.push(created);
    const createdSession = getSession(created);
    expectSettings(createdSession, 1_001, 2_001, 3_001);

    // AgentSession.reload() really clears the in-memory manager and reloads the
    // resource loader. It must not import either Pi standard settings file, and
    // the wrapper must restore its create-time snapshot afterwards.
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: true, reserveTokens: 11_001, keepRecentTokens: 12_001 },
      branchSummary: { reserveTokens: 13_001, skipPrompt: false },
    });
    await writeJson(join(piProjectDir, 'settings.json'), {
      compaction: { enabled: true, reserveTokens: 71_001, keepRecentTokens: 72_001 },
      branchSummary: { reserveTokens: 73_001, skipPrompt: false },
      sessionDir: '/tmp/reload-pi-project-transcript',
    });
    await created.reload();
    expectSettings(createdSession, 1_001, 2_001, 3_001);

    // Add one real transcript message so SessionManager persists the session
    // file without making a provider request. Resume must read the new
    // .ensemble/pi snapshot, while the SDK's standard project settings remain
    // irrelevant.
    createdSession.sessionManager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'persist this deterministic fixture turn' }],
      timestamp: Date.now(),
    });
    await created.close();

    const resumed = await PiConductorAgent.resume(created.agentId, createOptions());
    agents.push(resumed);
    const resumedSession = getSession(resumed);
    expectSettings(resumedSession, 11_001, 12_001, 13_001, true, false);

    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: false, reserveTokens: 21_001, keepRecentTokens: 22_001 },
      branchSummary: { reserveTokens: 23_001, skipPrompt: true },
    });
    await resumed.reload();
    expectSettings(resumedSession, 11_001, 12_001, 13_001, true, false);
  });

  it('does not execute a settings apiKeys command until a real provider request', async () => {
    await setupFixture();
    const markerPath = join(cwd, 'command-ran');
    await writeJson(join(agentDir, 'settings.json'), {
      apiKeys: {
        fixture: `!printf fixture-command-key; touch ${markerPath}`,
      },
    });
    const registerProvider = vi.spyOn(ModelRuntime.prototype, 'registerProvider');
    const fetch = vi.fn(async () =>
      new Response(
        [
          'data: {"id":"chatcmpl-fixture","object":"chat.completion.chunk","created":1,"model":"fixture-model","choices":[{"index":0,"delta":{"content":"fixture response"},"finish_reason":"stop"}]}',
          'data: [DONE]',
          '',
        ].join('\n\n'),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetch);

    const agent = await PiConductorAgent.create({
      ...createOptions(),
      apiKey: undefined,
    });
    agents.push(agent);

    expect(getSession(agent)).toBeInstanceOf(AgentSession);
    expect(existsSync(markerPath)).toBe(false);
    expect(
      registerProvider.mock.calls.some(
        ([provider, config]) =>
          provider === 'fixture' &&
          typeof config.apiKey === 'string' &&
          config.apiKey.startsWith('!'),
      ),
    ).toBe(false);

    const sendResult = await agent.send('request a provider response');
    expect(sendResult, JSON.stringify(sendResult)).toMatchObject({
      status: 'finished',
      result: 'fixture response',
    });
    expect(
      registerProvider.mock.calls.some(
        ([provider, config]) =>
          provider === 'fixture' &&
          config.apiKey === `!printf fixture-command-key; touch ${markerPath}`,
      ),
    ).toBe(true);
    expect(existsSync(markerPath)).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    const [request, requestInit] = fetch.mock.calls[0]!;
    const requestHeaders =
      request instanceof Request
        ? request.headers
        : new Headers(requestInit?.headers);
    expect(requestHeaders.get('authorization')).toBe(
      'Bearer fixture-command-key',
    );
  });

  it('closes each stdio MCP child on reload and close without leaving duplicates', async () => {
    await setupFixture();
    const pidPath = join(cwd, 'mcp-pids');
    const serverPath = join(cwd, 'fixture-mcp-server.cjs');
    const mcpServers = {
      fixture: {
        type: 'stdio' as const,
        command: process.execPath,
        args: [serverPath],
        env: { MCP_PID_FILE: pidPath },
      },
    };
    await writeFile(
      serverPath,
      `
const fs = require('node:fs');
fs.appendFileSync(process.env.MCP_PID_FILE, String(process.pid) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  for (;;) {
    const newline = input.indexOf('\\n');
    if (newline < 0) break;
    const line = input.slice(0, newline);
    input = input.slice(newline + 1);
    const message = JSON.parse(line);
    if (!Object.prototype.hasOwnProperty.call(message, 'id')) continue;
    let result = {};
    if (message.method === 'initialize') {
      result = {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture-mcp', version: '1.0.0' },
      };
    } else if (message.method === 'tools/list') {
      result = { tools: [] };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
  }
});
setInterval(() => {}, 60_000);
`,
    );

    const conductor = await PiConductorAgent.create({
      ...createOptions(),
      mcpServers,
    });
    agents.push(conductor);

    await vi.waitFor(async () => {
      expect(await readProcessIds(pidPath)).toHaveLength(1);
    });
    const firstPid = (await readProcessIds(pidPath))[0]!;
    expect(isProcessAlive(firstPid)).toBe(true);

    await conductor.reload();

    await vi.waitFor(async () => {
      expect(await readProcessIds(pidPath)).toHaveLength(2);
    });
    const pidsAfterReload = await readProcessIds(pidPath);
    const secondPid = pidsAfterReload[1]!;
    expect(isProcessAlive(firstPid)).toBe(false);
    expect(isProcessAlive(secondPid)).toBe(true);

    const agentId = conductor.agentId;
    getSession(conductor).sessionManager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'persist before MCP reconnect' }],
      timestamp: Date.now(),
    });
    await conductor.close();

    expect(await readProcessIds(pidPath)).toHaveLength(2);
    expect(isProcessAlive(secondPid)).toBe(false);

    const resumed = await PiConductorAgent.resume(agentId, {
      ...createOptions(),
      mcpServers,
    });
    agents.push(resumed);

    await vi.waitFor(async () => {
      expect(await readProcessIds(pidPath)).toHaveLength(3);
    });
    const thirdPid = (await readProcessIds(pidPath))[2]!;
    expect(isProcessAlive(secondPid)).toBe(false);
    expect(isProcessAlive(thirdPid)).toBe(true);

    await resumed.close();

    expect(await readProcessIds(pidPath)).toHaveLength(3);
    expect(isProcessAlive(thirdPid)).toBe(false);
  });

  it('closes a failed real SDK reload and resumes the same transcript id', async () => {
    await setupFixture();

    const created = await PiConductorAgent.create(createOptions());
    agents.push(created);
    const createdSession = getSession(created);
    createdSession.sessionManager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'persist before failed reload' }],
      timestamp: Date.now(),
    });

    const reloadError = new Error('real resource reload failed');
    vi.spyOn(createdSession.resourceLoader, 'reload').mockRejectedValue(reloadError);

    await expect(created.reload()).rejects.toBe(reloadError);
    await expect(created.send('must not reuse failed real session')).resolves.toMatchObject({
      status: 'error',
      error: { message: 'Pi conductor agent is closed.' },
    });

    const resumed = await PiConductorAgent.resume(created.agentId, createOptions());
    agents.push(resumed);
    expect(resumed.agentId).toBe(created.agentId);
    const resumedSession = getSession(resumed);
    expect(resumedSession).toBeInstanceOf(AgentSession);
    expect(resumedSession).not.toBe(createdSession);
    expect(
      resumedSession.sessionManager
        .getEntries()
        .some(
          (entry) =>
            entry.type === 'message' &&
            entry.message.role === 'user' &&
            entry.message.content.some(
              (content) => content.type === 'text' && content.text === 'persist before failed reload',
            ),
        ),
    ).toBe(true);
    expectSettings(resumedSession, 1_001, 2_001, 3_001);
    await resumed.reload();
    expectSettings(resumedSession, 1_001, 2_001, 3_001);
  });

  it('merges a split turn into one checkpoint through the real Pi session', async () => {
    await setupFixture();
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: false, reserveTokens: 101, keepRecentTokens: 1 },
      retry: { enabled: false },
    });
    const agent = await PiConductorAgent.create(createOptions());
    agents.push(agent);
    const session = getSession(agent);
    const streamSimple = vi.spyOn(ModelRuntime.prototype, 'streamSimple')
      .mockImplementationOnce(() => createSummaryStream('history checkpoint'))
      .mockImplementationOnce(() => createSummaryStream('merged checkpoint'));
    const appendUser = (text: string) => session.sessionManager.appendMessage({
      role: 'user', content: [{ type: 'text', text }], timestamp: Date.now(),
    });
    const appendAssistant = (text: string) => session.sessionManager.appendMessage({
      role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions',
      provider: 'fixture', model: 'fixture-model',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop', timestamp: Date.now(),
    });
    appendUser('earlier task');
    appendAssistant('earlier progress');
    appendUser('current request');
    appendAssistant('prefix progress');
    appendAssistant('retained suffix');

    await session.compact('keep the important constraint');
    expect(streamSimple).toHaveBeenCalledTimes(2);
    const prompts = streamSimple.mock.calls.map(([, transcript]) => {
      const user = transcript.messages.find(message => message.role === 'user');
      if (!user || typeof user.content === 'string') throw new Error('Missing summary prompt');
      const block = user.content.find(item => item.type === 'text');
      if (!block || block.type !== 'text') throw new Error('Missing summary text');
      return block.text;
    });
    expect(prompts[0]).toContain('earlier task');
    expect(prompts[1]).toContain('current request');
    expect(prompts[1]).toContain('prefix progress');
    expect(prompts[1]).not.toContain('retained suffix');
    expect(prompts[1]).toContain('<previous-summary>\nhistory checkpoint\n</previous-summary>');
    expect(prompts[1]).toContain('not everything can fit');
    expect(prompts.every(prompt => prompt.includes('Additional focus: keep the important constraint'))).toBe(true);
    const entry = session.sessionManager.getEntries().find(item => item.type === 'compaction');
    expect(entry?.type === 'compaction' && entry.summary).toBe('merged checkpoint');
  });

  it('delegates split-turn compaction to Pi when chunked compaction is disabled', async () => {
    await setupFixture();
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: false, reserveTokens: 101, keepRecentTokens: 1 },
      retry: { enabled: false },
    });
    const agent = await PiConductorAgent.create({
      ...createOptions(),
      piChunkedCompaction: { enabled: false },
    });
    agents.push(agent);
    const session = getSession(agent);
    const streamSimple = vi.spyOn(ModelRuntime.prototype, 'streamSimple')
      .mockImplementationOnce(() => createSummaryStream('history checkpoint'))
      .mockImplementationOnce(() => createSummaryStream('native prefix'));
    session.sessionManager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'earlier task' }], timestamp: Date.now() });
    session.sessionManager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'current request' }], timestamp: Date.now() });
    session.sessionManager.appendMessage({
      role: 'assistant', content: [{ type: 'text', text: 'retained suffix' }], api: 'openai-completions',
      provider: 'fixture', model: 'fixture-model',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop', timestamp: Date.now(),
    });

    await session.compact('manual focus');
    expect(streamSimple).toHaveBeenCalledTimes(2);
    const entry = session.sessionManager.getEntries().find(item => item.type === 'compaction');
    expect(entry?.type === 'compaction' && entry.summary).toBe(
      'history checkpoint\n\n---\n\n**Turn Context (split turn):**\n\nnative prefix',
    );
    const prefixContext = streamSimple.mock.calls[1][1];
    const prefixMessage = prefixContext.messages.find(message => message.role === 'user');
    expect(JSON.stringify(prefixMessage)).toContain('Additional focus: manual focus');
    expect(JSON.stringify(prefixMessage)).toContain('## Original Request');
    expect(JSON.stringify(prefixMessage)).not.toContain('Distill the essentials');
  });

  it.each([true, false])('carries file lists across repeated compaction and resume (enabled after resume: %s)', async enabled => {
    await setupFixture();
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: false, reserveTokens: 101, keepRecentTokens: 1 },
      retry: { enabled: false },
    });
    const agent = await PiConductorAgent.create(createOptions());
    agents.push(agent);
    const session = getSession(agent);
    vi.spyOn(ModelRuntime.prototype, 'streamSimple')
      .mockImplementationOnce(() => createSummaryStream('first checkpoint'))
      .mockImplementationOnce(() => createSummaryStream('second checkpoint'))
      .mockImplementationOnce(() => createSummaryStream('third checkpoint'));
    const appendUser = (target: AgentSession, text: string) => target.sessionManager.appendMessage({
      role: 'user', content: [{ type: 'text', text }], timestamp: Date.now(),
    });
    appendUser(session, 'original task');
    session.sessionManager.appendMessage({
      role: 'assistant', content: [{ type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: 'src/a.ts' } }],
      api: 'openai-completions', provider: 'fixture', model: 'fixture-model',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'toolUse', timestamp: Date.now(),
    });
    session.sessionManager.appendMessage({
      role: 'toolResult', toolCallId: 'read-1', toolName: 'read',
      content: [{ type: 'text', text: 'file contents' }], isError: false, timestamp: Date.now(),
    });
    appendUser(session, 'first retained');
    const first = await session.compact();
    expect(first).toMatchObject({ summary: 'first checkpoint\n\n<read-files>\nsrc/a.ts\n</read-files>', details: { readFiles: ['src/a.ts'], modifiedFiles: [] } });
    appendUser(session, 'second history');
    appendUser(session, 'second retained');
    const second = await session.compact();
    expect(second).toMatchObject({ summary: 'second checkpoint\n\n<read-files>\nsrc/a.ts\n</read-files>', details: { readFiles: ['src/a.ts'], modifiedFiles: [] } });
    await agent.close();

    const resumed = await PiConductorAgent.resume(agent.agentId, {
      ...createOptions(), piChunkedCompaction: { enabled },
    });
    agents.push(resumed);
    const resumedSession = getSession(resumed);
    appendUser(resumedSession, 'third history');
    appendUser(resumedSession, 'third retained');
    const third = await resumedSession.compact();
    if (enabled) {
      expect(third).toMatchObject({ summary: 'third checkpoint\n\n<read-files>\nsrc/a.ts\n</read-files>', details: { readFiles: ['src/a.ts'], modifiedFiles: [] } });
    } else {
      // Pi standard intentionally ignores previous extension details (#1004).
      expect(third).toMatchObject({ summary: 'third checkpoint', details: { readFiles: [], modifiedFiles: [] } });
    }
  });

  it('does not persist a checkpoint when the Pi session aborts compaction', async () => {
    await setupFixture();
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: false, reserveTokens: 101, keepRecentTokens: 1 },
      retry: { enabled: false },
    });
    const agent = await PiConductorAgent.create(createOptions());
    agents.push(agent);
    const session = getSession(agent);
    session.sessionManager.appendMessage({
      role: 'user', content: [{ type: 'text', text: 'request to summarize' }], timestamp: Date.now(),
    });
    session.sessionManager.appendMessage({
      role: 'assistant', content: [{ type: 'text', text: 'retained response' }], api: 'openai-completions',
      provider: 'fixture', model: 'fixture-model',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop', timestamp: Date.now(),
    });
    vi.spyOn(ModelRuntime.prototype, 'streamSimple').mockImplementation(() => {
      session.abortCompaction();
      return createSummaryStream('must not be persisted');
    });
    await expect(session.compact()).rejects.toThrow('Compaction cancelled');
    expect(session.sessionManager.getEntries().some(entry => entry.type === 'compaction')).toBe(false);
  });

  it('uses the allowlisted settings in real compaction and branch-summary paths', async () => {
    await setupFixture();
    await writeJson(join(ensembleProjectDir, 'settings.json'), {
      compaction: { enabled: false, reserveTokens: 101, keepRecentTokens: 1 },
      branchSummary: { reserveTokens: 103, skipPrompt: false },
    });

    const agent = await PiConductorAgent.create(createOptions());
    agents.push(agent);
    const session = getSession(agent);
    const streamSimple = vi
      .spyOn(ModelRuntime.prototype, 'streamSimple')
      .mockImplementation(() => createSummaryStream('deterministic SDK summary'));

    for (let index = 0; index < 4; index += 1) {
      session.sessionManager.appendMessage({
        role: 'user',
        content: [{ type: 'text', text: `history user ${index} with enough context` }],
        timestamp: Date.now(),
      });
      session.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `history assistant ${index}` }],
        api: 'openai-completions',
        provider: 'fixture',
        model: 'fixture-model',
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: Date.now(),
      });
    }

    await session.compact('keep the fixture summary deterministic');
    expect(streamSimple).toHaveBeenCalled();
    expect(session.sessionManager.getEntries().some((entry) => entry.type === 'compaction')).toBe(
      true,
    );

    const branchAgent = await PiConductorAgent.create(createOptions());
    agents.push(branchAgent);
    const branchSession = getSession(branchAgent);
    const firstUserId = branchSession.sessionManager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'branch root request' }],
      timestamp: Date.now(),
    });
    branchSession.sessionManager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'branch root response' }],
      api: 'openai-completions',
      provider: 'fixture',
      model: 'fixture-model',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    });
    branchSession.sessionManager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'branch abandoned request' }],
      timestamp: Date.now(),
    });
    branchSession.sessionManager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'branch abandoned response' }],
      api: 'openai-completions',
      provider: 'fixture',
      model: 'fixture-model',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    });

    await branchSession.navigateTree(firstUserId, { summarize: true });
    expect(streamSimple).toHaveBeenCalled();
    expect(
      branchSession.sessionManager.getEntries().some((entry) => entry.type === 'branch_summary'),
    ).toBe(true);
  });
});

async function readProcessIds(path: string): Promise<number[]> {
  const content = await readFile(path, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  return content
    .split(/\s+/)
    .filter(Boolean)
    .map((pid) => Number(pid));
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}
