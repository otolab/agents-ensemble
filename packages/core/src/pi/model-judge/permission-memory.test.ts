import { describe, expect, it, vi } from 'vitest';
import type { ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent';
import { createPermissionMemory, memoryMatchesOperation, updatePermissionMemory } from './permission-memory.js';

const config = { provider: 'fixture', model: 'judge', timeoutMs: 1000, maxTokens: 1024 };
const message = (content: string) => ({ role: 'user' as const, content, timestamp: 1 });
const previous = { type: 'message', parentId: null, message: message('initial') } as SessionEntry;
const flush = () => new Promise((resolve) => setImmediate(resolve));
function fixture(handler: (request: any) => Promise<any>) {
  const streamSimple = vi.fn((_model, request) => ({ result: () => handler(request) }));
  const ctx = { modelRegistry: { find: () => ({}), streamSimple } } as unknown as ExtensionContext;
  return { ctx, streamSimple };
}
const answer = (permissions: string) => ({ stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify({ permissions }) }] });

describe('permission memory', () => {
  it('uses only dispatches, carries, narrows and revokes permission in order', async () => {
    const sent: any[] = [];
    const f = fixture(async (request) => {
      const data = JSON.parse(request.messages[0].content); sent.push(data);
      return answer(data.dispatch === 'grant' ? 'push repo' : data.dispatch === 'narrow' ? 'push branch' : data.dispatch === 'revoke' ? '' : data.previous);
    });
    const memory = createPermissionMemory();
    for (const dispatch of ['grant', 'unrelated', 'narrow', 'revoke']) {
      memory.input(dispatch); memory.receive(message(dispatch), [previous], f.ctx, config);
      await flush();
    }
    expect(sent).toEqual([
      { previous: '', dispatch: 'grant' }, { previous: 'push repo', dispatch: 'unrelated' },
      { previous: 'push repo', dispatch: 'narrow' }, { previous: 'push branch', dispatch: 'revoke' },
    ]);
    expect(memory.snapshot()).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain('assistant');
  });

  it('does not wait, and never revives a failed update in a later one', async () => {
    let finish!: (value: any) => void;
    const sent: any[] = [];
    const f = fixture(async (request) => {
      const data = JSON.parse(request.messages[0].content); sent.push(data);
      if (data.dispatch === 'cancel') return new Promise((resolve) => { finish = resolve; });
      return answer(data.dispatch === 'grant' ? 'push repo' : data.previous);
    });
    const m = createPermissionMemory();
    m.input('grant'); m.receive(message('grant'), [previous], f.ctx, config); await flush();
    expect(m.snapshot()?.text).toBe('push repo');
    m.input('cancel'); m.receive(message('cancel'), [previous], f.ctx, config); await flush();
    expect(m.snapshot()).toBeUndefined();
    m.input('next'); m.receive(message('next'), [previous], f.ctx, config);
    finish({ stopReason: 'error', content: [] }); await flush(); await flush();
    expect(sent.at(-1)).toEqual({ previous: '', dispatch: 'next' });
    expect(m.snapshot()).toBeUndefined();
  });

  it('clears the earlier result if a later dispatch cannot be updated', async () => {
    let finish!: (value: any) => void;
    const f = fixture(() => new Promise((resolve) => { finish = resolve; }));
    const m = createPermissionMemory();
    m.input('grant'); m.receive(message('grant'), [previous], f.ctx, config); await flush();
    m.input('revoke'); m.receive(message('revoke'), [previous], f.ctx, undefined);
    finish(answer('old permission')); await flush(); await flush();
    expect(m.snapshot()).toBeUndefined();
  });

  it('discards delayed results after reset, even when the session identifier is reused', async () => {
    let finish!: (value: any) => void;
    const f = fixture(() => new Promise((resolve) => { finish = resolve; }));
    const m = createPermissionMemory();
    m.input('grant'); m.receive(message('grant'), [previous], f.ctx, config); await flush();
    m.reset(); finish(answer('old permission')); await flush();
    expect(m.snapshot()).toBeUndefined();
  });

  it('ignores bootstrap, suppresses pending or unmatched input, and rejects older operation references', async () => {
    const f = fixture(async () => answer('permission'));
    const m = createPermissionMemory();
    m.input('bootstrap'); m.receive(message('bootstrap'), [], f.ctx, config); await flush();
    expect(f.streamSimple).not.toHaveBeenCalled();
    const user = message('work');
    m.input('work'); m.receive(user, [previous], f.ctx, config); await flush();
    const snap = m.snapshot()!;
    const call = { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'write', arguments: {} }] } } as unknown as SessionEntry;
    const branch = [previous, { type: 'message', message: user } as SessionEntry, call];
    expect(memoryMatchesOperation(branch, snap, 'call', false)).toBe(true);
    expect(memoryMatchesOperation([previous, call, branch[1]!], snap, 'call', false)).toBe(false);
    m.input('future'); expect(m.snapshot()).toBeUndefined();
    m.receive(message('different'), branch, f.ctx, config);
    expect(m.current(snap)).toBeUndefined();
    m.settle();
    m.input('fresh'); m.receive(message('fresh'), branch, f.ctx, config); await flush();
    expect(m.snapshot()?.text).toBe('permission');
    expect(JSON.parse(f.streamSimple.mock.calls.at(-1)![1].messages[0].content).previous).toBe('');
  });

  it('times out without retaining a late result', async () => {
    let finish!: (value: any) => void;
    const f = fixture(() => new Promise((resolve) => { finish = resolve; }));
    expect(await updatePermissionMemory('old', 'cancel', f.ctx, { ...config, timeoutMs: 10 })).toBeUndefined();
    finish(answer('old')); await flush();
  });

  it.each([
    '{"permissions":"x","permissions":"y"}', '{"permissions":"x","extra":1}', 'not json',
    JSON.stringify({ permissions: 'あ'.repeat(1366) }),
  ])('rejects invalid or oversized updater output', async (output) => {
    const f = fixture(async () => ({ stopReason: 'stop', content: [{ type: 'text', text: output }] }));
    expect(await updatePermissionMemory('', 'dispatch', f.ctx, config)).toBeUndefined();
  });
});
