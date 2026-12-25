import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createConductorAgentFactory,
  escapeTerminalControlCharacters,
  hasConductorAuth,
  getProjectTrust,
  isConductorAuthError,
  loadEnsembleConfig,
  readDoctorConfigSettings,
  resolveConductorPiResourcePaths,
  resolvePiResourceRoots,
  resolveWorkerAcpSpawn,
  validateAcpPresetPrerequisites,
  type ConductorAgentCreateOptions,
  type ConductorAgentFactory,
  type ConductorAuthOptions,
  type DoctorConfigSnapshot,
  type EnsembleConfig,
} from '@agents-ensemble/core';
import type { Writable } from 'node:stream';
import { resolveConductorAuthContext } from './conductor-auth-command.js';
import { createDoctorReadConfigTool } from './doctor/doctor-config-tools.js';
import { checkAcpModelMappings, type AcpModelMappingDetails } from './doctor/model-mapping-check.js';
import { checkPiConductorModel, type PiConductorModelDetails } from './doctor/pi-model-check.js';
import { checkPiAuxiliaryModels, type PiAuxiliaryModelDetails } from './doctor/pi-auxiliary-model-check.js';
import { checkJudgeModel, type JudgeModelDetails, type JudgeRuntimeFactory } from './doctor/judge-model-check.js';
import { checkConfigWarnings, type ConfigWarningsDetails } from './doctor/config-warnings-check.js';
import { checkAgentDirs, type AgentDirDetails } from './doctor/agent-dir-check.js';
import { checkEnvironment, resolveEngineRequirements, type EnvironmentDetails } from './doctor/environment-check.js';
import { checkCachedAuthPermissions, resolveCachedAuthDir, type CachedAuthDetails } from './doctor/cached-auth-check.js';
import { checkCommandExec, type CommandExecDetails } from './doctor/command-exec-check.js';
import { execFile } from 'node:child_process';
import { readFile as readFileStrict } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { EnsembleConfigWarning } from '@agents-ensemble/core';
import {
  DOCTOR_CHECK_SYSTEM_PROMPT,
  DOCTOR_DIAGNOSTIC_RESPONSE_CODES,
  type DoctorDiagnosticResponseCode,
} from './doctor/doctor-materials.js';

export type DoctorCheckMode = 'basic' | 'agent';
export type DoctorCheckStatus = 'ok' | 'fail' | 'skipped';

export interface DoctorCheck {
  id: 'conductor.auth' | 'worker.spawn' | 'config.read' | 'worker.models' | 'conductor.model' | 'conductor.extractionModel' | 'conductor.compactionModel' | 'worker.modelJudge' | 'config.warnings' | 'config.agentDir' | 'environment.prerequisites' | 'credentials.cachedAuth' | 'credentials.commandExec';
  status: DoctorCheckStatus;
  summary: string;
  action?: string;
  details?: {
    projectConfigEnabled: boolean;
    settings: DoctorConfigSnapshot['settings'];
  } | AcpModelMappingDetails | PiConductorModelDetails | PiAuxiliaryModelDetails | JudgeModelDetails | ConfigWarningsDetails | AgentDirDetails | EnvironmentDetails | CachedAuthDetails | CommandExecDetails | { skippedReason: 'insufficient_information' };
}

export interface DoctorCheckReport {
  schemaVersion: 1;
  mode: DoctorCheckMode;
  checks: DoctorCheck[];
  agent: {
    started: boolean;
    turns: number;
    answer: string | null;
    answerCode: DoctorDiagnosticResponseCode | null;
    answerStatus: 'not_requested' | 'unavailable' | 'mapped' | 'generic';
  };
  nextActions: string[];
  error?: {
    code:
      | 'configuration_unavailable'
      | 'agent_failed'
      | 'backend_unsupported';
    message: string;
  };
  exitCode: 0 | 1 | 2;
}

export interface DoctorCheckContext {
  repoRoot: string;
  config: EnsembleConfig;
  configWarnings?: EnsembleConfigWarning[];
  auth: ConductorAuthOptions & { backend: 'cursor' | 'pi' };
}

