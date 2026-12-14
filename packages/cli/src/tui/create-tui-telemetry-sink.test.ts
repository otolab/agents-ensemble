import { describe, expect, it, vi } from 'vitest';
import { createTuiTelemetrySink } from './create-tui-telemetry-sink.js';
import { createTuiViewModel } from './tui-view-model.js';

describe('createTuiTelemetrySink', () => {
  it('shows persistence warnings in the activity log', () => {
    const model = createTuiViewModel();
    createTuiTelemetrySink(model)({ type: 'harness.warning', message: 'conductor の失敗ログを保存できません。' });
    expect(model.getSnapshot().activityLog).toContainEqual({ label: 'harness', text: 'warning: conductor の失敗ログを保存できません。' });
  });
  it('tracks overlapping conductor compaction and retry notifications', () => {
    const model = createTuiViewModel();
    const sink = createTuiTelemetrySink(model);
    sink({ type: 'conductor.send.started', sendCount: 1 });
    expect(model.getSnapshot().conductorStatus?.text).toBe('処理中');
    sink({ type: 'conductor.output_phase', phase: 'thinking' });
    expect(model.getSnapshot().conductorStatus?.text).toBe('thinking');
    sink({ type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('compacting (overflow)');
    sink({
      type: 'conductor.compaction',
      event: {
        type: 'input',
        reason: 'overflow',
        messagesToSummarize: 8,
        estimatedTokens: 2048,
        tokensBefore: 4096,
        isSplitTurn: false,
      },
    });
    expect(model.getSnapshot().conductorStatus?.text).toBe('compacting (overflow)');
    expect(model.getSnapshot().activityLog.some((entry) =>
      entry.text.includes('estimatedTokens=2048 tokensBefore=4096'),
    )).toBe(true);
    sink({ type: 'conductor.retry', event: { type: 'summarization_retry_scheduled', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'failed' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('retrying 1/3');
    sink({ type: 'conductor.retry', event: { type: 'summarization_retry_finished' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('compacting (overflow)');
    sink({ type: 'conductor.compaction', event: { type: 'end', reason: 'overflow', outcome: 'failed' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('compaction failed');
    expect(model.getSnapshot().activityLog.some((entry) => entry.text.includes('compaction failed'))).toBe(true);
  });
  it.each(['provider-first', 'summarization-first'] as const)('preserves overlapping retries and their start times: %s', (order) => {
    const clock = vi.spyOn(Date, 'now');
    try {
      const model = createTuiViewModel();
      const sink = createTuiTelemetrySink(model);
      clock.mockReturnValue(1000);
      sink({ type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } });
      clock.mockReturnValue(2000);
      const providerStart = () => sink({ type: 'conductor.retry', event: { type: 'auto_retry_start', attempt: 2, maxAttempts: 4, delayMs: 1, errorMessage: 'e' } });
      const summaryStart = () => sink({ type: 'conductor.retry', event: { type: 'summarization_retry_scheduled', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'e' } });
      if (order === 'provider-first') { providerStart(); clock.mockReturnValue(3000); summaryStart(); }
      else { summaryStart(); clock.mockReturnValue(3000); providerStart(); }
      const providerSince = order === 'provider-first' ? 2000 : 3000;
      expect(model.getSnapshot().conductorStatus).toEqual({ text: 'retrying 2/4', since: providerSince });
      clock.mockReturnValue(5000);
      if (order === 'provider-first') {
        sink({ type: 'conductor.retry', event: { type: 'summarization_retry_finished' } });
        expect(model.getSnapshot().conductorStatus).toEqual({ text: 'retrying 2/4', since: providerSince });
        sink({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: true, attempt: 2 } });
        expect(model.getSnapshot().conductorStatus).toEqual({ text: 'compacting (overflow)', since: 1000 });
      } else {
        sink({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: true, attempt: 2 } });
        expect(model.getSnapshot().conductorStatus).toEqual({ text: 'retrying 1/3', since: 2000 });
        sink({ type: 'conductor.retry', event: { type: 'summarization_retry_finished' } });
        expect(model.getSnapshot().conductorStatus).toEqual({ text: 'compacting (overflow)', since: 1000 });
      }
    } finally { clock.mockRestore(); }
  });

  it('retains a provider failure when summarization finishes', () => {
    const model = createTuiViewModel();
    const sink = createTuiTelemetrySink(model);
    sink({ type: 'conductor.retry', event: { type: 'summarization_retry_scheduled', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'e' } });
    sink({ type: 'conductor.retry', event: { type: 'auto_retry_start', attempt: 1, maxAttempts: 2, delayMs: 1, errorMessage: 'e' } });
    sink({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: false, attempt: 1, finalError: 'e' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('retrying 1/3');
    sink({ type: 'conductor.retry', event: { type: 'summarization_retry_finished' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('retry failed');
    expect(model.getSnapshot().activityLog.some((entry) => entry.text.includes('retry failed'))).toBe(true);
  });

  it.each(['retry-first', 'compaction-first'] as const)('shows active work and the latest failure in completion order: %s', (order) => {
    const model = createTuiViewModel();
    const sink = createTuiTelemetrySink(model);
    sink({ type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } });
    sink({ type: 'conductor.retry', event: { type: 'summarization_retry_scheduled', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'e' } });
    sink({ type: 'conductor.retry', event: { type: 'auto_retry_start', attempt: 1, maxAttempts: 2, delayMs: 1, errorMessage: 'e' } });
    sink({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: false, attempt: 1, finalError: 'e' } });
    expect(model.getSnapshot().conductorStatus?.text).toBe('retrying 1/3');
    const finishRetry = () => sink({ type: 'conductor.retry', event: { type: 'summarization_retry_finished' } });
    const failCompaction = () => sink({ type: 'conductor.compaction', event: { type: 'end', reason: 'overflow', outcome: 'failed' } });
    if (order === 'retry-first') {
      finishRetry();
      expect(model.getSnapshot().conductorStatus?.text).toBe('compacting (overflow)');
      failCompaction();
    } else {
      failCompaction();
      expect(model.getSnapshot().conductorStatus?.text).toBe('retrying 1/3');
      finishRetry();
    }
    expect(model.getSnapshot().conductorStatus?.text).toBe('compaction failed');
    const logs = model.getSnapshot().activityLog.map((entry) => entry.text).join('\n');
    expect(logs).toContain('retry failed');
    expect(logs).toContain('compaction failed');
  });

  it('does not show recorded answers as observations', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel, { verbose: true });

    sink({
      type: 'escalation.recorded',
      record: { question: 'Continue?', responseType: 'text', answer: 'Yes' },
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('separates harness from observation entries in the activity log', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'harness.worker.bootstrap',
      workers: [{ name: 'implementer', kind: 'implementer' }],
      mode: 'init',
    });
    sink({
      type: 'open.question.enqueued',
      question: {
        id: 'inq-1',
        question: 'Continue?',
        responseType: 'text',
        source: 'conductor',
        status: 'open',
        askedAt: 1,
      },
    });
    sink({ type: 'session.post_loop_wait' });

    const snapshot = viewModel.getSnapshot();
    expect(snapshot.activityLog).toEqual([
      {
        label: 'harness',
        text: 'worker.prompt workers=1 mode=init',
      },
      { label: 'separator', text: '' },
      {
        label: 'observation',
        text: 'inq-1 [text] Continue?',
      },
      {
        label: 'observation',
        text: '自律作業が一段落しました。',
      },
    ]);
    expect(snapshot.postLoopWaiting).toBe(true);
  });

  it('sets postLoopWaiting before appending the post-loop observation', () => {
    const viewModel = createTuiViewModel();
    const snapshots: ReturnType<typeof viewModel.getSnapshot>[] = [];
    viewModel.subscribe(() => {
      snapshots.push(viewModel.getSnapshot());
    });
    const sink = createTuiTelemetrySink(viewModel);

    sink({ type: 'session.post_loop_wait' });

    const withPostLoopObservation = snapshots.filter((snapshot) =>
      snapshot.activityLog.some((entry) => entry.text === '自律作業が一段落しました。'),
    );
    expect(withPostLoopObservation.length).toBeGreaterThan(0);
    expect(withPostLoopObservation.every((snapshot) => snapshot.postLoopWaiting)).toBe(true);
  });

  it('marks shutting down and appends exit feedback on session.operator_exit', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({ type: 'session.operator_exit' });

    const snapshot = viewModel.getSnapshot();
    expect(snapshot.shuttingDown).toBe(true);
    expect(snapshot.activityLog).toEqual([
      {
        label: 'observation',
        text: '終了しています…',
      },
    ]);
  });

  it('marks shutting down and appends close feedback on session.operator_close', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({ type: 'session.operator_close' });

    const snapshot = viewModel.getSnapshot();
    expect(snapshot.shuttingDown).toBe(true);
    expect(snapshot.activityLog).toEqual([
      {
        label: 'observation',
        text: 'セッションを保存して閉じています…',
      },
    ]);
  });

  it('appends worktree cleanup warnings to the observation activity log', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'harness.worktree.remove_skipped',
      path: '/repo/.ensemble/worktrees/issue-7',
      branch: 'ensemble/issue-7',
      reason: 'dirty',
    });
    sink({
      type: 'harness.worktree.remove_failed',
      path: '/repo/.ensemble/worktrees/issue-7',
      branch: 'ensemble/issue-7',
      error: 'git worktree remove failed: lock held',
    });

    const observations = viewModel
      .getSnapshot()
      .activityLog.filter((entry) => entry.label === 'observation');
    expect(observations).toHaveLength(2);
    expect(observations[0]?.text).toContain('[worktree] ⚠️');
    expect(observations[0]?.text).toContain('reason=dirty');
    expect(observations[1]?.text).toContain('git error: git worktree remove failed: lock held');
    expect(observations[1]?.text).toContain(
      'git worktree remove /repo/.ensemble/worktrees/issue-7',
    );
  });

  it('does not append conductor.send.progress to activity log', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'conductor.send.progress',
      sendCount: 1,
      runId: 'run-1',
      tool: 'grep',
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('shows conductor send errors in the harness channel', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'conductor.send',
      sendCount: 48,
      runId: 'run-48',
      status: 'error',
      error: { message: 'Connection stalled repeatedly' },
      workerDispatches: 0,
      workerFailures: 0,
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([
      {
        label: 'harness',
        text: 'conductor.send n=48 status=error workerDone=0 workerFailed=0 障害種別=conductor の接続障害。復旧=接続状態を確認してから再試行してください。 error=Connection stalled repeatedly',
      },
    ]);
    expect(viewModel.getSnapshot().activityLog).not.toContainEqual(
      expect.objectContaining({ label: 'conductor' }),
    );
  });

  it('does not append harness.worker.acp.update to activity log', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'worker-1',
      sessionUpdate: 'agent_message_chunk',
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('appends conductor.auth.recovery to observation activity log', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'conductor.auth.recovery',
      agentId: 'agent-1',
      hint: '[auth] re-login required',
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([
      {
        label: 'observation',
        text: '[auth] re-login required',
      },
    ]);
  });

  it('separates harness and observation transport reconnect entries', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'conductor.transport.reconnect',
      agentId: 'agent-1',
      status: 'failed',
      error: 'resume unavailable',
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([
      {
        label: 'harness',
        text: 'conductor.transport.reconnect status=failed agentId=agent-1 error=resume unavailable',
      },
      { label: 'separator', text: '' },
      {
        label: 'observation',
        text: '[transport] conductor 再接続失敗 agentId=agent-1 source=automatic error=resume unavailable',
      },
    ]);
  });

  it('shows dispatch hold transitions as observations', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel);

    sink({
      type: 'conductor.dispatch_hold',
      status: 'enabled',
      hold: true,
      heldEventCount: 0,
    });
    sink({
      type: 'conductor.dispatch_hold',
      status: 'updated',
      hold: true,
      heldEventCount: 2,
    });
    sink({
      type: 'conductor.dispatch_hold',
      status: 'released',
      hold: false,
      heldEventCount: 0,
      flushedEventCount: 2,
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([
      { label: 'observation', text: 'dispatch hold enabled' },
      { label: 'observation', text: 'released (flushed 2 events)' },
    ]);
  });

  it('separates observation from harness activity while dispatch hold is enabled', () => {
    const viewModel = createTuiViewModel();
    const sink = createTuiTelemetrySink(viewModel, { verbose: true });

    sink({
      type: 'conductor.dispatch_hold',
      status: 'enabled',
      hold: true,
      heldEventCount: 0,
    });
    sink({
      type: 'harness.worker.prompt.completed',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'worker-1',
      source: 'harness',
      stopReason: 'end_turn',
    });

    expect(viewModel.getSnapshot().activityLog).toEqual([
      { label: 'observation', text: 'dispatch hold enabled' },
      { label: 'separator', text: '' },
      {
        label: 'harness',
        text: 'worker.prompt.completed name=implementer kind=implementer source=harness stopReason=end_turn',
      },
    ]);
  });
});
