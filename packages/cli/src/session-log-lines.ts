import {
  escapeTerminalControlCharacters,
  isConductorAuthError,
  renderSessionLogEvent,
  type SessionLogEvent,
} from '@agents-ensemble/core';

interface ConductorSendErrorGuidance {
  category: string;
  recovery: string;
}

function classifyConductorSendError(
  message: string,
  code?: string,
): ConductorSendErrorGuidance {
  const signal = `${message} ${code ?? ''}`;

  if (isConductorAuthError(signal)) {
    return {
      category: 'conductor の認証障害',
      recovery:
        '認証状態を確認し、表示された backend 固有の復旧手順で再試行してください',
    };
  }

  if (
    /connection stalled repeatedly|connection|transport|network|timeout|timed out|deadline exceeded|unavailable|socket/i.test(
      signal,
    )
  ) {
    return {
      category: 'conductor の接続障害',
      recovery: '接続状態を確認してから再試行してください',
    };
  }

  if (/model blocked|content policy|safety/i.test(signal)) {
    return {
      category: 'conductor のモデル拒否',
      recovery: 'モデル設定と入力内容を確認して再試行してください',
    };
  }

  return {
    category: 'conductor の実行障害',
    recovery: 'エラー詳細を確認し、必要ならセッションを再試行してください',
  };
}

/** harness sink と TUI 活動ログで共有する行本文（prefix なし）。 */
export interface HarnessLogBodyOptions {
  /** 既定の境界・障害要約に加えて従来のイベント単位行を表示する。 */
  verbose?: boolean;
}

