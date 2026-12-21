import type { PermissionResponseObserver } from '../runtime/conductor-inbox.js';
import { judgeRecordContext, bindJudgeRecordWorkerEnv, JUDGE_RECORD_CONTEXT_ENV, createConfiguredJudgeRecorder } from './judge-record-runtime.js';
import { judgeRecordStore } from './judge-record-store.js';
import type { JudgeRecordFact } from './judge-record.js';

/** Observes the common ACP return boundary, not a conductor tool or an inferred gate decision. */
export function createHarnessJudgeRecording(environment: (workerId: string) => NodeJS.ProcessEnv | undefined) {
  const writers = new Map<string, ReturnType<typeof createConfiguredJudgeRecorder>>();
  let closed = false;
  let unavailable = 0;
  const completed = { persisted: 0, skipped: 0, failed: 0, dropped: 0 };
  const draining = new WeakSet<ReturnType<typeof createConfiguredJudgeRecorder>>();
  const releaseIdle = (key: string, writer: ReturnType<typeof createConfiguredJudgeRecorder>) => {
    if (draining.has(writer)) return;
    draining.add(writer);
    void (async () => {
      do { await writer.drain(); } while (writer.diagnostics().queued);
      // No await between removing an idle writer and closing its admission: one writer per stream.
      writer.close();
      if (writers.get(key) === writer) {
        const stats = writer.diagnostics();
        for (const key of ['persisted', 'skipped', 'failed', 'dropped'] as const) completed[key] += stats[key];
        writers.delete(key);
      }
    })().finally(() => draining.delete(writer));
  };
  const observe: PermissionResponseObserver = (input, decision) => {
    if (closed) return;
    const { scope } = input;
    if (!scope || scope.workerId !== input.workerId || scope.sessionId !== input.sessionId) { unavailable++; return; }
    const env = environment(input.workerId);
    const bound = judgeRecordContext(bindJudgeRecordWorkerEnv(env, input.workerId)?.[JUDGE_RECORD_CONTEXT_ENV], scope.sessionId);
    if (!bound || bound.context.protectedRoot !== env?.HOME) { unavailable++; return; }
    // Already projected from this exact request before pending cleanup; no raw input retained.
    const frame = input.permissionInput;
    if (!frame) { unavailable++; return; }
    const store = judgeRecordStore(bound.context.protectedRoot, bound.scope, 'harness');
    let writer = writers.get(store.scopeKey);
    if (!writer) {
      if (writers.size >= 100) { unavailable++; return; }
      writer = createConfiguredJudgeRecorder(store, bound.context.agentDir); writers.set(store.scopeKey, writer);
    }
    const fact: JudgeRecordFact = { kind: 'harness_response', pendingId: input.pendingId,
      gate: { requestId: frame.gateRequestId, surface: null },
      operation: { status: 'available', executionId: frame.executionId, toolCallId: frame.executionId, toolName: frame.toolName,
        parent: frame.parent.status === 'known' && frame.parent.executionId === frame.executionId ? { status: 'unavailable' } : frame.parent },
      decision: decision.outcome.outcome === 'cancelled' ? 'cancelled' : 'select',
      ...(decision.outcome.outcome === 'selected' ? { optionId: decision.outcome.optionId } : {}),
    };
    writer.enqueue(fact); releaseIdle(store.scopeKey, writer);
  };
  return { observe, diagnostics: () => {
      const stats = [...writers.values()].map(writer => writer.diagnostics());
      return { unavailable, activeWriters: writers.size, queued: stats.reduce((sum, item) => sum + item.queued, 0),
        ...Object.fromEntries((['persisted', 'skipped', 'failed', 'dropped'] as const)
          .map(key => [key, completed[key] + stats.reduce((sum, item) => sum + item[key], 0)])) };
    },
    close() { closed = true; for (const writer of writers.values()) writer.close(); },
    async drain() { await Promise.all([...writers.values()].map(writer => writer.drain())); },
  };
}
