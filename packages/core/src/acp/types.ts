/** ACP session / prompt types (minimal set for Stage 1). */

import type { AcpSessionUpdateKind } from './session-update-kinds.js';

export interface AcpTextPromptBlock {
  type: 'text';
  text: string;
}

export type AcpPromptBlock = AcpTextPromptBlock;

export interface SessionUpdateNotification {
  sessionId?: string;
  update?: {
    sessionUpdate?: AcpSessionUpdateKind;
    content?: { type?: string; text?: string };
    [key: string]: unknown;
  };
}

/** The Pi ACP fork's message-level partial-usage report, when present. */
export interface PiAcpUsageMetadata {
  usageComplete: false;
  measuredMessages: number;
  unmeasuredMessages: number;
}

export interface LlmUsageSnapshot {
  /** Absent means unknown, not complete. */
  piAcp?: PiAcpUsageMetadata;
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface PromptResult {
  stopReason: string;
  /** session/update から集約した agent 応答テキスト。 */
  responseText?: string;
  /** ACP `session/prompt` 応答に含まれる場合のみ。 */
  usage?: LlmUsageSnapshot;
}

export interface PermissionDecision {
  outcome:
    | { outcome: 'selected'; optionId: string }
    | { outcome: 'cancelled' };
}

export type PermissionHandler = (
  params: unknown,
) => PermissionDecision | Promise<PermissionDecision>;

export const DEFAULT_PERMISSION_DECISION: PermissionDecision = {
  outcome: { outcome: 'cancelled' },
};
