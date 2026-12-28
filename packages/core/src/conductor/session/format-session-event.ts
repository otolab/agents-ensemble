import * as yaml from 'js-yaml';
import { formatPermissionSummaryForOperator } from '../../permission/format-permission-summary-for-operator.js';
import { buildPermissionBrief } from '../../permission/permission-brief.js';
import { classifyExtensionSelect, visiblePermissionOptions, visiblePermissionRaw } from '../../permission/extension-permission.js';
import type { SessionEvent } from './session-event.js';

/** セッションイベントを conductor 向け user メッセージ文字列に変換する。 */
export function formatSessionEventForConductor(event: SessionEvent): string {
  return formatSessionEventsForConductor([event]);
}

/** 1 件以上のセッションイベントを 1 本の user メッセージに合成する。 */
export function formatSessionEventsForConductor(events: SessionEvent[]): string {
  if (events.length === 0) {
    return '';
  }
  if (events.length === 1) {
    return formatSingleSessionEventForConductor(events[0]!);
  }
  return formatBatchedSessionEventsForConductor(events);
}

function formatSingleSessionEventForConductor(event: SessionEvent): string {
  switch (event.type) {
    case 'operator.message':
      return event.text.trim();
    case 'operator.reconnect':
      throw new Error('operator.reconnect must not be sent to the conductor');
    case 'worker.completed':
      return ['## worker ラウンド完了', '', formatEventBodyForConductor(event)].join('\n');
    case 'worker.failed':
      return [
        event.failure.scope === 'round'
          ? '## worker ラウンド失敗'
          : '## worker 失敗',
        '',
        formatEventBodyForConductor(event),
      ].join('\n');
    case 'worker.session.recovered':
      return [event.recreateRequired ? '## worker session 再作成待ち' : '## worker session 復旧', '', formatEventBodyForConductor(event)].join('\n');
    case 'permission.pending':
      return [
        '## permission 判断待ち',
        '',
        formatEventBodyForConductor(event),
      ].join('\n');
    case 'permission.stall':
      return [
        '## permission 停滞警告',
        '',
        formatEventBodyForConductor(event),
      ].join('\n');
    case 'harness.connectivity.recovered':
      return [
        '## 接続復旧',
        '',
        formatEventBodyForConductor(event),
      ].join('\n');
    case 'conductor.recovery.report':
      return [
        '## Pi 認証失敗後の復旧報告',
        '',
        formatConductorRecoveryReportBody(event),
      ].join('\n');
    case 'github.update':
      return [
        '## GitHub 更新',
        '',
        formatEventBodyForConductor(event),
      ].join('\n');
    default: {
      const _exhaustive: never = event;
      return String(_exhaustive);
    }
  }
}

function formatEventBodyForConductor(event: SessionEvent): string {
  switch (event.type) {
    case 'operator.message':
      return event.text.trim();
    case 'operator.reconnect':
      throw new Error('operator.reconnect must not be sent to the conductor');
    case 'worker.completed':
      return fencedYaml('worker.completed', event.result);
    case 'worker.failed':
      return fencedYaml(
        event.failure.scope === 'round' ? 'worker.round.failed' : 'worker.failed',
        event.failure,
      );
    case 'worker.session.recovered':
      return fencedYaml('worker.session.recovered', {
        name: event.name,
        kind: event.kind,
        reason: event.reason,
        action: event.recreateRequired ? 'recreation_required' : 'started_new_session',
        handoff: event.recreateRequired
          ? 'The workspace was renamed. Call recreate_worker, then inspect_worker_handoff; review interrupted work and confirm_worker_handoff before sending new work.'
          : 'Call inspect_worker_handoff to read the report; review interrupted operations and missing information, then call confirm_worker_handoff with its token before sending new work.',
      });
    case 'permission.pending': {
      const request = event.permission.request;
      const { id, workerId, createdAt } = event.permission;
      const extension = classifyExtensionSelect(request);
      return fencedYaml('permission.pending', {
        id,
        workerId,
        worker: event.worker ?? workerId,
        createdAt,
        request: {
          toolName: request.toolName,
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          ...(extension ? { source: extension.source, sourceIsInferred: true } : {}),
          ...(request.options ? { options: visiblePermissionOptions(request) } : {}),
          ...(extension?.source === 'pi-permission-system' ? { rawIsFiltered: true } : {}),
          ...(event.rawIsFrameRedacted ? { rawIsFrameRedacted: true } : {}),
          ...(event.rawIsInputRedacted ? { rawIsInputRedacted: true } : {}),
          raw: visiblePermissionRaw(request),
        },
        ...(event.inputRetrieval ? { inputRetrieval: event.inputRetrieval } : {}),
        brief: event.brief ?? buildPermissionBrief(request),
        operatorSummary:
          event.operatorSummary ??
          formatPermissionSummaryForOperator(event.permission),
      });
    }
    case 'permission.stall':
      return fencedYaml('permission.stall', {
        message: event.message,
        pendingPermissionIds: event.pendingPermissionIds,
        pendingPermissionCount: event.pendingPermissionCount,
        oldestPermissionCreatedAt: event.oldestPermissionCreatedAt,
        stallAgeMs: event.stallAgeMs,
        stallThresholdMs: event.stallThresholdMs,
      });
    case 'harness.connectivity.recovered':
      return fencedYaml('harness.connectivity.recovered', {
        source: event.source,
        suppressedErrorCount: event.suppressedErrorCount,
      });
    case 'conductor.recovery.report':
      return fencedYaml('conductor.recovery.report', {
        recoveryId: event.recoveryId,
        failedDispatch: event.failedDispatch,
        failure: event.failure,
        reconnect: event.reconnect,
      });
    case 'github.update':
      // `ci.completed` items carry the commit-SHA aggregate state in the
      // generic GitHub update YAML; preserve those fields for conductor
      // decisions (especially failed check names and the SHA).
      return fencedYaml('github.update', event.items);
    default: {
      const _exhaustive: never = event;
      return String(_exhaustive);
    }
  }
}

