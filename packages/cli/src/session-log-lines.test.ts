import { describe, expect, it } from 'vitest';
import { parsePermissionRequest } from '@agents-ensemble/core';
import {
  formatConductorActivityBody,
  formatHarnessLogBody,
  formatObservationLogBody,
  formatObservationStderrLine,
} from './session-log-lines.js';

describe('session-log-lines', () => {
  it('logs compaction input diagnostics, outcomes, and successful usage', () => {
    const input = formatHarnessLogBody({
      type: 'conductor.compaction',
      event: {
        type: 'input',
        reason: 'overflow',
        messagesToSummarize: 7,
        estimatedTokens: 1234,
        tokensBefore: 4096,
        isSplitTurn: true,
      },
    });
    const failed = formatHarnessLogBody({
      type: 'conductor.compaction',
      event: {
        type: 'end',
        reason: 'overflow',
        outcome: 'failed',
        errorMessage: 'generation hit the token cap',
        elapsedMs: 25,
        providerUsage: { inputSemantics: 'total', startedStages: 2, observedStages: 1, allStartedStagesReported: false, inputTokens: 100, outputTokens: 3, cacheReadTokens: 0 },
      },
    });
    const success = formatHarnessLogBody({
      type: 'conductor.compaction',
      event: {
        type: 'end',
        reason: 'threshold',
        outcome: 'success',
        tokensBefore: 4096,
        estimatedTokensAfter: 512,
        usage: {
          inputTokens: 1000,
          outputTokens: 80,
          totalTokens: 1080,
          reasoningTokens: 12,
          cacheReadTokens: 4,
          cacheWriteTokens: 2,
        },
      },
    });

    expect(input).toBe(
      'conductor.compaction input reason=overflow messages=7 estimatedTokens=1234 tokensBefore=4096 isSplitTurn=true',
    );
    expect(failed).toContain('compaction failed');
    expect(failed).toContain('generation hit the token cap');
    expect(failed).toContain('elapsedMs=25');
    expect(failed).toContain('providerStages=1/2');
    expect(failed).toContain('providerInput=100');
    expect(failed).toContain('providerCacheRead=0');
    expect(failed).not.toContain('providerCacheWrite=');
    expect(success).toContain('compaction success');
    expect(success).toContain('estimatedTokensAfter=512');
    expect(success).toContain('usage=input:1000,output:80,total:1080');
    expect(success).toContain('reasoning=12');
    expect(success).toContain('cacheRead=4');
    expect(success).toContain('cacheWrite=2');
    expect(formatHarnessLogBody({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: false, attempt: 2, finalError: 'failed' } })).toContain('retry failed');
    expect(formatHarnessLogBody({ type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } })).toBeUndefined();
    expect(formatHarnessLogBody({ type: 'conductor.compaction', event: { type: 'start', reason: 'manual', trigger: 'highMark' } })).toBe('conductor.compaction start reason=manual trigger=highMark');
  });

  it('reports a completed compaction separately from a failed generation stage', () => {
    const line = formatHarnessLogBody({ type: 'conductor.compaction', event: {
      type: 'end', reason: 'overflow', outcome: 'success', tokensBefore: 1000, estimatedTokensAfter: 300,
      incomplete: { stage: 'continuation', outcome: 'non-stop', stopReason: 'length', candidate: { attempt: 2, state: 'truncated', outputTokens: 11, outputTokensSource: 'provider' } },
    } });
    expect(line).toContain('completed with incomplete checkpoint');
    expect(line).toContain('stage=continuation outcome=non-stop stopReason=length candidateAttempt=2 candidateState=truncated candidateOutputTokens=11 candidateOutputTokensSource=provider');
    expect(line).toContain('estimatedTokensAfter=300');
    expect(line).not.toContain('compaction failed');
  });

  it('distinguishes raw stage usage, missing fields, request caps, and estimated state size', () => {
    const stage = formatHarnessLogBody({ type: 'conductor.compaction', event: {
      type: 'stage', reason: 'threshold', requestedMaxTokens: 2048,
      diagnostic: { stage: 'topics', attempt: 2, streamInvoked: false, targetTokens: 5000, outcome: 'context-exhausted', elapsedMs: 12, candidate: { attempt: 1, state: 'complete', outputTokens: 5500, outputTokensSource: 'estimate' }, request: { capField: 'omitted' } },
    } });
    expect(stage).toContain('sdkRequestedMaxTokens=2048');
    expect(stage).toContain('attempt=2');
    expect(stage).toContain('streamInvoked=false');
    expect(stage).toContain('targetTokens=5000');
    expect(stage).not.toContain(' outputTokens=');
    expect(stage).toContain('candidateAttempt=1 candidateState=complete candidateOutputTokens=5500 candidateOutputTokensSource=estimate');
    expect(stage).toContain('requestCapField=omitted');
    expect(stage).not.toContain('providerOutput=');
    expect(stage).not.toContain('providerCacheWrite=');
    expect(formatHarnessLogBody({ type: 'conductor.compaction', event: { type: 'state', reason: 'threshold', estimatedTokens: 300, targetTokens: 600, targetRatio: 0.5 } })).toBe('conductor.compaction state reason=threshold estimatedTokens=300 targetTokens=600 targetRatio=0.500');
    expect(formatHarnessLogBody({ type: 'conductor.compaction', event: { type: 'state', reason: 'threshold', estimatedTokens: 300, targetTokens: 600, targetRatio: 0.5, workReferences: { outcome: 'unavailable', count: 0 } } })).toContain('workReferences=unavailable workReferencesCount=0');
  });

  it('keeps the input diagnostic visible alongside the existing failed compaction detail', () => {
    const rows = [
      formatHarnessLogBody({
        type: 'conductor.compaction',
        event: {
          type: 'input',
          reason: 'overflow',
          messagesToSummarize: 3,
          estimatedTokens: 900,
          tokensBefore: 1500,
          isSplitTurn: false,
        },
      }),
      formatHarnessLogBody({
        type: 'conductor.compaction',
        event: {
          type: 'end',
          reason: 'overflow',
          outcome: 'failed',
          errorMessage: 'Auto-compaction failed',
        },
      }),
    ];

    expect(rows[0]).toContain('estimatedTokens=900');
    expect(rows[1]).toContain('error=Auto-compaction failed');
  });
  it('includes operator delivery mode in verbose session log rows', () => {
    expect(
      formatHarnessLogBody(
        {
          type: 'operator.input',
          conductorTurn: 4,
          text: 'wait for workers',
          delivery: 'idle',
        },
        { verbose: true },
      ),
    ).toBe('operator.input delivery=idle turn=4 bytes=16');
  });

  it('formats permission.pending harness body', () => {
    expect(
      formatHarnessLogBody({
        type: 'permission.pending',
        workerLabel: 'implementer',
        permission: {
          id: 'perm-3',
          workerId: 'worker-uuid',
          createdAt: 0,
          request: {
            toolName: 'Shell',
            raw: { toolName: 'Shell', input: { command: 'npm test' } },
          },
        },
      }),
    ).toBe(
      'permission.pending worker=implementer tool=Shell cmd="npm test" id=perm-3',
    );
  });

  it('renders the dogfooding ACP permission payload as a readable line', () => {
    expect(
      formatHarnessLogBody({
        type: 'permission.pending',
        workerLabel: 'implementer',
        permission: {
          id: '4bf9479c-7f7f-4f1f-8a08-123456789abc',
          workerId: 'worker-uuid',
          createdAt: 0,
          request: parsePermissionRequest({
            sessionId: '01a07a33-d3c1-7ff2-a36a-0f43c2486e45',
            toolCall: {
              toolCallId: 'exec-c7c466aa-8399-4554-89c8-c56a81033df9',
              rawInput: { command: 'pnpm test' },
            },
          }),
        },
      }),
    ).toBe(
      'permission.pending worker=implementer tool=Shell cmd="pnpm test" id=4bf9479c...',
    );
  });

  it('formats permission cleanup diagnostics with full request ids', () => {
    expect(
      formatHarnessLogBody({
        type: 'permission.cleanup',
        reason: 'worker.failed',
        workerId: 'worker-uuid',
        entries: [{ id: 'perm-stale', workerId: 'worker-uuid' }],
      }),
    ).toBe(
      'permission.cleanup reason=worker.failed worker=worker-uuid count=1 ids=perm-stale',
    );
  });

  it('shows one-time secret request metadata without any value field', () => {
    const body = formatHarnessLogBody({
      type: 'worker.secret.requested',
      requestId: 'a'.repeat(43),
      socketPath: '/tmp/ens-secret/s.sock',
      workerName: 'implementer',
      label: 'staging token',
      envName: 'API_TOKEN',
      command: 'curl',
      args: ['--header', 'Authorization: Bearer'],
      cwd: '/tmp/worktree',
      expiresAt: Date.now() + 30_000,
    });

    expect(body).toContain('worker="implementer"');
    expect(body).toContain('label="staging token"');
    expect(body).toContain('env="API_TOKEN"');
    expect(body).toContain('command=["curl","--header","Authorization: Bearer"]');
    expect(body).toContain('cwd="/tmp/worktree"');
    expect(body).toContain(`request=${'a'.repeat(43)}`);
    expect(body).not.toContain('value=');
  });

  it('formats harness.warning body', () => {
    expect(
      formatHarnessLogBody({
        type: 'harness.warning',
        message: 'test warning',
      }),
    ).toBe('warning: test warning');
  });

  it('distinguishes round failures from worker failures and retains session IDs', () => {
    expect(formatHarnessLogBody({
      type: 'worker.failed',
      failure: {
        workerId: 'worker-uuid',
        name: 'implementer',
        kind: 'implementer',
        scope: 'round',
        failureStage: 'round',
        acpSessionId: 'session-current',
        error: 'round prompt failed',
        issueUrl: 'https://github.com/org/repo/issues/913',
      },
    })).toBe(
      'worker.round.failed name=implementer kind=implementer stage=round acpSessionId=session-current error=round prompt failed',
    );
    expect(formatHarnessLogBody({
      type: 'worker.failed',
      failure: {
        workerId: 'worker-uuid',
        name: 'implementer',
        kind: 'implementer',
        scope: 'recreate',
        failureStage: 'init',
        acpSessionId: 'session-candidate',
        restartSessionId: 'session-current',
        error: 'bootstrap failed',
        issueUrl: 'https://github.com/org/repo/issues/913',
      },
    })).toBe(
      'worker.session.recreate.failed name=implementer kind=implementer stage=init acpSessionId=session-candidate restartSessionId=session-current error=bootstrap failed',
    );
  });

  it('formats GitHub monitor recovery summaries', () => {
    expect(
      formatHarnessLogBody({
        type: 'harness.github.monitor_recovered',
        suppressedErrorCount: 11,
      }),
    ).toBe('github.monitor_recovered suppressed=11');
  });

  it('formats conductor.send.started harness body', () => {
    expect(
      formatHarnessLogBody(
        {
          type: 'conductor.send.started',
          sendCount: 2,
          dispatchSource: 'operator',
        },
        { verbose: true },
      ),
    ).toBe('conductor.send.started n=2 source=operator');
  });

  it('suppresses conductor.send.progress from harness log body', () => {
    expect(
      formatHarnessLogBody({
        type: 'conductor.send.progress',
        sendCount: 2,
        runId: 'run-abc',
        tool: 'shell',
      }),
    ).toBeUndefined();
  });

  it('formats compact conductor boundary summaries by default', () => {
    expect(
      formatHarnessLogBody({
        type: 'conductor.inbound',
        triggers: 2,
        sources: ['operator', 'worker:implementer'],
      }),
    ).toBe('conductor.deliver triggers=2 sources=operator,worker:implementer');
    expect(
      formatHarnessLogBody({
        type: 'harness.worker.bootstrap',
        workers: [
          { name: 'implementer', kind: 'implementer' },
          { name: 'reviewer', kind: 'reviewer' },
        ],
        mode: 'init',
      }),
    ).toBe('worker.prompt workers=2 mode=init');
    expect(
      formatHarnessLogBody({
        type: 'conductor.outbound',
        workers: ['reviewer'],
        mode: 'conductor',
      }),
    ).toBe('worker.prompt workers=1 mode=conductor names=reviewer');
  });

  it('suppresses normal lifecycle rows unless verbose is enabled', () => {
    const event = {
      type: 'harness.worker.prompt.completed' as const,
      name: 'implementer',
      kind: 'implementer',
      workerId: 'worker-1',
      source: 'harness' as const,
      stopReason: 'end_turn',
    };

    expect(formatHarnessLogBody(event)).toBeUndefined();
    expect(formatHarnessLogBody(event, { verbose: true })).toBe(
      'worker.prompt.completed name=implementer kind=implementer source=harness stopReason=end_turn',
    );
    expect(
      formatHarnessLogBody({
        type: 'harness.worker.state',
        name: 'implementer',
        kind: 'implementer',
        workerId: 'worker-1',
        state: 'idle',
      }),
    ).toBeUndefined();
    expect(
      formatHarnessLogBody({
        type: 'harness.session.workers',
        workers: [{ name: 'implementer', kind: 'implementer' }],
      }),
    ).toBeUndefined();
  });

  it('formats harness bodies', () => {
    expect(
      formatHarnessLogBody(
        {
          type: 'conductor.send',
          sendCount: 1,
          runId: 'run-1',
          status: 'finished',
          result: 'ok',
          workerDispatches: 0,
          workerFailures: 0,
        },
        { verbose: true },
      ),
    ).toBe('conductor.send n=1 status=finished workerDone=0 workerFailed=0');
  });

  it('escapes backend status controls in the harness log', () => {
    const line = formatHarnessLogBody(
      {
        type: 'conductor.send',
        sendCount: 2,
        runId: 'run-2',
        status: 'error\u001b[2J\u202e\u2066\nspoof',
        workerDispatches: 0,
        workerFailures: 0,
      },
      { verbose: true },
    );

    expect(line).toContain(
      'status=error\\u001b[2J\\u202e\\u2066\\u000aspoof',
    );
    expect(line).not.toContain('\u001b');
    expect(line).not.toContain('\u202e');
    expect(line).not.toContain('\u2066');
    expect(line).not.toContain('\n');
  });

  it('classifies a known conductor connection error for the harness channel', () => {
    expect(
      formatHarnessLogBody({
        type: 'conductor.send',
        sendCount: 48,
        runId: 'run-48',
        status: 'error',
        error: { message: 'Connection stalled repeatedly' },
        workerDispatches: 0,
        workerFailures: 0,
      }),
    ).toBe(
      'conductor.send n=48 status=error workerDone=0 workerFailed=0 障害種別=conductor の接続障害。復旧=接続状態を確認してから再試行してください。 error=Connection stalled repeatedly',
    );
  });

  it('keeps auth diagnosis backend-neutral until the recovery hint identifies Pi or Cursor', () => {
    const line = formatHarnessLogBody({
      type: 'conductor.send',
      sendCount: 50,
      runId: 'run-50',
      status: 'error',
      error: { message: 'Authentication error' },
      workerDispatches: 0,
      workerFailures: 0,
    });

    expect(line).toContain('障害種別=conductor の認証障害');
    expect(line).toContain('backend 固有の復旧手順');
    expect(line).not.toContain('Cursor');
  });

  it.each(['No API key for provider: anthropic', '401 Unauthorized'])(
    'classifies Pi auth failures as authentication errors: %s',
    (message) => {
      const line = formatHarnessLogBody({
        type: 'conductor.send',
        sendCount: 51,
        runId: 'run-51',
        status: 'error',
        error: { message },
        workerDispatches: 0,
        workerFailures: 0,
      });

      expect(line).toContain('障害種別=conductor の認証障害');
    },
  );

  it('renders a harness diagnosis when a conductor error has no message', () => {
    expect(
      formatHarnessLogBody({
        type: 'conductor.send',
        sendCount: 49,
        runId: 'run-49',
        status: 'error',
        workerDispatches: 1,
        workerFailures: 1,
      }),
    ).toBe(
      'conductor.send n=49 status=error workerDone=1 workerFailed=1 障害種別=conductor の実行障害。復旧=エラー詳細を確認し、必要ならセッションを再試行してください。 error=unknown error',
    );
  });

  it('formats observation bodies', () => {
    expect(
      formatObservationLogBody({
        type: 'session.post_loop_wait',
      }),
    ).toBe('自律作業が一段落しました。');
    expect(
      formatObservationLogBody({
        type: 'session.operator_close',
      }),
    ).toBe('セッションを保存して閉じています…');
    expect(
      formatObservationStderrLine({
        type: 'session.operator_close',
      }),
    ).toBe('\nセッションを保存して閉じています…\n');
  });

  it('formats worktree cleanup failures as operator warnings', () => {
    const skipped = formatObservationLogBody({
      type: 'harness.worktree.remove_skipped',
      path: '/repo/.ensemble/worktrees/issue-7',
      branch: 'ensemble/issue-7',
      reason: 'dirty',
    });
    expect(skipped).toContain('[worktree] ⚠️');
    expect(skipped).toContain('path=/repo/.ensemble/worktrees/issue-7');
    expect(skipped).toContain('reason=dirty');
    expect(skipped).toContain('commit または stash');
    expect(skipped).toContain(
      'git worktree remove /repo/.ensemble/worktrees/issue-7',
    );

    const failed = formatObservationLogBody({
      type: 'harness.worktree.remove_failed',
      path: '/repo/.ensemble/worktrees/issue-7',
      branch: 'ensemble/issue-7',
      error: 'git worktree remove failed\nlock held by worker',
    });
    expect(failed).toContain('[worktree] ⚠️');
    expect(failed).toContain('reason=git error: git worktree remove failed lock held by worker');
    expect(formatObservationStderrLine({
      type: 'harness.worktree.remove_failed',
      path: '/repo/.ensemble/worktrees/issue-7',
      branch: 'ensemble/issue-7',
      error: 'cleanup threw unexpectedly: permission denied',
    })).toContain('reason=cleanup error: cleanup threw unexpectedly: permission denied');
    expect(formatObservationStderrLine({
      type: 'harness.worktree.remove_failed',
      path: '/repo/.ensemble/worktrees/issue-7',
      branch: 'ensemble/issue-7',
      error: 'permission denied',
    })).toContain('[worktree] ⚠️');
  });

  it('formats dispatch hold observations', () => {
    expect(
      formatObservationLogBody({
        type: 'conductor.dispatch_hold',
        status: 'enabled',
        hold: true,
        heldEventCount: 0,
      }),
    ).toBe('dispatch hold enabled');
    expect(
      formatObservationStderrLine({
        type: 'conductor.dispatch_hold',
        status: 'released',
        hold: false,
        heldEventCount: 0,
        flushedEventCount: 3,
      }),
    ).toBe('[observation] released (flushed 3 events)');
  });

  it('formats conductor.auth.recovery hint for TUI activity log', () => {
    expect(
      formatObservationLogBody({
        type: 'conductor.auth.recovery',
        agentId: 'agent-1',
        hint: '[auth] run cursor login',
      }),
    ).toBe('[auth] run cursor login');
  });

  it('formats conductor.auth.recovery hint for observation stderr', () => {
    expect(
      formatObservationStderrLine({
        type: 'conductor.auth.recovery',
        agentId: 'agent-1',
        hint: '[auth] test recovery hint',
      }),
    ).toBe('[auth] test recovery hint');
  });

  it('formats conductor.auth.reconnect for observation stderr', () => {
    expect(
      formatObservationStderrLine({
        type: 'conductor.auth.reconnect',
        agentId: 'agent-1',
      }),
    ).toBe('[auth] conductor 再接続試行 agentId=agent-1');
  });

  it('formats transport reconnect without an auth hint', () => {
    const event = {
      type: 'conductor.transport.reconnect' as const,
      agentId: 'agent-1',
      status: 'failed' as const,
      error: 'resume unavailable',
    };

    expect(formatHarnessLogBody(event)).toBe(
      'conductor.transport.reconnect status=failed agentId=agent-1 error=resume unavailable',
    );
    expect(formatObservationLogBody(event)).toBe(
      '[transport] conductor 再接続失敗 agentId=agent-1 source=automatic error=resume unavailable',
    );
    expect(formatObservationStderrLine(event)).toBe(
      '[transport] conductor 再接続失敗 agentId=agent-1 source=automatic error=resume unavailable',
    );
    expect(formatObservationStderrLine(event)).not.toContain('[auth]');
  });

  it('suppresses harness.worker.acp.update from harness log body', () => {
    expect(
      formatHarnessLogBody({
        type: 'harness.worker.acp.update',
        name: 'implementer',
        kind: 'implementer',
        workerId: 'w-1',
        sessionUpdate: 'agent_message_chunk',
      }),
    ).toBeUndefined();
  });

  it('formats conductor activity bodies', () => {
    expect(
      formatConductorActivityBody({
        type: 'conductor.send',
        sendCount: 1,
        runId: 'run-1',
        status: 'finished',
        result: 'hello conductor',
        workerDispatches: 0,
        workerFailures: 0,
      }),
    ).toBe('hello conductor');

    expect(
      formatConductorActivityBody({
        type: 'conductor.send',
        sendCount: 2,
        runId: 'run-2',
        status: 'error',
        error: { message: 'Connection stalled repeatedly' },
        workerDispatches: 0,
        workerFailures: 0,
      }),
    ).toBeUndefined();
  });
});
