import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { resolve, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  declarePiConductorProvider,
  getProjectTrust,
  listPiSetupApis,
  listPiSetupProviders,
  resolveConductorSetupRoots,
  setPiConductorCommandAuth,
  resolveConductorPiResourcePaths,
  resolvePiResourceRoots,
  writeConductorSetupFiles,
  type ConductorBackend,
  type ConductorLoginResult,
  type ConductorSetupFiles,
} from '@agents-ensemble/core';
import {
  resolveConductorCommandContext,
  runConductorLogin,
  type ConductorCommandOptions,
  type ResolvedConductorCommandContext,
} from './conductor-auth-command.js';

export const SETUP_OPENAI_PROVIDER = 'openai';
export const SETUP_OPENAI_MODEL_ID = 'gpt-6.1-sol';

type SetupAuthMethod = 'api_key' | 'oauth' | 'command';

export interface SetupCommandOptions {
  repoRoot?: string;
  /**
   * 読取専用の代替 ensemble config パス。backend 等の読取・解決文脈にだけ効き、
   * setup の書込先は標準 user config のまま。
   */
  configPath?: string;
  input?: Readable & { isTTY?: boolean };
  promptOutput?: Writable;
  stdout?: Writable;
  resolveContext?: (
    options?: ConductorCommandOptions,
  ) => Promise<ResolvedConductorCommandContext>;
  writeFiles?: typeof writeConductorSetupFiles;
  login?: typeof runConductorLogin;
  declareProvider?: typeof declarePiConductorProvider;
}

export interface SetupCommandResult {
  backend: ConductorBackend;
  authMethod?: SetupAuthMethod;
  files: ConductorSetupFiles;
  login?: ConductorLoginResult;
  warnings: string[];
}

const SETUP_GUIDE =
  'https://github.com/otolab/agents-ensemble/blob/main/docs/pi-conductor-setup.md';

