import type { PermissionDecision } from '../acp/types.js';
import { classifyExtensionSelect, visiblePermissionOptions } from './extension-permission.js';
import type { ConductorInbox } from '../runtime/conductor-inbox.js';
import {
  cancelled,
  deny,
  selectPermissionDecision,
} from './permission-broker.js';
import {
  evaluatePermissionPolicy,
  type PermissionPolicyRules,
} from './permission-policy.js';
import type { PermissionRequest } from './permission-request.js';
import {
  PendingPermissionRegistry,
  type PendingPermission,
} from './pending-permission.js';

export type PermissionPipelineOutcome =
  | { status: 'resolved'; decision: PermissionDecision }
  | { status: 'deferred' };

export type PermissionResolution = boolean | 'cancelled' | { optionId: string };

function resolveDecision(request: PermissionRequest, resolution: PermissionResolution): PermissionDecision {
  if (resolution === 'cancelled') return cancelled();
  if (typeof resolution === 'boolean') {
    const decision = selectPermissionDecision(request, resolution ? 'allow' : 'deny');
    if (!decision) throw new Error('Ambiguous permission decision; select an optionId or cancel');
    return decision;
  }
  const matches = visiblePermissionOptions(request).filter((option) => option.optionId === resolution.optionId);
  if (matches.length !== 1 || request.options?.filter((option) => option.optionId === resolution.optionId).length !== 1) {
    throw new Error('Unknown or ambiguous permission optionId');
  }
  return { outcome: { outcome: 'selected', optionId: matches[0]!.optionId } };
}

export interface PermissionPipelineOptions {
  policy?: PermissionPolicyRules;
  pending?: PendingPermissionRegistry;
}

/**
 * 許可パイプライン段1: 自明な policy 判定。
 * `ask` は pending に積み conductor 判断待ち（段2以降）。
 */
export class PermissionPipeline {
  readonly pending: PendingPermissionRegistry;

  constructor(private readonly options: PermissionPipelineOptions = {}) {
    this.pending = options.pending ?? new PendingPermissionRegistry();
  }

  evaluate(
    requestId: string,
    workerId: string,
    request: PermissionRequest,
  ): PermissionPipelineOutcome {
    const scope = classifyExtensionSelect(request);
    if (scope?.source === 'pi-permission-system-scope') {
      return { status: 'resolved', decision: { outcome: { outcome: 'selected', optionId: scope.optionId } } };
    }
    const verdict = evaluatePermissionPolicy(request, this.options.policy);

    if (verdict !== 'ask') {
      const decision = selectPermissionDecision(request, verdict);
      if (decision) return { status: 'resolved', decision };
    }

    this.pending.add({
      id: requestId,
      workerId,
      request,
      createdAt: Date.now(),
    });
    return { status: 'deferred' };
  }

  /** 段2: conductor が pending を解決し inbox へ伝播する。 */
  resolveAndFulfill(
    inbox: ConductorInbox,
    requestId: string,
    resolution: PermissionResolution,
  ): PendingPermission {
    const entry = this.pending.get(requestId);
    if (!entry) {
      throw new Error(
        `Unknown pending permission (already resolved or worker failed): ${requestId}`,
      );
    }
    const decision = resolveDecision(entry.request, resolution);
    this.pending.take(requestId);
    inbox.fulfillPermission(requestId, decision);
    return entry;
  }

  /** worker failure 時に、その worker の permission 待ちを deny して inbox waiter を解消する。 */
  denyPendingForWorker(
    inbox: ConductorInbox,
    workerId: string,
  ): PendingPermission[] {
    const entries = this.pending.takeForWorker(workerId);
    for (const entry of entries) {
      inbox.fulfillPermission(entry.id, deny(entry.request));
    }
    return entries;
  }
}
