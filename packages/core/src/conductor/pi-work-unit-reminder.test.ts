import { SessionManager, type AgentSession, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { createWorkUnitReminderExtension, createWorkUnitReminderState, workUnitReminderMeasure } from './pi-work-unit-reminder.js';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function fixture() {
  const manager = SessionManager.inMemory('/tmp');
  const session = { sessionManager: manager } as AgentSession;
  const context = { sessionManager: manager } as ExtensionContext;
  const handlers = new Map<string, (event: any, context: ExtensionContext) => any>();
  const state = createWorkUnitReminderState();
  createWorkUnitReminderExtension({ getSession: () => session, state })({ on: (name: string, handler: any) => { handlers.set(name, handler); return () => {}; } } as unknown as ExtensionAPI);
  const request = (ctx = context) => handlers.get('context')!({ type: 'context', messages: [] }, ctx);
  const response = (stopReason = 'stop') => handlers.get('message_end')!({ type: 'message_end', message: { role: 'assistant', stopReason } }, context);
  const messages = (n: number) => { for (let i = 0; i < n; i++) manager.appendMessage({ role: 'user', content: 'work', timestamp: i }); };
  const call = (id: string) => manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'report_session_state', arguments: { statusLine: 'work', workUnitStart: true } }], api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage });
  const result = (id: string, isError = false) => manager.appendMessage({ role: 'toolResult', toolCallId: id, toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError, timestamp: 2 });
  return { manager, session, context, state, request, response, messages, call, result };
}

describe('work-unit reminder', () => {
  it('uses the same message count and starts only above 100, including undeclared history', () => {
    const f = fixture();
    f.messages(100);
    expect(workUnitReminderMeasure(f.manager.getBranch()).count).toBe(100);
    expect(f.request()).toBeUndefined();
    f.messages(1);
    expect(f.request().messages[0].content).toBe('【harness からの案内】開始宣言のない履歴の記録が増えています。後から原文を読み戻せるよう、作業の流れを見直し、まとまりの切れ目を見つけて次の work unit の開始を report_session_state の workUnitStart: true で記録してください。件数だけを理由に作業を中断したり、機械的に分割したりする必要はありません。');
    expect(f.manager.getBranch()).toHaveLength(101); // The notice is request-only.
    f.response();
    expect(f.request()).toBeUndefined();
  });

  it('resets only on a successful result and invalidates an old pending notice', () => {
    const f = fixture();
    f.messages(101);
    expect(f.request()).toBeDefined();
    f.call('bad'); f.result('bad', true);
    expect(f.request().messages[0].content).toContain('開始宣言のない履歴');
    f.call('pending');
    expect(f.request()).toBeDefined();
    f.result('pending');
    expect(f.request()).toBeUndefined();
    f.response(); // no old pending notice is acknowledged
    f.messages(100); // includes the successful result: 101
    expect(f.request().messages[0].content).toBe('【harness からの案内】前の work unit の開始から記録が増えています。後から原文を読み戻せるよう、作業の流れを見直し、まとまりの切れ目を見つけて次の work unit の開始を report_session_state の workUnitStart: true で記録してください。件数だけを理由に作業を中断したり、機械的に分割したりする必要はありません。');
    f.response();
    expect(f.request()).toBeUndefined();
    f.call('next'); f.result('next');
    f.messages(100);
    expect(f.request()).toBeDefined();
  });

  it('retries unsuccessful responses without counting its own notices', () => {
    const f = fixture();
    f.messages(101);
    for (const reason of ['error', 'aborted', 'length']) {
      expect(f.request()).toBeDefined();
      f.response(reason);
    }
    expect(f.request()).toBeDefined();
    f.response('toolUse');
    expect(f.request()).toBeUndefined();
    expect(workUnitReminderMeasure(f.manager.getBranch()).count).toBe(101);
  });

  it('does not guess when IDs are ambiguous, or affect another session', () => {
    const f = fixture();
    f.messages(101);
    f.call('same'); f.call('same'); f.result('same');
    expect(() => workUnitReminderMeasure(f.manager.getBranch())).toThrow('Ambiguous');
    expect(f.request()).toBeUndefined();
    const other = fixture(); other.messages(101);
    expect(f.request(other.context)).toBeUndefined();
  });

  it('shares suppression when reattached to the same in-process state', () => {
    const f = fixture(); f.messages(101); f.request(); f.response();
    const callbacks = new Map<string, (event: any, context: ExtensionContext) => any>();
    createWorkUnitReminderExtension({ getSession: () => f.session, state: f.state })({ on: (name: string, handler: any) => { callbacks.set(name, handler); return () => {}; } } as unknown as ExtensionAPI);
    expect(callbacks.get('context')!({ messages: [] }, f.context)).toBeUndefined();
    const newState = createWorkUnitReminderState();
    createWorkUnitReminderExtension({ getSession: () => f.session, state: newState })({ on: (name: string, handler: any) => { callbacks.set(name, handler); return () => {}; } } as unknown as ExtensionAPI);
    expect(callbacks.get('context')!({ messages: [] }, f.context)).toBeDefined();
  });
});