export interface DoctorCheckCommandOptions {
  repoRoot?: string;
  /** 読取専用の代替 ensemble config パス（user 層を置き換える）。 */
  configPath?: string;
  request?: string | readonly string[];
  json?: boolean;
  stdout?: Writable;
  resolveContext?: (repoRoot: string, configPath?: string, projectTrusted?: boolean) => Promise<DoctorCheckContext>;
  authCheck?: (options: Parameters<typeof hasConductorAuth>[0]) => boolean | Promise<boolean>;
  createAgentFactory?: (backend: 'cursor' | 'pi') => ConductorAgentFactory;
  readSettings?: typeof readDoctorConfigSettings;
  resolveWorkerSpawn?: typeof resolveWorkerAcpSpawn;
  validateWorkerSpawn?: typeof validateAcpPresetPrerequisites;
  /** command 実行チェックを無効化する（--no-exec）。 */
  noExec?: boolean;
  createJudgeRuntime?: JudgeRuntimeFactory;
  resolveCommand?: (command: string) => Promise<string | undefined>;
  pnpmVersion?: () => Promise<string | null>;
}

const AUTH_ACTIONS = [
  'ensemble auth status',
  'ensemble auth login',
  'ensemble setup',
];
const CONFIG_ACTION = '設定ファイルの構文と読み取り権限を確認してください。';
const WORKER_ACTION =
  '設定済み worker preset の adapter / CLI をインストールし、PATH を確認してください。';
const GENERIC_DIAGNOSTIC_ANSWER =
  '今回の安全な診断項目では、依頼に対応する情報を特定できませんでした。表示された checks と nextActions を確認してください。';
const MAX_REQUEST_LENGTH = 4_000;
const DIAGNOSTIC_RESPONSE_CODE_SET = new Set<string>(
  DOCTOR_DIAGNOSTIC_RESPONSE_CODES,
);
const CONFIG_RESPONSE_SETTINGS: Partial<
  Record<DoctorDiagnosticResponseCode, DoctorConfigSnapshot['settings'][number]['key']>
> = {
  'config.acp.defaultPreset': 'acp.defaultPreset',
  'config.session.worktree': 'session.worktree',
  'config.session.lazyWorkers': 'session.lazyWorkers',
  'config.github.auth.allowGhAuthTokenFallback':
    'github.auth.allowGhAuthTokenFallback',
};

