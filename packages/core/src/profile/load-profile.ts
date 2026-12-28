import { parseProfileModes } from './profile-modes.js';
import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import * as yaml from 'js-yaml';
import { parsePromptModuleFromYaml } from './parse-prompt-module.js';
import type {
  AgentDefinition,
  Profile,
  ProfileConductorConfig,
  ProfileMaterial,
  ResolvedAgentDefinition,
  ResolvedProfile,
} from './types.js';
import { resolveWorkerWorkspacePath } from './resolve-worker-workspace.js';
import { assertTeamProfileWorkspacesAvailable } from './validate-team-profile-workspaces.js';
import { normalizeProfileWorkers, PROFILE_ACP_REMOVED_ERROR } from './types.js';
import { resolveProfileDefaultRef } from '../config/resolve-settings.js';
import type { EnsembleConfig } from '../config/types.js';
import {
  normalizeTeamProfileName,
  resolveTeamProfilePath,
} from './team-profile-resolution.js';
import {
  bundledDefaultProfilePath,
  DEFAULT_PROFILE_ALIAS,
  DEFAULT_PROFILE_NAME,
  PROFILE_FILE,
  profileDirectoryPath,
} from './profile-paths.js';

export {
  bundledDefaultProfilePath,
  bundledProfilePath,
  bundledProfilesRoot,
  corePackageRoot,
  DEFAULT_PROFILE_ALIAS,
  DEFAULT_PROFILE_NAME,
  ENSEMBLE_DIR,
  PROFILE_FILE,
  profileDirectoryPath,
  PROFILES_DIR,
  TEAMS_DIR,
} from './profile-paths.js';
export {
  teamProfileRoots,
  resolveTeamProfilePath,
  listTeamProfiles,
  normalizeTeamProfileName,
  teamProfileId,
} from './team-profile-resolution.js';
export {
  validateTeamProfileWorkspaces,
  assertTeamProfileWorkspacesAvailable,
  formatTeamProfileActivationError,
} from './validate-team-profile-workspaces.js';
export type {
  TeamProfileAvailability,
  TeamProfileValidationIssue,
  TeamProfileWorkspaceValidation,
} from './validate-team-profile-workspaces.js';

function teamProfileRefFromLoad(
  profilePath: string,
  profileRef?: string,
): string {
  if (profileRef?.trim()) {
    const trimmed = profileRef.trim();
    if (!trimmed.includes('/') && !trimmed.endsWith('.yaml') && !trimmed.endsWith('.yml')) {
      return normalizeTeamProfileName(trimmed);
    }
  }
  return basename(dirname(profilePath));
}

export function parseProfile(source: unknown, label: string): Profile {
  if (!source || typeof source !== 'object' || !Array.isArray((source as Profile).workers)) {
    throw new Error(`Invalid profile: ${label} (expected YAML with "workers" array)`);
  }

  const raw = source as { workers: unknown[]; acp?: unknown } & Omit<Profile, 'workers'>;
  const workers = normalizeProfileWorkers(raw.workers, label);
  const conductor = parseProfileConductorConfig(raw.conductor, label);
  parseProfileModes(raw.meta?.modes, label);

  if (raw.acp !== undefined) {
    throw new Error(`Invalid profile ${label}: ${PROFILE_ACP_REMOVED_ERROR}`);
  }

  const profile: Profile = {
    ...raw,
    workers,
    ...(conductor !== undefined ? { conductor } : {}),
  };

  for (const [name, agent] of Object.entries(profile.agents ?? {})) {
    if (!agent || typeof agent !== 'object') {
      throw new Error(`Invalid profile agent "${name}" in ${label}`);
    }
    const legacy = agent as Record<string, unknown>;
    if ('systemPrompt' in legacy || 'systemPromptFile' in legacy) {
      throw new Error(
        `Invalid profile agent "${name}" in ${label}: systemPrompt / systemPromptFile are removed; use prompt / promptFile`,
      );
    }
    if (agent.prompt && agent.promptFile) {
      throw new Error(
        `Invalid profile agent "${name}" in ${label}: use either prompt or promptFile`,
      );
    }
  }

  const validMaterialKinds = new Set([
    ...Object.keys(profile.agents ?? {}),
    ...profile.workers.map((worker) => worker.kind),
  ]);
  for (const [index, material] of (profile.materials ?? []).entries()) {
    if (!material.content && !material.file) {
      throw new Error(
        `Invalid profile material[${index}] in ${label}: needs "content" or "file"`,
      );
    }
    if (material.content && material.file) {
      throw new Error(
        `Invalid profile material[${index}] in ${label}: use either content or file`,
      );
    }

    if (material.kinds !== undefined) {
      if (!Array.isArray(material.kinds)) {
        throw new Error(
          `Invalid profile material[${index}] in ${label}: "kinds" must be an array of strings`,
        );
      }
      if (material.kinds.length === 0) {
        throw new Error(
          `Invalid profile material[${index}] in ${label}: "kinds" must not be empty`,
        );
      }

      const seenKinds = new Set<string>();
      for (const kind of material.kinds) {
        if (typeof kind !== 'string' || kind.length === 0) {
          throw new Error(
            `Invalid profile material[${index}] in ${label}: "kinds" must contain non-empty strings`,
          );
        }
        if (seenKinds.has(kind)) {
          throw new Error(
            `Invalid profile material[${index}] in ${label}: duplicate kind "${kind}" in "kinds"`,
          );
        }
        if (!validMaterialKinds.has(kind)) {
          throw new Error(
            `Invalid profile material[${index}] in ${label}: unknown kind "${kind}" in "kinds"`,
          );
        }
        seenKinds.add(kind);
      }
    }
  }

  return profile;
}