export function formatHarnessLogBody(
  event: SessionLogEvent,
  options: HarnessLogBodyOptions = {},
): string | undefined {
  const verbose = options.verbose === true;

  switch (event.type) {
    case 'harness.worktree':
      if (!verbose) return undefined;
      return `worktree path=${event.path} branch=${event.branch} mode=${event.mode}`;
    case 'harness.worktree.removed':
      if (!verbose) return undefined;
      return `worktree.removed path=${event.path} branch=${event.branch}`;
    case 'harness.worktree.remove_skipped':
      return `worktree.remove_skipped path=${event.path} branch=${event.branch} reason=${event.reason}`;
    case 'harness.worktree.remove_failed':
      return `worktree.remove_failed path=${event.path} branch=${event.branch} error=${event.error}`;
    case 'harness.worker.prompt.started':
      if (!verbose) return undefined;
      return `worker.prompt.started name=${event.name} kind=${event.kind} source=${event.source}`;
    case 'harness.worker.prompt.completed':
      if (!verbose) return undefined;
      return `worker.prompt.completed name=${event.name} kind=${event.kind} source=${event.source} stopReason=${event.stopReason}`;
    case 'harness.worker.prompt.failed':
      return `worker.prompt.failed name=${event.name} kind=${event.kind} source=${event.source} error=${event.error}`;
    case 'harness.worker.acp.update':
      return undefined;
    case 'harness.worker.state':
      if (!verbose) return undefined;
      return `worker.state name=${event.name} kind=${event.kind} state=${event.state}`;
    case 'worker.secret.requested': {
      const command = JSON.stringify([event.command, ...event.args]);
      const secondsLeft = Math.max(
        0,
        Math.ceil((event.expiresAt - Date.now()) / 1000),
      );
      return [
        'secret.request',
        `worker=${escapeTerminalControlCharacters(JSON.stringify(event.workerName))}`,
        `label=${escapeTerminalControlCharacters(JSON.stringify(event.label))}`,
        `env=${escapeTerminalControlCharacters(JSON.stringify(event.envName))}`,
        `command=${escapeTerminalControlCharacters(command)}`,
        `cwd=${escapeTerminalControlCharacters(JSON.stringify(event.cwd))}`,
        `expiresIn=${secondsLeft}s`,
        `socket=${escapeTerminalControlCharacters(JSON.stringify(event.socketPath))}`,
        `request=${event.requestId}`,
        'review every field before running ensemble secret push',
      ].join(' ');
    }
    case 'harness.session.workers':
      if (!verbose) return undefined;
      return `session.workers count=${event.workers.length} names=${event.workers.map((worker) => worker.name).join(',')}`;
    case 'operator.input':
      if (!verbose) return undefined;
      return `operator.input delivery=${event.delivery ?? 'next'} turn=${event.conductorTurn} bytes=${event.text.length}`;
    case 'conductor.inbound':
      return `conductor.deliver triggers=${event.triggers} sources=${event.sources.join(',')}`;
    case 'conductor.send.started': {
      if (!verbose) return undefined;
      let line = `conductor.send.started n=${event.sendCount}`;
      if (event.dispatchSource) {
        line += ` source=${event.dispatchSource}`;
      }
      return line;
    }
    case 'conductor.send.progress':
      return undefined;
    case 'conductor.compaction': {
      const compaction = event.event;
      if (compaction.type === 'start' && compaction.trigger === 'highMark') {
        return 'conductor.compaction start reason=manual trigger=highMark';
      }
      if (compaction.type === 'input') {
        return [
          'conductor.compaction input',
          `reason=${compaction.reason}`,
          `messages=${compaction.messagesToSummarize}`,
          `estimatedTokens=${compaction.estimatedTokens}`,
          `tokensBefore=${compaction.tokensBefore}`,
          `isSplitTurn=${compaction.isSplitTurn}`,
        ].join(' ');
      }
      if (compaction.type === 'stage') {
        const { diagnostic: d } = compaction;
        const fields = [`reason=${compaction.reason}`, `stage=${d.stage}`, `outcome=${d.outcome}`, `elapsedMs=${d.elapsedMs}`, `sdkRequestedMaxTokens=${compaction.requestedMaxTokens}`];
        if (d.attempt !== undefined) fields.push(`attempt=${d.attempt}`);
        if (d.streamInvoked !== undefined) fields.push(`streamInvoked=${d.streamInvoked}`);
        if (d.targetTokens !== undefined) fields.push(`targetTokens=${d.targetTokens}`);
        if (d.outputTokens !== undefined) fields.push(`outputTokens=${d.outputTokens}`);
        if (d.outputTokensSource !== undefined) fields.push(`outputTokensSource=${d.outputTokensSource}`);
        if (d.candidate) {
          fields.push(`candidateAttempt=${d.candidate.attempt}`, `candidateState=${d.candidate.state}`);
          if (d.candidate.outputTokens !== undefined) fields.push(`candidateOutputTokens=${d.candidate.outputTokens}`);
          if (d.candidate.outputTokensSource !== undefined) fields.push(`candidateOutputTokensSource=${d.candidate.outputTokensSource}`);
        }
        if (d.stopReason !== undefined) fields.push(`stopReason=${d.stopReason}`);
        if (d.estimatedInputTokens !== undefined) fields.push(`piAiEstimatedInput=${d.estimatedInputTokens}`);
        if (d.request) {
          fields.push(`requestCapField=${d.request.capField}`);
          if (d.request.maxTokens !== undefined) fields.push(`requestMaxTokens=${d.request.maxTokens}`);
          if (d.request.thinkingBudgetTokens !== undefined) fields.push(`requestThinkingBudget=${d.request.thinkingBudgetTokens}`);
          if (d.request.maxTokens !== undefined && d.request.thinkingBudgetTokens !== undefined) fields.push(`requestAnswerRoomIfThinkingFull=${d.request.maxTokens - d.request.thinkingBudgetTokens}`);
        }
        if (d.usage) {
          fields.push(`providerInputSemantics=${d.usage.inputSemantics}`);
          if (d.usage.inputTokens !== undefined) fields.push(`providerInput=${d.usage.inputTokens}`);
          if (d.usage.outputTokens !== undefined) fields.push(`providerOutput=${d.usage.outputTokens}`);
          if (d.usage.cacheReadTokens !== undefined) fields.push(`providerCacheRead=${d.usage.cacheReadTokens}`);
          if (d.usage.cacheWriteTokens !== undefined) fields.push(`providerCacheWrite=${d.usage.cacheWriteTokens}`);
          if (d.usage.reasoningTokens !== undefined) fields.push(`providerReasoning=${d.usage.reasoningTokens}`);
        }
        return `conductor.compaction stage ${fields.join(' ')}`;
      }
      if (compaction.type === 'state') {
        return `conductor.compaction state reason=${compaction.reason} estimatedTokens=${compaction.estimatedTokens} targetTokens=${compaction.targetTokens} targetRatio=${compaction.targetRatio.toFixed(3)}${compaction.workReferences ? ` workReferences=${compaction.workReferences.outcome} workReferencesCount=${compaction.workReferences.count}` : ''}`;
      }
      if (compaction.type !== 'end') return undefined;
      const observed: string[] = [];
      if (compaction.elapsedMs !== undefined) observed.push(`elapsedMs=${compaction.elapsedMs}`);
      if (compaction.providerUsage) {
        const usage = compaction.providerUsage;
        observed.push(`providerInputSemantics=${usage.inputSemantics}`, `providerStages=${usage.observedStages}/${usage.startedStages}`);
        if (usage.inputTokens !== undefined) observed.push(`providerInput=${usage.inputTokens}`);
        if (usage.outputTokens !== undefined) observed.push(`providerOutput=${usage.outputTokens}`);
        if (usage.cacheReadTokens !== undefined) observed.push(`providerCacheRead=${usage.cacheReadTokens}`);
        if (usage.cacheWriteTokens !== undefined) observed.push(`providerCacheWrite=${usage.cacheWriteTokens}`);
        if (usage.reasoningTokens !== undefined) observed.push(`providerReasoning=${usage.reasoningTokens}`);
      }
      const suffix = observed.length ? ` ${observed.join(' ')}` : '';
      if (compaction.outcome === 'failed') {
        return `conductor.compaction failed reason=${compaction.reason} error=${escapeTerminalControlCharacters(compaction.errorMessage ?? 'unknown')}${suffix}`;
      }
      if (compaction.outcome === 'aborted') {
        return `conductor.compaction aborted reason=${compaction.reason}${suffix}`;
      }
      const details = [
        `reason=${compaction.reason}`,
        ...observed,
        ...(compaction.tokensBefore !== undefined
          ? [`tokensBefore=${compaction.tokensBefore}`]
          : []),
        ...(compaction.estimatedTokensAfter !== undefined
          ? [`estimatedTokensAfter=${compaction.estimatedTokensAfter}`]
          : []),
      ];
      if (compaction.usage) {
        const usage = compaction.usage;
        details.push(
          `usage=input:${usage.inputTokens},output:${usage.outputTokens},total:${usage.totalTokens}`,
        );
        if (usage.reasoningTokens !== undefined) {
          details.push(`reasoning=${usage.reasoningTokens}`);
        }
        if (usage.cacheReadTokens !== undefined) {
          details.push(`cacheRead=${usage.cacheReadTokens}`);
        }
        if (usage.cacheWriteTokens !== undefined) {
          details.push(`cacheWrite=${usage.cacheWriteTokens}`);
        }
      }
      if (compaction.incomplete) {
        const failure = compaction.incomplete;
        return `conductor.compaction completed with incomplete checkpoint stage=${failure.stage} outcome=${failure.outcome}${failure.stopReason ? ` stopReason=${failure.stopReason}` : ''}${failure.candidate ? ` candidateAttempt=${failure.candidate.attempt} candidateState=${failure.candidate.state}${failure.candidate.outputTokens !== undefined ? ` candidateOutputTokens=${failure.candidate.outputTokens}` : ''}${failure.candidate.outputTokensSource ? ` candidateOutputTokensSource=${failure.candidate.outputTokensSource}` : ''}` : ''} ${details.join(' ')}`;
      }
      return `conductor.compaction success ${details.join(' ')}`;
    }
    case 'conductor.retry':
      return event.event.type === 'auto_retry_end' && !event.event.success
        ? `conductor.retry failed attempt=${event.event.attempt} error=${escapeTerminalControlCharacters(event.event.finalError ?? 'unknown')}`
        : undefined;
    case 'conductor.transport.reconnect': {
      let line = `conductor.transport.reconnect status=${escapeTerminalControlCharacters(event.status)} agentId=${event.agentId}`;
      if (event.source) {
        line += ` source=${event.source}`;
      }
      if (event.error) {
        line += ` error=${event.error}`;
      }
      return line;
    }
    case 'permission.pending':
      return renderSessionLogEvent(event);
    case 'permission.cleanup': {
      const worker = event.workerId ? ` worker=${event.workerId}` : '';
      const ids = event.entries.map((entry) => entry.id).join(',');
      return `permission.cleanup reason=${event.reason}${worker} count=${event.entries.length}${ids ? ` ids=${ids}` : ''}`;
    }
    case 'conductor.send': {
      if (event.status !== 'error' && !verbose) return undefined;
      let line = `conductor.send n=${event.sendCount} status=${escapeTerminalControlCharacters(event.status)} workerDone=${event.workerDispatches} workerFailed=${event.workerFailures}`;
      if (event.status === 'error') {
        const detail = event.error?.message ?? 'unknown error';
        const guidance = classifyConductorSendError(
          detail,
          event.error?.code,
        );
        line += ` 障害種別=${guidance.category}。復旧=${guidance.recovery}。 error=${detail}`;
        if (event.error?.code) {
          line += ` code=${event.error.code}`;
        }
      }
      return line;
    }
    case 'conductor.outbound':
      return `worker.prompt workers=${event.workers.length} mode=${event.mode}${event.workers.length > 0 ? ` names=${event.workers.join(',')}` : ''}`;
    case 'harness.worker.bootstrap':
      return `worker.prompt workers=${event.workers.length} mode=${event.mode}`;
    case 'worker.round':
      if (!verbose) return undefined;
      return `worker.round name=${event.dispatch.name} kind=${event.dispatch.kind} source=${event.dispatch.source ?? 'conductor'} stopReason=${event.dispatch.promptResult.stopReason} path=${event.dispatch.worktree.path}`;
    case 'worker.failed': {
      const failure = event.failure;
      const scope = failure.scope ?? 'worker';
      const label =
        scope === 'round'
          ? 'worker.round.failed'
          : scope === 'recreate'
            ? 'worker.session.recreate.failed'
            : 'worker.failed';
      const stage = failure.failureStage
        ? ` stage=${escapeTerminalControlCharacters(failure.failureStage)}`
        : '';
      const acpSessionId = failure.acpSessionId
        ? ` acpSessionId=${escapeTerminalControlCharacters(failure.acpSessionId)}`
        : '';
      const restartSessionId = failure.restartSessionId
        ? ` restartSessionId=${escapeTerminalControlCharacters(failure.restartSessionId)}`
        : '';
      return `${label} name=${escapeTerminalControlCharacters(failure.name)} kind=${escapeTerminalControlCharacters(failure.kind)}${stage}${acpSessionId}${restartSessionId} error=${escapeTerminalControlCharacters(failure.error)}`;
    }
    case 'worker.process.stderr': {
      const name = event.workerName ? ` name=${event.workerName}` : '';
      return `worker.stderr${name} ${event.line}`;
    }
    case 'session.stop':
      if (event.stopReason === 'completed' && !verbose) return undefined;
      return `session.stop reason=${event.stopReason}`;
    case 'harness.github.update':
      if (!verbose) return undefined;
      return `github.update items=${event.itemCount}`;
    case 'harness.github.monitor_error':
      return `github.monitor_error ${event.message}`;
    case 'harness.github.monitor_recovered':
      return `github.monitor_recovered suppressed=${event.suppressedErrorCount}`;
    case 'harness.warning':
      return `warning: ${event.message}`;
    case 'harness.teardown': {
      if (!event.force && event.durationMs < 1000) {
        return undefined;
      }
      const phases = Object.entries(event.phases)
        .map(([name, ms]) => `${name}=${ms}ms`)
        .join(' ');
      return `teardown force=${event.force} total=${event.durationMs}ms${phases ? ` ${phases}` : ''}`;
    }
    case 'harness.teardown.phase':
      if (!verbose) return undefined;
      return `teardown.phase ${event.phase}`;
    default:
      return undefined;
  }
}