export async function runDoctorCheckCommand(
  options: DoctorCheckCommandOptions = {},
): Promise<DoctorCheckReport> {
  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const request = normalizeRequest(options.request);
  const mode: DoctorCheckMode = request ? 'agent' : 'basic';
  const stdout = options.stdout ?? process.stdout;
  const report: DoctorCheckReport = {
    schemaVersion: 1,
    mode,
    checks: [],
    agent: {
      started: false,
      turns: 0,
      answer: null,
      answerCode: null,
      answerStatus: request ? 'unavailable' : 'not_requested',
    },
    nextActions: [],
    exitCode: 0,
  };

  const readSettings = options.readSettings ?? readDoctorConfigSettings;
  const authCheck = options.authCheck ?? hasConductorAuth;
  const resolveWorkerSpawn = options.resolveWorkerSpawn ?? resolveWorkerAcpSpawn;
  const validateWorkerSpawn =
    options.validateWorkerSpawn ?? validateAcpPresetPrerequisites;

  let context: DoctorCheckContext | undefined;
  let projectTrusted = false;
  try {
    projectTrusted = getProjectTrust(repoRoot).trusted;
    context = await (
      options.resolveContext ?? resolveDoctorCheckContext
    )(repoRoot, options.configPath, projectTrusted);
  } catch {
    report.error = {
      code: 'configuration_unavailable',
      message: '設定を解決できませんでした。設定ファイルを確認してください。',
    };
    report.checks.push({
      id: 'conductor.auth',
      status: 'skipped',
      summary: 'backend を解決できないため、conductor 認証を確認できません。',
    });
    report.checks.push({
      id: 'worker.spawn',
      status: 'skipped',
      summary: '設定を解決できないため、worker 起動前提を確認できません。',
    });
  }

  let snapshot: DoctorConfigSnapshot | undefined;
  try {
    snapshot = await readSettings({
      repoRoot,
      projectTrusted,
      ...(options.configPath !== undefined
        ? { configPath: options.configPath }
        : {}),
    });
    report.checks.push({
      id: 'config.read',
      status: 'ok',
      summary: '許可済みの非 secret 設定を読み取りました。',
      details: {
        projectConfigEnabled: snapshot.projectConfigEnabled,
        settings: snapshot.settings,
      },
    });
  } catch {
    if (!report.checks.some(({ id }) => id === 'config.read')) {
      report.checks.push({
        id: 'config.read',
        status: 'fail',
        summary: '許可済み設定を安全に読み取れませんでした。',
        action: CONFIG_ACTION,
      });
    }
    report.nextActions.push(CONFIG_ACTION);
  }

  let authReady = false;
  if (context) {
    try {
      authReady = await authCheck(context.auth);
      report.checks.push({
        id: 'conductor.auth',
        status: authReady ? 'ok' : 'fail',
        summary: authReady
          ? `conductor 認証情報を確認しました（backend: ${context.auth.backend}）。`
          : `conductor 認証情報がありません（backend: ${context.auth.backend}）。`,
        ...(!authReady ? { action: AUTH_ACTIONS.join(' / ') } : {}),
      });
      if (!authReady) report.nextActions.push(...AUTH_ACTIONS);
    } catch {
      report.checks.push({
        id: 'conductor.auth',
        status: 'fail',
        summary: 'conductor 認証状態を確認できませんでした。',
        action: AUTH_ACTIONS.join(' / '),
      });
      report.nextActions.push(...AUTH_ACTIONS);
    }

    try {
      const spawn = resolveWorkerSpawn({
        defaultOptions: { config: context.config },
      });
      validateWorkerSpawn(spawn);
      report.checks.push({
        id: 'worker.spawn',
        status: 'ok',
        summary: 'worker adapter / CLI の spawn 前提を確認しました。',
      });
    } catch {
      report.checks.push({
        id: 'worker.spawn',
        status: 'fail',
        summary: 'worker adapter / CLI の spawn 前提を確認できませんでした。',
        action: WORKER_ACTION,
      });
      report.nextActions.push(WORKER_ACTION);
    }
  }

  if (context) {
    const mapping = checkAcpModelMappings(context.config);
    report.checks.push({ id: 'worker.models', ...mapping });
    if (mapping.action) report.nextActions.push(mapping.action);
    const conductorModel = await checkPiConductorModel({
      repoRoot, config: context.config, backend: context.auth.backend, projectTrusted,
    });
    report.checks.push({ id: 'conductor.model', ...conductorModel });
    if (conductorModel.action) report.nextActions.push(conductorModel.action);
    const auxiliary = await checkPiAuxiliaryModels({ repoRoot, config: context.config, backend: context.auth.backend, conductor: conductorModel, projectTrusted });
    report.checks.push({ id: 'conductor.extractionModel', ...auxiliary.extraction });
    report.checks.push({ id: 'conductor.compactionModel', ...auxiliary.compaction });
    if (auxiliary.extraction.action) report.nextActions.push(auxiliary.extraction.action);
    if (auxiliary.compaction.action) report.nextActions.push(auxiliary.compaction.action);
    const judge = await checkJudgeModel({ repoRoot, config: context.config, ...(options.createJudgeRuntime ? { createRuntime: options.createJudgeRuntime } : {}) });
    report.checks.push({ id: 'worker.modelJudge', ...judge });
    if (judge.action) report.nextActions.push(judge.action);
    const warnings = checkConfigWarnings(context.configWarnings ?? []);
    report.checks.push({ id: 'config.warnings', ...warnings });
    const agentDirs = checkAgentDirs({ repoRoot, config: context.config });
    report.checks.push({ id: 'config.agentDir', ...agentDirs });
    if (agentDirs.action) report.nextActions.push(agentDirs.action);
    const environment = await runEnvironmentCheck(repoRoot, context, options);
    report.checks.push({ id: 'environment.prerequisites', ...environment });
    if (environment.action) report.nextActions.push(environment.action);
    const home = process.env.HOME || homedir();
    const cachedAuth = await checkCachedAuthPermissions({ cacheDir: resolveCachedAuthDir(process.env, home) });
    report.checks.push({ id: 'credentials.cachedAuth', ...cachedAuth });
    if (cachedAuth.action) report.nextActions.push(cachedAuth.action);
    const commandExec = await checkCommandExec({
      agentDir: rawConductorAgentDir(repoRoot, context.config),
      ...(projectTrusted ? { projectDir: rawPiProjectDir(repoRoot, context.config) } : {}),
      noExec: options.noExec,
      ...(options.resolveCommand ? { resolveCommand: options.resolveCommand } : {}),
    });
    report.checks.push({ id: 'credentials.commandExec', ...commandExec });
    if (commandExec.action) report.nextActions.push(commandExec.action);
  } else {
    report.checks.push({
      id: 'worker.models',
      status: 'skipped',
      summary: '設定を解決できないため、ACP model mapping は未確認です。',
      details: { skippedReason: 'insufficient_information' },
    });
    report.checks.push({
      id: 'conductor.model',
      status: 'skipped',
      summary: '設定を解決できないため、conductor model は未確認です。',
      details: { skippedReason: 'insufficient_information' },
    });
    for (const id of ['conductor.extractionModel', 'conductor.compactionModel'] as const) {
      report.checks.push({ id, status: 'skipped', summary: '設定を解決できないため、Pi 用途別モデルは未確認です。', details: { skippedReason: 'insufficient_information' } });
    }
    report.checks.push({
      id: 'worker.modelJudge',
      status: 'skipped',
      summary: '設定を解決できないため、model judge は未確認です。',
      details: { skippedReason: 'insufficient_information' },
    });
    for (const id of ['config.warnings', 'config.agentDir', 'environment.prerequisites', 'credentials.cachedAuth', 'credentials.commandExec'] as const) {
      report.checks.push({
        id,
        status: 'skipped',
        summary: '設定を解決できないため未確認です。',
        details: { skippedReason: 'insufficient_information' },
      });
    }
  }

  if (request && context) {
    if (context.auth.backend === 'cursor') {
      rejectCursorRequest(report);
    } else if (authReady) {
      await runDiagnosticTurn({
        report,
        request,
        context,
        snapshot,
        projectTrusted,
        configPath: options.configPath,
        createAgentFactory:
          options.createAgentFactory ?? createConductorAgentFactory,
      });
    }
  }

  const checkOrder: DoctorCheck['id'][] = [
    'conductor.auth',
    'worker.spawn',
    'config.read',
    'worker.models',
    'conductor.model',
    'conductor.extractionModel',
    'conductor.compactionModel',
    'worker.modelJudge',
    'config.warnings',
    'config.agentDir',
    'environment.prerequisites',
    'credentials.cachedAuth',
    'credentials.commandExec',
  ];
  report.checks.sort(
    (left, right) => checkOrder.indexOf(left.id) - checkOrder.indexOf(right.id),
  );
  report.nextActions = [...new Set(report.nextActions)];
  report.exitCode =
    report.error
      ? 2
      : report.checks.some(({ status }) => status === 'fail')
        ? 1
        : 0;

  stdout.write(
    options.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `${formatDoctorCheckText(report)}\n`,
  );
  return report;
}

