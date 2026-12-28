import { resolve } from 'node:path';
import {
  findLatestSessionResumeStoreForIssue,
  loadEnsembleConfig,
  loadProfile,
  resolveConductorModelId,
  resolveConductorReasoning,
  resolveConductorVerboseSetting,
  resolveGitHubMonitorDebounceMs,
  resolveGitHubMonitorEnabled,
  resolveSessionMaxTurns,
  resolveSessionPostLoopWait,
  resolveSessionWorktreeMode,
  runIssueSession,
  SessionLogger,
  type ConductorSessionResult,
  type EnsembleConfig,
} from '@agents-ensemble/core';
import { bindAsyncOperatorInput, notifyOperatorInputReprompt } from './async-operator-input.js';
import {
  isOperatorInputInteractive,
  isOperatorInputTty,
  isOperatorRecoveryInspectionTty,
} from './prompt-operator-input.js';
import { parseWorktreeMode } from './parse-worktree-mode.js';
import { createSessionDisplaySink } from './display/create-session-display-sink.js';
import { selectSessionDisplayBackend } from './display/select-session-display-backend.js';
import { createHarnessSink, createObservationSink } from './session-sinks.js';
import { createIssueSessionTuiHost } from './tui/create-issue-session-tui-host.js';
import { readCliPackageVersion } from './cli-version.js';
import { resolveStartupProjectTrust } from './project-trust-command.js';
import { closingExitCode } from './closing-summary.js';
import {
  normalizeInitialOperatorMessage,
  resolveInitialOperatorMessage,
} from './operator-message.js';

export interface IssueCommandOptions {
  repoRoot: string;
  conductorCwd: string;
  resume?: string;
  continue?: boolean;
  configPath?: string;
  profile?: string;
  model?: string;
  reasoning?: string;
  verbose?: boolean;
  maxTurns?: number;
  noMaxTurns?: boolean;
  noWait?: boolean;
  worktree?: string;
  defaultAcpCli?: string;
  defaultAcpCommand?: string;
  defaultAcpArgs?: string[];
  /** Absolute CLI entrypoint inherited by local worker ACP backends. */
  secretCliEntrypoint?: string;
  /** `ensemble issue <ref> [message...]` の初回オペレータメッセージ。 */
  initialOperatorMessage?: string;
  /** commander の `--no-github-monitor` 用。false で監視無効。 */
  githubMonitor?: boolean;
  githubMonitorDebounceMs?: number;
  /** permission 停滞警告の閾値（ms）。未指定時は core の既定値を使う。 */
  permissionDeadlockStallMs?: number;
  /** dispatch hold リマインド間隔（ms）。未指定時は core の既定値を使う。 */
  dispatchHoldReminderMs?: number;
}

export interface IssueCommandDeps {
  isOperatorInputInteractive?: typeof isOperatorInputInteractive;
  isOperatorInputTty?: typeof isOperatorInputTty;
  isOperatorRecoveryInspectionTty?: typeof isOperatorRecoveryInspectionTty;
  runIssueSession?: typeof runIssueSession;
  loadProfile?: typeof loadProfile;
  loadEnsembleConfig?: typeof loadEnsembleConfig;
  SessionLogger?: typeof SessionLogger;
  findLatestSessionResumeStoreForIssue?: typeof findLatestSessionResumeStoreForIssue;
  writeStderr?: (message: string) => void;
}

export interface ResolveResumeAgentIdResult {
  resumeAgentId?: string;
  continuedFromResumeStore?: string;
}

/** `ensemble issue` の結果をプロセス終了コードへ変換する。 */
export function issueCommandExitCode(
  result: Pick<ConductorSessionResult, 'stopReason'> & Partial<Pick<ConductorSessionResult, 'closing'>>,
): number {
  return closingExitCode(result);
}

/** `--resume` / `--continue` から `runIssueSession` に渡す `resumeAgentId` を解決する。 */
export async function resolveResumeAgentIdFromOptions(
  options: Pick<IssueCommandOptions, 'resume' | 'continue'>,
  context: { issueUrl: string; repoRoot: string },
  deps: Pick<IssueCommandDeps, 'findLatestSessionResumeStoreForIssue'> = {},
): Promise<ResolveResumeAgentIdResult> {
  if (options.resume && options.continue) {
    throw new Error('Cannot use --continue and --resume together');
  }
  if (options.resume) {
    return { resumeAgentId: options.resume };
  }
  if (!options.continue) {
    return {};
  }

  const findLatest =
    deps.findLatestSessionResumeStoreForIssue ?? findLatestSessionResumeStoreForIssue;
  const resumeStore = await findLatest({
    repoRoot: context.repoRoot,
    issueUrl: context.issueUrl,
  });
  if (!resumeStore) {
    throw new Error(
      `No saved session resume store found for issue ${context.issueUrl}. Start a new session without --continue.`,
    );
  }

  return {
    resumeAgentId: resumeStore.conductorAgentId,
    continuedFromResumeStore: resumeStore.conductorAgentId,
  };
}

