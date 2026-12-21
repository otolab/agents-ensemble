import { isAbsolute, relative, sep } from 'node:path';
import type { ConductorJsonValue } from '../../conductor/conductor-tool.js';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { createReadJudgeRecordsTool } from '../../dispatch/read-judge-records-tool.js';
import { toPiCodingAgentTools } from '../../conductor/conductor-tool-pi-adapter.js';
import { judgeRecordContext, JUDGE_RECORD_CONTEXT_ENV, createConfiguredJudgeRecorder } from '../../session/judge-record-runtime.js';
import { judgeRecordStore } from '../../session/judge-record-store.js';
import type { JudgeOperation, JudgeRecordFact } from '../../session/judge-record.js';

/** Project identity only, never prompt or operation input. Invalid snapshots stay unavailable. */
export function judgeRecordOperation(details: { toolCallId?: string; toolName?: string; execution?: unknown }): JudgeOperation {
  const s = details.execution as { executionId?: string; toolName?: string; parent?: { status: string; executionId?: string } } | undefined;
  const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && Buffer.byteLength(v) <= 512;
  if (!s || !text(s.executionId) || !text(s.toolName) || s.executionId !== details.toolCallId || s.toolName !== details.toolName) return { status: 'unavailable' };
  const p = s.parent;
  const parent = p?.status === 'root' ? { status: 'root' as const }
    : p?.status === 'known' && text(p.executionId) && p.executionId !== s.executionId
      ? { status: 'known' as const, executionId: p.executionId } : { status: 'unavailable' as const };
  return { status: 'available', executionId: s.executionId, toolCallId: s.executionId, toolName: s.toolName, parent };
}

/** Worker-owned recording and registration. No permission policy hook or allow exemption is installed. */
export function installJudgeRecording(pi: ExtensionAPI) {
  const source = process.env[JUDGE_RECORD_CONTEXT_ENV];
  const recorders = new Map<string, { recorder: ReturnType<typeof createConfiguredJudgeRecorder>; store: ReturnType<typeof judgeRecordStore>; manager: ExtensionContext['sessionManager'] }>();
  let closed = false;
  const target = (ctx: ExtensionContext) => {
    try {
      if (closed) return;
      const id = ctx.sessionManager.getSessionId();
      const bound = judgeRecordContext(source, id);
      if (!bound) return;
      const header = ctx.sessionManager.getHeader();
      const file = ctx.sessionManager.getSessionFile();
      const rel = file && relative(bound.context.protectedRoot, file);
      if (!header || header.id !== id || header.cwd !== ctx.cwd || !file || !isAbsolute(file)
        || !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return;
      let entry = recorders.get(id);
      if (entry && entry.manager !== ctx.sessionManager) return;
      if (!entry) {
        // Bound the number of simultaneously retained session queues. No eviction that could create two writers.
        if (recorders.size >= 4) return;
        const store = judgeRecordStore(bound.context.protectedRoot, bound.scope, 'worker');
        entry = { recorder: createConfiguredJudgeRecorder(store, bound.context.agentDir), store, manager: ctx.sessionManager };
        recorders.set(id, entry);
      }
      return entry;
    } catch { return; }
  };
  const tool = toPiCodingAgentTools(createReadJudgeRecordsTool({ resolve: () => undefined }))[0]!;
  pi.registerTool({ ...tool, execute: async (_id, args, signal, _update, ctx) => {
    const entry = target(ctx);
    const sessionId = ctx.sessionManager.getSessionId();
    const reader = createReadJudgeRecordsTool({ resolve: () => entry ? {
      store: entry.store, diagnostics: entry.recorder.diagnostics,
      isCurrent: () => !closed && ctx.sessionManager.getSessionId() === sessionId && target(ctx) === entry,
    } : undefined }).read_judge_records!;
    const result = await reader.execute(args as Record<string, ConductorJsonValue>, signal);
    return { content: result.content, details: {} };
  } });
  return {
    capture(ctx: ExtensionContext | undefined) {
      const entry = ctx && target(ctx);
      // Capture before await: a late evaluation remains attached to its original session.
      return (fact: JudgeRecordFact) => {
        try { entry?.recorder.enqueue(fact); } catch { /* Recording must not change authorizer results. */ }
      };
    },
    async shutdown() {
      closed = true;
      for (const { recorder } of recorders.values()) recorder.close();
      await Promise.all([...recorders.values()].map(({ recorder }) => recorder.drain()));
      recorders.clear();
    },
  };
}
