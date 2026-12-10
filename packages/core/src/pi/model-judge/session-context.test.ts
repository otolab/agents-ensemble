import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SessionManager, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { projectJudgeContext } from './session-context.js';
import { buildWorkerAttachPrompt, type AttachWorkerOptions } from '../../dispatch/attach-worker.js';
import type { WorkerAcpSession } from '../../dispatch/worker-acp-session.js';

const entry = (message: unknown) => ({ type: 'message', message });
const user = entry({ role: 'user', content: 'Write marker.' });
const args = { path: 'marker', content: 'ok' };
const call = entry({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'id-1', name: 'write', arguments: args }] });
const initial = 'The worker has just started and has not yet received a work instruction from the conductor. There is no dispatch authorizing this operation.';
const project = (branch: unknown[], input: unknown = args, nested = false) => {
  const root = branch[0];
  const rooted = root && typeof root === 'object' && !('parentId' in root)
    ? [{ ...root, parentId: null }, ...branch.slice(1)] : branch;
  return projectJudgeContext(rooted as SessionEntry[], '/work', 'id-1', 'write', input, nested);
};

describe('builtin judge context', () => {
  it('selects dispatch and the current call without a complete/history assertion', () => {
    expect(project([user, call])).toEqual({ dispatch: { content: initial }, cwd: '/work', operation: { name: 'write', input: args }, nested: false });
  });
  it('rejects missing, mismatched, duplicate, or non-JSON operation evidence', () => {
    expect(project([user])).toBeUndefined();
    expect(project([user, call], { path: 'different' })).toBeUndefined();
    expect(project([user, call, call])).toBeUndefined();
    expect(project([user, call], { ...args, omitted: undefined })).toBeUndefined();
    expect(project([user, call], { ...args, large: 'x'.repeat(40_000) })).toBeUndefined();
  });
  it('crosses compactions and selects the last user before the call, not a later steer', () => {
    const previous = entry({ role: 'user', content: 'Earlier instruction' });
    const steer = entry({ role: 'user', content: 'Later steer' });
    const compaction = { type: 'compaction' };
    expect(project([previous, compaction, user, compaction, call, compaction, steer])?.dispatch.content).toBe('Write marker.');
    expect(project([previous, call, steer])?.dispatch.content).toBe(initial);
    expect(project([call, steer])).toBeUndefined();
  });
  it('checks call uniqueness and arguments across the entire branch', () => {
    const later = entry({ role: 'user', content: 'Later instruction' });
    expect(project([user, call, later, call])).toBeUndefined();
    expect(project([call, later, call])).toBeUndefined();
    expect(project([user, call, later, { type: 'compaction' }], { path: 'different' })).toBeUndefined();
    expect(project([user, { type: 'compaction' }, later])).toBeUndefined();
  });
  it('keeps the existing dispatch serialization limit without truncating', () => {
    // JSON string quotes also count towards the existing 32 KiB serialization limit.
    expect(project([user, entry({ role: 'user', content: 'x'.repeat(32 * 1024 - 2) }), call])?.dispatch.content.length).toBe(32 * 1024 - 2);
    expect(project([user, entry({ role: 'user', content: 'x'.repeat(32 * 1024 - 1) }), call])).toBeUndefined();
    expect(project([user, entry({ role: 'user', content: 'x'.repeat(32 * 1024 + 1) }), call])).toBeUndefined();
    expect(project([user, entry({ role: 'user', content: 'あ'.repeat(11_000) }), call])).toBeUndefined();
  });
  it('ignores historical results and nested records without reading payloads', () => {
    const result = { type: 'message', message: { role: 'toolResult', get content() { throw new Error('must not read'); }, nestedCalls: { complete: false } } };
    expect(project([user, result, call])).toBeDefined();
    expect(project([user, entry({ role: 'toolResult', content: [{ type: 'text', text: 'x'.repeat(200_000) }], nestedCalls: {} }), call])).toBeDefined();
  });
  it('rejects ambiguous dispatch and a bad current call', () => {
    expect(project([entry({ role: 'user', content: [{ type: 'text', text: 'fixture' }, { type: 'image', data: 'abc' }] }), call])).toBeUndefined();
    for (const type of ['custom_message', 'branch_summary', 'context_edit']) {
      expect(project([user, { type }, call])).toBeUndefined();
      expect(project([user, call, { type }, entry({ role: 'user', content: 'steer' })])).toBeUndefined();
      expect(project([user, { type }, call], args, true)).toBeUndefined();
    }
    expect(project([call])).toBeUndefined();
    expect(project([user, entry({ role: 'assistant', stopReason: 'error', content: [{ type: 'toolCall', id: 'id-1', name: 'write', arguments: args }] })])).toBeUndefined();
    expect(project([user, entry({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'id-1', name: 'write', arguments: args, argumentsError: 'bad' }] })])).toBeUndefined();
  });
  it('uses the latest user for a nested call, even after the parent call', () => {
    const parent = entry({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent', name: 'codemode', arguments: { code: '...' } }] });
    const steer = entry({ role: 'user', content: 'Steer after parent' });
    expect(project([user, parent, { type: 'compaction' }, steer, { type: 'compaction' }], args, true)?.dispatch.content).toBe('Steer after parent');
  });
  it('replaces oversized initial text, including legacy unmarked sessions and recovery instructions', () => {
    const text = 'RECOVERY: check interrupted side effects. ' + '秘密'.repeat(20_000);
    for (const content of [text, [{ type: 'text', text }]]) {
      expect(project([entry({ role: 'user', content }), { type: 'compaction' }, call])?.dispatch.content).toBe(initial);
      expect(project([entry({ role: 'user', content }), { type: 'compaction' }], args, true)?.dispatch.content).toBe(initial);
    }
  });
  it('treats the actual recovery bootstrap as initial, but keeps the resume instruction', () => {
    const issue = { url: 'https://github.com/org/repo/issues/42', owner: 'org', repo: 'repo', number: 42 };
    const worktree = { issue, path: '/work', branch: 'main' };
    const options: AttachWorkerOptions = { name: 'worker', kind: 'implementer', issueUrl: issue.url, worktree,
      sessionState: { workers: [{ name: 'worker', kind: 'implementer' }], kinds: ['implementer'] } };
    const session = { issue, worktree, acpCwd: '/work', resumed: false,
      recovery: { reason: 'explicit', previousSessionId: 'old', newSessionId: 'new' } } as WorkerAcpSession;
    const recovery = buildWorkerAttachPrompt(options, session);
    expect(recovery).toContain('中断した操作の副作用');
    expect(project([entry({ role: 'user', content: recovery }), call])?.dispatch.content).toBe(initial);
    const resume = buildWorkerAttachPrompt(options, { ...session, resumed: true, recovery: undefined });
    expect(project([user, entry({ role: 'user', content: resume }), call])?.dispatch.content).toBe(resume);
  });
  it('retains raw user positions after actual compaction and session reload', () => {
    const dir = mkdtempSync(join(tmpdir(), 'judge-session-context-'));
    try {
      const manager = SessionManager.create('/work', dir);
      const startupId = manager.appendMessage({ role: 'user', content: 'Startup secret', timestamp: Date.now() });
      manager.appendCompaction('summary', startupId, 100);
      const loaded = SessionManager.open(manager.getSessionFile()!, dir, '/work');
      expect(projectJudgeContext(loaded.getBranch(), '/work', 'nested', 'write', args, true)?.dispatch.content).toBe(initial);
      loaded.appendMessage({ role: 'user', content: 'Resume work', timestamp: Date.now() });
      const reloaded = SessionManager.open(loaded.getSessionFile()!, dir, '/work');
      expect(projectJudgeContext(reloaded.getBranch(), '/work', 'nested', 'write', args, true)?.dispatch.content).toBe('Resume work');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('rejects malformed initial content and incomplete ancestry without invoking accessors', () => {
    const getter = vi.fn(() => 'secret');
    const extra = Object.defineProperty({ type: 'text', text: 'startup' }, 'hidden', { value: 1 });
    const accessor = Object.defineProperty({ type: 'text' }, 'text', { enumerable: true, get: getter });
    const proxy = new Proxy([{ type: 'text', text: 'startup' }], { get: getter });
    for (const content of ['', '  ', [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], [{ type: 'image', text: 'a' }], [extra], [accessor], proxy, [,]]) {
      expect(project([entry({ role: 'user', content }), call])).toBeUndefined();
    }
    expect(getter).not.toHaveBeenCalled();
    expect(project([{ ...user, parentId: 'missing-parent' }, call])).toBeUndefined();
  });
  it('checks prior user positions across boundaries without reading historical content', () => {
    const unread = () => { throw new Error('historical payload must not be read'); };
    const prior = entry({ role: 'user', get content() { return unread(); } });
    const result = entry({ role: 'toolResult', get content() { return unread(); } });
    for (const type of ['context_edit', 'custom_message', 'branch_summary']) {
      expect(project([prior, result, { type }, user, call])?.dispatch.content).toBe('Write marker.');
      expect(project([prior, { type }, call])).toBeUndefined();
    }
    const bad = entry(Object.defineProperty({}, 'role', { get: unread }));
    expect(project([bad, user, call])).toBeUndefined();
  });
  it('uses the live child input without inventing a transcript call and copies it', () => {
    const input = { path: 'a', content: 'before', metadata: { value: 'original' } };
    const result = project([user], input, true);
    input.content = 'after'; input.metadata.value = 'changed';
    expect(result?.operation.input).toEqual({ path: 'a', content: 'before', metadata: { value: 'original' } });
    expect(Object.isFrozen(result?.operation.input)).toBe(true);
    expect(Object.isFrozen(result?.operation.input.metadata)).toBe(true);
    expect(result?.nested).toBe(true);
    expect(project([user], { path: undefined }, true)).toBeUndefined();
  });
});
