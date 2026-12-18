import { afterEach, describe, expect, it, vi } from 'vitest';

const {
  mockSend,
  mockWait,
  mockCreate,
  mockResume,
  mockEnsureCursorSdkProxy,
  mockEnsureCursorSdkRipgrepPath,
} = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockWait: vi.fn(),
  mockCreate: vi.fn(),
  mockResume: vi.fn(),
  mockEnsureCursorSdkProxy: vi.fn(),
  mockEnsureCursorSdkRipgrepPath: vi.fn(),
}));

vi.mock('@cursor/sdk', () => ({
  Agent: {
    create: mockCreate,
    resume: mockResume,
  },
  AuthenticationError: class AuthenticationError extends Error {
    readonly code = 'unauthenticated';
    constructor(message: string) {
      super(message);
      this.name = 'AuthenticationError';
    }
  },
  CursorAgentError: class CursorAgentError extends Error {
    readonly isRetryable = false;
    constructor(message: string) {
      super(message);
      this.name = 'CursorAgentError';
    }
  },
}));

vi.mock('./configure-cursor-sdk-env.js', () => ({
  ensureCursorSdkProxy: mockEnsureCursorSdkProxy,
  ensureCursorSdkRipgrepPath: mockEnsureCursorSdkRipgrepPath,
}));

import { AuthenticationError } from '@cursor/sdk';
import { CursorSdkConductorAgent } from './cursor-sdk-conductor-agent.js';

// Explicitly tracks the Cursor SDK 1.0.27 built-in coding/change tools. Keep
// `mcp` out of this list so harness custom tools and configured MCP servers
// remain available when profile.conductor.builtinTools is false.
const EXPECTED_CURSOR_CODING_TOOLS = [
  'shell',
  'read',
  'edit',
  'write',
  'grep',
  'glob',
  'ls',
  'delete',
  'readLints',
  'semSearch',
  'applyAgentDiff',
  'task',
] as const;

