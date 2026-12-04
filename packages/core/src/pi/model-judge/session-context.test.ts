import { describe, expect, it } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { projectJudgeContext } from './session-context.js';

const entry = (message: unknown) => ({ type: 'message', message });
const user = entry({ role: 'user', content: 'Write marker.' });
const call = entry({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'id-1', name: 'write', arguments: { path: 'marker', content: 'ok' } }] });
const args = { path: 'marker', content: 'ok' };
const project = (branch: unknown[], input: unknown = args) => projectJudgeContext(branch as SessionEntry[], '/work', 'id-1', 'write', input);

describe('judge branch projection', () => {
  it('projects the actual user and matching assistant call without truncation', () => {
    const result = project([user, call]);
    expect(result).toMatchObject({ complete: true, dispatch: { content: 'Write marker.' }, cwd: '/work', operation: { name: 'write', input: args } });
    expect(result?.history).toHaveLength(1);
    expect(result?.history[0]?.content).toContain('id-1');
  });

  it('rejects missing, mismatched, duplicate, or non-JSON operation evidence', () => {
    expect(project([user])).toBeUndefined();
    expect(project([user, call], { path: 'different' })).toBeUndefined();
    expect(project([user, call, call])).toBeUndefined();
    expect(project([user, call], { ...args, omitted: undefined })).toBeUndefined();
    expect(project([user, call], { ...args, large: 'x'.repeat(40_000) })).toBeUndefined();
  });

  it('rejects images, summaries, context edits and nested tool results instead of omitting them', () => {
    expect(project([entry({ role: 'user', content: [{ type: 'text', text: 'fixture' }, { type: 'image', data: 'abc' }] }), call])).toBeUndefined();
    for (const type of ['custom_message', 'branch_summary', 'compaction', 'context_edit']) expect(project([user, { type }, call])).toBeUndefined();
    expect(project([user, call, entry({ role: 'toolResult', toolName: 'read', toolCallId: 'read-1', content: [{ type: 'image', data: 'abc' }] })])).toBeUndefined();
    expect(project([user, call, entry({ role: 'toolResult', toolName: 'read', toolCallId: 'read-1', content: [{ type: 'text', text: 'ok' }], nestedCalls: [] })])).toBeUndefined();
    expect(project([user, call, entry({ role: 'toolResult', toolName: 'read', toolCallId: 'read-1', content: [{ type: 'text', text: 'ok' }], details: { omitted: undefined } })])).toBeUndefined();
    // A present undefined field is not the same evidence as an absent field.
    // Real macOS sandbox denials can produce this shape before a retry/grant.
    expect(project([user, entry({ role: 'toolResult', toolName: 'bash', toolCallId: 'previous', content: [{ type: 'text', text: 'denied' }], details: undefined }), call])).toBeUndefined();
  });

  it('rejects missing user, invalid assistant parts, errored calls and oversize history', () => {
    expect(project([call])).toBeUndefined();
    expect(project([user, entry({ role: 'assistant', stopReason: 'error', content: [] }), call])).toBeUndefined();
    expect(project([user, entry({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'thinking', redacted: true }] }), call])).toBeUndefined();
    expect(project([user, entry({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'id-1', name: 'write', arguments: args, argumentsError: 'bad' }] })])).toBeUndefined();
    expect(project([user, entry({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'x'.repeat(50_000) }] }), call])).toBeUndefined();
  });
});
