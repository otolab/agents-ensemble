import type { PermissionDecision, PermissionHandler } from '../acp/types.js';
import { classifyExtensionSelect, knownExtensionOption } from './extension-permission.js';
import {
  evaluatePermissionPolicy,
  type PermissionPolicyRules,
  type PermissionVerdict,
} from './permission-policy.js';
import {
  parsePermissionRequest,
  type PermissionRequest,
} from './permission-request.js';

export type PermissionAskHandler = (
  request: PermissionRequest,
) => PermissionDecision | Promise<PermissionDecision>;

export interface PermissionBrokerOptions {
  policy?: PermissionPolicyRules;
  /** Called when policy verdict is `ask`. Defaults to the backend's allow-once option. */
  onAsk?: PermissionAskHandler;
  /** Label for logs (e.g. worker session id). */
  sessionLabel?: string;
}

export interface PermissionBrokerDecision {
  request: PermissionRequest;
  verdict: PermissionVerdict;
  decision: PermissionDecision;
}

export class PermissionBroker {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly options: PermissionBrokerOptions = {}) {}

  createHandler(sessionLabel?: string): PermissionHandler {
    const label = sessionLabel ?? this.options.sessionLabel;

    return (params) =>
      this.enqueue(() => this.handle(params, label));
  }

  decide(
    params: unknown,
    sessionLabel?: string,
  ): Promise<PermissionDecision> {
    return this.enqueue(() => this.handle(params, sessionLabel));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async handle(
    params: unknown,
    sessionLabel?: string,
  ): Promise<PermissionDecision> {
    const request = parsePermissionRequest(params);
    const scope = classifyExtensionSelect(request);
    if (scope?.source === 'pi-permission-system-scope') {
      return { outcome: { outcome: 'selected', optionId: scope.optionId } };
    }
    const verdict = evaluatePermissionPolicy(request, this.options.policy);
    const decision = await this.verdictToDecision(verdict, request, sessionLabel);
    return decision;
  }

  private async verdictToDecision(
    verdict: PermissionVerdict,
    request: PermissionRequest,
    sessionLabel?: string,
  ): Promise<PermissionDecision> {
    if (verdict === 'allow') {
      const decision = selectPermissionDecision(request, 'allow');
      if (decision) return decision;
    }
    if (verdict === 'deny') {
      const decision = selectPermissionDecision(request, 'deny');
      if (decision) return decision;
    }

    const onAsk = this.options.onAsk ?? defaultAllowOnceAskHandler;
    return onAsk({
      ...request,
      sessionId: request.sessionId ?? sessionLabel,
    });
  }
}

type PermissionChoices = Pick<PermissionRequest, 'options'> & Partial<Pick<PermissionRequest, 'raw'>>;

export function cancelled(): PermissionDecision {
  return { outcome: { outcome: 'cancelled' } };
}

export function allowOnce(
  request?: PermissionChoices,
): PermissionDecision {
  return selectPermissionDecision(request, 'allow') ?? cancelled();
}

export function deny(
  request?: PermissionChoices,
): PermissionDecision {
  return selectPermissionDecision(request, 'deny') ?? cancelled();
}

export function selectPermissionDecision(
  request: PermissionChoices | undefined,
  intent: 'allow' | 'deny',
): PermissionDecision | undefined {
  const parsed: PermissionRequest = { toolName: 'unknown', raw: request?.raw, options: request?.options };
  const known = knownExtensionOption(parsed, intent);
  if (known) return { outcome: { outcome: 'selected', optionId: known.optionId } };
  if (isExtensionSelect(request?.raw)) return undefined;
  const preferredKinds =
    intent === 'allow'
      ? ['allow_once', 'allow_always']
      : ['reject_once', 'reject_always'];

  for (const kind of preferredKinds) {
    const matches = request?.options?.filter((candidate) => candidate.kind === kind) ?? [];
    if (matches.length > 1) return undefined;
    if (matches.length === 1) {
      const optionId = matches[0]!.optionId;
      if (request?.options?.filter((option) => option.optionId === optionId).length !== 1) return undefined;
      return { outcome: { outcome: 'selected', optionId } };
    }
  }

  return undefined;
}

function isExtensionSelect(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const toolCall = (raw as Record<string, unknown>).toolCall;
  if (!toolCall || typeof toolCall !== 'object') return false;
  const input = (toolCall as Record<string, unknown>).rawInput;
  return !!input && typeof input === 'object' &&
    (input as Record<string, unknown>).method === 'select';
}

function defaultAllowOnceAskHandler(request: PermissionRequest): PermissionDecision {
  return allowOnce(request);
}