async function resolveDoctorCheckContext(
  repoRoot: string,
  configPath?: string,
  projectTrusted?: boolean,
): Promise<DoctorCheckContext> {
  // Do not load a team profile: doctor check is independent of team/session
  // resolution and uses the same backend/auth rules from merged config only.
  const configWarnings: EnsembleConfigWarning[] = [];
  const config = await loadEnsembleConfig(repoRoot, {
    projectTrusted,
    ...(configPath !== undefined ? { configPath } : {}),
    writeStderr: () => {},
    onWarning: (warning) => configWarnings.push(warning),
  });
  const auth = resolveConductorAuthContext({
    repoRoot,
    config,
  });
  if (auth.pi) auth.pi.projectTrusted = projectTrusted;
  return { repoRoot, config, configWarnings, auth };
}

async function runDiagnosticTurn(options: {
  report: DoctorCheckReport;
  request: string;
  context: DoctorCheckContext;
  snapshot?: DoctorConfigSnapshot;
  projectTrusted: boolean;
  configPath?: string;
  createAgentFactory: (backend: 'cursor' | 'pi') => ConductorAgentFactory;
}): Promise<void> {
  const { report, request, context } = options;
  const backend = context.auth.backend;
  if (backend === 'cursor') {
    rejectCursorRequest(report);
    return;
  }
  if (backend !== 'pi') {
    report.error = {
      code: 'agent_failed',
      message: '診断 agent の backend を解決できませんでした。',
    };
    return;
  }

  let temporarySessionDir: string | undefined;
  let agent: Awaited<ReturnType<ConductorAgentFactory['create']>> | undefined;
  try {
    if (backend === 'pi') {
      temporarySessionDir = await mkdtemp(
        join(tmpdir(), 'ensemble-doctor-check-pi-session-'),
      );
    }

    const customTools = {
      doctor_read_config: createDoctorReadConfigTool({
        repoRoot: context.repoRoot,
        projectTrusted: options.projectTrusted,
        configPath: options.configPath,
      }),
    };
    const agentOptions: ConductorAgentCreateOptions = {
      cwd: context.repoRoot,
      projectTrusted: options.projectTrusted,
      systemPrompt: DOCTOR_CHECK_SYSTEM_PROMPT,
      ...(context.auth.modelId ? { modelId: context.auth.modelId } : {}),
      builtinTools: false,
      ...(backend === 'pi'
        ? {
            ...(context.auth.pi?.pi ? { pi: context.auth.pi.pi } : {}),
            piPromptResources: false,
            piSkills: false,
            piExtensions: false,
            piInternalExtensions: false,
            sessionDir: temporarySessionDir!,
          }
        : {}),
      customTools,
    };

    agent = await options.createAgentFactory(backend).create(agentOptions);
    report.agent.started = true;
    report.agent.turns = 1;
    const result = await agent.send(formatDiagnosticRequest(request, report, options.snapshot));
    if (result.status !== 'finished') {
      const message = result.error?.message ?? '';
      if (isConductorAuthError(message)) {
        markAuthFailure(report);
        return;
      }
      report.error = {
        code: 'agent_failed',
        message: '診断 agent が応答を完了できませんでした。',
      };
      return;
    }
    const mappedAnswer = mapDiagnosticResponse(
      result.result,
      report,
      options.snapshot,
    );
    report.agent.answerCode = mappedAnswer.code;
    report.agent.answer = mappedAnswer.answer;
    report.agent.answerStatus = mappedAnswer.status;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (isConductorAuthError(message)) {
      markAuthFailure(report);
    } else {
      report.error = {
        code: 'agent_failed',
        message: '診断 agent を起動または実行できませんでした。',
      };
    }
  } finally {
    try {
      await agent?.close();
    } catch {
      if (!report.error) {
        report.error = {
          code: 'agent_failed',
          message: '診断 agent を安全に終了できませんでした。',
        };
      }
    }
    if (temporarySessionDir) {
      await rm(temporarySessionDir, { recursive: true, force: true }).catch(
        () => {},
      );
    }
  }
}

