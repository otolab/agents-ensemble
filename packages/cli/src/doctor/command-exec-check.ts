import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPiModelResolutionRuntime } from '@agents-ensemble/core';

export interface CommandReferenceDetails {
  /** 参照元識別子のみ。コマンド文字列・解決値は絶対に含めない。 */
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
 */
export function createPiCommandResolver(agentDir: string): CommandResolver {
  return async (command: string) => {
    const runtime = await createPiModelResolutionRuntime({ agentDir, allowModelNetwork: false, refreshOnCreate: false });
    const isolated = `__doctor_check_command__${Math.random().toString(36).slice(2)}`;
    runtime.registerProvider(isolated, { apiKey: command });
    const auth = await runtime.getAuth(isolated);
    return auth?.auth.apiKey;
  };
}

export async function collectCommandReferences(input: {
  agentDir: string;
  readFileFn?: ReadFileFn;
}): Promise<Array<{ source: string; command: string }>> {
  const read = input.readFileFn ?? ((p: string) => readFile(p, 'utf8'));
  const refs: Array<{ source: string; command: string }> = [];
  const isCommand = (v: unknown): v is string => typeof v === 'string' && v.startsWith('!') && v.length > 1;

  try {
    const settings = JSON.parse(await read(join(input.agentDir, 'settings.json'))) as Record<string, unknown>;
    if (isCommand(settings.apiKey)) refs.push({ source: 'settings.json:apiKey', command: settings.apiKey });
    const apiKeys = settings.apiKeys;
    if (apiKeys && typeof apiKeys === 'object' && !Array.isArray(apiKeys)) {
      for (const [provider, value] of Object.entries(apiKeys as Record<string, unknown>)) {
        if (isCommand(value)) refs.push({ source: `settings.json:apiKeys.${provider}`, command: value });
      }
    }
  } catch { /* 設定が読めない場合は参照なしとして扱う */ }

  try {
    const models = JSON.parse(await read(join(input.agentDir, 'models.json'))) as { providers?: Record<string, { apiKey?: unknown }> };
    for (const [provider, cfg] of Object.entries(models.providers ?? {})) {
      if (isCommand(cfg?.apiKey)) refs.push({ source: `models.json:apiKey.${provider}`, command: cfg.apiKey });
    }
  } catch { /* 同上 */ }

  try {
    const auth = JSON.parse(await read(join(input.agentDir, 'auth.json'))) as Record<string, { type?: unknown; key?: unknown }>;
    for (const [provider, entry] of Object.entries(auth)) {
      if (isCommand(entry?.key)) refs.push({ source: `auth.json:${provider}`, command: entry.key });
    }
  } catch { /* 同上 */ }

  return refs;
}

export async function checkCommandExec(input: {
  agentDir: string;
  noExec?: boolean;
  resolveCommand?: CommandResolver;
  timeoutMs?: number;
  readFileFn?: ReadFileFn;
}): Promise<{ status: 'ok' | 'fail' | 'skipped'; summary: string; action?: string; details: CommandExecDetails }> {
  const refs = await collectCommandReferences({ agentDir: input.agentDir, readFileFn: input.readFileFn });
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
    const outcome = await Promise.race([
      resolveCommand(ref.command).then(
        (v) => ({ ok: typeof v === 'string' && v.length > 0 }),
        () => ({ ok: false }),
      ),
      new Promise<{ ok: false; timeout: true }>((res) => setTimeout(() => res({ ok: false, timeout: true }), timeoutMs)),
    ]);
    const timedOut = 'timeout' in outcome && outcome.timeout === true;
    results.push({
      source: ref.source,
      status: outcome.ok ? 'ok' : 'fail',
      ...(!outcome.ok ? { failureKind: timedOut ? 'timeout' as const : 'resolution_error' as const } : {}),
    });
  }
  const failed = results.filter((r) => r.status === 'fail');
  const details: CommandExecDetails = { references: results, executed: true };
  if (failed.length > 0) {
    return {
      status: 'fail',
      summary: `設定された command の機械的実行に失敗しました（${failed.map((f) => f.source).join(', ')}）。command が起動できなかったか、エラーなく応答を返しませんでした。`,
      action: '各参照元の command が PATH に存在し、エラーなく終了するかを確認してください（--no-exec ではこのチェックを無効化できます）。',
      details,
    };
  }
  return {
    status: 'ok',
    summary: `設定された command ${results.length} 件が起動でき、エラーなく応答を返すことを確認しました。`,
    details,
  };
}
