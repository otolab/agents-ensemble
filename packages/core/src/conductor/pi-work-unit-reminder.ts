import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AgentSession, ExtensionFactory, SessionEntry } from '@earendil-works/pi-coding-agent';
import { createPiTranscriptHistorySnapshot } from './pi-transcript-history.js';

/** A reading-size heuristic, not a token budget or a hard work-unit limit. */
export const WORK_UNIT_REMINDER_MESSAGE_THRESHOLD = 100;

const NO_BOUNDARY = Symbol('no work-unit declaration');
type Boundary = string | typeof NO_BOUNDARY;

export interface WorkUnitReminderState {
  reminded: Set<Boundary>;
  pending?: Boundary;
}

export function createWorkUnitReminderState(): WorkUnitReminderState {
  return { reminded: new Set() };
}

/** Uses the same successful-boundary and ambiguity rules as the raw history API. */
export function workUnitReminderMeasure(branch: SessionEntry[]): { boundary: Boundary; count: number } {
  const units = createPiTranscriptHistorySnapshot(branch).listWorkUnits();
  const latest = units.at(-1);
  if (latest) return { boundary: latest.startEntryId, count: latest.messageCount };
  return {
    boundary: NO_BOUNDARY,
    count: branch.filter(entry => entry.type === 'message' || entry.type === 'custom_message').length,
  };
}

const MESSAGE_WITH_BOUNDARY = '【harness からの案内】前の作業単位の開始から記録が増えています。作業単位は後で原文を読み戻すための区切りです。今の作業を中断せず、周期の切り替わりなど自然な次の開始時に report_session_state の workUnitStart: true で区切ることを検討してください。review → fix のように一続きの作業を無理に分断する必要はありません。';
const MESSAGE_WITHOUT_BOUNDARY = '【harness からの案内】開始宣言のない履歴の記録が増えています。作業単位は後で原文を読み戻すための区切りです。今の作業を中断せず、周期の切り替わりなど自然な次の開始時に report_session_state の workUnitStart: true で区切ることを検討してください。review → fix のように一続きの作業を無理に分断する必要はありません。';

/**
 * Adds context only to a request that Pi was already going to make. The message
 * is not persisted; acknowledge it only after a successful assistant response.
 * Forked compaction sessions share the loader but must never receive the notice.
 */
export function createWorkUnitReminderExtension(options: {
  getSession: () => AgentSession | undefined;
  state: WorkUnitReminderState;
}): ExtensionFactory {
  return pi => {
    pi.on('context', (event, ctx) => {
      const session = options.getSession();
      if (!session || ctx.sessionManager !== session.sessionManager) return;
      options.state.pending = undefined;
      try {
        const { boundary, count } = workUnitReminderMeasure(ctx.sessionManager.getBranch());
        if (count <= WORK_UNIT_REMINDER_MESSAGE_THRESHOLD || options.state.reminded.has(boundary)) return;
        const notice: AgentMessage = {
          role: 'custom',
          customType: 'agents-ensemble/work-unit-reminder',
          content: boundary === NO_BOUNDARY ? MESSAGE_WITHOUT_BOUNDARY : MESSAGE_WITH_BOUNDARY,
          display: false,
          timestamp: Date.now(),
        };
        options.state.pending = boundary;
        return { messages: [...event.messages, notice] };
      } catch {
        // An ambiguous or unavailable history must not disrupt the conductor.
      }
    });
    pi.on('message_end', (event, ctx) => {
      if (ctx.sessionManager !== options.getSession()?.sessionManager || event.message.role !== 'assistant') return;
      const pending = options.state.pending;
      options.state.pending = undefined;
      if (pending !== undefined && event.message.stopReason !== 'error' && event.message.stopReason !== 'aborted' && event.message.stopReason !== 'length') {
        options.state.reminded.add(pending);
      }
    });
  };
}
