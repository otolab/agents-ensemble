import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const mocks = vi.hoisted(() => ({ getService: vi.fn(), judge: vi.fn() }));
vi.mock('@gotgenes/pi-permission-system', () => ({ getPermissionsService: mocks.getService }));
vi.mock('./judge.js', async (original) => ({ ...(await original<typeof import('./judge.js')>()), judgeBuiltinOperation: mocks.judge }));
import modelJudgeExtension from './extension.js';

function fixture() {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const events = new Map<string, (...args: any[]) => unknown>();
  let authorize: ((details: unknown, query: unknown, log: { review: (event: string) => void }) => Promise<unknown>) | undefined;
  const dispose = vi.fn();
  const review = vi.fn();
  const service = { registerAuthorizer: vi.fn((_name, handler) => { authorize = handler; return dispose; }) };
  mocks.getService.mockReturnValue(service);
  const snapshots = new Map<string, unknown>();
  let lastCtx: any;
  const branch: any[] = [{ type: 'message', parentId: null, message: { role: 'user', content: 'dispatch-secret' } }];
  const observeCtx = { sessionManager: { getSessionId: () => 'session', getBranch: () => branch }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal };
  const pi = { on: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, (...args: any[]) => {
    if (name === 'tool_call' && args[1]?.sessionManager?.getBranch) {
      const [event, ctx] = args;
      ctx.sessionManager.getSessionId ??= () => 'session';
      lastCtx = ctx;
      snapshots.set(event.toolCallId, { executionId: event.toolCallId, toolName: event.toolName,
        parent: event.parentToolCallId ? { status: 'known', executionId: event.parentToolCallId } : { status: 'root' },
        input: { status: 'available', payload: JSON.stringify(event.input) } });
    }
    if (name === 'tool_execution_end' && !args[1]) args[1] = lastCtx;
    return handler(...args);
  }), events: { on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler) } } as unknown as ExtensionAPI;
  modelJudgeExtension(pi);
  events.get('permissions:ready')!({ sessionId: 'session' });
  return { handlers, events, service, dispose, review, branch, observeCtx, authorize: (details: any) => authorize!({ toolName: 'write', execution: snapshots.get(details.toolCallId), ...details }, {}, { review }) };
}

function start(f: ReturnType<typeof fixture>, ctx: any) {
  ctx.sessionManager.getSessionId ??= () => 'session';
  return f.handlers.get('before_agent_start')!({}, ctx);
}

function observe(f: ReturnType<typeof fixture>, id = 'observed') {
  void start(f, f.observeCtx);
  const input = { path: 'operation-secret' };
  f.branch.push({ type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id, name: 'write', arguments: input }] } });
  f.handlers.get('tool_call')!({ toolCallId: id, toolName: 'write', input }, f.observeCtx);
}