function rejectCursorRequest(report: DoctorCheckReport): void {
  report.error = {
    code: 'backend_unsupported',
    message:
      'Cursor backend の自然言語診断は未対応です。診断 agent は起動していません。',
  };
  report.nextActions.push(
    'Pi backend を設定・認証して request を再実行するか、request を省略して基本診断を実行してください。',
  );
}

function mapDiagnosticResponse(
  rawResponse: string | undefined,
  report: DoctorCheckReport,
  snapshot?: DoctorConfigSnapshot,
): {
  code: DoctorDiagnosticResponseCode;
  answer: string;
  status: 'mapped' | 'generic';
} {
  const candidate =
    typeof rawResponse === 'string' ? rawResponse.trim() : '';
  const selectedCode = DIAGNOSTIC_RESPONSE_CODE_SET.has(candidate)
    ? (candidate as DoctorDiagnosticResponseCode)
    : undefined;
  if (!selectedCode) {
    return {
      code: 'no_matching_diagnosis',
      answer: GENERIC_DIAGNOSTIC_ANSWER,
      status: 'generic',
    };
  }

  const answer = formatDiagnosticResponseCode(
    selectedCode,
    report,
    snapshot,
  );
  if (!answer) {
    return {
      code: 'no_matching_diagnosis',
      answer: GENERIC_DIAGNOSTIC_ANSWER,
      status: 'generic',
    };
  }
  return {
    code: selectedCode,
    answer,
    status:
      selectedCode === 'no_matching_diagnosis' ? 'generic' : 'mapped',
  };
}

