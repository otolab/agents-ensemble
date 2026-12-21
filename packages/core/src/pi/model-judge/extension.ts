import { readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { installJudgeRecording, judgeRecordOperation } from './recording.js';
import { JUDGE_SYSTEM_DEFER_REASONS, type JudgeRecordFact, type JudgeAuthorizerReturn } from '../../session/judge-record.js';
import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getPermissionsService } from '@gotgenes/pi-permission-system';
import { judgeBuiltinOperation, JUDGE_INPUT_LIMITS, type InvalidResponseDiagnostic, type JudgeUsage } from './judge.js';
import { JUDGE_CONFIG_MAX_BYTES, parseJudgeConfiguration, type JudgeConfiguration } from './configuration.js';
import { createChildDispatchCache } from './observation.js';
import { hasDirectCodemodeParent, projectJudgeContext, projectOperation, type BuiltinJudgeInput } from './session-context.js';
import { createPermissionMemory, memoryMatchesOperation } from './permission-memory.js';

const NAME = 'ensemble-model-judge';
const CONNECTION_FAILURE = 'Model judge connection failed: authorizer ensemble-model-judge registration failed. Check conflicting extensions and permission configuration, then restart the worker. Acknowledgement only confirms receipt; it does not establish the judge connection or authorize any operation.';
const ACKNOWLEDGE = 'Acknowledge receipt';

// Classifications are event names so the review detail-width cap cannot
// truncate them. Only a validated permission ID and safe numeric details follow.
const DEFER_REASONS = new Set([
  'forwarded', 'observation_unavailable', 'configuration_unavailable',
  'model_deferred', 'incomplete_input', 'input_too_large', 'model_unconfigured', 'model_unavailable',
  'invalid_configuration', 'model_failure', 'invalid_response', 'timeout', 'aborted',
]);
const INVALID_RESPONSE_DIAGNOSTICS = new Set([
  'non_stop.pending', 'non_stop.length', 'non_stop.toolUse', 'non_stop.aborted', 'non_stop.deferred', 'non_stop.unknown',
  'tool_call.stop', 'invalid_verdict.stop',
]);
const VERDICT_FAILURES = new Set(['too_large', 'extraction', 'json_or_duplicate', 'schema']);
type DiagnosticContext = { requestId?: unknown; maxTokens?: unknown; elapsedMs?: unknown; usage?: JudgeUsage };
function defer(log: { review(event: string, details?: Record<string, unknown>): void }, reason: string, diagnostic?: InvalidResponseDiagnostic, context: DiagnosticContext = {}): { kind: 'defer' } {
  const safeReason = DEFER_REASONS.has(reason) ? reason : 'unknown';
  const details: Record<string, unknown> = {};
  if (typeof context.requestId === 'string' && /^perm-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(context.requestId)) details.requestId = context.requestId;
  // Numeric-only names avoid the permission logger's secret-key redaction.
  for (const [key, value] of Object.entries({ requestedOutputLimit: context.maxTokens, elapsedMs: context.elapsedMs, usageOutput: context.usage?.output, usageReasoning: context.usage?.reasoning })) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) details[key] = value;
  }
  const review = (event: string) => { try { log.review(event, details); } catch { /* Logging must not change the permission decision. */ } };
  review(`ensemble_model_judge.defer.${safeReason}`);
  if (safeReason === 'invalid_response' && diagnostic) {
    const detail = `${diagnostic.kind}.${diagnostic.stopReason}`;
    const safeDetail = INVALID_RESPONSE_DIAGNOSTICS.has(detail) ? detail : 'unknown';
    review(`ensemble_model_judge.invalid_response.${safeDetail}`);
    if (safeDetail === 'invalid_verdict.stop' && diagnostic.kind === 'invalid_verdict') {
      const failure = VERDICT_FAILURES.has(diagnostic.failure) ? diagnostic.failure : 'unknown';
      review(`ensemble_model_judge.invalid_verdict.stop.${failure}`);
    }
  }
  return { kind: 'defer' };
}

type RegistrationFailure = { acknowledged: boolean; pending?: Promise<void> };
function configuration(): JudgeConfiguration | undefined {
  try {
    const path = join(getAgentDir(), 'extensions', NAME, 'config.json');
    if (statSync(path).size > JUDGE_CONFIG_MAX_BYTES) return undefined;
    return parseJudgeConfiguration(readFileSync(path, 'utf8'));
  } catch { return undefined; }
}

