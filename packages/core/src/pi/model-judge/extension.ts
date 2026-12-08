import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getPermissionsService } from '@gotgenes/pi-permission-system';
import { judgeBuiltinOperation, type InvalidResponseDiagnostic } from './judge.js';
import { createObservationTracker } from './observation.js';
import { projectJudgeContext } from './session-context.js';

const NAME = 'ensemble-model-judge';
const CONNECTION_FAILURE = 'Model judge connection failed: authorizer ensemble-model-judge registration failed. Check conflicting extensions and permission configuration, then restart the worker. Acknowledgement only confirms receipt; it does not establish the judge connection or authorize any operation.';
const ACKNOWLEDGE = 'Acknowledge receipt';

// Only these fixed strings can reach the review log; model output and request
// details are never passed to the logger. The reason is in the event name so
// permission-system's configurable detail-width cap cannot truncate it.
const DEFER_REASONS = new Set([
  'forwarded', 'observation_unavailable', 'configuration_unavailable', 'observation_invalidated',
  'model_deferred', 'incomplete_input', 'input_too_large', 'model_unconfigured', 'model_unavailable',
  'invalid_configuration', 'model_failure', 'invalid_response', 'timeout', 'aborted',
]);
const INVALID_RESPONSE_DIAGNOSTICS = new Set([
  'non_stop.pending', 'non_stop.length', 'non_stop.toolUse', 'non_stop.aborted', 'non_stop.deferred', 'non_stop.unknown',
  'tool_call.stop', 'invalid_verdict.stop',
]);
function defer(log: { review(event: string): void }, reason: string, diagnostic?: InvalidResponseDiagnostic): { kind: 'defer' } {
  const safeReason = DEFER_REASONS.has(reason) ? reason : 'unknown';
  try { log.review(`ensemble_model_judge.defer.${safeReason}`); } catch { /* Logging must not change the permission decision. */ }
  if (safeReason === 'invalid_response' && diagnostic) {
    const detail = `${diagnostic.kind}.${diagnostic.stopReason}`;
    const safeDetail = INVALID_RESPONSE_DIAGNOSTICS.has(detail) ? detail : 'unknown';
    try { log.review(`ensemble_model_judge.invalid_response.${safeDetail}`); } catch { /* Best-effort only. */ }
  }
  return { kind: 'defer' };
}

type RegistrationFailure = { acknowledged: boolean; pending?: Promise<void> };
function configuration(): { provider: string; model: string; timeoutMs: number } | undefined {
  try {
    const path = join(getAgentDir(), 'extensions', NAME, 'config.json');
    if (statSync(path).size > 16_384) return undefined;
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const { provider, model, timeoutMs = 15_000 } = value as Record<string, unknown>;
    if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()
      || typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) return undefined;
    return { provider, model, timeoutMs };
  } catch { return undefined; }
}

/** Builtin worker link. Missing/ambiguous evidence always defers. */
export default function modelJudgeExtension(pi: ExtensionAPI): void {
  const tracker = createObservationTracker();
  const registrations = new Map<object, () => void>();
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
    if (registrations.has(service)) return;
    try {
      const dispose = service.registerAuthorizer(NAME, async (details, _query, log) => {
        if (details.forwarding) return defer(log, 'forwarded');
        const observation = tracker.get(details.toolCallId);
        const config = configuration();
        if (!observation?.input || details.toolName !== observation.toolName) return defer(log, 'observation_unavailable');
        if (!config) return defer(log, 'configuration_unavailable');
        let diagnostic: InvalidResponseDiagnostic | undefined;
        const result = await judgeBuiltinOperation(observation.input, {
          ...config, registry: observationRegistry.get(observation)!, signal: observation.controller.signal,
        }, (value) => { diagnostic = value; });
        if (tracker.get(details.toolCallId) !== observation || observation.controller.signal.aborted) return defer(log, 'observation_invalidated');
        if (result.outcome === 'defer') return defer(log, 'reason' in result ? result.reason : 'model_deferred', diagnostic);
        return { kind: result.outcome };
      });
      registrations.set(service, dispose);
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
    promptUIs.set(sessionId, ctx.ui);
    const failure = failedSessions.get(sessionId);
    if (failure) await requestAcknowledgement(sessionId, failure);
  });
  const observationRegistry = new WeakMap<object, Parameters<typeof judgeBuiltinOperation>[1]['registry']>();
  pi.on('tool_call', async (event, ctx) => {
    // If registration failed after before_agent_start, wait for its already
    // issued request without interpreting acknowledgement as tool permission.
    let sessionId: string | undefined;
    try { sessionId = ctx.sessionManager.getSessionId(); } catch { /* observation below still defers on missing context */ }
    const pending = sessionId ? failedSessions.get(sessionId)?.pending : undefined;
    if (pending) {
      await pending;
      if (ctx.signal?.aborted) return { block: true, reason: 'Operation cancelled while waiting for model judge connection notice.' };
    }
    let input: ReturnType<typeof projectJudgeContext>;
    try {
      input = projectJudgeContext(
        ctx.sessionManager.getBranch(), ctx.cwd, event.toolCallId, event.toolName, event.input, !!event.parentToolCallId,
      );
    } catch { input = undefined; }
    tracker.start(event.toolCallId, input, ctx.signal, event.toolName, event.parentToolCallId);
    const observation = tracker.get(event.toolCallId);
    if (observation) observationRegistry.set(observation, ctx.modelRegistry);
  });
  pi.on('tool_execution_end', (event) => { tracker.end(event.toolCallId); });
  pi.on('session_shutdown', () => {
    tracker.clear();
    for (const dispose of registrations.values()) dispose();
    registrations.clear();
    failedSessions.clear();
    failedServices.clear();
    promptUIs.clear();
  });
}
