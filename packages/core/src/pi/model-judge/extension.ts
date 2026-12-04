import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getPermissionsService } from '@gotgenes/pi-permission-system';
import { judgeModelOperation } from './judge.js';
import { createObservationTracker } from './observation.js';
import { projectJudgeContext } from './session-context.js';

const NAME = 'ensemble-model-judge';
const CONNECTION_FAILURE = 'Model judge connection failed: authorizer registration failed. Check conflicting extensions and permission configuration, then restart the worker.';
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
  const failedSessions = new Set<string>();
  const failedServices = new Set<object>();
  const promptUIs = new Map<string, ExtensionContext['ui']>();
  const notifiedSessions = new Set<string>();
  const notifyFailure = (sessionId: string) => {
    const ui = promptUIs.get(sessionId);
    if (!ui || notifiedSessions.has(sessionId)) return;
    try { ui.notify(CONNECTION_FAILURE, 'error'); notifiedSessions.add(sessionId); } catch { /* tool-call block still reports the failure */ }
  };
  pi.events.on('permissions:ready', (event: unknown) => {
    const sessionId = event && typeof event === 'object' && 'sessionId' in event ? event.sessionId : undefined;
    if (typeof sessionId !== 'string' || !sessionId) return;
    const service = getPermissionsService(sessionId);
    if (!service) return;
    if (failedSessions.has(sessionId) || failedServices.has(service)) {
      failedSessions.add(sessionId);
      notifyFailure(sessionId);
      return;
    }
    if (registrations.has(service)) return;
    try {
      const dispose = service.registerAuthorizer(NAME, async (details) => {
        if (details.forwarding) return { kind: 'defer' };
        const observation = tracker.get(details.toolCallId);
        const config = configuration();
        if (!observation || !config) return { kind: 'defer' };
        const result = await judgeModelOperation(observation.input, {
          ...config, registry: observationRegistry.get(observation)!, signal: observation.controller.signal,
        });
        if (tracker.get(details.toolCallId) !== observation || observation.controller.signal.aborted) return { kind: 'defer' };
        return { kind: result.outcome };
      });
      registrations.set(service, dispose);
    } catch {
      // A foreign link cannot be queried or removed through the public API.
      // Latch this generation as unconnected; a repeated ready is not recovery.
      failedSessions.add(sessionId);
      failedServices.add(service);
      notifyFailure(sessionId);
    }
  });
  pi.on('before_agent_start', (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (!sessionId) return;
    promptUIs.set(sessionId, ctx.ui);
    if (failedSessions.has(sessionId)) notifyFailure(sessionId);
  });
  const observationRegistry = new WeakMap<object, Parameters<typeof judgeModelOperation>[1]['registry']>();
  pi.on('tool_call', (event, ctx) => {
    let sessionId: string | undefined;
    try { sessionId = ctx.sessionManager.getSessionId(); } catch { /* unknown identity fails closed if any generation failed */ }
    if ((sessionId && failedSessions.has(sessionId)) || (!sessionId && failedSessions.size > 0)) {
      return { block: true, reason: CONNECTION_FAILURE };
    }
    let input: ReturnType<typeof projectJudgeContext>;
    try {
      input = event.parentToolCallId ? undefined : projectJudgeContext(
        ctx.sessionManager.getBranch(), ctx.cwd, event.toolCallId, event.toolName, event.input,
      );
    } catch { input = undefined; }
    tracker.start(event.toolCallId, input, ctx.signal);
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
    notifiedSessions.clear();
  });
}