/** Builtin worker link. Missing operation evidence defers; missing child dispatch is explicit. */
export default function modelJudgeExtension(pi: ExtensionAPI): void {
  const recording = installJudgeRecording(pi);
  type Memory = ReturnType<typeof createPermissionMemory>;
  type Snapshot = ReturnType<Memory['snapshot']>;
  const memories = new Map<string, { ctx: ExtensionContext; memory: Memory }>();
  const memoryFor = (sessionId: string, ctx: ExtensionContext): Memory => {
    const old = memories.get(sessionId);
    if (old && old.ctx.sessionManager === ctx.sessionManager && old.ctx.modelRegistry === ctx.modelRegistry && old.ctx.cwd === ctx.cwd) return old.memory;
    old?.memory.reset();
    const memory = createPermissionMemory();
    memories.set(sessionId, { ctx, memory });
    return memory;
  };
  const sessions = new Map<string, { ctx: ExtensionContext; cache: ReturnType<typeof createChildDispatchCache<Snapshot>>; memory: Memory }>();
  // Only a run start can replace a binding. Object identity also marks the run,
  // including when the same runner context is reused on a subsequent turn.
  const startRun = (sessionId: string, ctx: ExtensionContext) => {
    sessions.get(sessionId)?.cache.clear();
    const session = { ctx, cache: createChildDispatchCache<Snapshot>(), memory: memoryFor(sessionId, ctx) };
    sessions.set(sessionId, session);
    return session;
  };
  const boundSession = (ctx: ExtensionContext) => {
    try {
      const sessionId = ctx.sessionManager.getSessionId();
      const session = sessionId ? sessions.get(sessionId) : undefined;
      return session && session.ctx.sessionManager === ctx.sessionManager
        && session.ctx.modelRegistry === ctx.modelRegistry && session.ctx.cwd === ctx.cwd ? session : undefined;
    } catch { return undefined; }
  };
  const registrations = new Map<object, { sessionId: string; dispose: () => void }>();
  const failedSessions = new Map<string, RegistrationFailure>();
  const failedServices = new Map<object, RegistrationFailure>();
  const promptUIs = new Map<string, ExtensionContext['ui']>();
  const requestAcknowledgement = (sessionId: string, failure: RegistrationFailure): Promise<void> | undefined => {
    const ui = promptUIs.get(sessionId);
    if (!ui || failure.acknowledged) return;
    if (failure.pending) return failure.pending;
    // An unknown extension select is routed through the existing ACP permission
    // pipeline. The conductor must explicitly resolve its pending request.
    const pending = Promise.resolve().then(async () => {
      const answer = await ui.select(`${CONNECTION_FAILURE} Pi session: ${sessionId}`, [ACKNOWLEDGE]);
      if (answer === ACKNOWLEDGE) failure.acknowledged = true;
    }).catch(() => { /* A failed/cancelled request is retried on a later turn. */ }).finally(() => {
      if (failure.pending === pending) failure.pending = undefined;
    });
    failure.pending = pending;
    return pending;
  };
  pi.events.on('permissions:ready', (event: unknown) => {
    const sessionId = event && typeof event === 'object' && 'sessionId' in event ? event.sessionId : undefined;
    if (typeof sessionId !== 'string' || !sessionId) return;
    const service = getPermissionsService(sessionId);
    if (!service) return;
    const failed = failedSessions.get(sessionId) ?? failedServices.get(service);
    if (failed) {
      failedSessions.set(sessionId, failed);
      return;
    }
    const existing = registrations.get(service);
    if (existing) {
      if (existing.sessionId !== sessionId) {
        sessions.get(existing.sessionId)?.cache.clear();
        sessions.delete(existing.sessionId);
        memories.get(existing.sessionId)?.memory.reset();
        memories.delete(existing.sessionId);
        existing.sessionId = sessionId;
      }
      return;
    }
    try {
      const binding = { sessionId, dispose: () => {} };
      const dispose = service.registerAuthorizer(NAME, async (details, _query, log) => {
        const requestId = details.requestId;
        const session = sessions.get(binding.sessionId);
        const save = recording.capture(session?.ctx, details);
        const startedAt = new Date().toISOString();
        let resultForRecord: Extract<JudgeRecordFact, { kind: 'evaluation' }>['result'] =
          { kind: 'system_defer', reason: 'unknown', modelCall: 'not_started' };
        let modelCall: 'not_started' | 'unknown' = 'not_started';
        let returned: JudgeAuthorizerReturn | undefined;
        const recordDefer = (reason: string, diagnostic?: InvalidResponseDiagnostic, context: DiagnosticContext = {}) => {
          if (resultForRecord.kind !== 'model') resultForRecord = { kind: 'system_defer',
            reason: JUDGE_SYSTEM_DEFER_REASONS.find(value => value === reason) ?? 'unknown', modelCall };
          return defer(log, reason, diagnostic, context);
        };
        const evaluate = async (): Promise<JudgeAuthorizerReturn> => {
          if (details.forwarding) return recordDefer('forwarded', undefined, { requestId });
          const snapshot = details.execution;
          let input: BuiltinJudgeInput | undefined;
          try {
            if (!session || session.ctx.sessionManager.getSessionId() !== binding.sessionId
              || !snapshot || !details.toolCallId || snapshot.executionId !== details.toolCallId
              || snapshot.toolName !== details.toolName || snapshot.input.status !== 'available'
              || typeof snapshot.input.payload !== 'string' || Buffer.byteLength(snapshot.input.payload) > JUDGE_INPUT_LIMITS.operationBytes) {
              return recordDefer('observation_unavailable', undefined, { requestId });
            }
            const rawInput: unknown = JSON.parse(snapshot.input.payload);
            const branch = session.ctx.sessionManager.getBranch();
            if (snapshot.parent.status === 'root') {
              input = projectJudgeContext(branch, session.ctx.cwd, snapshot.executionId, snapshot.toolName, rawInput);
              const memory = session.memory.snapshot();
              if (input && memoryMatchesOperation(branch, memory, snapshot.executionId, false)) {
                const text = session.memory.current(memory);
                if (text) input = { ...input, permissionMemory: text };
              }
            } else if (snapshot.parent.status === 'known' && snapshot.parent.executionId !== snapshot.executionId
              && hasDirectCodemodeParent(branch, snapshot.parent.executionId)) {
              const operation = projectOperation(session.ctx.cwd, snapshot.toolName, rawInput);
              const memory = session.cache.getMemory(snapshot.executionId, snapshot.parent.executionId, snapshot.toolName);
              const text = session.memory.current(memory);
              if (operation) input = { operation, cwd: session.ctx.cwd, nested: true, dispatch: session.cache.get(snapshot.executionId, snapshot.parent.executionId, snapshot.toolName), ...(text ? { permissionMemory: text } : {}) };
            }
          } catch { /* Missing or invalid evidence defers. */ }
          const config = configuration();
          if (!input) return recordDefer('observation_unavailable', undefined, { requestId });
          if (!config) return recordDefer('configuration_unavailable', undefined, { requestId });
          let diagnostic: InvalidResponseDiagnostic | undefined;
          let usage: JudgeUsage | undefined;
          const start = performance.now();
          modelCall = 'unknown'; // Calling the API does not prove that a provider request started.
          const result = await judgeBuiltinOperation(input, {
            ...config, registry: session!.ctx.modelRegistry,
          }, (value) => { diagnostic = value; }, (value) => { usage = value; });
          const context = { requestId, maxTokens: config.maxTokens, elapsedMs: Math.floor(performance.now() - start), usage };
          if (!('reason' in result)) resultForRecord = { kind: 'model', verdict: result };
          if (result.outcome === 'defer') return recordDefer('reason' in result ? result.reason : 'model_deferred', diagnostic, context);
          return result.outcome === 'deny' ? { kind: 'deny', reason: result.rationale } : { kind: 'allow' };
        };
        try { returned = await evaluate(); return returned; }
        finally {
          // Preserve an obtained verdict even if conversion failed; do not invent a completed return.
          try {
            save({ kind: 'evaluation', evaluationId: randomUUID(), startedAt, completedAt: new Date().toISOString(),
              result: resultForRecord, ...(returned ? { authorizerReturn: returned } : {}),
              gate: { requestId, surface: details.payload?.request?.surface ?? null }, operation: judgeRecordOperation(details) });
          } catch { /* Projection/serialization failures cannot replace the original result or error. */ }
        }
      });
      binding.dispose = dispose;
      registrations.set(service, binding);
    } catch {
      // A foreign link cannot be queried or removed through the public API.
      // Latch this generation as unconnected; a repeated ready is not recovery.
      const failure: RegistrationFailure = { acknowledged: false };
      failedSessions.set(sessionId, failure);
      failedServices.set(service, failure);
      // A ready announcement can arrive after this turn's before_agent_start.
      void requestAcknowledgement(sessionId, failure);
    }
  });
  pi.on('session_start', (_event, ctx) => {
    recording.startSession(ctx);
    const sessionId = ctx.sessionManager.getSessionId();
    if (sessionId) memoryFor(sessionId, ctx).reset();
  });
  pi.on('input', (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const existing = sessionId ? memories.get(sessionId) : undefined;
    if (sessionId && (!existing || (existing.ctx.sessionManager === ctx.sessionManager && existing.ctx.modelRegistry === ctx.modelRegistry && existing.ctx.cwd === ctx.cwd))) {
      memoryFor(sessionId, ctx).input(event.text, event.images);
    }
    return { action: 'continue' };
  });
  pi.on('message_start', (event, ctx) => {
    if (event.message.role !== 'user') return;
    const session = boundSession(ctx);
    if (!session) return;
    try { session.memory.receive(event.message, ctx.sessionManager.getBranch(), ctx, configuration()); }
    catch { session.memory.reset(); }
  });
  pi.on('session_tree', (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const existing = sessionId ? memories.get(sessionId) : undefined;
    if (existing?.ctx.sessionManager === ctx.sessionManager) existing.memory.reset();
  });
  pi.on('before_agent_start', async (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (!sessionId) return;
    startRun(sessionId, ctx);
    promptUIs.set(sessionId, ctx.ui);
    const failure = failedSessions.get(sessionId);
    if (failure) await requestAcknowledgement(sessionId, failure);
  });
  pi.on('tool_call', async (event, ctx) => {
    const stale = { block: true, reason: 'Operation has no current model judge session binding.' };
    const session = boundSession(ctx);
    if (!session) return stale;
    // If registration failed after before_agent_start, wait for its already
    // issued request without interpreting acknowledgement as tool permission.
    const sessionId = ctx.sessionManager.getSessionId();
    const pending = sessionId ? failedSessions.get(sessionId)?.pending : undefined;
    if (pending) {
      await pending;
      // A new run may have replaced the binding while the notice was pending.
      if (boundSession(ctx) !== session) return stale;
      if (ctx.signal?.aborted) return { block: true, reason: 'Operation cancelled while waiting for model judge connection notice.' };
    }
    try {
      if (event.parentToolCallId) {
        const branch = ctx.sessionManager.getBranch();
        const projected = projectJudgeContext(branch, ctx.cwd, event.toolCallId, event.toolName, { placeholder: true }, true);
        const memory = session.memory.snapshot();
        const matched = projected && memoryMatchesOperation(branch, memory, event.toolCallId, true) ? memory : undefined;
        session.cache.start(event.toolCallId, event.parentToolCallId, event.toolName, projected?.dispatch ?? { status: 'unavailable' }, matched);
      }
    } catch { /* The authorizer will defer or use unknown dispatch. */ }
  });
  pi.on('tool_execution_end', (event, ctx) => { boundSession(ctx)?.cache.end(event.toolCallId); });
  pi.on('agent_end', (_event, ctx) => { boundSession(ctx)?.cache.clear(); });
  pi.on('agent_settled', (_event, ctx) => { boundSession(ctx)?.memory.settle(); });
  pi.on('session_shutdown', () => {
    for (const session of sessions.values()) session.cache.clear();
    sessions.clear();
    for (const entry of memories.values()) entry.memory.reset();
    memories.clear();
    for (const registration of registrations.values()) registration.dispose();
    registrations.clear();
    failedSessions.clear();
    failedServices.clear();
    promptUIs.clear();
    recording.shutdown();
  });
}
