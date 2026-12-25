#!/usr/bin/env node

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import {
  DEFAULT_DISPATCH_HOLD_REMINDER_MS,
  DEFAULT_PERMISSION_DEADLOCK_STALL_MS,
  CONDUCTOR_MODEL_ID_ENV,
  listConductorModels,
  resolveConductorModelId,
  resolvePiModelDetails,
  resolveIssueUrl,
  escapeTerminalControlCharacters,
  renameWorkspaceSlug,
  recoverWorkspaceRename,
  getProjectTrust,
  setProjectTrust,
} from '@agents-ensemble/core';
import {
  exportSessionBundle,
  readWorkerJudgeHistory,
  type ExportSessionBundleResult,
} from '@agents-ensemble/core/operator-runtime';
import { readCliPackageVersion } from './cli-version.js';
import { executeIssueCommand, issueCommandExitCode } from './issue-command.js';
import {
  executeRunCommand,
  formatRunWorkspaceListText,
  listRunWorkspaces,
  runCommandExitCode,
} from './run-command.js';
import { formatModelsListJson, formatModelsListNote, formatModelsListText } from './format-models-list.js';
import { formatModelDetailsJson, formatModelDetailsText } from './format-model-details.js';
import { isOperatorInputTty } from './prompt-operator-input.js';
import { resolveIssueSummaryFormat } from './resolve-summary-format.js';
import { writeIssueSessionSummary } from './write-issue-session-summary.js';
import { closingFromError, formatClosingSummary } from './closing-summary.js';
import { formatProfilesListJson, formatProfilesListText } from './format-profiles-list.js';
import { normalizeInitialOperatorMessage } from './operator-message.js';
import {
  formatSessionListText,
  formatSessionMessagesText,
  formatSessionShowText,
  formatSessionWorkerMessagesText,
  listSavedSessionMessages,
  listSavedSessions,
  listSavedWorkerGenerations,
  readSavedSessionWorkerMessages,
  showSavedSession,
} from './session-command.js';
import { runSessionTimelineCommand } from './session-timeline-command.js';
import {
  formatCompactionsText,
  formatWorkUnitsText,
  openSavedTranscript,
  readSavedTranscriptPages,
  type SavedTranscriptSelector,
  type TranscriptOptions,
} from './session-transcript.js';
import {
  runConductorAuthStatus,
  runConductorClearCommand,
  runConductorLogin,
  runConductorSetCommand,
  runConductorLogout,
  resolveConductorCommandContext,
  type ConductorCommandOptions,
} from './conductor-auth-command.js';
import { runSetupCommand } from './setup-command.js';
import { runDoctorCommand } from './doctor-command.js';
import { runDoctorCheckCommand } from './doctor-check-command.js';
import {
  runPiModelsAdd,
  runPiModelsDiff,
  runPiModelsRemote,
  type PiModelsSyncTarget,
} from './pi-model-catalog-command.js';
import { runPiModelsRemove, runPiModelsSelect, runPiModelsStoreSync } from './pi-model-management-command.js';
import { runSecretExec, runSecretPush } from './secret-command.js';
import { registerNotesCommand } from './notes-command.js';
import { withEffectiveConfigPath } from './resolve-config-path.js';
import { readSchedulingStats } from './session-scheduling-stats.js';
import { formatProjectTrust } from './project-trust-command.js';

const program = new Command();
const cliEntrypoint = fileURLToPath(import.meta.url);

// トップレベルとサブコマンドで同名の `--config` が競合しないよう、
// オプションは現れる階層で解釈させる（位置依存）。これによりサブコマンド位置の
// `--config`（operator-agent 系では別意味）は子の options に入り、親に寄せられない。
program.enablePositionalOptions();

program
  .name('ensemble')
  .description('Issue-based agent orchestration')
  .version(readCliPackageVersion())
  .option(
    '--config <path>',
    'Use this file instead of ~/.ensemble/config.yaml (applies to commands that read ensemble config; a subcommand --config takes precedence; ignored by operator-agent commands, whose --config has a different meaning)',
  );

/** サブコマンド位置の `--config` を優先し、なければトップレベルの値を寄せる。 */
function topLevelConfigPath(): string | undefined {
  return program.opts<{ config?: string }>().config;
}
function withTopLevelConfig<T extends { config?: string; configPath?: string }>(
  options: T,
): T & { configPath?: string } {
  return withEffectiveConfigPath(options, topLevelConfigPath());
}

registerNotesCommand(program);

const trust = program.command('trust').description('Inspect or change the Ensemble project trust decision');
for (const action of ['status', 'allow', 'deny', 'reset'] as const) {
  trust.command(action)
    .option('--repo-root <path>', 'Project root', process.cwd())
    .action((options: { repoRoot: string }) => {
      const status = action === 'status'
        ? getProjectTrust(options.repoRoot)
        : setProjectTrust(options.repoRoot, action === 'reset' ? null : action === 'allow');
      console.log(formatProjectTrust(status, action !== 'status'));
    });
}

const secret = program
  .command('secret')
  .description('One-time operator-approved secret input for a waiting worker command');

secret
  .command('exec')
  .description('Wait for one secret value, then run a command with it in one env variable')
  .requiredOption('--label <label>', 'Operator-facing name of the secret target')
  .requiredOption('--env <name>', 'Environment variable name for the one-time value')
  .argument('<command>', 'Target executable')
  .argument('[args...]', 'Target argv; put -- before target options')
  .action(
    async (
      command: string,
      args: string[],
      options: { label: string; env: string },
    ) => {
      process.exitCode = await runSecretExec({
        label: options.label,
        envName: options.env,
        command,
        args: args ?? [],
      });
    },
  );

secret
  .command('push')
  .description('Approve a displayed one-time request and submit its value from stdin')
  .argument('<socketPath>', 'Live session secret IPC socket')
  .argument('<requestId>', 'One-time request capability shown by the harness')
  .action(async (socketPath: string, requestId: string) => {
    process.exitCode = await runSecretPush(socketPath, requestId);
  });

