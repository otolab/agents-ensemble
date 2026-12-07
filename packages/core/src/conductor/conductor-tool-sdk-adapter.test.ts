import { describe, expect, it, vi } from 'vitest';
import { ConductorToolRegistry } from './conductor-tool.js';
import { toSdkCustomTools } from './conductor-tool-sdk-adapter.js';

describe('toSdkCustomTools', () => {
  it('converts a registry without leaking the backend-neutral name field', async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
    }));
    const inputSchema = { type: 'object', properties: {} };
    const registry = new ConductorToolRegistry().register({
      name: 'demo',
      description: 'Demo tool',
      inputSchema,
      execute,
    });

    const tools = toSdkCustomTools(registry);

    expect(tools).toEqual({
      demo: {
        description: 'Demo tool',
        inputSchema,
        execute: expect.any(Function),
      },
    });
    // The Cursor context is not a Pi cancellation signal.
    await expect(tools.demo.execute({}, { sessionId: 'test' } as never)).resolves.toEqual({
      content: [{ type: 'text', text: 'ok' }],
    });
    expect(execute).toHaveBeenCalledWith({});
  });
});
