import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PiFileModelsStore, createPiModelResolutionRuntime } from '@agents-ensemble/core';

export interface CommandReferenceDetails {
  /** 参照元識別子のみ（agentDir / projectDir の別を含む）。コマンド文字列・解決値は絶対に含めない。 */
  source: string;
  status: 'ok' | 'fail';
  failureKind?: 'timeout' | 'resolution_error';
}

export interface CommandExecDetails {
  references: CommandReferenceDetails[];
  executed: boolean;
}

export type CommandResolver = (command: string) => Promise<string | undefined>;
export type ReadFileFn = (path: string) => Promise<string>;

const COMMAND_TIMEOUT_MS = 10_000;

/**
 * Pi の `!command` 参照を Pi 本体の経路（隔離 provider ＋ getAuth）で実際に解決し、
 * 起動できエラーなく応答を返すかだけを検証する。解決値はメモリ内に留め、
 * レポートには参照元識別子と成功／失敗分類のみを残す。
 * エラー形状から細分類できない場合は大分類の resolution_error に落とす
 * （Pi 経路はエラーメッセージに秘密を含む可能性があるため内容は転記しない）。
 *
 * 診断でファイルを作成しないため、store は conductor と同じ
 * `PiFileModelsStore { createOnRead: false }` を注入する。
 */
export function createPiCommandResolver(agentDir: string): CommandResolver {
  return async (command: string) => {
    const runtime = await createPiModelResolutionRuntime({
      agentDir,
      allowModelNetwork: false,
      refreshOnCreate: false,
      modelsStore: new PiFileModelsStore(join(agentDir, 'models-store.json'), { createOnRead: false }),
    });
    const isolated = `__doctor_check_command__${Math.random().toString(36).slice(2)}`;
    runtime.registerProvider(isolated, { apiKey: command });
    const auth = await runtime.getAuth(isolated);
    return auth?.auth.apiKey;
  };
}

export interface CommandSourceDir {
  /** 参照元識別子の接頭辞（agentDir / projectDir）。 */
  label: string;
  path: string;
}

const isCommand = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith('!') && v.length > 1;

async function collectFromDir(
  dir: CommandSourceDir,
  read: ReadFileFn,
): Promise<Array<{ source: string; command: string }>> {
  const refs: Array<{ source: string; command: string }> = [];
  const prefix = `${dir.label}:`;

  try {
    const settings = JSON.parse(await read(join(dir.path, 'settings.json'))) as Record<string, unknown>;
    if (isCommand(settings.apiKey)) refs.push({ source: `${prefix}settings.json:apiKey`, command: settings.apiKey });
    const apiKeys = settings.apiKeys;
    if (apiKeys && typeof apiKeys === 'object' && !Array.isArray(apiKeys)) {
      for (const [provider, value] of Object.entries(apiKeys as Record<string, unknown>)) {
        if (isCommand(value)) refs.push({ source: `${prefix}settings.json:apiKeys.${provider}`, command: value });
      }
    }
  } catch { /* 設定が読めない場合は参照なしとして扱う */ }

  try {
    const models = JSON.parse(await read(join(dir.path, 'models.json'))) as { providers?: Record<string, { apiKey?: unknown }> };
    for (const [provider, cfg] of Object.entries(models.providers ?? {})) {
      if (isCommand(cfg?.apiKey)) refs.push({ source: `${prefix}models.json:apiKey.${provider}`, command: cfg.apiKey });
    }
  } catch { /* 同上 */ }

  try {
    const auth = JSON.parse(await read(join(dir.path, 'auth.json'))) as Record<string, { type?: unknown; key?: unknown }>;
    for (const [provider, entry] of Object.entries(auth)) {
      if (isCommand(entry?.key)) refs.push({ source: `${prefix}auth.json:${provider}`, command: entry.key });
    }
  } catch { /* 同上 */ }

  return refs;
}

/**
 * 収集対象は agentDir と projectDir の両方。
 * projectDir の `!command` も Pi 本体が実行可能な設定として扱うため対象に含める
 * （conductor 決定）。実行は Pi 経路（隔離 provider + getAuth）をそのまま流用する。
 */
