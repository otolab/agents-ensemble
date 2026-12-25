import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface CachedAuthDetails {
  cacheDir: string;
  present: boolean;
  deviations: Array<{ path: string; expected: string; actual: string }>;
  checkedFiles: number;
}

export type StatFn = (path: string) => Promise<{ mode: number; isDirectory(): boolean }>;
export type ReaddirFn = (path: string) => Promise<string[]>;

const octal = (mode: number) => `0o${(mode & 0o777).toString(8).padStart(3, '0')}`;

/**
 * cached-auth.mjs の既定キャッシュディレクトリの権限を確認する（stat のみ、本文は読まない）。
 * パス正本: ENSEMBLE_PI_AUTH_CACHE_DIR があればそれ、無ければ ~/.ensemble/pi/cache/auth
 * （packages/cli/scripts/pi/cached-auth.mjs の既定値、docs/pi-conductor-setup.md 参照）。
 * ディレクトリは 700、配下のファイルは 600 が helper の作成モード。
 * Windows では mode 判定が意味を持たないため skipped とする。
 */
export function resolveCachedAuthDir(env: NodeJS.ProcessEnv, home: string): string {
  const configured = env.ENSEMBLE_PI_AUTH_CACHE_DIR?.trim();
  if (configured) return configured;
  return join(home, '.ensemble', 'pi', 'cache', 'auth');
}

export async function checkCachedAuthPermissions(input: {
  cacheDir: string;
  platform?: string;
  statFn?: StatFn;
  readdirFn?: ReaddirFn;
}): Promise<{ status: 'ok' | 'fail' | 'skipped'; summary: string; action?: string; details: CachedAuthDetails }> {
  const statFn = input.statFn ?? ((p: string) => stat(p));
  const readdirFn = input.readdirFn ?? ((p: string) => readdir(p));
  const details: CachedAuthDetails = { cacheDir: input.cacheDir, present: false, deviations: [], checkedFiles: 0 };
  if ((input.platform ?? process.platform) === 'win32') {
    return { status: 'skipped', summary: 'cached auth の権限確認は Windows では対象外です。', details };
  }
  let dirStat;
  try {
    dirStat = await statFn(input.cacheDir);
  } catch {
    return { status: 'skipped', summary: 'cached auth ディレクトリが無いため権限は未確認です。', details };
  }
  details.present = true;
  if ((dirStat.mode & 0o777) !== 0o700) {
    details.deviations.push({ path: input.cacheDir, expected: '0o700', actual: octal(dirStat.mode) });
  }
  let names: string[] = [];
  try {
    names = await readdirFn(input.cacheDir);
  } catch {
    names = [];
  }
  for (const name of names) {
    // helper が作る秘密保持ファイル（.token / .meta）だけを対象にする。
    // レガシーの .lock 等は権限の対象外。
    if (!name.endsWith('.token') && !name.endsWith('.meta')) continue;
    const path = join(input.cacheDir, name);
    try {
      const s = await statFn(path);
      if (s.isDirectory()) continue;
      details.checkedFiles++;
      if ((s.mode & 0o777) !== 0o600) {
        details.deviations.push({ path, expected: '0o600', actual: octal(s.mode) });
      }
    } catch {
      // 読めない項目は権限の逸脱としては扱わず、件数にも含めない。
    }
  }
  if (details.deviations.length > 0) {
    return {
      status: 'fail',
      summary: `cached auth の権限に逸脱が ${details.deviations.length} 件ありました（dir 700 / file 600 から逸脱）。詳細は details を参照してください。`,
      action: 'cached auth ディレクトリは 700、配下のファイルは 600 になるよう権限を修正し、キャッシュを再生成してください。',
      details,
    };
  }
  return {
    status: 'ok',
    summary: `cached auth の権限（dir 700 / file 600、確認ファイル ${details.checkedFiles} 件）を確認しました。`,
    details,
  };
}
