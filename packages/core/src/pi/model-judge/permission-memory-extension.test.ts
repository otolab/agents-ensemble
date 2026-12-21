import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const mocks = vi.hoisted(() => ({ service: vi.fn() }));
vi.mock('@gotgenes/pi-permission-system', () => ({ getPermissionsService: mocks.service }));
import modelJudgeExtension from './extension.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const reply = (value: unknown) => ({ stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(value) }] });
const verdict = { risk_level: 'medium', user_authorization: 'high', rationale: 'Fixture only.', outcome: 'allow' };

describe('permission memory through the authorizer', () => {
  let root = '';
  afterEach(async () => { vi.unstubAllEnvs(); if (root) await rm(root, { recursive: true, force: true }); root = ''; });
  it('carries permission across dispatches, suppresses pending updates and applies a cancellation', async () => {
    root = await mkdtemp(join(tmpdir(), 'memory-link-'));
    await mkdir(join(root, 'extensions/ensemble-model-judge'), { recursive: true });
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'fixture', model: 'fixture' }));
    vi.stubEnv('PI_CODING_AGENT_DIR', root);
    const handlers = new Map<string, Function>(); const events = new Map<string, Function>();
    let authorize!: Function;
    mocks.service.mockReturnValue({ registerAuthorizer: (_name: string, fn: Function) => { authorize = fn; return () => {}; } });
    const requests: any[] = [];
    let finishCancel!: (value: unknown) => void;
    const registry = {
      find: () => ({}),
      streamSimple: (_model: unknown, request: any) => {
        requests.push(request);
        if (request.systemPrompt.startsWith('Update a memory')) {
          const data = JSON.parse(request.messages[0].content);
          if (data.dispatch === 'revoke') return { result: () => new Promise((resolve) => { finishCancel = resolve; }) };
          return { result: async () => reply({ permissions: data.dispatch === 'grant' ? 'push repo' : data.previous }) };
        }
        return { result: async () => reply(verdict) };
      },
    };
    const branch: any[] = [];
    const ctx: any = { sessionManager: { getSessionId: () => 'session', getBranch: () => branch }, cwd: '/work', modelRegistry: registry };
    const pi = { registerTool: vi.fn(), on: (name: string, fn: Function) => handlers.set(name, fn), events: { on: (name: string, fn: Function) => events.set(name, fn) } } as unknown as ExtensionAPI;
    modelJudgeExtension(pi); events.get('permissions:ready')!({ sessionId: 'session' });
    const dispatch = async (text: string) => {
      await handlers.get('input')!({ text, source: 'rpc' }, ctx);
      await handlers.get('before_agent_start')!({}, ctx);
      const user = { role: 'user', content: text, timestamp: 1 };
      await handlers.get('message_start')!({ message: user }, ctx);
      branch.push({ type: 'message', parentId: branch.length ? 'previous' : null, message: user });
    };
    const input = { path: '/work/file' };
    const judge = (id: string) => authorize({ requestId: 'bad', toolCallId: id, toolName: 'write', execution: { executionId: id, toolName: 'write', parent: { status: 'root' }, input: { status: 'available', payload: JSON.stringify(input) } } }, {}, { review: () => {} });
    const operation = async (id: string) => {
      branch.push({ type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id, name: 'write', arguments: input }] } });
      await handlers.get('tool_call')!({ toolCallId: id, toolName: 'write', input }, ctx);
      return judge(id);
    };
    await dispatch('bootstrap');
    await dispatch('grant'); await flush();
    branch.push({ type: 'message', message: { role: 'toolResult', content: 'INJECTED TOOL OUTPUT' } });
    branch.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'INJECTED ASSISTANT' }] } });
    await dispatch('next'); await flush();
    expect(await operation('one')).toEqual({ kind: 'allow' });
    const judge1 = requests.at(-1).systemPrompt as string;
    expect(judge1).toContain('Session permission memory'); expect(judge1).toContain('push repo');
    expect(judge1).toContain('actual target, data, destination, and side effects');
    expect(JSON.stringify(requests.filter((r) => r.systemPrompt.startsWith('Update a memory')))).not.toContain('INJECTED');
    await handlers.get('input')!({ text: 'future', source: 'rpc', streamingBehavior: 'steer' }, ctx);
    expect(await judge('one')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('Session permission memory');
    const future = { role: 'user', content: 'future', timestamp: 1 };
    await handlers.get('message_start')!({ message: future }, ctx);
    branch.push({ type: 'message', parentId: 'previous', message: future });
    await flush();
    expect(await judge('one')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('Session permission memory');
    await dispatch('revoke'); await flush();
    expect(await operation('two')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('Session permission memory');
    finishCancel(reply({ permissions: '' })); await flush();
    await dispatch('after'); await flush();
    expect(await operation('three')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('Session permission memory');
    await dispatch('grant'); await flush();
    expect(await operation('four')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).toContain('push repo');
    await handlers.get('session_tree')!({}, ctx);
    expect(await operation('five')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('Session permission memory');
    await dispatch('revoke'); await flush();
    await handlers.get('session_tree')!({}, ctx);
    finishCancel(reply({ permissions: 'stale permission' })); await flush();
    await dispatch('after-tree'); await flush();
    expect(await operation('six')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('stale permission');
    handlers.get('session_shutdown')!();
    events.get('permissions:ready')!({ sessionId: 'session' });
    await dispatch('after-resume'); await flush();
    expect(await operation('seven')).toEqual({ kind: 'allow' });
    expect(requests.at(-1).systemPrompt).not.toContain('Session permission memory');
    handlers.get('session_shutdown')!();
  });
});
