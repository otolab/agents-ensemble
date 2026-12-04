import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const mocks = vi.hoisted(() => ({ getService: vi.fn(), judge: vi.fn() }));
vi.mock('@gotgenes/pi-permission-system', () => ({ getPermissionsService: mocks.getService }));
vi.mock('./judge.js', async (original) => ({ ...(await original<typeof import('./judge.js')>()), judgeModelOperation: mocks.judge }));
import modelJudgeExtension from './extension.js';

function fixture() {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const events = new Map<string, (...args: any[]) => unknown>();
  let authorize: ((details: unknown) => Promise<unknown>) | undefined;
  const dispose = vi.fn();
  const service = { registerAuthorizer: vi.fn((_name, handler) => { authorize = handler; return dispose; }) };
  mocks.getService.mockReturnValue(service);
  const pi = { on: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, handler),
    events: { on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler) } } as unknown as ExtensionAPI;
  modelJudgeExtension(pi);
  events.get('permissions:ready')!({ sessionId: 'session' });
  return { handlers, events, service, dispose, authorize: (details: unknown) => authorize!(details) };
}

describe('model judge extension input admission', () => {
  let root = '';
  beforeEach(async () => {
    mocks.getService.mockReset(); mocks.judge.mockReset();
    Reflect.deleteProperty(globalThis, Symbol.for('@agents-ensemble/model-judge-observations/v1'));
    root = await mkdtemp(join(tmpdir(), 'judge-extension-unit-'));
    const dir = join(root, 'extensions/ensemble-model-judge');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture' }));
    vi.stubEnv('PI_CODING_AGENT_DIR', root);
    mocks.judge.mockResolvedValue({ outcome: 'allow' });
  });
  afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

  it('defers without calling a model when branch tool-result data cannot be represented', async () => {
    const f = fixture();
    const toJSON = vi.fn(() => ({ safe: true }));
    const branch = [
      { type: 'message', message: { role: 'user', content: 'fixture' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call', name: 'write', arguments: { path: 'marker' } }] } },
      { type: 'message', message: { role: 'toolResult', toolName: 'read', toolCallId: 'previous', content: [{ type: 'text', text: 'untrusted result' }], details: { toJSON } } },
    ];
    f.handlers.get('tool_call')!({ toolCallId: 'call', toolName: 'write', input: { path: 'marker' } }, {
      sessionManager: { getBranch: () => branch }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {},
    });
    expect(await f.authorize({ toolCallId: 'call' })).toEqual({ kind: 'defer' });
    expect(mocks.judge).not.toHaveBeenCalled();
    expect(toJSON).not.toHaveBeenCalled();
    const ordinary = [branch[0], { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'normal', name: 'write', arguments: { path: 'marker' } }] } }];
    f.handlers.get('tool_call')!({ toolCallId: 'normal', toolName: 'write', input: { path: 'marker' } }, {
      sessionManager: { getBranch: () => ordinary }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {},
    });
    expect(await f.authorize({ toolCallId: 'normal' })).toEqual({ kind: 'allow' });
    expect(mocks.judge).toHaveBeenCalledTimes(1);
  });

  it('defers without a model request when the live branch cannot be read', async () => {
    const f = fixture();
    expect(() => f.handlers.get('tool_call')!({ toolCallId: 'unreadable', toolName: 'write', input: { path: 'marker' } }, {
      sessionManager: { getBranch: () => { throw new Error('branch unavailable'); } }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {},
    })).not.toThrow();
    expect(await f.authorize({ toolCallId: 'unreadable' })).toEqual({ kind: 'defer' });
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it('registers repeated ready announcements only once per service and defers forwarded asks', async () => {
    const f = fixture();
    f.events.get('permissions:ready')!({ sessionId: 'session' });
    expect(f.service.registerAuthorizer).toHaveBeenCalledTimes(1);
    expect(await f.authorize({ toolCallId: 'call', forwarding: { requesterSessionId: 'child' } })).toEqual({ kind: 'defer' });
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it('registers each distinct service once and disposes only successful owned registrations', () => {
    const f = fixture();
    const disposeNew = vi.fn();
    const newService = { registerAuthorizer: vi.fn(() => disposeNew) };
    mocks.getService.mockReturnValue(newService);
    f.events.get('permissions:ready')!({ sessionId: 'new-generation' });
    f.events.get('permissions:ready')!({ sessionId: 'new-generation' });
    expect(f.service.registerAuthorizer).toHaveBeenCalledTimes(1);
    expect(newService.registerAuthorizer).toHaveBeenCalledTimes(1);
    f.handlers.get('session_shutdown')!();
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(disposeNew).toHaveBeenCalledTimes(1);
  });

  it('latches a failed registration, notifies and blocks until shutdown without touching foreign links', () => {
    const f = fixture();
    const other = vi.fn();
    const occupied = { registerAuthorizer: vi.fn(() => { throw new Error('duplicate'); }), foreignDispose: other };
    mocks.getService.mockReturnValue(occupied);
    expect(() => f.events.get('permissions:ready')!({ sessionId: 'occupied' })).not.toThrow();
    f.events.get('permissions:ready')!({ sessionId: 'occupied' });
    expect(occupied.registerAuthorizer).toHaveBeenCalledTimes(1);
    const replacement = { registerAuthorizer: vi.fn(() => vi.fn()) };
    mocks.getService.mockReturnValue(replacement);
    f.events.get('permissions:ready')!({ sessionId: 'occupied' });
    expect(replacement.registerAuthorizer).not.toHaveBeenCalled();
    f.events.get('permissions:ready')!({ sessionId: 'other-generation' });
    expect(replacement.registerAuthorizer).toHaveBeenCalledTimes(1);
    mocks.getService.mockReturnValue(occupied);
    f.events.get('permissions:ready')!({ sessionId: 'same-service-other-session' });
    const notify = vi.fn();
    const ctx = { sessionManager: { getSessionId: () => 'occupied' }, ui: { notify } };
    f.handlers.get('before_agent_start')!({}, ctx);
    f.handlers.get('before_agent_start')!({}, ctx);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.stringMatching(/connection failed.*restart the worker/i), 'error');
    for (const toolName of ['bash', 'edit', 'write']) {
      expect(f.handlers.get('tool_call')!({ toolName }, ctx)).toMatchObject({ block: true, reason: expect.stringMatching(/connection failed.*restart the worker/i) });
    }
    expect(f.handlers.get('tool_call')!({ toolName: 'write' }, { sessionManager: { getSessionId: () => 'same-service-other-session' } })).toMatchObject({ block: true });
    expect(f.handlers.get('tool_call')!({ toolName: 'write' }, { sessionManager: { getSessionId: () => { throw new Error('unknown'); } } })).toMatchObject({ block: true });
    expect(f.handlers.get('tool_call')!({ toolCallId: 'normal', toolName: 'write', input: {} }, {
      sessionManager: { getSessionId: () => 'other-generation', getBranch: () => [] }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {},
    })).toBeUndefined();
    f.handlers.get('session_shutdown')!();
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it('notifies when the first failed ready arrives after before_agent_start', () => {
    const f = fixture(); const notify = vi.fn();
    f.handlers.get('before_agent_start')!({}, { sessionManager: { getSessionId: () => 'late' }, ui: { notify } });
    const occupied = { registerAuthorizer: vi.fn(() => { throw new Error('duplicate'); }) };
    mocks.getService.mockReturnValue(occupied);
    f.events.get('permissions:ready')!({ sessionId: 'late' });
    expect(notify).toHaveBeenCalledOnce();
    expect(f.handlers.get('tool_call')!({}, { sessionManager: { getSessionId: () => 'late' } })).toMatchObject({ block: true });
  });
});