/** observation sink と TUI 活動ログで共有する行本文（prefix なし）。 */
export function formatObservationLogBody(event: SessionLogEvent): string | undefined {
  switch (event.type) {
    case 'open.question.enqueued':
      return `${event.question.id} [${event.question.responseType}] ${event.question.question}${event.question.choices?.length ? ` choices=${event.question.choices.map(({ id, label }) => `${id}:${label}`).join(',')}` : ''}`;
    case 'escalation.recorded': {
      const assent =
        event.record.assent === undefined ? '' : ` assent=${event.record.assent}`;
      const selectedChoice =
        event.record.selectedChoice === undefined
          ? ''
          : ` selectedChoice=${event.record.selectedChoice}`;
      const approved =
        event.record.approved === undefined
          ? ''
          : ` approved=${event.record.approved}`;
      return `${event.record.question} → ${event.record.answer}${assent}${selectedChoice}${approved}`;
    }
    case 'session.worktree.notice':
      return '特別モード: メイン worktree で直接作業します（isolated worktree は作りません）';
    case 'harness.worktree.remove_skipped':
      return `[worktree] ⚠️ worktree の削除をスキップしました path=${event.path} reason=${event.reason}。手動復旧: 変更を commit または stash してから git worktree remove ${event.path} を実行してください。`;
    case 'harness.worktree.remove_failed': {
      const error = summarizeWorktreeError(event.error);
      const reason = error.startsWith('git worktree remove failed')
        ? `git error: ${error}`
        : `cleanup error: ${error}`;
      return `[worktree] ⚠️ worktree の削除に失敗しました path=${event.path} reason=${reason}。手動復旧: 変更を commit または stash してから git worktree remove ${event.path} を実行してください。`;
    }
    case 'session.continue':
      return `resuming session: conductorAgentId=${event.conductorAgentId}`;
    case 'session.post_loop_wait':
      return '自律作業が一段落しました。';
    case 'session.operator_exit':
      return '終了しています…';
    case 'session.operator_close':
      return 'セッションを保存して閉じています…';
    case 'conductor.dispatch_hold':
      if (event.status === 'enabled') {
        return 'dispatch hold enabled';
      }
      if (event.status === 'released') {
        return `released (flushed ${event.flushedEventCount ?? 0} events)`;
      }
      return undefined;
    case 'conductor.auth.recovery':
      return event.hint;
    case 'conductor.auth.reconnect': {
      const status =
        event.status === 'succeeded'
          ? '成功'
          : event.status === 'failed'
            ? '失敗'
            : '試行';
      return `[auth] conductor 再接続${status} agentId=${event.agentId}${event.source ? ` source=${event.source}` : ''}${event.error ? ` error=${event.error}` : ''}`;
    }
    case 'conductor.transport.reconnect': {
      const action =
        event.status === 'attempt'
          ? '試行'
          : event.status === 'succeeded'
            ? '成功'
            : '失敗';
      const source = event.source ?? 'automatic';
      const kind = source === 'manual' ? 'manual' : 'transport';
      return `[${kind}] conductor 再接続${action} agentId=${event.agentId} source=${source}${event.error ? ` error=${event.error}` : ''}`;
    }
    default:
      return undefined;
  }
}

