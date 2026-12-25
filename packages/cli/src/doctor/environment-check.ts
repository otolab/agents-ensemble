import { stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface EnvironmentDetails {
  node: { current: string; required: string; satisfies: boolean };
  pnpm: { current: string | null; required: string | null; satisfies: boolean | null };
  directories: Array<{ label: string; exists: boolean; mode?: string; ownerMatches?: boolean }>;
}

export type StatFn = (path: string) => Promise<{ mode: number; uid: number }>;

const octal = (mode: number) => `0o${(mode & 0o777).toString(8).padStart(3, '0')}`;

function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * 実行環境の要件は ensemble CLI 自身の package.json（engines / packageManager）を正本とする。
 * ユーザーの --repo-root 配下の package.json を正本にすると、他プロジェクトの
 * engines によって正常な環境でも fail になるため、そちらは使わない。
 */
export function resolveEngineRequirements(pkg: {
  engines?: { node?: string; pnpm?: string };
  packageManager?: string;
}): { requiredNode: string; requiredPnpm: string | null } {
  const requiredNode = pkg.engines?.node?.trim() ? pkg.engines.node : '>=22.19.0';
  let requiredPnpm: string | null = pkg.engines?.pnpm?.trim() ? pkg.engines.pnpm : null;
  if (!requiredPnpm && pkg.packageManager?.startsWith('pnpm@')) {
    requiredPnpm = `>=${pkg.packageManager.slice('pnpm@'.length)}`;
  }
  return { requiredNode, requiredPnpm };
}

/** `>=X.Y.Z` 形式のみを判定する（本リポジトリの engines はこの形式）。 */
export function satisfiesMinVersion(current: string, required: string): boolean | null {
  const req = parseVersion(required.replace(/^>=/, ''));
  const cur = parseVersion(current);
  if (!req || !cur) return null;
  return cmp(cur, req) >= 0;
}

/**
 * 実行環境前提を確認する。副作用を避けるため書込みテストは行わず、
 * バージョンの照合とディレクトリの stat（mode / owner）のみに留める。
 */
export async function checkEnvironment(input: {
  nodeVersion: string;
  pnpmVersion: string | null;
  requiredNode: string;
  requiredPnpm: string | null;
  directories: Array<{ label: string; path: string }>;
  statFn?: StatFn;
  uid?: number;
}): Promise<{ status: 'ok' | 'fail' | 'skipped'; summary: string; action?: string; details: EnvironmentDetails }> {
  const statFn = input.statFn ?? ((p: string) => stat(p));
  const uid = input.uid ?? process.getuid?.();
  const nodeSatisfies = satisfiesMinVersion(input.nodeVersion, input.requiredNode) ?? false;
  const pnpmSatisfies = input.pnpmVersion === null || input.requiredPnpm === null ? null : satisfiesMinVersion(input.pnpmVersion, input.requiredPnpm);
  const directories: EnvironmentDetails['directories'] = [];
  let dirProblem = false;
  for (const dir of input.directories) {
    try {
      const s = await statFn(dir.path);
      const ownerMatches = uid === undefined ? undefined : s.uid === uid;
      if (ownerMatches === false) dirProblem = true;
      directories.push({ label: dir.label, exists: true, mode: octal(s.mode), ownerMatches });
    } catch {
      directories.push({ label: dir.label, exists: false });
    }
  }
  const details: EnvironmentDetails = {
    node: { current: input.nodeVersion, required: input.requiredNode, satisfies: nodeSatisfies },
    pnpm: { current: input.pnpmVersion, required: input.requiredPnpm, satisfies: pnpmSatisfies },
    directories,
  };
  const failed = !nodeSatisfies || pnpmSatisfies === false || dirProblem;
  if (failed) {
    return {
      status: 'fail',
      summary: `実行環境の前提を満たしません。Node ${input.nodeVersion}（必要: ${input.requiredNode}）${dirProblem ? '、所有者が現在のユーザーと異なるディレクトリがあります' : ''}。詳細は details を参照してください。`,
      action: `ensemble CLI の要件（Node ${input.requiredNode}${input.requiredPnpm ? ` / pnpm ${input.requiredPnpm}` : ''}）を満たすバージョンを使い、ディレクトリの所有者を確認してください。`, 
      details,
    };
  }
  return {
    status: 'ok',
    summary: `実行環境の前提（Node ${input.nodeVersion}、pnpm ${input.pnpmVersion ?? '未検出'}）と確認対象ディレクトリの stat を確認しました。CLI の要件: Node ${input.requiredNode}${input.requiredPnpm ? ` / pnpm ${input.requiredPnpm}` : ''}。`,
    details,
  };
}