/** `ensemble issue` の CLI オプションから `runIssueSession` に渡す `maxTurns` を決定する。 */
export function resolveIssueSessionMaxTurns(
  options: Pick<IssueCommandOptions, 'maxTurns' | 'noMaxTurns'>,
  interactive: boolean,
  config?: EnsembleConfig,
): number {
  return resolveSessionMaxTurns({
    interactive,
    cliNoMaxTurns: options.noMaxTurns,
    cliMaxTurns: options.maxTurns,
    config,
  });
}

export async function executeIssueCommand(
  issueUrl: string,
  options: IssueCommandOptions,
  deps: IssueCommandDeps = {},
): Promise<ConductorSessionResult> {
  const isInteractive =
    deps.isOperatorInputInteractive ?? isOperatorInputInteractive;
  const isTty = deps.isOperatorInputTty ?? isOperatorInputTty;
  const canInspectRecovery =
    deps.isOperatorRecoveryInspectionTty ?? isOperatorRecoveryInspectionTty;
  const runSession = deps.runIssueSession ?? runIssueSession;
  const loadProfileFn = deps.loadProfile ?? loadProfile;
  const loadConfig = deps.loadEnsembleConfig ?? loadEnsembleConfig;
  const SessionLoggerCtor = deps.SessionLogger ?? SessionLogger;
  const writeStderr =
    deps.writeStderr ?? ((message: string) => void process.stderr.write(`${message}\n`));

  const initialOperatorMessage = normalizeInitialOperatorMessage(
    options.initialOperatorMessage,
  );
  // 起動前に CLI / env の併用を検出し、セッションを開始しない。
  const resolvedInitialOperatorMessage = resolveInitialOperatorMessage(
    initialOperatorMessage,
  );

  const repoRoot = resolve(options.repoRoot);
  const projectTrust = await resolveStartupProjectTrust(repoRoot);
  const ensembleConfig = await loadConfig(repoRoot, {
    projectTrusted: projectTrust.trusted,
    ...(options.configPath !== undefined ? { configPath: options.configPath } : {}),
  });
  const conductorReasoning = resolveConductorReasoning(options.reasoning, {
    config: ensembleConfig,
  });
  const conductorVerbose = resolveConductorVerboseSetting({
    cliVerbose: options.verbose,
    config: ensembleConfig,
  });
  const workerWorktreeMode = parseWorktreeMode(
    resolveSessionWorktreeMode({
      cliWorktree: options.worktree,
      config: ensembleConfig,
    }),
  );
  const { profile, profilePath } = await loadProfileFn({
    profile: options.profile,
    cwd: repoRoot,
    config: ensembleConfig,
    projectTrusted: projectTrust.trusted,
  });
  const { resumeAgentId, continuedFromResumeStore } = await resolveResumeAgentIdFromOptions(
    options,
    { issueUrl, repoRoot },
    deps,
  );
  if (initialOperatorMessage && resumeAgentId) {
    writeStderr(
      'Warning: the initial CLI operator message is ignored with --continue or --resume.',
    );
  }
  const initialOperatorMessageForBinding = resumeAgentId
    ? undefined
    : initialOperatorMessage;
  const resolvedInitialOperatorMessageForBinding = resumeAgentId
    ? resolveInitialOperatorMessage()
    : resolvedInitialOperatorMessage;
  const interactive = isInteractive(initialOperatorMessageForBinding);
  const hasOneShotOperatorMessage = Boolean(resolvedInitialOperatorMessageForBinding);
  const tty = isTty();
  const operatorCanInspectRecovery = canInspectRecovery();
  const useTui = interactive && tty;
  const tuiHost = useTui
    ? createIssueSessionTuiHost(issueUrl, {
        config: ensembleConfig,
        initialOperatorMessage: initialOperatorMessageForBinding,
        verbose: conductorVerbose,
      })
    : undefined;
  const sessionLogger = new SessionLoggerCtor({ issueUrl, repoRoot });
  if (useTui) {
    sessionLogger.subscribe(tuiHost!.telemetrySink);
  } else {
    sessionLogger.subscribe(
      createHarnessSink({ verbose: conductorVerbose, writeStderr }),
    );
    sessionLogger.subscribe(createObservationSink({ writeStderr }));
  }
  sessionLogger.subscribe(
    createSessionDisplaySink({
      backend:
        tuiHost?.displayBackend ??
        selectSessionDisplayBackend({ interactive: interactive && !useTui }),
      onOpenQuestionEnqueued: tuiHost?.notifyReprompt ?? notifyOperatorInputReprompt,
    }),
  );

  if (workerWorktreeMode === 'in_repo') {
    sessionLogger.emit({ type: 'session.worktree.notice', mode: workerWorktreeMode });
  }
  if (continuedFromResumeStore) {
    sessionLogger.emit({
      type: 'session.continue',
      conductorAgentId: continuedFromResumeStore,
    });
  }

  const maxTurns = resolveIssueSessionMaxTurns(options, interactive, ensembleConfig);
  const postLoopWait = resolveSessionPostLoopWait({
    cliNoWait: options.noWait,
    config: ensembleConfig,
  });
  const githubMonitorEnabled = resolveGitHubMonitorEnabled({
    cliDisabled: options.githubMonitor === false,
    config: ensembleConfig,
  });
  const githubMonitorDebounceMs = resolveGitHubMonitorDebounceMs({
    cliDebounceMs: options.githubMonitorDebounceMs,
    config: ensembleConfig,
  });

  const defaultAcp =
    options.defaultAcpCli ||
    options.defaultAcpCommand ||
    (options.defaultAcpArgs && options.defaultAcpArgs.length > 0)
      ? {
          ...(options.defaultAcpCli ? { defaultAcpCli: options.defaultAcpCli } : {}),
          ...(options.defaultAcpCommand
            ? { defaultAcpCommand: options.defaultAcpCommand }
            : {}),
          ...(options.defaultAcpArgs && options.defaultAcpArgs.length > 0
            ? { defaultAcpArgs: options.defaultAcpArgs }
            : {}),
        }
      : undefined;

  try {
    return await runSession({
      issueUrl,
      repoRoot,
      conductorCwd: resolve(options.conductorCwd),
      projectTrusted: projectTrust.trusted,
      cliPackageVersion: readCliPackageVersion(),
      resumeAgentId,
      ensembleConfig,
      profile,
      profilePath,
      modelId: resolveConductorModelId(options.model, { config: ensembleConfig }),
      ...(conductorReasoning !== undefined
        ? { reasoning: conductorReasoning }
        : {}),
      maxTurns,
      useTui,
      workerWorktreeMode,
      sessionLogger,
      ...(githubMonitorEnabled ? {} : { disableGitHubMonitor: true }),
      githubMonitorDebounceMs,
      ...(options.permissionDeadlockStallMs !== undefined
        ? { permissionDeadlockStallMs: options.permissionDeadlockStallMs }
        : {}),
      ...(options.dispatchHoldReminderMs !== undefined
        ? { dispatchHoldReminderMs: options.dispatchHoldReminderMs }
        : {}),
      ...(defaultAcp ? { defaultAcp: { ...defaultAcp, config: ensembleConfig } } : { defaultAcp: { config: ensembleConfig } }),
      ...(options.secretCliEntrypoint
        ? { secretCliEntrypoint: options.secretCliEntrypoint }
        : {}),
      ...(interactive
        ? {
            bindOperatorInput:
              tuiHost?.bindOperatorInput ??
              ((api) =>
                bindAsyncOperatorInput(api, {
                  issueUrl,
                  initialOperatorMessage: initialOperatorMessageForBinding,
                })),
            // A TTY remains interactive after the initial message, so keep
            // the normal TTY policy even when that message was injected
            // through the CLI or environment.
            continueOnConductorError: tty || !hasOneShotOperatorMessage,
            ...(!tty && hasOneShotOperatorMessage
              ? {
                  stopOnUnansweredInput: true,
                }
              : {}),
            ...(tty && postLoopWait
              ? {
                  waitForOperatorExit: true,
                }
              : {}),
            operatorCanInspectRecovery,
          }
        : {}),
    });
  } finally {
    tuiHost?.dispose();
  }
}