export async function collectCommandReferences(input: {
  agentDir: string;
  projectDir?: string;
  dirs?: CommandSourceDir[];
  readFileFn?: ReadFileFn;
}): Promise<Array<{ source: string; command: string }>> {
  const read = input.readFileFn ?? ((p: string) => readFile(p, 'utf8'));
  const dirs: CommandSourceDir[] = input.dirs ?? [
    { label: 'agentDir', path: input.agentDir },
    ...(input.projectDir && input.projectDir !== input.agentDir
      ? [{ label: 'projectDir', path: input.projectDir }]
      : []),
  ];
  const refs: Array<{ source: string; command: string }> = [];
  for (const dir of dirs) refs.push(...(await collectFromDir(dir, read)));
  return refs;
}

interface ResolveOutcome {
  ok: boolean;
  timeout?: boolean;
}

async function resolveWithTimeout(
  resolveCommand: CommandResolver,
  command: string,
  timeoutMs: number,
): Promise<ResolveOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ResolveOutcome>((res) => {
    timer = setTimeout(() => res({ ok: false, timeout: true }), timeoutMs);
  });
  // timeout 後も基礎処理（Pi の command 実行）は止められないため、
  // ここでできる対処はタイマの後始末のみ。cancel 伝播は Pi API に無い。
  const attempt = resolveCommand(command).then(
    (v): ResolveOutcome => ({ ok: typeof v === 'string' && v.length > 0 }),
    (): ResolveOutcome => ({ ok: false }),
  );
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function checkCommandExec(input: {
  agentDir: string;
  projectDir?: string;
  dirs?: CommandSourceDir[];
  noExec?: boolean;
  resolveCommand?: CommandResolver;
  timeoutMs?: number;
  readFileFn?: ReadFileFn;
}): Promise<{ status: 'ok' | 'fail' | 'skipped'; summary: string; action?: string; details: CommandExecDetails }> {
  const refs = await collectCommandReferences({
    agentDir: input.agentDir,
    projectDir: input.projectDir,
    dirs: input.dirs,
    readFileFn: input.readFileFn,
  });
  if (refs.length === 0) {
    return {
      status: 'skipped',
      summary: '実行する command 参照（!command）が設定に無いため、機械的実行チェックは対象外です。',
      details: { references: [], executed: false },
    };
  }
  if (input.noExec) {
    return {
      status: 'skipped',
      summary: `command 実行チェックは --no-exec により無効化されました（参照 ${refs.length} 件、実行していません）。`,
      details: { references: refs.map((r) => ({ source: r.source, status: 'ok' })), executed: false },
    };
  }
  const resolveCommand = input.resolveCommand ?? createPiCommandResolver(input.agentDir);
  const timeoutMs = input.timeoutMs ?? COMMAND_TIMEOUT_MS;
  const results: CommandReferenceDetails[] = [];
  for (const ref of refs) {
    const outcome = await resolveWithTimeout(resolveCommand, ref.command, timeoutMs);
    results.push({
      source: ref.source,
      status: outcome.ok ? 'ok' : 'fail',
      ...(!outcome.ok ? { failureKind: outcome.timeout ? 'timeout' as const : 'resolution_error' as const } : {}),
    });
  }
  const failed = results.filter((r) => r.status === 'fail');
  const details: CommandExecDetails = { references: results, executed: true };
  if (failed.length > 0) {
    return {
      status: 'fail',
      summary: `設定された command の機械的実行に失敗しました（${failed.map((f) => f.source).join(', ')}）。command が起動できなかったか、エラーなく応答を返しませんでした（応答が空だった可能性も含みます）。`,
      action: '各参照元の command が PATH に存在し、エラーなく終了して空でない応答を返すかを確認してください（--no-exec ではこのチェックを無効化できます）。',
      details,
    };
  }
  return {
    status: 'ok',
    summary: `設定された command ${results.length} 件が起動でき、エラーなく応答を返すことを確認しました。`,
    details,
  };
}