function formatDiagnosticResponseCode(
  code: DoctorDiagnosticResponseCode,
  report: DoctorCheckReport,
  snapshot?: DoctorConfigSnapshot,
): string | undefined {
  if (code === 'checks.summary') {
    const succeeded = report.checks.filter(({ status }) => status === 'ok').length;
    const failed = report.checks.filter(({ status }) => status === 'fail').length;
    const skipped = report.checks.filter(
      ({ status }) => status === 'skipped',
    ).length;
    return `基本チェックは成功 ${succeeded} 件、失敗 ${failed} 件、未確認 ${skipped} 件です。`;
  }

  if (
    code === 'conductor.auth' ||
    code === 'worker.spawn' ||
    code === 'config.read'
  ) {
    const check = report.checks.find(({ id }) => id === code);
    if (!check) return undefined;
    return check.action
      ? `${check.summary} 次の対応: ${check.action}`
      : check.summary;
  }

  if (code === 'github.connectivity') {
    return 'この診断では GitHub API への接続や GitHub のログイン状態を確認していません。';
  }

  if (code === 'no_matching_diagnosis') {
    return GENERIC_DIAGNOSTIC_ANSWER;
  }

  const key = CONFIG_RESPONSE_SETTINGS[code];
  if (!key || !snapshot) return undefined;
  const setting = snapshot.settings.find((entry) => entry.key === key);
  if (!setting) return undefined;
  return `${setting.key} は ${String(setting.value)} です（source: ${setting.source}）。`;
}

function formatDiagnosticRequest(
  request: string,
  report: DoctorCheckReport,
  snapshot?: DoctorConfigSnapshot,
): string {
  const checks = report.checks
    .map(({ id, status, summary }) => `- ${id}: ${status} — ${summary}`)
    .join('\n');
  const settings = snapshot
    ? snapshot.settings
        .map(({ key, value, source }) => `- ${key}: ${value} (source: ${source})`)
        .join('\n')
    : 'The allowlisted config could not be read.';
  return [
    'Operator request:',
    sanitizeDiagnosticRequest(request),
    '',
    'Harness checks:',
    checks || '- No checks are available.',
    '',
    'Allowlisted effective config:',
    settings,
    '',
    'Return exactly one allowed diagnostic response code from your system instructions. The harness will map it to a fixed answer.',
  ].join('\n');
}

function markAuthFailure(report: DoctorCheckReport): void {
  const check = report.checks.find(({ id }) => id === 'conductor.auth');
  if (check) {
    check.status = 'fail';
    check.summary = 'conductor backend が認証を受け付けませんでした。';
    check.action = AUTH_ACTIONS.join(' / ');
  }
  report.nextActions.push(...AUTH_ACTIONS);
}