function formatBatchedSessionEventsForConductor(events: SessionEvent[]): string {
  const heading = batchHeadingForEvents(events);
  const sections = events.map((event, index) => {
    const body =
      event.type === 'conductor.recovery.report'
        ? [
            '#### Pi 認証失敗後の復旧報告',
            '',
            formatConductorRecoveryReportBody(event),
          ].join('\n')
        : formatEventBodyForConductor(event);
    return [`### ${index + 1}/${events.length}`, '', body].join('\n');
  });
  return [heading, '', ...sections].join('\n\n');
}

function formatConductorRecoveryReportBody(
  event: Extract<SessionEvent, { type: 'conductor.recovery.report' }>,
): string {
  return [
    formatEventBodyForConductor(event),
    [
      'この報告は失敗した入力の再送指示ではありません。元の入力が Pi transcript に残っている保証もありません。',
      '`recoveryId` と `failedDispatch` は失敗を照合する手掛かりです。',
      '失敗した入力や結果が曖昧な tool を再実行しないでください。',
      'Issue と worker / worktree の現在の状態を確認し、この dispatch に新しい operator 入力があればその指示に従ってください。',
      '元の task 本文や tool の副作用を特定できず、新しい operator 入力にも作業指示がない場合は、作業を推測せず operator に確認してください。',
    ].join('\n\n'),
  ].join('\n\n');
}

function batchHeadingForEvents(events: SessionEvent[]): string {
  const count = events.length;
  if (events.every((event) => event.type === 'operator.message')) {
    return `## オペレータ入力（${count} 件）`;
  }
  if (events.every((event) => event.type === 'permission.pending')) {
    return `## permission 判断待ち（${count} 件）`;
  }
  if (events.every((event) => event.type === 'github.update')) {
    return `## GitHub 更新（${count} 件）`;
  }
  if (
    events.some((event) => event.type === 'harness.connectivity.recovered') &&
    events.every(
      (event) =>
        event.type === 'github.update' ||
        event.type === 'harness.connectivity.recovered',
    )
  ) {
    return `## GitHub 更新・接続復旧（${count} 件）`;
  }

  const workerEvents = events.filter(
    (event) =>
      event.type === 'worker.completed' ||
      event.type === 'worker.failed' ||
      event.type === 'worker.session.recovered',
  );
  if (workerEvents.length === events.length) {
    const firstWorkerEvent = workerEvents[0]!;
    const name =
      firstWorkerEvent.type === 'worker.completed'
        ? firstWorkerEvent.result.name
        : firstWorkerEvent.type === 'worker.failed'
          ? firstWorkerEvent.failure.name
          : firstWorkerEvent.name;
    const recoveredCount = workerEvents.filter(
      (event) => event.type === 'worker.session.recovered',
    ).length;
    if (recoveredCount === events.length) {
      return `## worker session 復旧（${name}・${count} 件）`;
    }
    const completedCount = workerEvents.filter(
      (event) => event.type === 'worker.completed',
    ).length;
    const roundFailureCount = workerEvents.filter(
      (event) =>
        event.type === 'worker.failed' && event.failure.scope === 'round',
    ).length;
    const failedCount = workerEvents.filter(
      (event) =>
        event.type === 'worker.failed' && event.failure.scope !== 'round',
    ).length;
    if (recoveredCount > 0) {
      return `## worker 通知（${name}・${count} 件）`;
    }
    if (failedCount > 0 && (completedCount > 0 || roundFailureCount > 0)) {
      return `## worker 通知（${name}・${count} 件）`;
    }
    if (roundFailureCount === count) {
      return `## worker ラウンド失敗（${name}・${count} 件）`;
    }
    if (failedCount === count) {
      return `## worker 失敗（${name}・${count} 件）`;
    }
    return `## worker ラウンド完了（${name}・${count} 件）`;
  }

  return `## セッションイベント（${count} 件）`;
}

function fencedYaml(label: string, data: unknown): string {
  return ['```yaml', `# ${label}`, yaml.dump(data, { lineWidth: 120 }).trimEnd(), '```'].join(
    '\n',
  );
}