program
  .command('operator-agent')
  .description('Chat with an operator agent using a user-scoped operator profile')
  .option('--config <path>', 'Select an operator-agent config file (top-level --config is ignored for this command)')
  .option('--profile <name>', 'Select a profile from the chosen operator-agent config')
  .option(
    '--repo-filter <owner/repo|owner/*>',
    'Limit Issue sessions to matching repositories (repeatable)',
    (value: string, previous: string[]) => [...previous, value],
    [],
  )
  .addOption(
    new Option('--resume <operatorAgentId>', 'Resume a specific saved conversation')
      .conflicts('new'),
  )
  .addOption(
    new Option('--new', 'Start a new conversation and keep all existing conversations')
      .conflicts('resume'),
  )
  .action(async (options: {
    config?: string;
    profile?: string;
    repoFilter: string[];
    resume?: string;
    new: boolean;
  }) => {
    try {
      const { runOperatorAgent } = await import('@agents-ensemble/operator-agent');
      await runOperatorAgent({
        configPath: options.config,
        profile: options.profile,
        repoFilters: options.repoFilter,
        resumeId: options.resume,
        newSession: options.new,
      });
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command('operator-workspace-maintain')
  .description('Hold the workspace lock while inspecting an interrupted move')
  .requiredOption('--profile <name>', 'Operator profile name')
  .option('--config <path>', 'Select the operator-agent config namespace (top-level --config is ignored for this command)')
  .action(async (options: { profile: string; config?: string }) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Workspace maintenance requires an interactive TTY.');
    const { maintainOperatorWorkspace } = await import('@agents-ensemble/operator-agent');
    const { createInterface } = await import('node:readline/promises');
    await maintainOperatorWorkspace(options.profile, async (status, journal) => {
      console.log(JSON.stringify(status, null, 2));
      console.log(`Journal: ${journal}`);
      console.log('Inspect and preserve all data using another terminal. Keep this command running.');
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await prompt.question('When preservation is complete, type COMPLETE to remove the journal; anything else leaves it in place: ');
        return answer === 'COMPLETE';
      } finally { prompt.close(); }
    }, { configPath: options.config });
  });

const session = program
  .command('session')
  .description(
    'Read saved conductor and worker session data without starting an agent',
  );

session
  .command('scheduling-stats')
  .description('Summarize saved operator-agent scheduling events')
  .option('--profile <name>', 'Filter by operator profile')
  .option('--config <path>', 'Select the operator-agent config namespace (top-level --config is ignored for this command)')
  .option('--since <date>', 'Inclusive start time')
  .option('--until <date>', 'Exclusive end time')
  .option('--json', 'Output JSON')
  .action(async (options: { profile?: string; config?: string; since?: string; until?: string; json?: boolean }) => {
    try {
      const result = await readSchedulingStats({
        ...options,
        configPath: options.config,
      });
      console.log(options.json ? JSON.stringify(result, null, 2) : Object.entries(result).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).join('\n'));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

session
  .command('export')
  .description(
    'Export a raw saved session bundle for offline analysis (may contain secrets; workspace usage history is unsupported)',
  )
  .argument('<conductorAgentId>', 'Conductor session id')
  .requiredOption('--output <dir>', 'Create a new bundle directory at this path')
  .option(
    '--repo-root <path>',
    'Current clone for local fallback paths; session lookup uses an explicit GitHub scope',
    process.cwd(),
  )
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option(
    '--include-tool-calls',
    'Include optional tool-call snapshot history when available',
  )
  .option('--summary <path>', 'Copy an existing SessionSummary JSON file')
  .option('--harness-log <path>', 'Copy a captured harness stderr log')
  .option('--json', 'Output the bundle result and manifest as JSON')
  .action(
    async (
      conductorAgentId: string,
      options: {
        output: string;
        repoRoot: string;
        githubRepo?: string;
        issueUrl?: string;
        includeToolCalls?: boolean;
        summary?: string;
        harnessLog?: string;
        json?: boolean;
      },
    ) => {
      try {
        const result = await exportSessionBundle({
          repoRoot: options.repoRoot,
          conductorAgentId,
          githubRepo: options.githubRepo,
          issueUrl: options.issueUrl,
          outputDirectory: options.output,
          ensembleVersion: readCliPackageVersion(),
          cliVersion: readCliPackageVersion(),
          includeToolCalls: options.includeToolCalls,
          summaryPath: options.summary,
          harnessLogPath: options.harnessLog,
        });
        console.log(
          options.json
            ? JSON.stringify(result, null, 2)
            : formatSessionExportText(result),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

session
  .command('list')
  .description('List local saved sessions across all repositories by default')
  .option(
    '--repo-root <path>',
    'Current clone for local fallback paths; it does not limit slug lookup',
    process.cwd(),
  )
  .option('--github-repo <owner/repo>', 'Filter by GitHub repository slug')
  .option('--issue-url <url>', 'Filter by GitHub Issue URL or workspace://<slug> (required to list workspace sessions)')
  .option('--conductor-agent-id <id>', 'Filter by conductor session id')
  .option(
    '--limit <n>',
    'Page size (1–500); without a limit, return every matching local session',
    parseSessionListLimit,
  )
  .option('--cursor <cursor>', 'Continue from the previous page')
  .option('--json', 'Output JSON')
  .action(
    async (options: {
      repoRoot: string;
      githubRepo?: string;
      issueUrl?: string;
      conductorAgentId?: string;
      limit?: number;
      cursor?: string;
      json?: boolean;
    }) => {
      try {
        const result = await listSavedSessions({
          repoRoot: options.repoRoot,
          githubRepo: options.githubRepo,
          issueUrl: options.issueUrl,
          conductorAgentId: options.conductorAgentId,
          limit: options.limit,
          cursor: options.cursor,
        });
        console.log(
          options.json
            ? JSON.stringify(result, null, 2)
            : formatSessionListText(result),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

session
  .command('show')
  .description('Show saved session metadata and related YAML summaries')
  .argument('<conductorAgentId>', 'Conductor session id')
  .option(
    '--repo-root <path>',
    'Current clone for local fallback paths',
    process.cwd(),
  )
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option('--json', 'Output JSON')
  .action(
    async (
      conductorAgentId: string,
      options: {
        repoRoot: string;
        githubRepo?: string;
        issueUrl?: string;
        json?: boolean;
      },
    ) => {
      try {
        const result = await showSavedSession({
          repoRoot: options.repoRoot,
          conductorAgentId,
          githubRepo: options.githubRepo,
          issueUrl: options.issueUrl,
        });
        console.log(
          options.json
            ? JSON.stringify(result, null, 2)
            : formatSessionShowText(result),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

session
  .command('work-units')
  .description('List saved Pi conductor work units; counts message and custom_message entries (may contain secrets)')
  .argument('<conductorAgentId>', 'Conductor session id')
  .option('--repo-root <path>', 'Current clone for local fallback paths', process.cwd())
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option('--json', 'Output JSON')
  .action(async (conductorAgentId: string, options: Omit<SavedTranscriptSelector, 'conductorAgentId'> & { json?: boolean }) => {
    try {
      const snapshot = await openSavedTranscript({ ...options, conductorAgentId });
      const workUnits = snapshot.listWorkUnits();
      console.log(options.json
        ? JSON.stringify({ conductorAgentId, workUnits }, null, 2)
        : formatWorkUnitsText(conductorAgentId, workUnits));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

session
  .command('compactions')
  .description('List compaction entry IDs on the active Pi conductor branch for transcript --start/--end')
  .argument('<conductorAgentId>', 'Conductor session id')
  .option('--repo-root <path>', 'Current clone for local fallback paths', process.cwd())
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option('--json', 'Output JSON')
  .action(async (conductorAgentId: string, options: Omit<SavedTranscriptSelector, 'conductorAgentId'> & { json?: boolean }) => {
    try {
      const snapshot = await openSavedTranscript({ ...options, conductorAgentId });
      const compactions = snapshot.listCompactions();
      console.log(options.json
        ? JSON.stringify({ conductorAgentId, compactions }, null, 2)
        : formatCompactionsText(conductorAgentId, compactions));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

session
  .command('transcript')
  .description('Read a raw Pi conductor transcript range (may contain secrets)')
  .argument('<conductorAgentId>', 'Conductor session id')
  .option('--repo-root <path>', 'Current clone for local fallback paths', process.cwd())
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option('--work-unit <entryId>', 'Work unit start entry ID')
  .option('--start <entryId>', 'Inclusive start entry ID (requires --end)')
  .option('--end <entryId>', 'Inclusive end entry ID (requires --start)')
  .option('--limit <n>', 'One-page soft message limit (default: 100)')
  .option('--all-pages', 'Read all pages from one snapshot; not live follow or resumable')
  .option('--page-size <n>', 'Soft message limit per page; requires --all-pages (default: 100)')
  .option('--json', 'Output JSON; with --all-pages output one JSON object per line (JSONL)')
  .action(async (conductorAgentId: string, options: Omit<SavedTranscriptSelector, 'conductorAgentId'> & TranscriptOptions & { json?: boolean }) => {
    try {
      for await (const page of readSavedTranscriptPages({ ...options, conductorAgentId }, options)) {
        const output = options.json
          ? JSON.stringify(page, null, options.allPages ? undefined : 2)
          : `Page ${page.page} (hasMore=${page.hasMore}, complete=${page.complete}):\n${JSON.stringify(page, null, 2)}`;
        // Await each write so large multi-page output respects stream backpressure.
        await new Promise<void>((resolveWrite, rejectWrite) => {
          process.stdout.write(`${output}\n`, (error) => error ? rejectWrite(error) : resolveWrite());
        });
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

session
  .command('messages')
  .description(
    'Show raw saved conductor provider history for local debugging (may contain secrets)',
  )
  .argument('<conductorAgentId>', 'Conductor session id')
  .option(
    '--repo-root <path>',
    'Current clone for local fallback paths',
    process.cwd(),
  )
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option(
    '--limit <n>',
    'Number of messages to return (default: 20, maximum: 100)',
    parseSessionLimit,
  )
  .option(
    '--order <order>',
    'Provider order: asc or desc (default: desc)',
    'desc',
  )
  .option('--cursor <providerId>', 'Exclusive provider history cursor')
  .option('--json', 'Output JSON')
  .action(
    async (
      conductorAgentId: string,
      options: {
        repoRoot: string;
        githubRepo?: string;
        issueUrl?: string;
        limit?: number;
        order: string;
        cursor?: string;
        json?: boolean;
      },
    ) => {
      try {
        const result = await listSavedSessionMessages({
          repoRoot: options.repoRoot,
          conductorAgentId,
          githubRepo: options.githubRepo,
          issueUrl: options.issueUrl,
          limit: options.limit,
          order: parseSessionMessageOrder(options.order),
          cursor: options.cursor,
        });
        console.log(
          options.json
            ? JSON.stringify(result, null, 2)
            : formatSessionMessagesText(result),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

const sessionWorkers = session
  .command('workers')
  .description('Read saved worker ACP session data');

sessionWorkers
  .command('generations')
  .description('List known worker session generations, oldest first')
  .argument('<conductorAgentId>', 'Conductor session id')
  .requiredOption('--worker <name>', 'Worker name')
  .option('--repo-root <path>', 'Current clone', process.cwd())
  .option('--github-repo <owner/repo>', 'Repository scope')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .action(async (conductorAgentId: string, options: {
    worker: string; repoRoot: string; githubRepo?: string; issueUrl?: string;
  }) => {
    try {
      const result = await listSavedWorkerGenerations({
        conductorAgentId, workerName: options.worker, repoRoot: options.repoRoot,
        githubRepo: options.githubRepo, issueUrl: options.issueUrl,
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

sessionWorkers
  .command('judge')
  .description('Inspect saved model judge records (input previews may contain secrets)')
  .argument('<conductorAgentId>', 'Conductor session id')
  .requiredOption('--review-log <path>', 'Permission-system review log to read')
  .option('--worker <name>', 'Limit to one worker')
  .option('--generation <number>', 'Known worker generation; requires --worker')
  .option('--repo-root <path>', 'Current clone', process.cwd())
  .option('--github-repo <owner/repo>', 'Repository scope')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option('--json', 'Output JSON')
  .action(async (conductorAgentId: string, options: {
    reviewLog: string; worker?: string; generation?: string; repoRoot: string;
    githubRepo?: string; issueUrl?: string; json?: boolean;
  }) => {
    try {
      const result = await readWorkerJudgeHistory({
        conductorAgentId, repoRoot: options.repoRoot, githubRepo: options.githubRepo,
        issueUrl: options.issueUrl, workerName: options.worker,
        generation: options.generation === undefined ? undefined : Number(options.generation),
        reviewLog: resolve(options.reviewLog),
      });
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else {
        const safe = (value: unknown) => escapeTerminalControlCharacters(String(value ?? 'not-recorded'));
        const lines = [
          '単位: permission request。識別できた保存記録のみ（完全な実績ではありません）。',
          `review log: ${safe(result.log.status)} ${safe(result.log.path)}${result.log.error ? ` (${safe(result.log.error)})` : ''}`,
          `共有ログ診断: 不正行=${result.log.malformedLines} requestId欠落judge行=${result.log.unlinkedJudgeLines} waiting不在judge行=${result.log.judgeLinesWithoutWaiting} toolCallId欠落judge行=${result.log.judgeLinesWithoutToolCallId}`,
          `対象に関わる曖昧request=${result.log.ambiguousRequests} 決定行が矛盾するrequest=${result.log.contradictoryRequests}`,
          ...result.workers.map((worker) => `worker ${safe(worker.worker)}: ${safe(worker.status)}${worker.incomplete ? ' (transcript 不完全)' : ''}${worker.reason ? ` (${safe(worker.reason)})` : ''}`),
          result.totals ? `request=${result.totals.requests} allow=${result.totals.allow} defer=${result.totals.defer} deny=${result.totals.deny}（同一 request が複数 outcome を持ち得ます）` : '集計: unavailable',
          ...(result.totals ? [`defer 分類: ${safe(JSON.stringify(result.totals.deferReasons))}`, `不正応答の内訳: ${safe(JSON.stringify(result.totals.diagnostics))}`, `defer 後の決着経路: ${safe(JSON.stringify(result.totals.deferredResolutions))}`, `全決着経路: ${safe(JSON.stringify(result.totals.resolutions))}`] : []),
          ...result.records.map((record) => [
            `${safe(record.worker)} ${safe(record.requestId)} ${safe(record.toolName)} ${safe(record.inputPreview)}`,
            `  toolCallId=${safe(record.toolCallId)} outcome=${record.outcomes.join(',')} defer=${safe(record.deferReasons.join(','))} diagnostic=${safe(record.diagnostics.join(','))} resolution=${safe(record.resolution)} ambiguous=${record.ambiguous} decisionConflicts=${safe(JSON.stringify(record.decisionConflicts))}`,
            `  elapsedMs=${safe(record.elapsedMs)} usageOutput=${safe(record.usageOutput)} usageReasoning=${safe(record.usageReasoning)} requestedOutputLimit=${safe(record.requestedOutputLimit)}`,
            `  history=${safe(JSON.stringify(record.history))}`,
          ].join('\n')),
          'user/select は確認経路であり conductor 本人の判断とは限りません。',
        ];
        console.log(lines.join('\n'));
      }
      if (result.log.status !== 'available' || result.workers.some((worker) => worker.status !== 'available' || worker.incomplete) || result.log.ambiguousRequests > 0 || result.records.some((record) => record.ambiguous)) process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

sessionWorkers
  .command('messages')
  .description(
    'Read saved worker history for supported ACP presets (currently Pi, Codex, and Cursor; may contain secrets)',
  )
  .argument('<conductorAgentId>', 'Conductor session id')
  .requiredOption('--worker <name>', 'Worker name from the saved session')
  .option(
    '--repo-root <path>',
    'Current clone for local fallback paths',
    process.cwd(),
  )
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option('--generation <number>', 'Known generation number, oldest first')
  .option('--json', 'Output JSON')
  .action(
    async (
      conductorAgentId: string,
      options: {
        worker: string;
        repoRoot: string;
        githubRepo?: string;
        issueUrl?: string;
        generation?: string;
        json?: boolean;
      },
    ) => {
      try {
        const result = await readSavedSessionWorkerMessages({
          repoRoot: options.repoRoot,
          conductorAgentId,
          workerName: options.worker,
          githubRepo: options.githubRepo,
          issueUrl: options.issueUrl,
          ...(options.generation === undefined ? {} : { generation: Number(options.generation) }),
        });
        console.log(
          options.json
            ? JSON.stringify(result, null, 2)
            : formatSessionWorkerMessagesText(result),
        );
        if (result.status === 'unsupported') process.exitCode = 2;
        if (result.status === 'unavailable') process.exitCode = 1;
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

session
  .command('timeline')
  .description(
    'Correlate saved provider history with an optional SessionSummary and captured harness log (may contain secrets)',
  )
  .argument('<conductorAgentId>', 'Conductor session id')
  .option(
    '--repo-root <path>',
    'Current clone for local fallback paths',
    process.cwd(),
  )
  .option('--github-repo <owner/repo>', 'Repository scope for the saved session')
  .option('--issue-url <url>', 'GitHub Issue URL or workspace://<slug> scope')
  .option(
    '--summary <path>',
    'Read an existing SessionSummary JSON file',
  )
  .option(
    '--harness-log <path>',
    'Read a captured stderr log for conductor send and reconnect rows',
  )
  .option('--json', 'Output JSON')
  .action(runSessionTimelineCommand);

program
  .command('issue')
  .description('Start conductor orchestration for a GitHub Issue')
  .argument(
    '<issue-url>',
    'GitHub Issue URL or number (e.g. 31, #31)',
  )
  .argument('[message...]', 'Initial operator message words')
  .option(
    '--repo-root <path>',
    'Path to the local git clone for worker worktrees',
    process.cwd(),
  )
  .option(
    '--config <path>',
    'Use this file instead of the standard ~/.ensemble/config.yaml; project config applies only when this file sets config.loadProjectConfig. Takes precedence over the top-level --config',
  )
  .option(
    '--conductor-cwd <path>',
    'Workspace for the conductor SDK agent',
    process.cwd(),
  )
  .option('--resume <agentId>', 'Resume a previous conductor agent')
  .option(
    '--continue',
    'Resume the latest session for this issue (uses the saved session state with the newest updatedAt)',
  )
  .option(
    '--profile <name>',
    'Team profile name or path (default: config profile.default, ENSEMBLE_DEFAULT_PROFILE env, else bundled implementer-and-reviewer-v2). Name resolves: project .ensemble/teams/ > ~/.ensemble/teams/ > bundled > legacy profiles/',
  )
  .option('--model <id>', 'Conductor model id (default: config conductor.model, else default)')
  .option(
    '--reasoning <level>',
    'Conductor reasoning / thinking level (default: config conductor.reasoning, else backend default)',
  )
  .option(
    '--verbose',
    'Show detailed harness telemetry (default: config conductor.verbose or false)',
  )
  .option(
    '--max-turns <n>',
    'Maximum conductor autonomous turns (0 = unlimited; default: unlimited on TTY or with an initial operator message, 5 otherwise)',
    (value) => Number.parseInt(value, 10),
  )
  .option('--no-max-turns', 'Disable autonomous turn limit')
  .option(
    '--no-wait',
    'Exit immediately when the autonomous loop completes (TTY default: wait for /close or /exit)',
  )
  .option(
    '--worktree <mode>',
    'Worker workspace: isolated (default via config) or in-repo (main worktree)',
  )
  .option(
    '--default-acp-cli <preset>',
    'Default ACP CLI preset applied to all workers (cursor | claude | codex | pi)',
  )
  .option(
    '--default-acp-command <cmd>',
    'Default custom ACP command for all workers (overrides --default-acp-cli)',
  )
  .option(
    '--default-acp-arg <arg>',
    'Additional arg for --default-acp-command (repeatable)',
    (value: string, previous: string[] | undefined) => [...(previous ?? []), value],
  )
  .option(
    '--no-github-monitor',
    'Disable GitHub Issue / PR update monitoring',
  )
  .option(
    '--github-monitor-debounce-ms <n>',
    'Debounce interval for GitHub update notifications (default: config github.monitor.debounceMs, else 30000)',
    (value) => Number.parseInt(value, 10),
  )
  .option(
    '--permission-deadlock-stall-ms <n>',
    `Permission deadlock warning threshold in milliseconds (default: ${DEFAULT_PERMISSION_DEADLOCK_STALL_MS})`,
    (value) => Number.parseInt(value, 10),
  )
  .option(
    '--dispatch-hold-reminder-ms <n>',
    `Dispatch hold operator reminder interval in milliseconds (default: ${DEFAULT_DISPATCH_HOLD_REMINDER_MS})`,
    (value) => Number.parseInt(value, 10),
  )
  .option(
    '--summary-format <format>',
    'Exit summary format: auto (TTY=text, non-TTY=json), json, or text',
    'auto',
  )
  .option(
    '--include-full-response-text',
    'Include full worker responseText in JSON exit summary (default: responsePreview only)',
  )
  .action(
    async (
      issueRef: string,
      messageParts: string[],
      options: {
        repoRoot: string;
        conductorCwd: string;
        config?: string;
        resume?: string;
        continue?: boolean;
        profile?: string;
        model?: string;
        reasoning?: string;
        verbose?: boolean;
        maxTurns?: number;
        noMaxTurns?: boolean;
        noWait?: boolean;
        worktree: string;
        defaultAcpCli?: string;
        defaultAcpCommand?: string;
        defaultAcpArg?: string[];
        githubMonitor?: boolean;
        githubMonitorDebounceMs?: number;
        permissionDeadlockStallMs?: number;
        dispatchHoldReminderMs?: number;
        summaryFormat?: string;
        includeFullResponseText?: boolean;
      },
    ) => {
      try {
        const repoRoot = resolve(options.repoRoot);
        const issueUrl = await resolveIssueUrl(issueRef, repoRoot);
        const result = await executeIssueCommand(issueUrl, {
          ...options,
          configPath: withEffectiveConfigPath(options, topLevelConfigPath()).configPath,
          initialOperatorMessage: normalizeInitialOperatorMessage(messageParts),
          defaultAcpArgs: options.defaultAcpArg,
          secretCliEntrypoint: cliEntrypoint,
        });

        writeIssueSessionSummary(result, {
          format: resolveIssueSummaryFormat({
            summaryFormat: options.summaryFormat,
            isTty: isOperatorInputTty(),
          }),
          jsonOptions: {
            includeFullResponseText: options.includeFullResponseText,
          },
        });

        if (result.closing) console.error(formatClosingSummary(result.closing));
        const exitCode = issueCommandExitCode(result);
        if (result.closing) process.exitCode = exitCode;
        else if (exitCode !== 0) process.exit(exitCode);
      } catch (error) {
        const closing = closingFromError(error);
        if (closing) {
          console.error(formatClosingSummary(closing));
          console.error('[closing] session teardown または実行は未確認です。');
          process.exitCode = 2;
        } else {
          console.error(error instanceof Error ? error.message : error);
          process.exit(1);
        }
      }
    },
  );

program
  .command('workspace-rename-recover')
  .description('Roll back an interrupted workspace rename')
  .option('--repo-root <path>', 'Repository root', process.cwd())
  .action(async (options: { repoRoot: string }) => {
    try {
      await recoverWorkspaceRename({ repoRoot: resolve(options.repoRoot) });
      console.log('Interrupted workspace rename rolled back.');
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

program
  .command('workspace-rename <from> <to>')
  .description('Rename a stopped workspace and update its cwd anchor')
  .option('--repo-root <path>', 'Repository root', process.cwd())
  .option('--conductor-cwd <path>', 'Directory containing the workspace anchor', process.cwd())
  .action(async (from: string, to: string, options: { repoRoot: string; conductorCwd: string }) => {
    try {
      await renameWorkspaceSlug({
        repoRoot: resolve(options.repoRoot),
        cwd: resolve(options.conductorCwd),
        fromSlug: from,
        toSlug: to,
      });
      console.log(`Workspace renamed from "${from}" to "${to}".`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

program
  .command('run [command-or-brief]')
  .description(
    'Start conductor orchestration with an optional brief file (workspace mode, no GitHub Issue). Use `ensemble run list` to list workspaces; read their sessions with `ensemble session list --issue-url workspace://<slug>`.',
  )
  .argument('[message...]', 'Initial operator message words')
  .option('--repo-root <path>', 'Path to the local git clone', process.cwd())
  .option(
    '--conductor-cwd <path>',
    'Workspace directory for slug anchor and in-repo workers',
    process.cwd(),
  )
  .option(
    '--config <path>',
    'Use this file instead of the standard ~/.ensemble/config.yaml; project config applies only when this file sets config.loadProjectConfig. Takes precedence over the top-level --config',
  )
  .option('--resume <agentId>', 'Resume a previous conductor agent in this workspace')
  .option('--continue', 'Resume the latest session for this workspace slug')
  .option('--name <slug>', 'Explicit workspace slug-key (default: cwd hash or anchor file)')
  .option('--worktree <mode>', 'Worker workspace: isolated or in-repo (default for new runs)')
  .option('--profile <name>', 'Team profile name or path (default: ENSEMBLE_DEFAULT_PROFILE, profile.runDefault, profile.default, then bundled default)')
  .option('--message <text>', 'Initial operator message (also usable without a brief)')
  .option('--model <id>', 'Conductor model id')
  .option('--reasoning <level>', 'Conductor reasoning level')
  .option('--verbose', 'Show detailed harness telemetry')
  .option(
    '--max-turns <n>',
    'Maximum conductor autonomous turns',
    (value) => Number.parseInt(value, 10),
  )
  .option('--no-max-turns', 'Disable autonomous turn limit')
  .option('--no-wait', 'Exit when the autonomous loop completes')
  .option('--default-acp-cli <preset>', 'Default ACP CLI preset for workers')
  .option('--default-acp-command <cmd>', 'Default custom ACP command')
  .option(
    '--default-acp-arg <arg>',
    'Additional arg for --default-acp-command',
    (value: string, previous: string[] | undefined) => [...(previous ?? []), value],
  )
  .option(
    '--summary-format <format>',
    'Exit summary format: auto, json, or text',
    'auto',
  )
  .option('--include-full-response-text', 'Include full worker responseText in JSON summary')
  .action(
    async (
      commandOrBrief: string | undefined,
      messageParts: string[],
      options: {
        repoRoot: string;
        conductorCwd: string;
        config?: string;
        resume?: string;
        continue?: boolean;
        name?: string;
        worktree?: string;
        profile?: string;
        message?: string;
        model?: string;
        reasoning?: string;
        verbose?: boolean;
        maxTurns?: number;
        noMaxTurns?: boolean;
        noWait?: boolean;
        defaultAcpCli?: string;
        defaultAcpCommand?: string;
        defaultAcpArg?: string[];
        summaryFormat?: string;
        includeFullResponseText?: boolean;
      },
    ) => {
      try {
        if (commandOrBrief === 'list') {
          const result = await listRunWorkspaces(options.repoRoot);
          console.log(formatRunWorkspaceListText(result));
          return;
        }
        const positionalMessage = normalizeInitialOperatorMessage(messageParts);
        const optionMessage = normalizeInitialOperatorMessage(options.message);
        if (positionalMessage && optionMessage) {
          throw new Error('Cannot use --message together with a positional operator message; provide only one.');
        }
        const result = await executeRunCommand({
          ...options,
          configPath: withEffectiveConfigPath(options, topLevelConfigPath()).configPath,
          briefPath: commandOrBrief,
          initialOperatorMessage: optionMessage ?? positionalMessage,
          defaultAcpArgs: options.defaultAcpArg,
          secretCliEntrypoint: cliEntrypoint,
        });
        writeIssueSessionSummary(result, {
          format: resolveIssueSummaryFormat({
            summaryFormat: options.summaryFormat,
            isTty: isOperatorInputTty(),
          }),
          jsonOptions: {
            includeFullResponseText: options.includeFullResponseText,
          },
        });
        if (result.closing) console.error(formatClosingSummary(result.closing));
        const exitCode = runCommandExitCode(result);
        if (result.closing) process.exitCode = exitCode;
        else if (exitCode !== 0) process.exit(exitCode);
      } catch (error) {
        const closing = closingFromError(error);
        if (closing) {
          console.error(formatClosingSummary(closing));
          console.error('[closing] session teardown または実行は未確認です。');
          process.exitCode = 2;
        } else {
          console.error(error instanceof Error ? error.message : error);
          process.exit(1);
        }
      }
    },
  );

function addConductorCommandOptions(
  command: Command,
  catalog = false,
  providerRequired = false,
): Command {
  const configured = command
    .option(
      '--repo-root <path>',
      'Repository root used for config, profile, and Pi project resources',
      process.cwd(),
    )
    .option('--profile <name>', 'Team profile used to resolve conductor.backend');
  const providerDescription = catalog
    ? 'Required: configured Pi provider ID'
    : 'Pi provider (default: settings.json defaultProvider)';
  if (providerRequired) {
    configured.requiredOption('--provider <id>', providerDescription);
  } else {
    configured.option('--provider <id>', providerDescription);
  }
  return configured
    .option(
      '--config <path>',
      'Use this file instead of the standard ~/.ensemble/config.yaml; project config applies only when this file sets config.loadProjectConfig. Takes precedence over the top-level --config',
    )
    .option(
      '--model-id <id>',
      catalog ? 'Pi model id (does not select the catalog provider)' : 'Pi model id used to infer the provider',
    );
}

program
  .command('setup')
  .description('Set up the conductor backend and log in')
  .option(
    '--repo-root <path>',
    'Repository root used to resolve project configuration',
    process.cwd(),
  )
  .option(
    '--config <path>',
    'Read an alternative ensemble config for resolution only; setup still writes to the standard user config. Takes precedence over the top-level --config',
  )
  .action(async (options: { repoRoot: string; config?: string }) => {
    try {
      await runSetupCommand({
        repoRoot: resolve(options.repoRoot),
        configPath: withTopLevelConfig(options).configPath,
      });
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

const doctor = program
  .command('doctor')
  .description(
    'Configure allowlisted settings or run non-interactive diagnostics',
  )
  .option(
    '--repo-root <path>',
    'Repository root used to resolve project configuration',
    process.cwd(),
  )
  .option(
    '--project',
    'Allow approved changes to be written to this project config',
  )
  .option(
    '--config <path>',
    'Read an alternative ensemble config for resolution only; doctor still writes to the standard user config (or the project config with --project). Takes precedence over the top-level --config',
  )
  .action(async (options: { repoRoot: string; project?: boolean; config?: string }) => {
    try {
      await runDoctorCommand({
        repoRoot: resolve(options.repoRoot),
        project: options.project,
        configPath: withTopLevelConfig(options).configPath,
      });
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

const doctorCheck = doctor
  .command('check')
  .description(
    'Check local conductor, worker, and config prerequisites without writing settings or creating files. Executes configured Pi !command credential references (agentDir and projectDir) to verify they respond (values are never shown); no LLM calls. Pass --no-exec to skip command execution',
  )
  .argument(
    '[request...]',
    'Natural-language request; Pi only (one turn); Cursor is unsupported (exit 2)',
  )
  .option('--json', 'Output the structured diagnostic report as JSON')
  .option(
    '--no-exec',
    'Skip executing configured !command credential references (command execution check becomes skipped)',
  )
  .option(
    '--repo-root <path>',
    'Repository root used to resolve project configuration',
    process.cwd(),
  )
  .option(
    '--config <path>',
    'Read an alternative ensemble config instead of the standard user config; project config applies only when this file sets config.loadProjectConfig. Takes precedence over `doctor --config` and the top-level --config',
  )
  .action(
    async (
      request: string[],
      options: { json?: boolean; repoRoot: string; config?: string; exec?: boolean },
      command: Command,
    ) => {
      try {
        // Commander assigns this shared option to the parent even after
        // `check`. Prefer that explicit value over the child's cwd default.
        const parent = command.parent;
        const repoRoot = parent?.getOptionValueSource('repoRoot') === 'cli'
          ? parent.opts<{ repoRoot: string }>().repoRoot
          : options.repoRoot;
        const parentConfig =
          parent?.getOptionValueSource('config') === 'cli'
            ? parent.opts<{ config?: string }>().config
            : undefined;
        const configPath =
          options.config ?? parentConfig ?? topLevelConfigPath();
        const report = await runDoctorCheckCommand({
          request,
          json: options.json,
          repoRoot: resolve(repoRoot),
          configPath,
          noExec: options.exec === false,
        });
        process.exitCode = report.exitCode;
      } catch {
        console.error('Doctor check を完了できませんでした。');
        process.exitCode = 2;
      }
    },
  );

doctorCheck.exitOverride();

const auth = program.command('auth').description('Conductor authentication');

addConductorCommandOptions(auth.command('login'))
  .description(
    'Log in to the configured conductor backend (Cursor browser login or Pi provider login)',
  )
  .option(
    '--api-key-prompt',
    'Select Pi API-key login and enter the key at a hidden TTY prompt',
  )
  .option(
    '--api-key-stdin',
    'Read a Pi API key from non-TTY standard input and store it in the user auth.json',
  )
  .action(async (options: ConductorCommandOptions) => {
    try {
      const result = await runConductorLogin(withTopLevelConfig(options));
      if ('method' in result) {
        console.log(
          `Pi: logged in provider ${result.provider} (${result.method}); stored in ${result.authPath}`,
        );
        return;
      }
      const who = result.email ?? 'unknown';
      console.log(`Logged in as ${who}`);
      console.log(`API key expires: ${new Date(result.apiKeyExpiresAtMs).toISOString()}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

addConductorCommandOptions(auth.command('logout'))
  .description('Clear stored credentials for the configured conductor backend')
  .action(async (options: ConductorCommandOptions) => {
    try {
      const result = await runConductorLogout(withTopLevelConfig(options));
      if (result && 'backend' in result && result.backend === 'pi') {
        console.log(`Pi: provider ${result.provider} logged out`);
        return;
      }
      console.log('SDK: logged out');
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

addConductorCommandOptions(auth.command('set-command'), false, true)
  .description('Register a Pi !command credential in settings.json')
  .argument('<command>', 'Pi API-key command value beginning with !')
  .addOption(
    new Option('--target <layer>', 'Pi settings layer to update (default: user)')
      .choices(['user', 'project'])
      .default('user'),
  )
  .action(
    async (
      command: string,
      options: ConductorCommandOptions & {
        target: 'user' | 'project';
      },
    ) => {
      try {
        console.error(
          [
            'Warning: Pi will run this command with the conductor process user and environment when resolving provider credentials.',
            'Review and trust the command before using it. Registration and auth status do not execute it.',
            ...(options.target === 'project'
              ? ['Project Pi settings may be committed; verify the repository is trusted and the resource is ignored as intended.']
              : []),
          ].join('\n'),
        );
        const result = await runConductorSetCommand({
          ...withTopLevelConfig(options),
          command,
        });
        console.log(
          `Pi: command credential configured for ${result.provider} (${result.target}); settings: ${escapeTerminalControlCharacters(result.settingsPath)}`,
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

addConductorCommandOptions(auth.command('clear-command'), false, true)
  .description('Remove a Pi !command credential from settings.json')
  .addOption(
    new Option('--target <layer>', 'Pi settings layer to update (default: user)')
      .choices(['user', 'project'])
      .default('user'),
  )
  .action(
    async (
      options: ConductorCommandOptions & {
        target: 'user' | 'project';
      },
    ) => {
      try {
        const result = await runConductorClearCommand(withTopLevelConfig(options));
        if (result.cleared) {
          console.log(
            `Pi: command credential cleared for ${result.provider} (${result.target}); settings: ${escapeTerminalControlCharacters(result.settingsPath)}`,
          );
        } else {
          console.log(
            `Pi: no command credential for ${result.provider} in ${result.target} settings; file left unchanged (${escapeTerminalControlCharacters(result.settingsPath)})`,
          );
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

addConductorCommandOptions(auth.command('status'))
  .description('Show non-secret authentication status for the configured backend')
  .action(async (options: ConductorCommandOptions) => {
    try {
      const status = await runConductorAuthStatus(withTopLevelConfig(options));
      if ('providers' in status) {
        console.log(`Pi auth file: ${status.authPath}`);
        console.log('Pi: configured means an auth credential or reference is configured; source identifies a found setting.');
        console.log('Pi: provider reachability and authentication acceptance are not checked; exit 0 does not mean authentication succeeded.');
        if (status.providers.length === 0) {
          console.log('Pi: no provider credentials configured');
        }
        for (const provider of status.providers) {
          const state = provider.configured ? 'configured' : 'not configured';
          const source = provider.source ? `; source=${provider.source}` : '';
          const mode = provider.mode ? `; mode=${provider.mode}` : '';
          const scope = provider.scope ? `; scope=${provider.scope}` : '';
          const configurationPath = provider.configurationPath
            ? `; config=${escapeTerminalControlCharacters(provider.configurationPath)}`
            : '';
          const commandConfiguration = provider.commandConfiguration
            ? `; command-config=${provider.commandConfiguration.source}; command-scope=${provider.commandConfiguration.scope}; command-path=${escapeTerminalControlCharacters(provider.commandConfiguration.path)}; command-effective=${provider.commandConfiguration.effective}`
            : '';
          const label = provider.label ? `; label=${provider.label}` : '';
          console.log(
            `Pi: ${provider.provider}: ${state}; model-definition=${provider.modelDefinitionPresent ? 'present' : 'absent'}${source}${mode}${scope}${configurationPath}${commandConfiguration}${label}`,
          );
        }
        return;
      }

      if (status.status === 'logged-in') {
        const who = status.email ?? 'unknown';
        const expires = status.apiKeyExpiresAtMs
          ? new Date(status.apiKeyExpiresAtMs).toISOString()
          : 'unknown';
        console.log(`SDK: logged in as ${who} (expires ${expires})`);
      } else {
        console.log('SDK: logged out');
      }

      if (process.env.CURSOR_API_KEY) {
        console.log('CURSOR_API_KEY: set');
      } else {
        console.log('CURSOR_API_KEY: unset');
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

const models = program.command('models').description('Conductor model catalog');

addConductorCommandOptions(models.command('list'))
  .description('List models available to the authenticated conductor backend')
  .option('--json', 'Output JSON')
  .action(async (options: ConductorCommandOptions & { json?: boolean }) => {
    try {
      const context = await resolveConductorCommandContext(withTopLevelConfig(options));
      const catalog = await listConductorModels({
        ...context.auth,
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.modelId ? { modelId: options.modelId } : {}),
      });
      if (options.json) {
        console.log(formatModelsListJson(catalog));
        return;
      }
      console.log(formatModelsListText(catalog));
      console.error(formatModelsListNote(context.auth.backend ?? 'cursor'));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

models
  .command('show [model]')
  .description('Show the resolved local details for a Pi model')
  .option(
    '--repo-root <path>',
    'Repository root used for config, profile, and Pi project resources',
    process.cwd(),
  )
  .option('--profile <name>', 'Team profile used to resolve conductor.backend')
  .option(
    '--config <path>',
    'Use this file instead of the standard ~/.ensemble/config.yaml. Takes precedence over the top-level --config',
  )
  .option('--provider <id>', 'Pi provider ID to use for an unqualified model ID')
  .option('--json', 'Output JSON')
  .action(
    async (
      model: string | undefined,
      options: {
        repoRoot: string;
        profile?: string;
        config?: string;
        provider?: string;
        json?: boolean;
      },
    ) => {
      try {
        const context = await resolveConductorCommandContext(withTopLevelConfig(options));
        if (context.auth.backend !== 'pi' || !context.auth.pi) {
          throw new Error(
            '`ensemble models show` requires the Pi backend; the configured backend is ' +
              `"${context.auth.backend}". Cursor model details do not include contextWindow.`,
          );
        }

        const modelId =
          model?.trim() ||
          resolveConductorModelId(undefined, { config: context.config });
        const modelSource =
          model?.trim()
            ? 'argument'
            : process.env[CONDUCTOR_MODEL_ID_ENV]?.trim()
              ? CONDUCTOR_MODEL_ID_ENV
              : context.config.conductor.model !== 'default' &&
                  context.config.conductor.model !== 'auto'
                ? 'conductor.model'
                : undefined;
        const details = await resolvePiModelDetails({
          ...context.auth.pi,
          modelId,
          ...(options.provider ? { provider: options.provider } : {}),
        });
        const output = {
          ...details,
          selection: {
            ...details.selection,
            ...(modelSource ? { model: modelSource } : {}),
          },
        };
        console.log(
          options.json
            ? formatModelDetailsJson(output)
            : formatModelDetailsText(output),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

addConductorCommandOptions(models.command('remote'), true)
  .description('List IDs from a configured Pi provider remote catalog')
  .option('--json', 'Output JSON')
  .action(async (options: ConductorCommandOptions & { json?: boolean }) => {
    try {
      const result = await runPiModelsRemote(withTopLevelConfig(options));
      console.log(options.json ? JSON.stringify(result, null, 2) : result.ids.join('\n'));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

addConductorCommandOptions(models.command('diff'), true)
  .description('Compare remote and configured Pi model IDs')
  .option('--json', 'Output JSON')
  .action(async (options: ConductorCommandOptions & { json?: boolean }) => {
    try {
      const result = await runPiModelsDiff(withTopLevelConfig(options));
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      const lines = [`Pi provider: ${result.provider}`];
      appendModelGroup(lines, 'API only', result.apiOnly);
      appendModelGroup(lines, 'JSON only', result.jsonOnly);
      appendModelGroup(lines, 'Both', result.shared);
      console.log(lines.join('\n'));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

addConductorCommandOptions(models.command('add'), true)
  .description('Add explicitly selected remote Pi model IDs to models.json')
  .argument('<id...>', 'Remote model IDs to add')
  .addOption(
    new Option('--target <layer>', 'models.json layer to update (user only)')
      .choices(['user']),
  )
  .option(
    '--refresh-metadata',
    'Refresh API-supplied metadata for existing models',
  )
  .option('--json', 'Output JSON')
  .action(
    async (
      ids: string[],
      options: ConductorCommandOptions & {
        target?: PiModelsSyncTarget;
        refreshMetadata?: boolean;
        json?: boolean;
      },
    ) => {
      try {
        const result = await runPiModelsAdd(withTopLevelConfig(options), ids);
        for (const warning of result.metadataWarnings ?? []) {
          console.error(`Warning: ${warning}`);
        }
        if (options.json) {
          console.log(JSON.stringify({
            provider: result.provider,
            added: result.added,
            skipped: result.skipped,
            ...(result.refreshed.length > 0
              ? { refreshed: result.refreshed }
              : {}),
            ...(result.metadataWarnings
              ? { metadataWarnings: result.metadataWarnings }
              : {}),
            ...(result.targetPath ? { targetPath: result.targetPath } : {}),
          }, null, 2));
          return;
        }
        if (result.added.length > 0) {
          console.log(`Added ${result.added.join(', ')} to ${result.targetPath}`);
        }
        if (result.refreshed.length > 0) {
          console.log(
            `Refreshed model metadata for ${result.refreshed.join(', ')} in ${result.targetPath}`,
          );
        }
        if (result.skipped.length > 0) {
          console.log(`Already present; preserved: ${result.skipped.join(', ')}`);
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
      }
    },
  );

addConductorCommandOptions(models.command('select'))
  .description('Select a default Pi model in user settings')
  .argument('<provider/model>', 'Provider and model ID (model may contain slashes)')
  .action(async (model: string, options: ConductorCommandOptions) => {
    try {
      const result = await runPiModelsSelect(withTopLevelConfig(options), model);
      console.log(`Selected ${model} in ${result.path}. Project settings may take precedence.`);
    } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
  });

addConductorCommandOptions(models.command('remove'), true, true)
  .description('Remove an individual model from user models.json')
  .argument('<model-id>', 'Model ID')
  .action(async (modelId: string, options: ConductorCommandOptions) => {
    try {
      const result = await runPiModelsRemove(withTopLevelConfig(options), modelId);
      console.log(`Removed ${modelId} from ${result.path}.`);
    } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
  });

models.command('sync')
  .description('Refresh the user Pi store; may access the network and check or update authentication')
  .option('--repo-root <path>', 'Repository root used for config and Pi project resources', process.cwd())
  .option('--profile <name>', 'Team profile used to resolve conductor.backend')
  .option(
    '--config <path>',
    'Use this file instead of the standard ~/.ensemble/config.yaml. Takes precedence over the top-level --config',
  )
  .option('--provider <id>', 'Refresh only this provider (default: all providers)')
  .option('--json', 'Output JSON')
  .action(async (options: ConductorCommandOptions & { json?: boolean }) => {
    try {
      const result = await runPiModelsStoreSync(withTopLevelConfig(options));
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`Pi store: ${result.path}; cached providers: ${result.providers.length}, models: ${result.modelCount}${result.modelCount ? '' : ' (empty)'}, changed providers: ${result.refreshed.length}`);
        if (!result.network) console.log('Network refresh was disabled by Pi offline mode.');
        if (result.errors.length) console.error(`Failed providers: ${result.errors.join(', ')}`);
        if (result.runtimeError) console.error('Pi reported a configuration or availability error.');
        if (result.aborted) console.error('Refresh was aborted.');
      }
      if (result.errors.length || result.runtimeError || result.aborted) process.exitCode = 1;
    } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
  });

function appendModelGroup(lines: string[], label: string, ids: string[]): void {
  lines.push(`${label} (${ids.length}):`);
  lines.push(...(ids.length > 0 ? ids.map((id) => `  ${id}`) : ['  （なし）']));
}

const profiles = program.command('profiles').description('Team profile catalog');

profiles
  .command('list')
  .description('List team profiles from project, user, bundled, and legacy layers')
  .option('--repo-root <path>', 'Repository root for project and legacy profile discovery', process.cwd())
  .option('--json', 'Output JSON')
  .action(async (options: { repoRoot: string; json?: boolean }) => {
    try {
      const { listTeamProfiles } = await import('@agents-ensemble/core');
      const entries = await listTeamProfiles({ repoRoot: resolve(options.repoRoot) });
      if (options.json) {
        console.log(formatProfilesListJson(entries));
        return;
      }
      console.log(formatProfilesListText(entries));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

function parseSessionLimit(value: string): number {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit)) {
    throw new Error('limit must be an integer.');
  }
  return limit;
}

function parseSessionListLimit(value: string): number {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('limit must be an integer between 1 and 500.');
  }
  return limit;
}

function parseSessionMessageOrder(value: string): 'asc' | 'desc' {
  if (value === 'asc' || value === 'desc') return value;
  throw new Error('order must be asc or desc.');
}

function formatSessionExportText(
  result: ExportSessionBundleResult,
): string {
  return [
    `出力先: ${result.outputDirectory}`,
    `manifest: ${result.manifestPath}`,
    `収録ファイル: ${result.fileCount}`,
    `状態: ${result.status === 'complete' ? '完了' : '一部 source を取得できませんでした'}`,
    ...(result.warnings.length > 0
      ? ['警告:', ...result.warnings.map((warning) => `  - ${warning}`)]
      : []),
  ].join('\n');
}

try {
  program.parse();
} catch (error) {
  if (!(error instanceof CommanderError)) throw error;
  if (error.code === 'commander.helpDisplayed') {
    process.exitCode = 0;
  } else {
    if (error.message) console.error(error.message);
    process.exitCode = 2;
  }
}