function rawConductorAgentDir(repoRoot: string, config: EnsembleConfig): string {
  const pi = resolveConductorPiResourcePaths({ repoRoot, config });
  return resolvePiResourceRoots({ cwd: repoRoot, pi }).agentDir;
}

function rawPiProjectDir(repoRoot: string, config: EnsembleConfig): string {
  const pi = resolveConductorPiResourcePaths({ repoRoot, config });
  return resolvePiResourceRoots({ cwd: repoRoot, pi }).projectDir;
}

async function runEnvironmentCheck(
  repoRoot: string,
  context: DoctorCheckContext,
  options: DoctorCheckCommandOptions,
) {
  // 正本は ensemble CLI 自身の package.json。--repo-root 配下の package.json を
  // 正本にすると他プロジェクトの engines で正常環境が fail になるため使わない。
  let requiredNode = '>=22.19.0';
  let requiredPnpm: string | null = '>=10.12.1';
  try {
    const pkg = JSON.parse(
      await readFileStrict(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { engines?: { node?: string; pnpm?: string }; packageManager?: string };
    ({ requiredNode, requiredPnpm } = resolveEngineRequirements(pkg));
  } catch { /* CLI の package.json が読めなければ既定値に留める */ }
  const pnpmVersion = options.pnpmVersion
    ? await options.pnpmVersion()
    : await new Promise<string | null>((res) => {
        execFile('pnpm', ['--version'], { timeout: 5_000 }, (error, stdout) => {
          res(!error && stdout.trim() ? stdout.trim() : null);
        });
      });
  const home = process.env.HOME || homedir();
  return checkEnvironment({
    nodeVersion: process.version,
    pnpmVersion,
    requiredNode,
    requiredPnpm,
    directories: [
      { label: 'userRoot', path: process.env.ENSEMBLE_USER_ROOT?.trim() ? process.env.ENSEMBLE_USER_ROOT : join(home, '.ensemble') },
      { label: 'agentDir', path: rawConductorAgentDir(repoRoot, context.config) },
      { label: 'cachedAuthCacheDir', path: resolveCachedAuthDir(process.env, home) },
    ],
  });
}

function normalizeRequest(
  request: string | readonly string[] | undefined,
): string | undefined {
  const joined =
    typeof request === 'string' ? request : request?.join(' ');
  const normalized = joined?.trim();
  return normalized || undefined;
}

function sanitizeDiagnosticRequest(value: string): string {
  const redacted = value
    .replace(
      /\b(?:github_pat_[A-Za-z0-9_]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[A-Z0-9]{16})\b/giu,
      '[redacted]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=?/giu, 'Bearer [redacted]')
    .replace(
      /\b(api[\s_-]*key|access[\s_-]*token|refresh[\s_-]*token|auth[\s_-]*token|token|credential|password|secret)\s*(?::|=|\bis\b)\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      '$1: [redacted]',
    );
  const bounded =
    redacted.length > MAX_REQUEST_LENGTH
      ? `${redacted.slice(0, MAX_REQUEST_LENGTH)}\n[request truncated]`
      : redacted;
  return escapeTerminalControlCharacters(bounded, { preserveNewlines: true });
}

function formatDoctorCheckText(report: DoctorCheckReport): string {
  const lines = [
    `Doctor check (${report.mode})`,
    ...report.checks.map(
      ({ id, status, summary }) =>
        `[${status}] ${id}: ${escapeTerminalControlCharacters(summary)}`,
    ),
    `Agent: ${
      report.agent.started
        ? `started (${report.agent.turns} turn; ${report.agent.answerStatus === 'mapped' ? 'diagnostic mapped' : 'generic diagnostic'})`
        : 'not started'
    }`,
  ];
  if (report.agent.answer) {
    lines.push('', `診断: ${escapeTerminalControlCharacters(report.agent.answer)}`);
  }
  if (report.error) lines.push(`Error: ${report.error.message}`);
  if (report.nextActions.length > 0) {
    lines.push('', 'Next actions:', ...report.nextActions.map((action) => `- ${action}`));
  }
  return lines.join('\n');
}