/** 非 TTY observation sink 向けの stderr 1 行（prefix 付き。auth recovery は hint をそのまま）。 */
export function formatObservationStderrLine(event: SessionLogEvent): string | undefined {
  if (
    event.type === 'conductor.auth.recovery' ||
    event.type === 'conductor.auth.reconnect' ||
    event.type === 'conductor.transport.reconnect' ||
    event.type === 'harness.worktree.remove_skipped' ||
    event.type === 'harness.worktree.remove_failed'
  ) {
    const body = formatObservationLogBody(event);
    return body;
  }

  const body = formatObservationLogBody(event);
  if (!body) {
    return undefined;
  }

  switch (event.type) {
    case 'open.question.enqueued':
      return `[open question] ${body}`;
    case 'escalation.recorded':
      return `[operator answer] ${body}`;
    case 'session.worktree.notice':
      return `[worktree] ${body}`;
    case 'session.continue':
      return `[continue] ${body}`;
    case 'session.post_loop_wait':
      return `\n${body}\n`;
    case 'session.operator_exit':
    case 'session.operator_close':
      return `\n${body}\n`;
    case 'conductor.dispatch_hold':
      return `[observation] ${body}`;
    default:
      return undefined;
  }
}

function summarizeWorktreeError(error: string): string {
  const summary = error.replace(/\s+/g, ' ').trim();
  if (summary.length <= 240) {
    return summary;
  }
  return `${summary.slice(0, 237)}...`;
}

/** TUI 活動ログ向け conductor 応答本文。 */
export function formatConductorActivityBody(event: SessionLogEvent): string | undefined {
  if (event.type !== 'conductor.send') {
    return undefined;
  }
  if (event.status === 'finished' && event.result?.trim()) {
    return event.result.trim();
  }
  return undefined;
}
