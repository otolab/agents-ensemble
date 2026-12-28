import { describe, expect, it } from 'vitest';
import * as yaml from 'js-yaml';
import {
  formatSessionEventForConductor,
  formatSessionEventsForConductor,
} from './format-session-event.js';

const TEST_ISSUE = {
  owner: 'org',
  repo: 'repo',
  number: 1,
  url: 'https://github.com/org/repo/issues/1',
};

const TEST_WORKTREE = {
  path: '/tmp/worktree',
  branch: 'issue-1',
};

describe('formatSessionEventForConductor', () => {
  it('tells the conductor to recreate a worker after a workspace rename', () => {
    const message = formatSessionEventForConductor({
      type: 'worker.session.recovered',
      name: 'implementer',
      kind: 'implementer',
      reason: 'explicit',
      recreateRequired: true,
    });
    expect(message).toContain('recreation_required');
    expect(message).toContain('recreate_worker');
    expect(message).not.toContain('started_new_session');
  });

  it('formats operator.message as plain text', () => {
    expect(
      formatSessionEventForConductor({
        type: 'operator.message',
        text: '  continue please  ',
      }),
    ).toBe('continue please');
  });

  it('formats worker.completed with unified heading for conductor-sourced rounds', () => {
    const message = formatSessionEventForConductor({
      type: 'worker.completed',
      result: {
        name: 'ping-1',
        kind: 'ping',
        issue: TEST_ISSUE,
        worktree: TEST_WORKTREE,
        prompt: 'start',
        promptResult: {
          stopReason: 'end_turn',
          responseText: 'pong',
        },
        source: 'conductor',
      },
    });

    expect(message).toContain('## worker ラウンド完了');
    expect(message).not.toContain('作業ラウンド');
    expect(message).toContain('```yaml');
    expect(message).toContain('name: ping-1');
    expect(message).toContain('stopReason: end_turn');
    expect(message).toContain('pong');
  });

  it('formats worker.completed harness init prompt with same heading and source in YAML', () => {
    const message = formatSessionEventForConductor({
      type: 'worker.completed',
      result: {
        name: 'ping-1',
        kind: 'ping',
        issue: TEST_ISSUE,
        worktree: TEST_WORKTREE,
        prompt: 'attach',
        promptResult: {
          stopReason: 'end_turn',
          responseText: 'ready',
        },
        source: 'harness',
      },
    });

    expect(message).toContain('## worker ラウンド完了');
    expect(message).not.toContain('bootstrap');
    expect(message).toContain('source: harness');
  });

  it('labels a normal worker round failure as a round outcome', () => {
    const message = formatSessionEventForConductor({
      type: 'worker.failed',
      failure: {
        workerId: 'worker-id',
        name: 'implementer',
        kind: 'implementer',
        scope: 'round',
        failureStage: 'round',
        acpSessionId: 'current-session',
        error: 'prompt failed',
        issueUrl: TEST_ISSUE.url,
      },
    });

    expect(message).toContain('## worker ラウンド失敗');
    expect(message).toContain('# worker.round.failed');
    expect(message).toContain('scope: round');
    expect(message).not.toContain('# worker.failed');
  });

  it('keeps terminal worker failures under the worker failed label', () => {
    const message = formatSessionEventForConductor({
      type: 'worker.failed',
      failure: {
        workerId: 'worker-id',
        name: 'implementer',
        kind: 'implementer',
        scope: 'worker',
        failureStage: 'restart',
        acpSessionId: 'failed-session',
        restartSessionId: 'current-session',
        error: 'session/load failed',
        issueUrl: TEST_ISSUE.url,
      },
    });

    expect(message).toContain('## worker 失敗');
    expect(message).toContain('# worker.failed');
    expect(message).toContain('restartSessionId: current-session');
  });

  it('formats worker session recovery for standalone and batched notifications', () => {
    const recovery = {
      type: 'worker.session.recovered' as const,
      name: 'implementer',
      kind: 'implementer',
      reason: 'prompt_history_unreadable' as const,
    };
    const standalone = formatSessionEventForConductor(recovery);
    const batched = formatSessionEventsForConductor([
      recovery,
      {
        type: 'worker.completed',
        result: {
          name: 'implementer',
          kind: 'implementer',
          issue: TEST_ISSUE,
          worktree: TEST_WORKTREE,
          prompt: 'inspect the issue',
          promptResult: { stopReason: 'end_turn', responseText: 'done' },
          source: 'conductor',
        },
      },
    ]);

    expect(standalone).toContain('## worker session 復旧');
    expect(standalone).toContain('# worker.session.recovered');
    expect(standalone).toContain('reason: prompt_history_unreadable');
    expect(standalone).toContain('action: started_new_session');
    expect(batched).toContain('## worker 通知（implementer・2 件）');
    expect(batched).toContain('worker.session.recovered');
    expect(batched).toContain('worker.completed');
  });

  it('formats permission.pending with YAML block', () => {
    const message = formatSessionEventForConductor({
      type: 'permission.pending',
      permission: {
        id: 'perm-1',
        workerId: 'worker-1',
        createdAt: 1_700_000_000_000,
        request: {
          toolName: 'shell',
          sessionId: 'sess-1',
          raw: { toolCall: { kind: 'execute', rawInput: { command: 'pnpm test' } } },
        },
      },
      operatorSummary:
        'permission.pending worker=implementer tool=Shell cmd="pnpm test" id=perm-1',
    });

    expect(message).toContain('## permission 判断待ち');
    expect(message).toContain('```yaml');
    expect(message).toContain('id: perm-1');
    expect(message).toContain('toolName: shell');
    expect(message).toContain(
      'operatorSummary: permission.pending worker=implementer tool=Shell cmd="pnpm test" id=perm-1',
    );
  });

  it('derives operatorSummary when a permission event has no preformatted summary', () => {
    const message = formatSessionEventForConductor({
      type: 'permission.pending',
      permission: {
        id: 'permission-request-123456',
        workerId: 'worker-1',
        createdAt: 1_700_000_000_000,
        request: {
          toolName: 'Edit',
          sessionId: 'sess-1',
          raw: {
            toolCall: {
              kind: 'edit',
              rawInput: { filePath: 'src/example.ts' },
            },
          },
        },
      },
    });

    expect(message).toContain(
      'operatorSummary: permission.pending worker=worker-1 tool=Edit path=src/example.ts id=permissi...',
    );
  });

  it('preserves full permission params and includes a structured brief', () => {
    const raw = {
      sessionId: 'sess-edit',
      toolCall: {
        toolCallId: 'call-edit-1',
        kind: 'edit',
        rawInput: { filePath: '/repo/src/example.ts' },
      },
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow once' }],
      backendExtension: { trace: 'full-value' },
    };
    const message = formatSessionEventForConductor({
      type: 'permission.pending',
      worker: 'implementer',
      permission: {
        id: 'perm-edit-1',
        workerId: 'worker-internal-1',
        createdAt: 1_700_000_000_000,
        request: {
          toolName: 'Edit',
          sessionId: 'sess-edit',
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow once' }],
          raw,
        },
      },
    });
    const yamlBlock = message.match(/```yaml\n([\s\S]*?)\n```/)?.[1];
    const formatted = yaml.load(yamlBlock!) as Record<string, unknown>;

    expect(formatted).toMatchObject({
      id: 'perm-edit-1',
      workerId: 'worker-internal-1',
      worker: 'implementer',
      request: {
        toolName: 'Edit',
        sessionId: 'sess-edit',
        raw,
      },
      brief: {
        toolCallId: 'call-edit-1',
        tool: 'Edit',
        operation: { kind: 'edit', path: '/repo/src/example.ts' },
        missing: [],
      },
    });
  });

  it('formats permission.stall with low-priority telemetry context', () => {
    const message = formatSessionEventForConductor({
      type: 'permission.stall',
      message: 'long-running permission has not been resolved',
      pendingPermissionIds: ['perm-1', 'perm-2'],
      pendingPermissionCount: 2,
      oldestPermissionCreatedAt: 1_700_000_000_000,
      stallAgeMs: 300_000,
      stallThresholdMs: 300_000,
    });

    expect(message).toContain('## permission 停滞警告');
    expect(message).toContain('```yaml');
    expect(message).toContain('permission.stall');
    expect(message).toContain('pendingPermissionCount: 2');
    expect(message).toContain('stallThresholdMs: 300000');
    expect(message).toContain('long-running permission has not been resolved');
  });

  it('formats multiple operator messages with numbered sections', () => {
    const message = formatSessionEventsForConductor([
      { type: 'operator.message', text: 'first' },
      { type: 'operator.message', text: 'second' },
    ]);

    expect(message).toContain('## オペレータ入力（2 件）');
    expect(message).toContain('### 1/2');
    expect(message).toContain('first');
    expect(message).toContain('### 2/2');
    expect(message).toContain('second');
  });

  it('keeps single-event formatting identical for batch size 1', () => {
    const event = {
      type: 'operator.message' as const,
      text: 'only one',
    };
    expect(formatSessionEventsForConductor([event])).toBe(
      formatSessionEventForConductor(event),
    );
  });

  it('formats github.update with YAML block', () => {
    const message = formatSessionEventForConductor({
      type: 'github.update',
      items: [
        {
          id: 'issue-comment:1',
          kind: 'issue.comment',
          summary: 'Issue コメント（@alice）',
          author: 'alice',
        },
        {
          id: 'ci:1:sha-1:failed',
          kind: 'ci.completed',
          summary: 'PR #42 CI 集約（sha-1・failed・ci/test）',
          prNumber: 42,
          commitSha: 'sha-1234567',
          aggregateState: 'failed',
          failedCheckNames: ['ci/test'],
        },
      ],
    });

    expect(message).toContain('## GitHub 更新');
    expect(message).toContain('```yaml');
    expect(message).toContain('issue-comment:1');
    expect(message).toContain('commitSha: sha-1234567');
    expect(message).toContain('aggregateState: failed');
    expect(message).toContain('ci/test');
  });

  it('formats a standalone GitHub monitor recovery with source and suppression count', () => {
    const message = formatSessionEventForConductor({
      type: 'harness.connectivity.recovered',
      source: 'github_monitor',
      suppressedErrorCount: 11,
    });

    expect(message).toContain('## 接続復旧');
    expect(message).toContain('# harness.connectivity.recovered');
    expect(message).toContain('source: github_monitor');
    expect(message).toContain('suppressedErrorCount: 11');
  });

  it('formats a GitHub update and its recovery inform as one message', () => {
    const message = formatSessionEventsForConductor([
      {
        type: 'harness.connectivity.recovered',
        source: 'github_monitor',
        suppressedErrorCount: 11,
        dispatchMode: 'inform',
      },
      {
        type: 'github.update',
        items: [{ id: 'issue-comment:1', kind: 'issue.comment', summary: 'new comment' }],
      },
    ]);

    expect(message).toContain('## GitHub 更新・接続復旧（2 件）');
    expect(message).toContain('# harness.connectivity.recovered');
    expect(message).toContain('suppressedErrorCount: 11');
    expect(message).toContain('# github.update');
    expect(message).toContain('new comment');
  });

  it('formats a safe Pi recovery report as a standalone or batched event', () => {
    const report = {
      type: 'conductor.recovery.report' as const,
      recoveryId: 'pi-auth-recovery-12',
      failedDispatch: {
        sendCount: 12,
        runId: 'run-failed-12',
        sourceKey: 'worker:implementer',
        eventTypes: ['worker.completed'],
        eventCount: 1,
        eventReferences: [
          {
            eventIndex: 1,
            type: 'worker.completed',
            reference: 'worker:implementer:implementer',
          },
        ],
        eventReferencesTruncated: false,
      },
      failure: {
        kind: 'pi_api_key_resolution' as const,
        automaticRetryAttempts: 1 as const,
        toolCallStarted: true,
      },
      reconnect: {
        kind: 'manual' as const,
        succeeded: true as const,
      },
    };

    const standalone = formatSessionEventForConductor(report);
    const batched = formatSessionEventsForConductor([
      report,
      { type: 'operator.message', text: 'check current state' },
    ]);

    for (const message of [standalone, batched]) {
      expect(message).toContain('conductor.recovery.report');
      expect(message).toContain('recoveryId: pi-auth-recovery-12');
      expect(message).toContain('runId: run-failed-12');
      expect(message).toContain(
        'eventIndex: 1',
      );
      expect(message).toContain(
        'reference: worker:implementer:implementer',
      );
      expect(message).toContain('automaticRetryAttempts: 1');
      expect(message).toContain('toolCallStarted: true');
      expect(message).toContain(
        '失敗した入力や結果が曖昧な tool を再実行しないでください',
      );
      expect(message).toContain(
        'この dispatch に新しい operator 入力があればその指示に従ってください',
      );
      expect(message).toContain(
        '元の入力が Pi transcript に残っている保証もありません',
      );
      expect(message).not.toContain('cached-auth.mjs');
      expect(message).not.toContain('secret-token');
      expect(message).not.toContain('original operator message body');
    }
  });
});