export async function runSetupCommand(
  options: SetupCommandOptions = {},
): Promise<SetupCommandResult> {
  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const input = options.input ?? process.stdin;
  const promptOutput = options.promptOutput ?? process.stderr;
  const stdout = options.stdout ?? process.stdout;
  const resolveContext = options.resolveContext ?? resolveConductorCommandContext;
  const writeFiles = options.writeFiles ?? writeConductorSetupFiles;
  const login = options.login ?? runConductorLogin;

  if (!input.isTTY) {
    throw new Error(
      '`ensemble setup` は対話端末（TTY）で実行してください。CI / headless 環境では Pi が conductor の既定 backend です。user Pi `settings.json` に `defaultProvider` / `defaultModel` を設定してください（既定は `~/.ensemble/pi/settings.json`）。Cursor SDK を使う場合は `~/.ensemble/config.yaml` に `conductor.backend: cursor` を設定します。認証も手動で用意します。Pi は provider 固有の環境変数または user Pi `auth.json`（既定は `~/.ensemble/pi/auth.json`）、Cursor は `CURSOR_API_KEY` を使えます。`ensemble auth login` の OAuth と TTY prompt には TTY が必要ですが、API key は `--api-key-stdin` から非対話で user `auth.json` に保存できます。詳細: ' +
        SETUP_GUIDE,
    );
  }

  const projectTrusted = getProjectTrust(repoRoot).trusted;
  promptOutput.write(
    '\nConductor の初期設定を行います。設定は user 層に保存します。\n',
  );
  const backendChoice = await promptChoice(
    'Conductor backend を選んでください。',
    ['Pi（OpenAI / 推奨）', 'Cursor'],
    input,
    promptOutput,
  );
  const backend: ConductorBackend = backendChoice === 0 ? 'pi' : 'cursor';

  const declareProvider = options.declareProvider ?? declarePiConductorProvider;
  let authMethod: SetupAuthMethod | undefined;
  let pi: { provider: string } | undefined;
  let protectedProjectPiDir: string | undefined;
  let userAgentDir: string | undefined;
  let command: string | undefined;
  if (backend === 'pi') {
    const context = await resolveContext({
      repoRoot,
      backend: 'pi',
      projectTrusted,
      ...(options.configPath !== undefined
        ? { configPath: options.configPath }
        : {}),
    });
    protectedProjectPiDir = context.auth.pi?.pi?.projectDir;
    // Pi roots と書込検証の基準は標準 user config に固定する。代替 config は
    // 読取文脈（backend 等の解決）にだけ効かせ、roots 解決には渡さない。
    // こうしないと書込時に「User Pi root changed」と誤解を招く不一致になる。
    const { roots } = await resolveConductorSetupRoots({
      repoRoot,
      readonlyProjectPiDir: protectedProjectPiDir,
    });
    userAgentDir = roots.agentDir;
    const piOptions = { cwd: repoRoot, projectTrusted, pi: { agentDir: userAgentDir, projectDir: protectedProjectPiDir ?? roots.projectDir } };
    const providers = await listPiSetupProviders(piOptions);
    const flowChoice = await promptChoice('Pi provider を選んでください。', ['既存 provider', '独自 provider を宣言'], input, promptOutput);
    let capabilities = { apiKey: true, oauth: false };
    if (flowChoice === 1) {
      const providerId = await promptText('独自 provider の ID を入力してください: ', input, promptOutput, true);
      if (/[\s/]/.test(providerId)) throw new Error('provider ID に空白や "/" は使えません。');
      const apis = listPiSetupApis();
      const apiChoice = await promptChoice('通信プロトコル（候補は完全な一覧ではありません）', [...apis, '自由入力'], input, promptOutput);
      const api = apiChoice < apis.length ? apis[apiChoice]! : await promptText('プロトコルタイプ（api）を入力してください: ', input, promptOutput, true);
      const baseUrl = await promptText('baseUrl を入力してください（任意・空欄可）: ', input, promptOutput, false);
      const name = await promptText('表示名を入力してください（任意・空欄可）: ', input, promptOutput, false);
      const declared = await declareProvider({ ...piOptions, providerId, api, ...(baseUrl ? { baseUrl } : {}), ...(name ? { name } : {}) });
      promptOutput.write(`独自 provider を宣言しました: ${declared.modelsPath}\n`);
      pi = { provider: providerId };
    } else {
      if (!providers.length) throw new Error('利用可能な Pi provider がありません。');
      const selected = providers[await promptChoice('provider を選んでください。', providers.map((provider) => `${provider.name} (${provider.id})`), input, promptOutput)]!;
      pi = { provider: selected.id };
      capabilities = selected.auth;
    }
    const methods: SetupAuthMethod[] = [];
    if (capabilities.apiKey || !capabilities.oauth) methods.push('api_key');
    if (capabilities.oauth) methods.push('oauth');
    methods.push('command');
    authMethod = methods[await promptChoice('認証方法を選んでください。', methods.map((method) => method === 'api_key' ? 'API key' : method === 'oauth' ? 'OAuth' : 'command'), input, promptOutput)]!;
    if (authMethod === 'command') {
      command = await promptText('認証 command（! から開始）: ', input, promptOutput, true);
      await setPiConductorCommandAuth({ ...piOptions, provider: pi.provider, command });
    }
  }

  const files = await writeFiles({
    repoRoot, backend, ...(pi ? { pi } : {}),
    ...(protectedProjectPiDir ? { readonlyProjectPiDir: protectedProjectPiDir } : {}),
    ...(userAgentDir ? { expectedPiAgentDir: userAgentDir, savePiDefaults: false } : {}),
  });
  let loginResult: ConductorLoginResult | undefined;
  if (backend === 'cursor' || authMethod === 'api_key') {
    try {
      loginResult = await login({ repoRoot, backend, projectTrusted, ...(options.configPath !== undefined ? { configPath: options.configPath } : {}), ...(files.pi ? { piAgentDir: files.pi.agentDir, provider: files.pi.provider, authMethod: 'api_key' as const } : {}) });
    } catch (error) {
      throw new Error(`設定は保存しましたが、認証に失敗しました。再試行してください: ${errorMessage(error)}`);
    }
  }
  stdout.write(`初期設定を保存しました: ${files.configPath}\n`);
  if (loginResult) stdout.write(formatLoginSuccess(loginResult));
  if (authMethod === 'oauth' && pi) stdout.write(`OAuth を完了してください: ensemble auth login --provider ${pi.provider}\n`);
  if (authMethod === 'command') stdout.write('認証 command を登録しました（登録時には実行しません）。\n');
  if (pi) stdout.write('既定モデルは ensemble models select で選択してください。\n');

  const effectiveContext = await resolveContext({
    repoRoot,
    projectTrusted,
    ...(options.configPath !== undefined
      ? { configPath: options.configPath }
      : {}),
  });
  const warnings = await collectSetupWarnings({
    repoRoot,
    backend,
    files,
    effectiveContext,
  });
  for (const warning of warnings) {
    promptOutput.write(`注意: ${warning}\n`);
  }

  return {
    backend,
    ...(authMethod ? { authMethod } : {}),
    files,
    ...(loginResult ? { login: loginResult } : {}),
    warnings,
  };
}