describe('model judge extension input admission', () => {
  let root = '';
  beforeEach(async () => {
    delete process.env.ENSEMBLE_PI_JUDGE_CONFIG_JSON;
    mocks.getService.mockReset(); mocks.judge.mockReset();
    Reflect.deleteProperty(globalThis, Symbol.for('@agents-ensemble/model-judge-observations/v1'));
    root = await mkdtemp(join(tmpdir(), 'judge-extension-unit-'));
    const dir = join(root, 'extensions/ensemble-model-judge');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture' }));
    vi.stubEnv('PI_CODING_AGENT_DIR', root);
    mocks.judge.mockResolvedValue({ outcome: 'allow' });
  });
  afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

  it('judges a child after a parent defer and more than 120 seconds of human waiting', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'call child' } }] } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal };
    await f.handlers.get('before_agent_start')!({}, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'parent', toolName: 'codemode', input: { code: 'call child' } }, ctx);
    mocks.judge.mockResolvedValueOnce({ outcome: 'defer' });
    expect(await f.authorize({ toolCallId: 'parent', toolName: 'codemode' })).toEqual({ kind: 'defer' });
    vi.advanceTimersByTime(121_000);
    await f.handlers.get('tool_call')!({ toolCallId: 'child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } }, ctx);
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' }); // another gate
    expect(mocks.judge.mock.calls[1]![0]).toMatchObject({ dispatch: { content: 'dispatch' }, operation: { name: 'write', input: { path: 'file' } } });
    vi.advanceTimersByTime(120_000);
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls[3]![0].dispatch).toEqual({ status: 'unavailable' });
  });

  it('uses snapshot input and hook-time child dispatch rather than later branch or hook input', async () => {
    const f = fixture();
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'hook dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal };
    await start(f, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'hook' } }, ctx);
    branch.push({ type: 'message', message: { role: 'user', content: 'later dispatch' } });
    const execution = { executionId: 'child', toolName: 'write', parent: { status: 'known', executionId: 'parent' }, input: { status: 'available', payload: '{"path":"snapshot"}' } };
    expect(await f.authorize({ toolCallId: 'child', execution })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0]).toMatchObject({ dispatch: { content: 'hook dispatch' }, operation: { input: { path: 'snapshot' } } });
  });

  it('keeps only child dispatch across abort, and removes it on child end', async () => {
    const f = fixture();
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const controller = new AbortController();
    const ctx = { sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, signal: controller.signal };
    const event = { toolCallId: 'child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } };
    await start(f, ctx);
    await f.handlers.get('tool_call')!(event, ctx);
    controller.abort();
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ content: 'dispatch' });
    expect(mocks.judge.mock.calls.at(-1)![1]).not.toHaveProperty('signal');
    f.handlers.get('tool_execution_end')!({ toolCallId: 'child' }, ctx);
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ status: 'unavailable' });
  });

  it('rebinds a reused service at session switch and clears dispatch between runs and shutdown', async () => {
    const f = fixture(); let sessionId = 'session';
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'first dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch, getSessionId: () => sessionId }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal };
    const child = (id: string) => ({ toolCallId: id, parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } });
    await f.handlers.get('before_agent_start')!({}, ctx);
    await f.handlers.get('tool_call')!(child('old'), ctx);
    expect(await f.authorize({ toolCallId: 'old' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ content: 'first dispatch' });
    f.handlers.get('agent_end')!({}, ctx);
    branch[1]!.message!.content = 'next dispatch';
    await f.handlers.get('before_agent_start')!({}, ctx);
    expect(await f.authorize({ toolCallId: 'old' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ status: 'unavailable' });
    await f.handlers.get('tool_call')!(child('new'), ctx);
    expect(await f.authorize({ toolCallId: 'new' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ content: 'next dispatch' });
    sessionId = 'other';
    expect(await f.authorize({ toolCallId: 'new' })).toEqual({ kind: 'defer' });
    f.events.get('permissions:ready')!({ sessionId });
    expect(f.service.registerAuthorizer).toHaveBeenCalledTimes(1);
    await f.handlers.get('before_agent_start')!({}, ctx);
    expect(await f.authorize({ toolCallId: 'new' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ status: 'unavailable' });
    await f.handlers.get('tool_call')!(child('next-session'), ctx);
    expect(await f.authorize({ toolCallId: 'next-session' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ content: 'next dispatch' });
    f.handlers.get('session_shutdown')!();
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(await f.authorize({ toolCallId: 'next-session' })).toEqual({ kind: 'defer' });
  });

  it('defers invalid snapshots and detects parent mismatches without guessing IDs', async () => {
    const f = fixture(); observe(f);
    const rootSnapshot = { executionId: 'observed', toolName: 'write', parent: { status: 'root' }, input: { status: 'available', payload: JSON.stringify({ path: 'operation-secret' }) } };
    for (const execution of [undefined, { ...rootSnapshot, executionId: 'other' }, { ...rootSnapshot, toolName: 'bash' },
      { ...rootSnapshot, parent: { status: 'unavailable' } }, { ...rootSnapshot, parent: { status: 'known', executionId: 'missing' } },
      { ...rootSnapshot, input: { status: 'unavailable' } }, { ...rootSnapshot, input: { status: 'available', payload: '{' } },
      { ...rootSnapshot, input: { status: 'available', payload: 'x'.repeat(32_769) } },
      { ...rootSnapshot, input: { status: 'available', payload: '{"path":"different"}' } }]) {
      expect(await f.authorize({ toolCallId: 'observed', execution })).toEqual({ kind: 'defer' });
    }
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it('does not clear a rebound session from a stale context end', async () => {
    const f = fixture();
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const context = () => ({ sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal });
    const old = context(); const current = context();
    await f.handlers.get('before_agent_start')!({}, old);
    await f.handlers.get('before_agent_start')!({}, current);
    await f.handlers.get('tool_call')!({ toolCallId: 'child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } }, current);
    f.handlers.get('tool_execution_end')!({ toolCallId: 'child' }, old);
    f.handlers.get('agent_end')!({}, old);
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ content: 'dispatch' });
  });

  it('blocks unbound and stale tool calls without replacing the current runner', async () => {
    const f = fixture();
    const branch = (dispatch: string) => [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: dispatch } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: dispatch === 'old dispatch' ? 'old-parent' : 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const context = (dispatch: string, cwd: string) => ({ sessionManager: { getBranch: () => branch(dispatch), getSessionId: () => 'session' }, cwd, modelRegistry: {}, signal: new AbortController().signal });
    const old = context('old dispatch', '/old'); const current = context('new dispatch', '/new');
    const child = { toolCallId: 'child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } };
    expect(await f.handlers.get('tool_call')!(child, old)).toMatchObject({ block: true });
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'defer' });
    await start(f, old);
    await start(f, current);
    expect(await f.handlers.get('tool_call')!(child, current)).toBeUndefined();
    expect(await f.handlers.get('tool_call')!({ ...child, toolCallId: 'stale' }, old)).toMatchObject({ block: true });
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0]).toMatchObject({ cwd: '/new', dispatch: { content: 'new dispatch' }, operation: { name: 'write', input: { path: 'file' } } });
    expect(mocks.judge.mock.calls.at(-1)![1].registry).toBe(current.modelRegistry);
  });

  it.each(['same', 'different'] as const)('blocks a notice-waiting hook after a %s-context run starts', async (mode) => {
    const f = fixture(); let resolve!: (answer: string) => void;
    const select = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'current dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const context = () => ({ sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, ui: { select }, signal: new AbortController().signal });
    const old = context(); const current = mode === 'same' ? old : context();
    await start(f, old);
    mocks.getService.mockReturnValueOnce({ registerAuthorizer: () => { throw new Error('duplicate'); } });
    f.events.get('permissions:ready')!({ sessionId: 'session' });
    await Promise.resolve();
    const event = { toolCallId: 'old-child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'old' } };
    const oldCall = f.handlers.get('tool_call')!(event, old) as Promise<unknown>;
    const nextRun = start(f, current) as Promise<unknown>;
    resolve('Acknowledge receipt');
    expect(await oldCall).toMatchObject({ block: true });
    await nextRun;
    expect(await f.handlers.get('tool_call')!({ ...event, toolCallId: 'new-child', input: { path: 'new' } }, current)).toBeUndefined();
    expect(await f.authorize({ toolCallId: 'new-child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0]).toMatchObject({ dispatch: { content: 'current dispatch' }, operation: { input: { path: 'new' } } });
    expect(mocks.judge.mock.calls.at(-1)![1].registry).toBe(current.modelRegistry);
  });

  it('sends unknown dispatch to the judge when the child cache is full', async () => {
    const f = fixture();
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal };
    await start(f, ctx);
    for (let i = 0; i <= 500; i++) await f.handlers.get('tool_call')!({ toolCallId: `child-${i}`, parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } }, ctx);
    expect(await f.authorize({ toolCallId: 'child-500' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ status: 'unavailable' });
    f.handlers.get('session_shutdown')!();
  });

  it('uses unknown dispatch for detected duplicate child hooks and after run cleanup', async () => {
    const f = fixture();
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'initial' } },
      { type: 'message', message: { role: 'user', content: 'dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: 'x' } }] } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch, getSessionId: () => 'session' }, cwd: '/work', modelRegistry: {}, signal: new AbortController().signal };
    const event = { toolCallId: 'child', parentToolCallId: 'parent', toolName: 'write', input: { path: 'file' } };
    await start(f, ctx);
    await f.handlers.get('tool_call')!(event, ctx);
    await f.handlers.get('tool_call')!(event, ctx);
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ status: 'unavailable' });
    f.handlers.get('agent_end')!({}, ctx);
    expect(await f.authorize({ toolCallId: 'child' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls.at(-1)![0].dispatch).toEqual({ status: 'unavailable' });
  });

  it('does not inspect unrelated tool-result data', async () => {
    const f = fixture();
    const toJSON = vi.fn(() => ({ safe: true }));
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'fixture' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call', name: 'write', arguments: { path: 'marker' } }] } },
      { type: 'message', message: { role: 'toolResult', toolName: 'read', toolCallId: 'previous', content: [{ type: 'text', text: 'untrusted result' }], details: { toJSON } } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {} };
    await start(f, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'call', toolName: 'write', input: { path: 'marker' } }, ctx);
    expect(await f.authorize({ toolCallId: 'call' })).toEqual({ kind: 'allow' });
    expect(mocks.judge).toHaveBeenCalledTimes(1);
    expect(toJSON).not.toHaveBeenCalled();
    const ordinary = [branch[0], { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'normal', name: 'write', arguments: { path: 'marker' } }] } }];
    const ordinaryCtx = { sessionManager: { getBranch: () => ordinary }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {} };
    await start(f, ordinaryCtx);
    await f.handlers.get('tool_call')!({ toolCallId: 'normal', toolName: 'write', input: { path: 'marker' } }, ordinaryCtx);
    expect(await f.authorize({ toolCallId: 'normal' })).toEqual({ kind: 'allow' });
    expect(mocks.judge).toHaveBeenCalledTimes(2);
  });

  it('judges the pre-call dispatch across compaction and defers unmatched evidence', async () => {
    const f = fixture();
    const input = { path: 'marker' };
    const user = { type: 'message', message: { role: 'user', content: 'dispatch before call' } };
    const call = { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'compacted', name: 'write', arguments: input }] } };
    const steer = { type: 'message', message: { role: 'user', content: 'steer after call' } };
    const branch = [{ type: 'message', parentId: null, message: { role: 'user', content: 'initial' } }, user, { type: 'compaction' }, call, steer];
    const ctx = { sessionManager: { getBranch: () => branch }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {} };
    await start(f, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'compacted', toolName: 'write', input }, ctx);
    expect(await f.authorize({ toolCallId: 'compacted' })).toEqual({ kind: 'allow' });
    expect(mocks.judge).toHaveBeenCalledOnce();
    expect(mocks.judge.mock.calls[0]![0].dispatch.content).toBe('dispatch before call');
    await f.handlers.get('tool_call')!({ toolCallId: 'missing-after-compaction', toolName: 'write', input }, ctx);
    expect(await f.authorize({ toolCallId: 'missing-after-compaction' })).toEqual({ kind: 'defer' });
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.observation_unavailable', expect.anything());
    expect(mocks.judge).toHaveBeenCalledOnce();
  });

  it('sends a short initial dispatch to the mock judge without the oversized startup body', async () => {
    const f = fixture();
    const input = { path: 'marker' };
    const secret = 'INITIAL-SECRET-' + 'x'.repeat(40_000);
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: [{ type: 'text', text: secret }] } },
      { type: 'compaction' },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'initial', name: 'write', arguments: input }] } },
    ];
    const ctx = { sessionManager: { getBranch: () => branch }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {} };
    await start(f, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'initial', toolName: 'write', input }, ctx);
    expect(await f.authorize({ toolCallId: 'initial' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls[0]![0].dispatch.content).toBe('The worker has just started and has not yet received a work instruction from the conductor. There is no dispatch authorizing this operation.');
    expect(JSON.stringify(mocks.judge.mock.calls[0]![0])).not.toContain('INITIAL-SECRET-');
  });

  it('matches parallel children to immutable inputs and rejects mismatched asks', async () => {
    const f = fixture(); const signal = new AbortController().signal;
    const parentInput = { code: 'x'.repeat(33000) };
    const branch = [
      { type: 'message', parentId: null, message: { role: 'user', content: 'dispatch' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: parentInput }] } },
      { type: 'compaction' },
      { type: 'message', message: { role: 'user', content: 'steer after parent' } },
      { type: 'compaction' },
    ];
    const ctx = { sessionManager: { getBranch: () => branch }, cwd: '/work', signal, modelRegistry: {} };
    await start(f, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'parent', toolName: 'codemode', input: parentInput }, ctx);
    const first = { path: 'first', content: 'one' }; const second = { path: 'second', content: 'two' };
    await f.handlers.get('tool_call')!({ toolCallId: 'parent/1', parentToolCallId: 'parent', toolName: 'write', input: first }, ctx);
    await f.handlers.get('tool_call')!({ toolCallId: 'parent/2', parentToolCallId: 'parent', toolName: 'write', input: second }, ctx);
    first.content = 'mutated';
    expect(await f.authorize({ toolCallId: 'parent/1', toolName: 'bash' })).toEqual({ kind: 'defer' });
    let resolveFirst!: (result: unknown) => void; let resolveSecond!: (result: unknown) => void;
    mocks.judge.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
    const a = f.authorize({ toolCallId: 'parent/1' }); const b = f.authorize({ toolCallId: 'parent/2' });
    resolveSecond({ outcome: 'deny', rationale: 'Request explicit permission.' }); resolveFirst({ outcome: 'allow' });
    expect(await a).toEqual({ kind: 'allow' }); expect(await b).toEqual({ kind: 'deny', reason: 'Request explicit permission.' });
    expect(mocks.judge.mock.calls[0]![0].dispatch.content).toBe('steer after parent');
    expect(mocks.judge.mock.calls[0]![0].operation.input).toEqual({ path: 'first', content: 'one' });
    expect(mocks.judge.mock.calls[1]![0].operation.input).toEqual({ path: 'second', content: 'two' });
    mocks.judge.mockResolvedValue({ outcome: 'allow' });
    expect(await f.authorize({ toolCallId: 'parent/1' })).toEqual({ kind: 'allow' }); // another gate
    f.handlers.get('tool_execution_end')!({ toolCallId: 'parent' });
    expect(await f.authorize({ toolCallId: 'parent/1' })).toEqual({ kind: 'allow' });
  });

  it('defers without a model request when the live branch cannot be read', async () => {
    const f = fixture();
    const ctx = { sessionManager: { getBranch: () => { throw new Error('branch unavailable'); } }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {} };
    await start(f, ctx);
    expect(() => f.handlers.get('tool_call')!({ toolCallId: 'unreadable', toolName: 'write', input: { path: 'marker' } }, ctx)).not.toThrow();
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

  it('logs fixed reasons for forwarding, missing observation, and unavailable configuration', async () => {
    const f = fixture();
    expect(await f.authorize({ forwarding: { requesterSessionId: 'secret' } })).toEqual({ kind: 'defer' });
    expect(await f.authorize({ toolCallId: 'missing' })).toEqual({ kind: 'defer' });
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), '{invalid');
    observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(f.review.mock.calls).toEqual([
      ['ensemble_model_judge.defer.forwarded', {}],
      ['ensemble_model_judge.defer.observation_unavailable', {}],
      ['ensemble_model_judge.defer.configuration_unavailable', {}],
    ]);
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it.each([
    'incomplete_input', 'input_too_large', 'model_unconfigured', 'model_unavailable',
    'invalid_configuration', 'model_failure', 'invalid_response', 'timeout', 'aborted',
  ])('logs the API defer reason %s without request data', async (reason) => {
    const f = fixture(); observe(f);
    mocks.judge.mockResolvedValue({ outcome: 'defer', reason });
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(f.review.mock.calls).toEqual([[`ensemble_model_judge.defer.${reason}`, { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) }]]);
  });

  it.each([
    [{ kind: 'non_stop', stopReason: 'length' }, 'non_stop.length'],
    [{ kind: 'tool_call', stopReason: 'stop' }, 'tool_call.stop'],
    [{ kind: 'invalid_verdict', stopReason: 'stop', failure: 'schema' }, 'invalid_verdict.stop'],
    [{ kind: 'non_stop', stopReason: 'stop-secret' }, 'unknown'],
    [{ kind: 'kind-secret', stopReason: 'stop' }, 'unknown'],
  ])('logs only allowlisted diagnostic %s', async (diagnostic, expected) => {
    const f = fixture(); observe(f);
    mocks.judge.mockImplementation(async (_input, _options, report) => {
      report(diagnostic);
      return { outcome: 'defer', reason: 'invalid_response' };
    });
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    const fields = { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) };
    expect(f.review.mock.calls).toEqual([
      ['ensemble_model_judge.defer.invalid_response', fields],
      [`ensemble_model_judge.invalid_response.${expected}`, fields],
      ...(expected === 'invalid_verdict.stop' ? [['ensemble_model_judge.invalid_verdict.stop.schema', fields]] : []),
    ]);
    expect(JSON.stringify(f.review.mock.calls)).not.toContain('secret');
  });

  it('logs a late diagnostic independently of execution end', async () => {
    const f = fixture(); observe(f);
    let finish!: () => void;
    mocks.judge.mockImplementation((_input, _options, report) => new Promise(resolve => {
      finish = () => { report({ kind: 'non_stop', stopReason: 'length' }); resolve({ outcome: 'defer', reason: 'invalid_response' }); };
    }));
    const pending = f.authorize({ toolCallId: 'observed' });
    f.handlers.get('tool_execution_end')!({ toolCallId: 'observed' }); finish();
    expect(await pending).toEqual({ kind: 'defer' });
    expect(f.review.mock.calls).toEqual([
      ['ensemble_model_judge.defer.invalid_response', { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) }],
      ['ensemble_model_judge.invalid_response.non_stop.length', { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) }],
    ]);
  });

  it('logs model defer and replaces unknown API reasons', async () => {
    const f = fixture(); observe(f);
    const requestId = 'perm-12345678-1234-1234-1234-123456789abc';
    mocks.judge.mockResolvedValueOnce({ outcome: 'defer', risk_level: 'high', user_authorization: 'low', rationale: 'Needs destination approval.' })
      .mockResolvedValueOnce({ outcome: 'defer', reason: 'untrusted-secret' });
    expect(await f.authorize({ toolCallId: 'observed', requestId })).toEqual({ kind: 'defer' });
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(f.review.mock.calls).toEqual([
      ['ensemble_model_judge.defer.model_deferred', { requestId, requestedOutputLimit: 1024, elapsedMs: expect.any(Number), rationale: 'Needs destination approval.' }],
      ['ensemble_model_judge.defer.unknown', { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) }],
    ]);
  });

  it('leaves execution cancellation to Pi even when a verdict arrives late', async () => {
    const f = fixture(); observe(f);
    let finish!: (value: unknown) => void;
    mocks.judge.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const pending = f.authorize({ toolCallId: 'observed' });
    f.handlers.get('tool_execution_end')!({ toolCallId: 'observed' });
    finish({ outcome: 'allow' });
    expect(await pending).toEqual({ kind: 'allow' });
    expect(f.review).not.toHaveBeenCalled();
  });

  it('keeps defer unchanged if review logging throws', async () => {
    const f = fixture(); f.review.mockImplementation(() => { throw new Error('log-secret'); });
    expect(await f.authorize({ toolCallId: 'missing' })).toEqual({ kind: 'defer' });
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.observation_unavailable', {});
    observe(f);
    mocks.judge.mockImplementation(async (_input, _options, report) => {
      report({ kind: 'non_stop', stopReason: 'length' });
      return { outcome: 'defer', reason: 'invalid_response' };
    });
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.invalid_response.non_stop.length', { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) });
    mocks.judge.mockResolvedValueOnce({ outcome: 'defer', risk_level: 'high', user_authorization: 'low', rationale: 'Needs destination approval.' });
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.model_deferred', { requestedOutputLimit: 1024, elapsedMs: expect.any(Number), rationale: 'Needs destination approval.' });
  });

  it.each(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])('passes configured reasoning %s to the builtin judge', async (reasoning) => {
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture', reasoning }));
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls[0][1]).toMatchObject({ reasoning });
  });

  it('omits reasoning from builtin judge options when not configured', async () => {
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls[0][1]).not.toHaveProperty('reasoning');
  });

  it('prefers env-injected judge config over config.json', async () => {
    vi.stubEnv('ENSEMBLE_PI_JUDGE_CONFIG_JSON', JSON.stringify({ provider: 'env-provider', model: 'env-model', reasoning: 'low' }));
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls[0][1]).toMatchObject({ provider: 'env-provider', model: 'env-model', reasoning: 'low' });
  });

  it('uses env-injected judge config when config.json is missing', async () => {
    await rm(join(root, 'extensions/ensemble-model-judge/config.json'));
    vi.stubEnv('ENSEMBLE_PI_JUDGE_CONFIG_JSON', JSON.stringify({ provider: 'env-provider', model: 'env-model' }));
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'allow' });
    expect(mocks.judge.mock.calls[0][1]).toMatchObject({ provider: 'env-provider', model: 'env-model' });
  });

  it('defers on invalid env-injected judge config without falling back to config.json', async () => {
    vi.stubEnv('ENSEMBLE_PI_JUDGE_CONFIG_JSON', JSON.stringify({ provider: 'only-provider' }));
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(mocks.judge).not.toHaveBeenCalled();
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.configuration_unavailable', {});
  });

  it.each([null, '', 'off', 'LOW', 0, true, {}, []])('rejects invalid configured reasoning %s as configuration_unavailable', async (reasoning) => {
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture', reasoning }));
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(mocks.judge).not.toHaveBeenCalled();
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.configuration_unavailable', {});
  });

  it.each([1, 32768])('accepts configured maxTokens %s', async (maxTokens) => {
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture', maxTokens }));
    const f = fixture(); observe(f);
    await f.authorize({ toolCallId: 'observed' });
    expect(mocks.judge.mock.calls[0][1]).toMatchObject({ maxTokens, timeoutMs: 15000 });
  });

  it.each([0, -1, 32769, 1.5, null, '1024'])('rejects invalid configured maxTokens %s', async (maxTokens) => {
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture', maxTokens }));
    const f = fixture(); observe(f);
    expect(await f.authorize({ toolCallId: 'observed' })).toEqual({ kind: 'defer' });
    expect(mocks.judge).not.toHaveBeenCalled();
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.configuration_unavailable', {});
  });

  it('keeps concurrent request IDs and safe numeric diagnostics together', async () => {
    const f = fixture(); observe(f, 'first'); observe(f, 'second');
    let finishFirst!: () => void;
    mocks.judge.mockImplementation((_input, _options, report, reportUsage) => {
      report({ kind: 'non_stop', stopReason: 'length' });
      reportUsage({ output: 88, reasoning: 0, secret: 'usage-secret' });
      return new Promise(resolve => { finishFirst = () => resolve({ outcome: 'defer', reason: 'invalid_response' }); });
    }).mockImplementationOnce((_input, _options, report, reportUsage) => {
      report({ kind: 'non_stop', stopReason: 'length' });
      reportUsage({ output: 22, reasoning: -1 });
      return new Promise(resolve => { finishFirst = () => resolve({ outcome: 'defer', reason: 'invalid_response' }); });
    });
    const firstId = 'perm-12345678-1234-1234-1234-123456789abc';
    const secondId = 'perm-abcdefab-1234-1234-1234-123456789abc';
    const first = f.authorize({ toolCallId: 'first', requestId: firstId });
    const finish = finishFirst;
    const second = f.authorize({ toolCallId: 'second', requestId: secondId });
    finishFirst(); await second; finish(); await first;
    const lines = f.review.mock.calls.filter(([event]) => event === 'ensemble_model_judge.invalid_response.non_stop.length');
    expect(lines).toEqual([
      [expect.any(String), { requestId: secondId, requestedOutputLimit: 1024, elapsedMs: expect.any(Number), usageOutput: 88, usageReasoning: 0 }],
      [expect.any(String), { requestId: firstId, requestedOutputLimit: 1024, elapsedMs: expect.any(Number), usageOutput: 22 }],
    ]);
    expect(JSON.stringify(lines)).not.toContain('usage-secret');
  });

  it('omits unsafe IDs and unsafe numeric details', async () => {
    const f = fixture(); observe(f);
    mocks.judge.mockImplementation(async (_input, _options, _report, reportUsage) => {
      reportUsage({ output: Infinity, reasoning: 1.1 });
      return { outcome: 'defer', reason: 'model_failure' };
    });
    await f.authorize({ toolCallId: 'observed', requestId: 'request-secret' });
    expect(f.review).toHaveBeenCalledWith('ensemble_model_judge.defer.model_failure', { requestedOutputLimit: 1024, elapsedMs: expect.any(Number) });
    expect(JSON.stringify(f.review.mock.calls)).not.toContain('secret');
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

  it('latches failure per service and deduplicates concurrent and acknowledged selects without touching foreign links', async () => {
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
    let resolve!: (answer: string | undefined) => void;
    const select = vi.fn(() => new Promise<string | undefined>((done) => { resolve = done; }));
    const ctx = { sessionManager: { getSessionId: () => 'occupied' }, ui: { select } };
    const first = f.handlers.get('before_agent_start')!({}, ctx) as Promise<void>;
    const second = f.handlers.get('before_agent_start')!({}, ctx) as Promise<void>;
    await Promise.resolve();
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(expect.stringMatching(/connection failed.*receipt.*does not.*authorize/i), ['Acknowledge receipt']);
    f.events.get('permissions:ready')!({ sessionId: 'occupied' });
    resolve('Acknowledge receipt');
    await Promise.all([first, second]);
    await f.handlers.get('before_agent_start')!({}, ctx);
    await f.handlers.get('before_agent_start')!({}, { sessionManager: { getSessionId: () => 'same-service-other-session' }, ui: { select } });
    expect(select).toHaveBeenCalledTimes(1);
    const otherCtx = { sessionManager: { getSessionId: () => 'other-generation', getBranch: () => [] }, cwd: '/work', signal: new AbortController().signal, modelRegistry: {} };
    await start(f, otherCtx);
    expect(await f.handlers.get('tool_call')!({ toolCallId: 'normal', toolName: 'write', input: {} }, otherCtx)).toBeUndefined();
    f.handlers.get('session_shutdown')!();
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it('does not execute a cancelled tool waiting for a late failure notice', async () => {
    const f = fixture(); let resolve!: (answer: string) => void;
    const select = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
    const controller = new AbortController();
    const ctx = { sessionManager: { getSessionId: () => 'late', getBranch: () => [] }, ui: { select }, signal: controller.signal, cwd: '/work', modelRegistry: {} };
    await f.handlers.get('before_agent_start')!({}, ctx);
    mocks.getService.mockReturnValue({ registerAuthorizer: () => { throw new Error('duplicate'); } });
    f.events.get('permissions:ready')!({ sessionId: 'late' });
    const call = f.handlers.get('tool_call')!({ toolCallId: 'late-call', toolName: 'write', input: {} }, ctx) as Promise<unknown>;
    await Promise.resolve(); controller.abort(); resolve('Acknowledge receipt');
    expect(await call).toMatchObject({ block: true, reason: expect.stringMatching(/cancelled/i) });
  });

  it('requests a late failure once and retries an unacknowledged cancellation on the next turn', async () => {
    const f = fixture(); const select = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce('Acknowledge receipt');
    const ctx = { sessionManager: { getSessionId: () => 'late' }, ui: { select } };
    await f.handlers.get('before_agent_start')!({}, ctx);
    const occupied = { registerAuthorizer: vi.fn(() => { throw new Error('duplicate'); }) };
    mocks.getService.mockReturnValue(occupied);
    f.events.get('permissions:ready')!({ sessionId: 'late' });
    f.events.get('permissions:ready')!({ sessionId: 'late' });
    await vi.waitFor(() => expect(select).toHaveBeenCalledTimes(1));
    await f.handlers.get('before_agent_start')!({}, ctx);
    expect(select).toHaveBeenCalledTimes(2);
    await f.handlers.get('before_agent_start')!({}, ctx);
    expect(select).toHaveBeenCalledTimes(2);
    expect(occupied.registerAuthorizer).toHaveBeenCalledOnce();
  });
});
