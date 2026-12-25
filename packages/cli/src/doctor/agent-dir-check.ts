import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  resolveConductorPiResourcePaths,
  resolvePiResourceRoots,
  type EnsembleConfig,
} from '@agents-ensemble/core';
import { displayModelReference } from './model-mapping-check.js';

export type AgentDirSource = 'config' | 'environment' | 'default';

export interface AgentDirPathEvidence {
  path: string;
  source: AgentDirSource;
}

export interface AgentDirDetails {
  conductor: AgentDirPathEvidence;
  builtinWorker?: AgentDirPathEvidence;
  byoWorker?: AgentDirPathEvidence;
  mismatch?: 'builtin_worker';
}

/**
 * agentDir の解決根拠と経路別の実効値を併記する。
 * conductor は resolvePiResourceRoots、builtin Pi worker は spawn 時に
 * PI_CODING_AGENT_DIR へ渡される値（未設定時は <userRoot>/pi）。
 * userRoot は ENSEMBLE_USER_ROOT を優先する ensemble-paths の規則に合わせる。
 * 食い違いは builtin worker が実際に引けない解決になっている場合のみ fail。
 */
export function checkAgentDirs(input: {
  repoRoot: string;
  config: EnsembleConfig;
  env?: NodeJS.ProcessEnv;
}): { status: 'ok' | 'fail'; summary: string; action?: string; details: AgentDirDetails } {
  const env = input.env ?? process.env;
  const home = env.HOME || homedir();
  const pi = resolveConductorPiResourcePaths({ repoRoot: input.repoRoot, config: input.config, env });
  const conductorPath = resolvePiResourceRoots({ cwd: input.repoRoot, pi, env, home }).agentDir;
  const configuredSource: AgentDirSource = input.config.conductor?.pi?.agentDir
    ? 'config'
    : env.PI_CODING_AGENT_DIR
      ? 'environment'
      : 'default';
  const userRoot = env.ENSEMBLE_USER_ROOT?.trim() ? env.ENSEMBLE_USER_ROOT : join(home, '.ensemble');
  const builtinPath = configuredSource === 'default' ? join(userRoot, 'pi') : conductorPath;
  const runtime = input.config.acp.pi?.runtime;
  const isBuiltinWorker = runtime !== 'byo';
  const details: AgentDirDetails = {
    conductor: { path: displayModelReference(conductorPath), source: configuredSource },
    ...(isBuiltinWorker
      ? { builtinWorker: { path: displayModelReference(builtinPath), source: configuredSource } }
      : {}),
    ...(!isBuiltinWorker
      ? {
          byoWorker: {
            path: displayModelReference(env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent')),
            source: env.PI_CODING_AGENT_DIR ? 'environment' as const : 'default' as const,
          },
        }
      : {}),
  };
  if (isBuiltinWorker && builtinPath !== conductorPath) {
    details.mismatch = 'builtin_worker';
    return {
      status: 'fail',
      summary: `agentDir の実効値が経路で食い違います。conductor: ${details.conductor.path}（${configuredSource}）、builtin worker: ${details.builtinWorker?.path}。worker は conductor と別の agentDir を参照します。`,
      action: 'conductor.pi.agentDir か PI_CODING_AGENT_DIR で conductor と builtin worker の agentDir を揃えてください。ENSEMBLE_USER_ROOT と既定ホームの差異も確認してください。',
      details,
    };
  }
  return {
    status: 'ok',
    summary: `agentDir の実効値は conductor: ${details.conductor.path}（${configuredSource}）${isBuiltinWorker ? `、builtin worker: ${details.builtinWorker?.path}` : `、BYO worker は外部解決（表示値: ${details.byoWorker?.path}）`}で、引けない解決は検出されませんでした。`,
    details,
  };
}