async function promptChoice(
  question: string,
  choices: string[],
  input: Readable,
  output: Writable,
  defaultIndex = 0,
): Promise<number> {
  const readline = createInterface({ input, output });
  try {
    output.write(`\n${question}\n`);
    choices.forEach((choice, index) => {
      output.write(`  ${index + 1}) ${choice}${index === defaultIndex ? '（既定）' : ''}\n`);
    });
    while (true) {
      const answer = (await readline.question(
        `選択 [1-${choices.length}, Enter=${defaultIndex + 1}]: `,
      )).trim();
      if (!answer) return defaultIndex;
      const selected = Number.parseInt(answer, 10) - 1;
      if (
        Number.isInteger(selected) &&
        selected >= 0 &&
        selected < choices.length &&
        String(selected + 1) === answer
      ) {
        return selected;
      }
      output.write(`1 から ${choices.length} の番号を入力してください。\n`);
    }
  } finally {
    readline.close();
  }
}

async function promptText(
  question: string,
  input: Readable,
  output: Writable,
  required: boolean,
): Promise<string> {
  const readline = createInterface({ input, output });
  try {
    while (true) {
      const answer = (await readline.question(question)).trim();
      if (!required || answer) return answer;
      output.write('空欄は使えません。値を入力してください。\n');
    }
  } finally {
    readline.close();
  }
}

async function collectSetupWarnings(options: {
  repoRoot: string;
  backend: ConductorBackend;
  files: ConductorSetupFiles;
  effectiveContext: ResolvedConductorCommandContext;
}): Promise<string[]> {
  const warnings: string[] = [];
  if (options.effectiveContext.auth.backend !== options.backend) {
    warnings.push(
      `user 設定には backend=${options.backend} を保存しましたが、この repository で有効な backend は ${options.effectiveContext.auth.backend} です。project config または選択中 profile の設定が優先されています。`,
    );
  }

  if (options.backend !== 'pi' || !options.files.pi) return warnings;

  const envModel = process.env.CONDUCTOR_MODEL_ID?.trim();
  const configuredModel =
    envModel || options.effectiveContext.auth.modelId?.trim();
  if (
    configuredModel &&
    configuredModel !== 'default' &&
    configuredModel !== 'auto' &&
    configuredModel !== options.files.pi.modelId &&
    configuredModel !== `${options.files.pi.provider}/${options.files.pi.modelId}`
  ) {
    warnings.push(
      envModel
        ? `CONDUCTOR_MODEL_ID=${configuredModel} が Pi settings の defaultModel より優先されます。user 設定は変更していません。`
        : `既存の conductor.model=${configuredModel} が Pi settings の defaultModel より優先されます。user 設定は変更していません。`,
    );
  }

  const roots = resolveConductorPiResourcePaths({
    repoRoot: options.repoRoot,
    config: options.effectiveContext.config,
  });
  const effectivePiRoots = resolvePiResourceRoots({
    cwd: options.repoRoot,
    pi: roots,
  });
  if (resolve(effectivePiRoots.agentDir) !== resolve(options.files.pi.agentDir)) {
    warnings.push(
      `この repository で有効な conductor.pi.agentDir は ${effectivePiRoots.agentDir} です。setup は user 層の ${options.files.pi.agentDir} に保存しました。`,
    );
  }
  const projectSettingsPath = join(roots.projectDir, 'settings.json');
  let projectSettings: unknown;
  try {
    projectSettings = JSON.parse(await readFile(projectSettingsPath, 'utf8'));
  } catch {
    projectSettings = undefined;
  }
  if (isRecord(projectSettings)) {
    const providerOverride =
      typeof projectSettings.defaultProvider === 'string' &&
      projectSettings.defaultProvider !== options.files.pi.provider;
    const modelOverride =
      typeof projectSettings.defaultModel === 'string' &&
      projectSettings.defaultModel !== options.files.pi.modelId;
    if (providerOverride || modelOverride) {
      warnings.push(
        `project Pi settings (${projectSettingsPath}) に異なる defaultProvider / defaultModel があり、user Pi 設定より優先されます。project ファイルは変更していません。`,
      );
    }
  }

  const projectAuthPath = join(roots.projectDir, 'auth.json');
  let projectAuth: unknown;
  try {
    projectAuth = JSON.parse(await readFile(projectAuthPath, 'utf8'));
  } catch {
    return warnings;
  }
  if (isRecord(projectAuth) && Object.hasOwn(projectAuth, options.files.pi.provider)) {
    warnings.push(
      `project Pi auth.json (${projectAuthPath}) に ${options.files.pi.provider} の認証情報があります。project credential は user login より優先されます。project ファイルは変更していません。`,
    );
  }
  return warnings;
}

function formatLoginSuccess(result: ConductorLoginResult): string {
  if ('method' in result) {
    return `ログイン済み: Pi / ${result.provider} (${result.method}); auth.json: ${result.authPath}\n`;
  }
  return `ログイン済み: Cursor${result.email ? ` / ${result.email}` : ''}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