describe('CursorSdkConductorAgent.send', () => {
  afterEach(() => {
    mockSend.mockReset();
    mockWait.mockReset();
    mockCreate.mockReset();
    mockResume.mockReset();
    mockEnsureCursorSdkProxy.mockReset();
    mockEnsureCursorSdkRipgrepPath.mockReset();
  });

  it('uses default model id when modelId is omitted', async () => {
    const original = process.env.CONDUCTOR_MODEL_ID;
    delete process.env.CONDUCTOR_MODEL_ID;
    mockCreate.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });

    try {
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { id: 'default' },
        }),
      );
      expect(mockCreate.mock.calls[0]?.[0]).not.toHaveProperty('systemPrompt');
      expect(mockCreate.mock.calls[0]?.[0]).not.toHaveProperty('disallowedTools');
      expect(mockEnsureCursorSdkProxy.mock.invocationCallOrder[0]).toBeLessThan(
        mockCreate.mock.invocationCallOrder[0],
      );
      expect(
        mockEnsureCursorSdkRipgrepPath.mock.invocationCallOrder[0],
      ).toBeLessThan(mockCreate.mock.invocationCallOrder[0]);
    } finally {
      await conductor.close();
      if (original === undefined) {
        delete process.env.CONDUCTOR_MODEL_ID;
      } else {
        process.env.CONDUCTOR_MODEL_ID = original;
      }
    }
  });

  it('denies Cursor coding tools but preserves custom tools and MCP when false', async () => {
    const mcpServers = {
      docs: {
        type: 'http' as const,
        url: 'https://example.test/mcp',
      },
    };
    const customTools = {
      prompt_worker: {
        name: 'prompt_worker',
        description: 'Dispatch to a worker',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({
          content: [{ type: 'text' as const, text: 'dispatched' }],
        }),
      },
    };
    mockCreate.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'system prompt',
      builtinTools: false,
      mcpServers,
      customTools,
    });

    try {
      const agentOptions = mockCreate.mock.calls[0]?.[0];
      expect(agentOptions?.disallowedTools).toEqual(
        EXPECTED_CURSOR_CODING_TOOLS,
      );
      expect(agentOptions?.disallowedTools).not.toContain('mcp');
      expect(agentOptions?.mcpServers).toEqual(mcpServers);
      expect(agentOptions?.local?.customTools).toEqual({
        prompt_worker: expect.objectContaining({
          description: 'Dispatch to a worker',
          inputSchema: { type: 'object', properties: {} },
          execute: expect.any(Function),
        }),
      });
    } finally {
      await conductor.close();
    }
  });

  it('keeps only supplied custom tools when the doctor disables built-in tools', async () => {
    mockCreate.mockResolvedValue({
      agentId: 'doctor-agent',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });
    const customTools = {
      doctor_read_config: {
        name: 'doctor_read_config',
        description: 'Read allowlisted settings',
        inputSchema: { type: 'object', properties: {} },
        execute: vi.fn(),
      },
      doctor_write_config: {
        name: 'doctor_write_config',
        description: 'Write one approved setting',
        inputSchema: { type: 'object', properties: {} },
        execute: vi.fn(),
      },
    };

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'doctor system',
      builtinTools: false,
      customTools,
    });

    try {
      const agentOptions = mockCreate.mock.calls[0]?.[0];
      expect(agentOptions?.disallowedTools).toEqual(
        EXPECTED_CURSOR_CODING_TOOLS,
      );
      expect(agentOptions).not.toHaveProperty('mcpServers');
      expect(
        Object.keys(agentOptions?.local?.customTools ?? {}),
      ).toEqual(['doctor_read_config', 'doctor_write_config']);
    } finally {
      await conductor.close();
    }
  });

  it('forwards inline MCP servers to Agent.create', async () => {
    const mcpServers = {
      docs: {
        type: 'http' as const,
        url: 'https://example.test/mcp',
      },
    };
    mockCreate.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'system prompt',
      mcpServers,
    });

    try {
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ mcpServers }),
      );
    } finally {
      await conductor.close();
    }
  });

  it('forwards inline MCP servers to Agent.resume', async () => {
    const mcpServers = {
      shell: {
        type: 'stdio' as const,
        command: 'mcp-server',
      },
    };
    mockResume.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });

    const conductor = await CursorSdkConductorAgent.resume('agent-1', {
      cwd: '/repo',
      systemPrompt: 'system prompt',
      mcpServers,
    });

    try {
      expect(mockResume).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ mcpServers }),
      );
    } finally {
      await conductor.close();
    }
  });

  it('forwards tool start and completion to callbacks', async () => {
    const onToolCallStarted = vi.fn();
    const onToolCallCompleted = vi.fn();
    mockCreate.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });
    mockSend.mockImplementation(async (_prompt, options) => {
      mockWait.mockImplementation(async () => {
        options?.onDelta?.({
          update: {
            type: 'tool-call-started',
            callId: 'call-1',
            toolCall: { type: 'shell', args: { command: 'ls' } },
          },
        });
        options?.onDelta?.({
          update: { type: 'tool-call-completed', callId: 'call-1', toolCall: { type: 'shell', args: { command: 'ls' } } },
        });
        return {
          status: 'finished',
          result: 'done',
        };
      });
      return { id: 'run-1', wait: mockWait };
    });
    mockWait.mockResolvedValue({
      status: 'finished',
      result: 'done',
    });

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });

    try {
      await conductor.send('hello', { onToolCallStarted, onToolCallCompleted });
      expect(onToolCallCompleted).toHaveBeenCalledWith({ runId: 'run-1', tool: 'shell', callId: 'call-1' });

      expect(onToolCallStarted).toHaveBeenCalledWith({
        runId: 'run-1',
        tool: 'shell',
        callId: 'call-1',
      });
    } finally {
      await conductor.close();
    }
  });

  it('returns error result instead of throwing on AuthenticationError', async () => {
    mockCreate.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });
    mockSend.mockRejectedValue(new AuthenticationError('not logged in'));

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });

    try {
      const result = await conductor.send('hello');

      expect(result.status).toBe('error');
      expect(result.failureOutcome).toBeUndefined();
      expect(result.error?.message).toBe('not logged in');
    } finally {
      await conductor.close();
    }
  });

  it('ignores system prompt updates because the SDK has no system API', async () => {
    mockCreate.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });

    const conductor = await CursorSdkConductorAgent.create({
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });

    try {
      await conductor.setSystemPrompt('updated system prompt');
      expect(mockCreate).toHaveBeenCalledOnce();
    } finally {
      await conductor.close();
    }
  });

  it('initializes the SDK environment before Agent.resume', async () => {
    vi.resetModules();
    mockResume.mockResolvedValue({
      agentId: 'agent-1',
      send: mockSend,
      [Symbol.asyncDispose]: vi.fn(),
    });
    const { CursorSdkConductorAgent: IsolatedConductorAgent } = await import(
      './cursor-sdk-conductor-agent.js'
    );

    const conductor = await IsolatedConductorAgent.resume('agent-1', {
      cwd: '/repo',
      systemPrompt: 'system prompt',
    });

    try {
      expect(
        mockEnsureCursorSdkProxy.mock.invocationCallOrder[0],
      ).toBeLessThan(mockResume.mock.invocationCallOrder[0]);
      expect(
        mockEnsureCursorSdkRipgrepPath.mock.invocationCallOrder[0],
      ).toBeLessThan(mockResume.mock.invocationCallOrder[0]);
    } finally {
      await conductor.close();
    }
  });
});
