import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  AcpClient,
  AcpSessionConfigOptionError,
  terminateChildProcess,
} from './acp-client.js';
import { createInProcessStreamPair } from './testing/stream-pair.js';
import { startFakeAcpServer } from './testing/fake-acp-server.js';
import { SessionUsageTracker } from '../usage/session-usage-tracker.js';

describe('AcpClient', () => {
  it.each([
    {
      name: 'keeps explicit zero and non-zero cache counts',
      wireUsage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 123,
        cachedReadTokens: 0,
        cachedWriteTokens: 15,
        thoughtTokens: 4,
      },
      expectedUsage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 123,
        cacheReadTokens: 0,
        cacheWriteTokens: 15,
        reasoningTokens: 4,
      },
    },
    {
      name: 'keeps non-zero cache reads and explicit zero cache writes',
      wireUsage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 123,
        cachedReadTokens: 8,
        cachedWriteTokens: 0,
        thoughtTokens: 4,
      },
      expectedUsage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 123,
        cacheReadTokens: 8,
        cacheWriteTokens: 0,
        reasoningTokens: 4,
      },
    },
    {
      name: 'propagates reasoning-only thoughtTokens even when other counters are zero',
      wireUsage: {
        inputTokens: 0, outputTokens: 0, totalTokens: 0,
        cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 4,
      },
      expectedUsage: {
        inputTokens: 0, outputTokens: 0, totalTokens: 0,
        cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 4,
      },
    },
    {
      name: 'preserves validated Pi partial usage without arbitrary metadata',
      wireUsage: {
        inputTokens: 65, outputTokens: 10, totalTokens: 90,
        _meta: { piAcp: { usageComplete: false, measuredMessages: 1, unmeasuredMessages: 1, ignored: 'secret' }, unrelated: 'ignored' },
      },
      expectedUsage: {
        inputTokens: 65, outputTokens: 10, totalTokens: 90,
        piAcp: { usageComplete: false, measuredMessages: 1, unmeasuredMessages: 1 },
      },
    },
    {
      name: 'omits absent optional usage fields',
      wireUsage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
      },
      expectedUsage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
      },
    },
  ])('uses ACP v1 session/prompt and $name', async ({
    wireUsage,
    expectedUsage,
  }) => {
    const streams = createInProcessStreamPair();
    const initializeSpy = vi.fn();
    const promptSpy = vi.fn();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onInitialize: initializeSpy,
      onPrompt: (params) => {
        promptSpy(params);
        return { stopReason: 'end_turn', usage: wireUsage };
      },
    });

    const client = AcpClient.create({
      readable: streams.clientReadable,
      writable: streams.clientWritable,
    });

    await client.connect();
    const sessionId = await client.newSession('/tmp');
    const result = await client.prompt(sessionId, 'hello');

    expect(initializeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ protocolVersion: 1 }),
    );
    expect(promptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId,
        prompt: [{ type: 'text', text: 'hello' }],
      }),
    );
    expect(result.usage).toEqual(expectedUsage);

    const tracker = new SessionUsageTracker();
    const round = tracker.recordWorkerRound({
      name: 'codex',
      kind: 'implementer',
      prompt: 'hello',
      promptResult: result,
    });
    expect(round.usage).toMatchObject({ source: 'acp', ...expectedUsage });

    await client.close();
  });

  it.each([null, 'bad'])('retains invalid wire cache validity without adding it to recorded usage: %s', async (bad) => {
    const streams = createInProcessStreamPair();
    startFakeAcpServer({
      readable: streams.serverReadable, writable: streams.serverWritable,
      onPrompt: () => ({ stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 3, cachedReadTokens: bad as unknown as number } }),
    });
    const client = AcpClient.create({ readable: streams.clientReadable, writable: streams.clientWritable });
    await client.connect();
    const session = await client.newSession('/tmp');
    const result = await client.prompt(session, 'hello');
    expect(result.usage).toEqual({ inputTokens: 2, outputTokens: 3 });
    const tracker = new SessionUsageTracker();
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: result });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } } });
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: null, outputTokens: 4 });
    expect(tracker.getSessionSummary().byAgent.workers.a?.tokens).toMatchObject({ inputTokens: 3, outputTokens: 4 });
    await client.close();
  });

  it.each([
    null, [], 'bad', {}, { piAcp: null }, { piAcp: [] },
    { piAcp: { usageComplete: true, measuredMessages: 1, unmeasuredMessages: 1 } },
    { piAcp: { usageComplete: false, measuredMessages: 0, unmeasuredMessages: 1 } },
    { piAcp: { usageComplete: false, measuredMessages: 1, unmeasuredMessages: -1 } },
    { piAcp: { usageComplete: false, measuredMessages: 1.5, unmeasuredMessages: 1 } },
    { piAcp: { usageComplete: false, measuredMessages: Number.MAX_SAFE_INTEGER + 1, unmeasuredMessages: 1 } },
    { piAcp: { usageComplete: false, measuredMessages: '1', unmeasuredMessages: 1 } },
    { piAcp: { usageComplete: false, measuredMessages: 1 } },
  ])('ignores malformed Pi metadata without changing numeric usage: %j', async (meta) => {
    const streams = createInProcessStreamPair();
    startFakeAcpServer({
      readable: streams.serverReadable, writable: streams.serverWritable,
      onPrompt: () => ({ stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 3, _meta: meta } }),
    });
    const client = AcpClient.create({ readable: streams.clientReadable, writable: streams.clientWritable });
    await client.connect();
    const session = await client.newSession('/tmp');
    const result = await client.prompt(session, 'hello');
    expect(result.usage).toEqual({ inputTokens: 2, outputTokens: 3 });
    await client.close();
  });

  it('force-kills and reaps a child that ignores SIGTERM', async () => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000);",
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    await once(child, 'spawn');
    await once(child.stdout!, 'data');

    await terminateChildProcess(child, {
      gracefulExitMs: 25,
      graceMs: 25,
      forceKillWaitMs: 1_000,
    });

    expect(child.signalCode).toBe('SIGKILL');
    expect(child.exitCode).toBeNull();
  });

  it('runs connect → newSession → prompt', async () => {
    const streams = createInProcessStreamPair();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onPrompt: ({ notify }) => {
        notify('session/update', {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'done' },
          },
        });
        return { stopReason: 'end_turn' };
      },
    });

    const client = AcpClient.create({
      readable: streams.clientReadable,
      writable: streams.clientWritable,
    });

    await client.connect();
    const sessionId = await client.newSession('/tmp');
    const updates: string[] = [];
    const result = await client.prompt(sessionId, 'hello', (update) => {
      const text = update.update?.content?.text;
      if (text) updates.push(text);
    });

    expect(sessionId).toMatch(/^fake-session-/);
    expect(result.stopReason).toBe('end_turn');
    expect(updates).toContain('done');

    await client.close();
  });

  it('passes preset session metadata to new and resumed ACP sessions', async () => {
    const streams = createInProcessStreamPair();
    const onNewSession = vi.fn();
    const onLoadSession = vi.fn();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onNewSession,
      onLoadSession,
    });
    const sessionMeta = {
      claudeCode: { options: { settings: { model: 'provider/opus' } } },
    };
    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      { sessionMeta },
    );

    await client.connect();
    const sessionId = await client.newSession('/tmp');
    await client.loadSession(sessionId, '/tmp');

    expect(onNewSession).toHaveBeenCalledWith(
      expect.objectContaining({ _meta: sessionMeta }),
    );
    expect(onLoadSession).toHaveBeenCalledWith(
      expect.objectContaining({ _meta: sessionMeta }),
    );
    await client.close();
  });

  it('advertises client capabilities metadata and applies config overrides after session/new', async () => {
    const streams = createInProcessStreamPair();
    const onInitialize = vi.fn();
    const onSetConfigOption = vi.fn();
    const sessionConfigOptions = [
      {
        id: 'model',
        type: 'select',
        currentValue: 'provider/old',
        options: [
          { value: 'provider/old', name: 'Old' },
          { value: 'provider/new', name: 'New' },
        ],
      },
      {
        id: 'effort',
        type: 'select',
        currentValue: 'low',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
      },
    ];
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onInitialize,
      onSetConfigOption,
      sessionConfigOptions,
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      {
        authenticate: { kind: 'skip' },
        clientCapabilitiesMeta: { parameterizedModelPicker: true },
        sessionConfigOptionOverrides: [
          { id: 'model', value: 'provider/new' },
          { id: 'effort', value: 'high' },
        ],
      },
    );

    await client.connect();
    const sessionId = await client.newSession('/tmp');

    expect(onInitialize).toHaveBeenCalledWith(
      expect.objectContaining({
        clientCapabilities: expect.objectContaining({
          _meta: { parameterizedModelPicker: true },
        }),
      }),
    );
    expect(onSetConfigOption.mock.calls).toEqual([
      [{ sessionId, configId: 'model', value: 'provider/new' }],
      [{ sessionId, configId: 'effort', value: 'high' }],
    ]);

    await client.close();
  });

  it('applies advertised config overrides after session/load', async () => {
    const streams = createInProcessStreamPair();
    const onLoadSession = vi.fn();
    const onSetConfigOption = vi.fn();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      initialSessions: ['resume-session'],
      onLoadSession,
      onSetConfigOption,
      sessionConfigOptions: [
        {
          id: 'thought_level',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      {
        authenticate: { kind: 'skip' },
        sessionConfigOptionOverrides: [
          { id: 'thought_level', value: 'high' },
        ],
      },
    );

    await client.connect();
    await client.loadSession('resume-session', '/tmp');

    expect(onLoadSession).toHaveBeenCalledOnce();
    expect(onSetConfigOption).toHaveBeenCalledWith({
      sessionId: 'resume-session',
      configId: 'thought_level',
      value: 'high',
    });

    await client.close();
  });

  it('sets an advertised value when the adapter currentValue is outside the selectable options', async () => {
    const streams = createInProcessStreamPair();
    const onSetConfigOption = vi.fn();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onSetConfigOption,
      sessionConfigOptions: [
        {
          id: 'model',
          type: 'select',
          currentValue: 'provider/hidden-model',
          options: [{ value: 'provider/catalog-model', name: 'Catalog model' }],
        },
      ],
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      {
        authenticate: { kind: 'skip' },
        sessionConfigOptionOverrides: [
          { id: 'model', value: 'provider/catalog-model' },
        ],
      },
    );

    await client.connect();
    await client.newSession('/tmp');

    expect(onSetConfigOption).toHaveBeenCalledWith({
      sessionId: 'fake-session-1',
      configId: 'model',
      value: 'provider/catalog-model',
    });

    await client.close();
  });

  it('fails before prompting when an ACP agent does not advertise the configured value', async () => {
    const streams = createInProcessStreamPair();
    const onPrompt = vi.fn();
    const onSetConfigOption = vi.fn();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onPrompt,
      onSetConfigOption,
      sessionConfigOptions: [
        {
          id: 'effort',
          type: 'select',
          currentValue: 'low',
          options: [{ value: 'low', name: 'Low' }],
        },
      ],
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      {
        authenticate: { kind: 'skip' },
        sessionConfigOptionOverrides: [{ id: 'effort', value: 'high' }],
      },
    );

    await client.connect();
    await expect(client.newSession('/tmp')).rejects.toThrow(
      /does not advertise "high" for session config option "effort"/,
    );
    expect(onSetConfigOption).not.toHaveBeenCalled();
    expect(onPrompt).not.toHaveBeenCalled();

    await client.close();
  });

  it('retains a session/new ID when config setup fails and a later process can load it', async () => {
    const firstStreams = createInProcessStreamPair();
    startFakeAcpServer({
      readable: firstStreams.serverReadable,
      writable: firstStreams.serverWritable,
      sessionConfigOptions: [
        {
          id: 'effort',
          type: 'select',
          currentValue: 'low',
          options: [{ value: 'low', name: 'Low' }],
        },
      ],
    });
    const firstClient = AcpClient.create(
      {
        readable: firstStreams.clientReadable,
        writable: firstStreams.clientWritable,
      },
      {
        authenticate: { kind: 'skip' },
        sessionConfigOptionOverrides: [{ id: 'effort', value: 'high' }],
      },
    );
    await firstClient.connect();
    let issuedSessionId: string | undefined;
    try {
      await firstClient.newSession('/tmp');
      throw new Error('expected session config setup to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(AcpSessionConfigOptionError);
      issuedSessionId = (error as AcpSessionConfigOptionError).acpSessionId;
    }
    expect(issuedSessionId).toBe('fake-session-1');
    await firstClient.close();

    const loadStreams = createInProcessStreamPair();
    const onLoadSession = vi.fn();
    startFakeAcpServer({
      readable: loadStreams.serverReadable,
      writable: loadStreams.serverWritable,
      initialSessions: [issuedSessionId!],
      onLoadSession,
    });
    const loadClient = AcpClient.create({
      readable: loadStreams.clientReadable,
      writable: loadStreams.clientWritable,
    }, { authenticate: { kind: 'skip' } });
    await loadClient.connect();
    await loadClient.loadSession(issuedSessionId!, '/tmp');

    expect(onLoadSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'fake-session-1' }),
    );
    await loadClient.close();
  });

  it('fails when the setter response does not confirm the requested current value', async () => {
    const streams = createInProcessStreamPair();
    const onSetConfigOption = vi.fn();
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      sessionConfigOptions: [
        {
          id: 'thought_level',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'medium', name: 'Medium' },
            { value: 'low', name: 'Low' },
          ],
        },
      ],
      onSetConfigOption: ({ configId }) => {
        onSetConfigOption(configId);
        return [
          {
            id: configId,
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'medium', name: 'Medium' },
              { value: 'low', name: 'Low' },
            ],
          },
        ];
      },
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      {
        authenticate: { kind: 'skip' },
        sessionConfigOptionOverrides: [
          { id: 'thought_level', value: 'low' },
        ],
      },
    );

    await client.connect();
    await expect(client.newSession('/tmp')).rejects.toThrow(
      /reported currentValue "medium" instead of "low"/,
    );
    expect(onSetConfigOption).toHaveBeenCalledOnce();

    await client.close();
  });

  it('skips authenticate when strategy is skip', async () => {
    const streams = createInProcessStreamPair();
    const authenticateSpy = vi.fn();

    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onAuthenticate: authenticateSpy,
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      { authenticate: { kind: 'skip' } },
    );

    await client.connect();
    const sessionId = await client.newSession('/tmp');
    expect(sessionId).toMatch(/^fake-session-/);
    expect(authenticateSpy).not.toHaveBeenCalled();

    await client.close();
  });

  it('uses preset-specific authenticate methodId', async () => {
    const streams = createInProcessStreamPair();
    const authenticateSpy = vi.fn();

    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onAuthenticate: authenticateSpy,
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      { authenticate: { kind: 'method', methodId: 'chat-gpt' } },
    );

    await client.connect();
    expect(authenticateSpy).toHaveBeenCalledWith('chat-gpt');

    await client.close();
  });

  it('responds to session/request_permission', async () => {
    const streams = createInProcessStreamPair();
    const permissionHandler = vi.fn().mockResolvedValue({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });

    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      requestPermissionOnPrompt: true,
    });

    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      { permissionHandler },
    );

    await client.connect();
    const sessionId = await client.newSession('/tmp');
    const result = await client.prompt(sessionId, 'run tool');

    expect(result.stopReason).toBe('end_turn');
    expect(permissionHandler).toHaveBeenCalledOnce();

    await client.close();
  });

  it('cancels permission requests when no handler is configured', async () => {
    const streams = createInProcessStreamPair();
    let response: unknown;
    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      requestPermissionOnPrompt: true,
      onPermissionResponse: (decision) => { response = decision; },
    });
    const client = AcpClient.create({ readable: streams.clientReadable, writable: streams.clientWritable });
    try {
      await client.connect();
      const sessionId = await client.newSession('/tmp');
      await client.prompt(sessionId, 'run tool');
      expect(response).toEqual({ outcome: { outcome: 'cancelled' } });
    } finally {
      await client.close();
    }
  });

  it('propagates permission response write failures to the caller', async () => {
    const streams = createInProcessStreamPair();
    const client = AcpClient.create(
      {
        readable: streams.clientReadable,
        writable: streams.clientWritable,
      },
      {
        permissionHandler: vi.fn().mockResolvedValue({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        }),
      },
    );
    const error = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });

    streams.clientWritable.destroy(error);

    await expect(
      client.handleRequest({
        jsonrpc: '2.0',
        id: 'permission-1',
        method: 'session/request_permission',
        params: { toolName: 'shell' },
      }),
    ).rejects.toThrow('write EPIPE');
  });

  it('cancels an in-flight prompt via session/cancel', async () => {
    const streams = createInProcessStreamPair();
    let releasePrompt: (() => void) | undefined;

    startFakeAcpServer({
      readable: streams.serverReadable,
      writable: streams.serverWritable,
      onPrompt: () =>
        new Promise((resolve) => {
          releasePrompt = () => resolve({ stopReason: 'end_turn' });
        }),
    });

    const client = AcpClient.create({
      readable: streams.clientReadable,
      writable: streams.clientWritable,
    });

    await client.connect();
    const sessionId = await client.newSession('/tmp');

    const promptPromise = client.prompt(sessionId, 'slow task');
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.cancelSession(sessionId);

    const result = await promptPromise;
    expect(result.stopReason).toBe('cancelled');
    expect(releasePrompt).toBeDefined();

    await client.close();
  });
});