function parseProfileConductorConfig(
  raw: unknown,
  label: string,
): ProfileConductorConfig | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid profile conductor in ${label}: expected object`);
  }

  const config = raw as Record<string, unknown>;
  const backend = config.backend;
  if (backend !== undefined && backend !== 'cursor' && backend !== 'pi') {
    throw new Error(
      `Invalid profile conductor.backend in ${label}: expected cursor | pi`,
    );
  }
  const builtinTools = config.builtinTools;
  if (builtinTools !== undefined && typeof builtinTools !== 'boolean') {
    throw new Error(
      `Invalid profile conductor.builtinTools in ${label}: expected boolean`,
    );
  }
  const piSkills = config.piSkills;
  if (piSkills !== undefined && typeof piSkills !== 'boolean') {
    throw new Error(
      `Invalid profile conductor.piSkills in ${label}: expected boolean`,
    );
  }

  let reflection: ProfileConductorConfig['reflection'];
  if (config.reflection !== undefined) {
    if (!config.reflection || typeof config.reflection !== 'object' || Array.isArray(config.reflection)) {
      throw new Error(`Invalid profile conductor.reflection in ${label}: expected object`);
    }
    const rawReflection = config.reflection as Record<string, unknown>;
    const { intervalTurns, message } = rawReflection;
    if (typeof intervalTurns !== 'number' || !Number.isSafeInteger(intervalTurns) || intervalTurns <= 0) {
      throw new Error(`Invalid profile conductor.reflection.intervalTurns in ${label}: expected positive safe integer`);
    }
    if (typeof message !== 'string' || message.trim().length === 0) {
      throw new Error(`Invalid profile conductor.reflection.message in ${label}: expected non-empty string`);
    }
    reflection = { intervalTurns, message };
  }

  return {
    ...(backend !== undefined ? { backend } : {}),
    ...(builtinTools !== undefined ? { builtinTools } : {}),
    ...(piSkills !== undefined ? { piSkills } : {}),
    ...(reflection !== undefined ? { reflection } : {}),
  };
}

export function resolveProfileFilePath(profileDir: string, fileRef: string): string {
  if (isAbsolute(fileRef)) {
    return fileRef;
  }
  return join(profileDir, fileRef);
}

async function readProfileFile(profileDir: string, fileRef: string): Promise<string> {
  const path = resolveProfileFilePath(profileDir, fileRef);
  return readFile(path, 'utf8');
}

async function resolveAgent(
  name: string,
  agent: AgentDefinition,
  profileDir: string,
  label: string,
): Promise<ResolvedAgentDefinition> {
  if (!agent.prompt && !agent.promptFile) {
    return {};
  }

  if (agent.promptFile) {
    const raw = yaml.load(await readProfileFile(profileDir, agent.promptFile));
    return {
      prompt: parsePromptModuleFromYaml(raw, `${label} (${agent.promptFile})`),
    };
  }

  return {
    prompt: parsePromptModuleFromYaml(agent.prompt, `${label} (agents.${name}.prompt)`),
  };
}

async function resolveMaterial(
  material: ProfileMaterial,
  profileDir: string,
  label: string,
): Promise<ProfileMaterial & { content: string }> {
  const content =
    material.content ??
    (material.file
      ? await readProfileFile(profileDir, material.file)
      : (() => {
          throw new Error(`Invalid profile material in ${label}`);
        })());

  return {
    id: material.id,
    title: material.title,
    content,
    ...(material.kinds !== undefined ? { kinds: [...material.kinds] } : {}),
  };
}

function resolveProfileWorkers(
  workers: Profile['workers'],
  profileDir: string,
  repoRoot: string,
): Profile['workers'] {
  return workers.map((worker) => ({
    ...worker,
    ...(worker.workspace
      ? {
          resolvedWorkspacePath: resolveWorkerWorkspacePath(
            worker.workspace,
            profileDir,
            repoRoot,
          ),
        }
      : {}),
  }));
}

/** `file` / `promptFile` を読み込み、インラインに解決する。 */
export async function resolveProfile(
  profile: Profile,
  profileDir: string,
  repoRoot: string,
): Promise<ResolvedProfile> {
  const label = join(profileDir, PROFILE_FILE);

  const agents: Record<string, ResolvedAgentDefinition> = {};
  for (const [name, agent] of Object.entries(profile.agents ?? {})) {
    agents[name] = await resolveAgent(name, agent, profileDir, label);
  }

  return {
    workers: resolveProfileWorkers(profile.workers, profileDir, repoRoot),
    ...(profile.conductor ? { conductor: profile.conductor } : {}),
    agents: Object.keys(agents).length > 0 ? agents : undefined,
    materials: await Promise.all(
      (profile.materials ?? []).map((material) =>
        resolveMaterial(material, profileDir, label),
      ),
    ),
  };
}

export async function loadProfileFromFile(
  filePath: string,
  options?: { repoRoot?: string },
): Promise<ResolvedProfile> {
  const profileDir = dirname(filePath);
  const repoRoot = options?.repoRoot ?? profileDir;
  const raw = await readFile(filePath, 'utf8');
  const parsed = yaml.load(raw);
  const profile = parseProfile(parsed, filePath);
  return resolveProfile(profile, profileDir, repoRoot);
}

/**
 * プロファイル参照をファイルパスに解決する。
 * - 名前のみ → project `.ensemble/teams/` > user `~/.ensemble/teams/` > bundled > legacy
 * - `profiles/foo/profile.yaml` や絶対パスは repoRoot 基準でそのまま
 */
export function resolveProfilePath(ref: string, repoRoot: string, projectTrusted?: boolean): string {
  return resolveTeamProfilePath(ref, { repoRoot, projectTrusted });
}

/** `--profile` 未指定時のデフォルト team profile（`--profile` と同じ解釈）。 */
export { ENSEMBLE_DEFAULT_PROFILE_ENV } from '../config/resolve-settings.js';

/** CLI `--profile` > `ENSEMBLE_DEFAULT_PROFILE` > config > bundled default のうち、先に有効な参照を返す。 */
export function resolveProfileRef(options: {
  profile?: string;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): string | undefined {
  return resolveProfileDefaultRef({
    cliProfile: options.profile,
    env: options.env ?? process.env,
    config: options.config,
  });
}

/** `--profile` / env も未指定時は同梱 default。 */
export function resolveDefaultProfilePath(): string {
  return bundledDefaultProfilePath();
}

export async function loadProfile(options: {
  profile?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
  projectTrusted?: boolean;
}): Promise<{ profile: ResolvedProfile; profilePath: string }> {
  const cwd = options.cwd ?? process.cwd();
  const ref = resolveProfileRef({
    profile: options.profile,
    env: options.env ?? process.env,
    config: options.config,
  });
  const profilePath = ref
    ? resolveProfilePath(ref, cwd, options.projectTrusted)
    : resolveDefaultProfilePath();
  const profile = await loadProfileFromFile(profilePath, { repoRoot: cwd });
  assertTeamProfileWorkspacesAvailable(
    profile,
    dirname(profilePath),
    cwd,
    teamProfileRefFromLoad(profilePath, ref),
  );
  return { profile, profilePath };
}
