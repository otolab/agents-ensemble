import { isAbsolute, relative, sep } from 'node:path';
import type { ConductorJsonValue } from '../../conductor/conductor-tool.js';
import { canonicalSessionResumeStorePath, loadSessionResumeStore } from '../../session/session-resume-store.js';
import { resolveEnsemblePaths } from '../../ensemble-paths.js';
import { resolveSessionPersistenceScope } from '../../session/session-persistence-scope.js';
import { addJudgeRecordReference, authorizedJudgeRecordReferences, judgeRecordReferenceId, type JudgeRecordReference } from '../../session/judge-record-reference.js';
import { savedJudgeReadTarget } from '../../dispatch/judge-record-target.js';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { createReadJudgeRecordsTool } from '../../dispatch/read-judge-records-tool.js';
import { toPiCodingAgentTools } from '../../conductor/conductor-tool-pi-adapter.js';
import { judgeRecordContext, JUDGE_RECORD_CONTEXT_ENV, createConfiguredJudgeRecorder } from '../../session/judge-record-runtime.js';
import { judgeRecordStore } from '../../session/judge-record-store.js';
import { JUDGE_GATE_RESOLUTIONS, type JudgeOperation, type JudgeRecordFact } from '../../session/judge-record.js';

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

// Reload may create a new instance before old IO drains. This bounded process-local lease
// survives module reload; it introduces no IPC or additional multiwriter file.
const ownerKey = Symbol.for('agents-ensemble.judge-record-worker-owners.v1');
const processState = globalThis as typeof globalThis & { [ownerKey]?: Map<string, object> };
const writerOwners = processState[ownerKey] ??= new Map<string, object>();

