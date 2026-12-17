import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getPermissionsService } from '@gotgenes/pi-permission-system';
import { judgeBuiltinOperation, JUDGE_INPUT_LIMITS, type InvalidResponseDiagnostic, type JudgeUsage } from './judge.js';
import { JUDGE_CONFIG_MAX_BYTES, parseJudgeConfiguration, type JudgeConfiguration } from './configuration.js';
import { createChildDispatchCache } from './observation.js';
import { hasDirectCodemodeParent, projectJudgeContext, projectOperation, type BuiltinJudgeInput } from './session-context.js';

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
  const sessions = new Map<string, { ctx: ExtensionContext; cache: ReturnType<typeof createChildDispatchCache> }>();
  // Only a run start can replace a binding. Object identity also marks the run,
  // including when the same runner context is reused on a subsequent turn.
  const startRun = (sessionId: string, ctx: ExtensionContext) => {
    sessions.get(sessionId)?.cache.clear();
    const session = { ctx, cache: createChildDispatchCache() };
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
        existing.sessionId = sessionId;
      }
      return;
    }
    try {
      const binding = { sessionId, dispose: () => {} };
      const dispose = service.registerAuthorizer(NAME, async (details, _query, log) => {
        const requestId = details.requestId;
        if (details.forwarding) return defer(log, 'forwarded', undefined, { requestId });
        const session = sessions.get(binding.sessionId);
        const snapshot = details.execution;
        let input: BuiltinJudgeInput | undefined;
        try {
          if (!session || session.ctx.sessionManager.getSessionId() !== binding.sessionId
            || !snapshot || !details.toolCallId || snapshot.executionId !== details.toolCallId
            || snapshot.toolName !== details.toolName || snapshot.input.status !== 'available'
            || typeof snapshot.input.payload !== 'string' || Buffer.byteLength(snapshot.input.payload) > JUDGE_INPUT_LIMITS.operationBytes) {
            return defer(log, 'observation_unavailable', undefined, { requestId });
          }
          const rawInput: unknown = JSON.parse(snapshot.input.payload);
          const branch = session.ctx.sessionManager.getBranch();
          if (snapshot.parent.status === 'root') {
            input = projectJudgeContext(branch, session.ctx.cwd, snapshot.executionId, snapshot.toolName, rawInput);
          } else if (snapshot.parent.status === 'known' && snapshot.parent.executionId !== snapshot.executionId
            && hasDirectCodemodeParent(branch, snapshot.parent.executionId)) {
            const operation = projectOperation(session.ctx.cwd, snapshot.toolName, rawInput);
            if (operation) input = { operation, cwd: session.ctx.cwd, nested: true, dispatch: session.cache.get(snapshot.executionId, snapshot.parent.executionId, snapshot.toolName) };
          }
        } catch { /* Missing or invalid evidence defers. */ }
        const config = configuration();
        if (!input) return defer(log, 'observation_unavailable', undefined, { requestId });
        if (!config) return defer(log, 'configuration_unavailable', undefined, { requestId });
        let diagnostic: InvalidResponseDiagnostic | undefined;
        let usage: JudgeUsage | undefined;
        const start = performance.now();
        const result = await judgeBuiltinOperation(input, {
          ...config, registry: session!.ctx.modelRegistry,
        }, (value) => { diagnostic = value; }, (value) => { usage = value; });
        const context = { requestId, maxTokens: config.maxTokens, elapsedMs: Math.floor(performance.now() - start), usage };
        if (result.outcome === 'defer') return defer(log, 'reason' in result ? result.reason : 'model_deferred', diagnostic, context);
        return result.outcome === 'deny' ? { kind: 'deny', reason: result.rationale } : { kind: 'allow' };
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
        const projected = projectJudgeContext(ctx.sessionManager.getBranch(), ctx.cwd, event.toolCallId, event.toolName, { placeholder: true }, true);
        session.cache.start(event.toolCallId, event.parentToolCallId, event.toolName, projected?.dispatch ?? { status: 'unavailable' });
      }
    } catch { /* The authorizer will defer or use unknown dispatch. */ }
  });
  pi.on('tool_execution_end', (event, ctx) => { boundSession(ctx)?.cache.end(event.toolCallId); });
  pi.on('agent_end', (_event, ctx) => { boundSession(ctx)?.cache.clear(); });
  pi.on('session_shutdown', () => {
    for (const session of sessions.values()) session.cache.clear();
    sessions.clear();
    for (const registration of registrations.values()) registration.dispose();
    registrations.clear();
    failedSessions.clear();
    failedServices.clear();
    promptUIs.clear();
  });
}