/** Worker-owned recording and registration. No permission policy hook or allow exemption is installed. */
export function installJudgeRecording(pi: ExtensionAPI) {
  const source = process.env[JUDGE_RECORD_CONTEXT_ENV];
  type Entry = { recorder: ReturnType<typeof createConfiguredJudgeRecorder>; store: ReturnType<typeof judgeRecordStore>;
    manager: ExtensionContext['sessionManager']; inflight: number; retired: boolean; draining: boolean };
  const recorders = new Map<string, Entry>();
  const gates = new Map<string, { entry: Entry; operation: JudgeOperation; surface: string | null; ambiguous: boolean }>();
  let closed = false;
  const retire = (entry: Entry) => {
    entry.retired = true;
    if (entry.inflight || entry.draining) return;
    entry.draining = true;
    entry.recorder.close();
    void entry.recorder.drain().finally(() => {
      if (recorders.get(entry.store.scope.workerSessionId) === entry) recorders.delete(entry.store.scope.workerSessionId);
      if (writerOwners.get(entry.store.path) === entry) writerOwners.delete(entry.store.path);
    });
  };
  const current = (ctx: ExtensionContext) => {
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
      return { bound, store: judgeRecordStore(bound.context.protectedRoot, bound.scope, 'worker') };
    } catch { return; }
  };
  const target = (ctx: ExtensionContext) => {
    try {
      const verified = current(ctx); if (!verified) return;
      const { bound, store } = verified; const id = bound.scope.workerSessionId;
      let entry = recorders.get(id);
      if (entry && entry.manager !== ctx.sessionManager) { retire(entry); return; }
      if (entry?.retired) return;
      if (!entry) {
        // Bound the number of simultaneously retained session queues. No eviction that could create two writers.
        if (recorders.size >= 4 || writerOwners.size >= 4 || writerOwners.has(store.path)) return;
        entry = { recorder: createConfiguredJudgeRecorder(store, bound.context.agentDir), store, manager: ctx.sessionManager,
          inflight: 0, retired: false, draining: false };
        recorders.set(id, entry); writerOwners.set(store.path, entry);
      }
      return entry;
    } catch { return; }
  };
  const references = async (ctx: ExtensionContext): Promise<{ refs: JudgeRecordReference[]; diagnostic?: string }> => {
    const entry = current(ctx); if (!entry) return { refs: [] };
    const { bound } = entry;
    let refs: JudgeRecordReference[] = [];
    let diagnostic: string | undefined;
    if (bound.context.workerName) {
      try {
        // Derive the existing canonical store from fixed launch provenance; accept no path from callers.
        const identity = { repoRoot: bound.scope.workspace.repoRoot, issueUrl: bound.scope.workspace.id, conductorAgentId: bound.scope.conductorSessionId };
        const paths = resolveEnsemblePaths({ repoRoot: identity.repoRoot, userEnsembleRoot: bound.context.harnessUserRoot });
        const persistence = resolveSessionPersistenceScope(identity.issueUrl);
        const path = bound.context.harnessUserRoot
          ? persistence.kind === 'workspace' ? paths.workspaceSessionResumeStorePath(persistence.slugKey, identity.conductorAgentId)
            : paths.canonicalSessionResumeStorePath(identity.issueUrl, identity.conductorAgentId)
          : canonicalSessionResumeStorePath(identity);
        const store = await loadSessionResumeStore(path);
        if (store?.conductorAgentId === bound.scope.conductorSessionId && store.issueUrl === bound.scope.workspace.id) {
          diagnostic = store.workers[bound.context.workerName]?.judgeRecordReferenceDiagnostic;
          refs = authorizedJudgeRecordReferences(store.workers[bound.context.workerName], bound.scope.conductorSessionId, bound.scope.workspace);
        }
      } catch { /* Legacy/unreadable provenance is not an implicit grant to discover other scopes. */ }
    }
    return { refs: addJudgeRecordReference(refs, { scope: entry.store.scope, protectedRoot: entry.store.protectedRoot, acpCwd: ctx.cwd }), diagnostic };
  };
  for (const tool of toPiCodingAgentTools(createReadJudgeRecordsTool({ list: async () => [], resolve: () => undefined }))) {
    pi.registerTool({ ...tool, execute: async (_id, args, signal, _update, ctx) => {
      const entry = current(ctx); const sessionId = ctx.sessionManager.getSessionId(); const manager = ctx.sessionManager;
      const isCurrent = () => !closed && ctx.sessionManager === manager && ctx.sessionManager.getSessionId() === sessionId
        && current(ctx)?.store.path === entry?.store.path;
      let saved: ReturnType<typeof references> | undefined;
      const savedReferences = () => saved ??= references(ctx);
      const tools = createReadJudgeRecordsTool({
        referenceDiagnostic: async () => (await savedReferences()).diagnostic,
        list: async () => (await savedReferences()).refs.map(ref => ({ scopeId: judgeRecordReferenceId(ref), scope: ref.scope })),
        resolve: async (_worker, scopeId, stream = 'worker') => {
          if (!entry || closed) return;
          if (scopeId && scopeId !== judgeRecordReferenceId({ scope: entry.store.scope, protectedRoot: entry.store.protectedRoot, acpCwd: ctx.cwd })) {
            const ref = (await savedReferences()).refs.find(ref => judgeRecordReferenceId(ref) === scopeId);
            const bound = judgeRecordContext(source, sessionId)!;
            const archived = ref && await savedJudgeReadTarget(ref, bound.context.agentDir, stream);
            return archived ? { ...archived, isCurrent } : undefined;
          }
          return { store: judgeRecordStore(entry.store.protectedRoot, entry.store.scope, stream),
            diagnostics: stream === 'worker' ? recorders.get(sessionId)?.recorder.diagnostics : undefined,
            isCurrent };
        },
      });
      const result = await tools[tool.name]!.execute(args as Record<string, ConductorJsonValue>, signal);
      return { content: result.content, details: {} };
    } });
  }
  pi.events.on('permissions:decision', (value: unknown) => {
    try {
      const event = value as { requestId?: string; surface?: string; result?: string; resolution?: string; forwarding?: unknown };
      if (!event?.requestId) return;
      const gate = gates.get(event.requestId); gates.delete(event.requestId);
      if (!gate || gate.ambiguous || event.forwarding || event.surface !== gate.surface
        || (event.result !== 'allow' && event.result !== 'deny')) return;
      const resolution = JUDGE_GATE_RESOLUTIONS.find(item => item === event.resolution);
      if (resolution) gate.entry.recorder.enqueue({ kind: 'gate_resolution', gate: { requestId: event.requestId, surface: gate.surface },
        operation: gate.operation, result: event.result, resolution });
    } catch { /* A public observation never controls permission. */ }
  });
  return {
    startSession(ctx: ExtensionContext) {
      closed = false;
      for (const [id, entry] of recorders) if (id !== ctx.sessionManager.getSessionId() || entry.manager !== ctx.sessionManager) retire(entry);
    },
    capture(ctx: ExtensionContext | undefined, details?: { requestId: string; toolCallId?: string; toolName?: string; execution?: unknown; payload?: { request?: { surface?: string } }; forwarding?: unknown }) {
      const entry = ctx && target(ctx);
      if (entry) entry.inflight++;
      if (entry && details && !details.forwarding) {
        const operation = judgeRecordOperation(details); const surface = details.payload?.request?.surface ?? null;
        const old = gates.get(details.requestId);
        if (old) old.ambiguous ||= old.entry !== entry || old.surface !== surface || JSON.stringify(old.operation) !== JSON.stringify(operation);
        else {
          if (gates.size >= 500) gates.delete(gates.keys().next().value!);
          gates.set(details.requestId, { entry, operation, surface, ambiguous: false });
        }
      }
      let released = false;
      return (fact: JudgeRecordFact) => {
        if (released) return; released = true;
        try { entry?.recorder.enqueue(fact); } catch { /* Recording must not change authorizer results. */ }
        finally { if (entry) { entry.inflight--; if (entry.retired) retire(entry); } }
      };
    },
    shutdown() {
      closed = true; gates.clear();
      for (const entry of recorders.values()) retire(entry);
      // Never await configuration/storage IO on a session change or shutdown permission path.
    },
  };
}
