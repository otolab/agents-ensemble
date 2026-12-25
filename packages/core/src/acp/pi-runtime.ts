import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEnsemblePaths } from '../ensemble-paths.js';
import type { ResolvedAcpSpawn } from './resolve-acp-spawn.js';
import type { EnsembleAcpPiAutoReviewConfig } from '../config/types.js';

const PI_CODING_AGENT_PACKAGE = '@earendil-works/pi-coding-agent';
const PI_PERMISSION_PACKAGE = '@gotgenes/pi-permission-system';
// The dependency key is an npm alias; validate the published manifest identity.
const PI_PERMISSION_MANIFEST_NAME = '@otolab/pi-permission-system';
const PI_PERMISSION_VERSION = '46.1.1-otolab.0';
const PI_SANDBOX_PACKAGE = '@yuru7/pi-sandbox';
const PI_SANDBOX_VERSION = '0.5.0';
const BUILTIN_PI_ACP_PACKAGE = 'pi-acp-builtin';
const BUILTIN_PI_ACP_NAME = '@otolab/pi-acp';
const BUILTIN_PI_ACP_VERSION = '0.0.35-otolab.4';
export const BUILTIN_PI_MIN_NODE_VERSION = '22.19.0';

export function isBuiltinPiNodeVersionSupported(
  version = process.versions.node,
): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(
    version,
  );
  if (!match) return false;

  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const minimum = [22, 19, 0];
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual[index]! > minimum[index]!) return true;
    if (actual[index]! < minimum[index]!) return false;
  }
  return match[4] === undefined;
}

export function assertBuiltinPiNodeVersionSupported(
  version = process.versions.node,
): void {
  if (!isBuiltinPiNodeVersionSupported(version)) {
    throw new Error(
      `[acp] builtin Pi runtime requires Node.js ${BUILTIN_PI_MIN_NODE_VERSION} or later (current: ${version}). Use the BYO Pi runtime or upgrade Node.js.`,
    );
  }
}

export function resolveBundledPiCliPath(
  fromModuleUrl: string | URL = import.meta.url,
): string {
  const require = createRequire(fromModuleUrl);
  const packageJsonPath = require
    .resolve
    .paths(PI_CODING_AGENT_PACKAGE)
    ?.map((nodeModulesPath) =>
      join(
        nodeModulesPath,
        '@earendil-works',
        'pi-coding-agent',
        'package.json',
      ),
    )
    .find(existsSync);
  if (!packageJsonPath) {
    throw new Error(
      `[acp] builtin Pi runtime could not resolve ${PI_CODING_AGENT_PACKAGE}. Reinstall @agents-ensemble/core with its dependencies.`,
    );
  }

  const packageDirectory = dirname(packageJsonPath);
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    name?: unknown;
    bin?: unknown;
  };
  if (pkg.name !== PI_CODING_AGENT_PACKAGE) {
    throw new Error(
      `[acp] builtin Pi runtime resolved an unexpected package for ${PI_CODING_AGENT_PACKAGE}.`,
    );
  }

  const bin =
    typeof pkg.bin === 'string'
      ? pkg.bin
      : pkg.bin &&
          typeof pkg.bin === 'object' &&
          !Array.isArray(pkg.bin)
        ? (pkg.bin as Record<string, unknown>).pi
        : undefined;
  if (typeof bin !== 'string' || bin.trim() === '') {
    throw new Error(
      `[acp] ${PI_CODING_AGENT_PACKAGE} does not declare the \`pi\` CLI bin.`,
    );
  }
  const binPath = resolve(packageDirectory, bin);
  const relativeBinPath = relative(packageDirectory, binPath);
  if (
    relativeBinPath === '..' ||
    relativeBinPath.startsWith(`..${sep}`) ||
    !existsSync(binPath)
  ) {
    throw new Error(
      `[acp] ${PI_CODING_AGENT_PACKAGE} declares a missing or invalid \`pi\` CLI bin.`,
    );
  }
  return binPath;
}

export function resolveBundledPiPermissionExtensionPath(
  fromModuleUrl: string | URL = import.meta.url,
): string {
  const require = createRequire(fromModuleUrl);
  const manifestPath = require.resolve
    .paths(PI_PERMISSION_PACKAGE)
    ?.map((path) => join(path, '@gotgenes', 'pi-permission-system', 'package.json'))
    .find(existsSync);
  if (!manifestPath) {
    throw new Error(
      `[acp] builtin Pi runtime could not resolve ${PI_PERMISSION_PACKAGE}. Reinstall @agents-ensemble/core with its dependencies.`,
    );
  }
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    name?: unknown;
    version?: unknown;
    pi?: { extensions?: unknown };
  };
  const extensions = pkg.pi?.extensions;
  if (
    pkg.name !== PI_PERMISSION_MANIFEST_NAME ||
    pkg.version !== PI_PERMISSION_VERSION ||
    !Array.isArray(extensions) ||
    extensions.length !== 1 ||
    typeof extensions[0] !== 'string'
  ) {
    throw new Error(
      `[acp] builtin Pi runtime resolved an invalid ${PI_PERMISSION_PACKAGE}@${PI_PERMISSION_VERSION} manifest.`,
    );
  }
  const packageDirectory = dirname(manifestPath);
  const entrypoint = resolve(packageDirectory, extensions[0]);
  const entryRelative = relative(packageDirectory, entrypoint);
  if (
    !entryRelative ||
    entryRelative === '..' ||
    entryRelative.startsWith(`..${sep}`) ||
    !existsSync(entrypoint)
  ) {
    throw new Error(
      `[acp] ${PI_PERMISSION_PACKAGE} declares a missing or invalid extension entrypoint.`,
    );
  }
  return entrypoint;
}

/** Resolve the mandatory, unmodified sandbox extension from the pinned dependency. */
export function resolveBundledPiSandboxExtensionPath(
  fromModuleUrl: string | URL = import.meta.url,
): string {
  const require = createRequire(fromModuleUrl);
  let manifestPath: string;
  try {
    manifestPath = require.resolve(`${PI_SANDBOX_PACKAGE}/package.json`);
  } catch (error) {
    throw new Error(
      `[acp] builtin Pi runtime could not resolve ${PI_SANDBOX_PACKAGE}. Reinstall @agents-ensemble/core with its dependencies.`,
      { cause: error },
    );
  }
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    name?: unknown;
    version?: unknown;
    pi?: { extensions?: unknown };
  };
  const extensions = pkg.pi?.extensions;
  if (
    pkg.name !== PI_SANDBOX_PACKAGE ||
    pkg.version !== PI_SANDBOX_VERSION ||
    !Array.isArray(extensions) ||
    extensions.length !== 1 ||
    typeof extensions[0] !== 'string'
  ) {
    throw new Error(`[acp] builtin Pi runtime resolved an invalid ${PI_SANDBOX_PACKAGE}@${PI_SANDBOX_VERSION} manifest.`);
  }
  const packageDirectory = dirname(manifestPath);
  const entrypoint = resolve(packageDirectory, extensions[0]);
  const entryRelative = relative(packageDirectory, entrypoint);
  if (
    !entryRelative ||
    entryRelative === '..' ||
    entryRelative.startsWith(`..${sep}`) ||
    !existsSync(entrypoint)
  ) {
    throw new Error(`[acp] ${PI_SANDBOX_PACKAGE} declares a missing or invalid extension entrypoint.`);
  }
  return entrypoint;
}

/** Resolve the builtin-only alias to the pinned Pi ACP fork. */
export function resolveBuiltinPiAcpEntrypointPath(
  fromModuleUrl: string | URL = import.meta.url,
): string {
  const require = createRequire(fromModuleUrl);
  let packageJsonPath: string;
  try {
    packageJsonPath = require.resolve(
      `${BUILTIN_PI_ACP_PACKAGE}/package.json`,
    );
  } catch (error) {
    throw new Error(
      `[acp] builtin Pi runtime could not resolve ${BUILTIN_PI_ACP_NAME}@${BUILTIN_PI_ACP_VERSION} (${BUILTIN_PI_ACP_PACKAGE}). Reinstall @agents-ensemble/core with its dependencies.`,
      { cause: error },
    );
  }

  const packageDirectory = dirname(packageJsonPath);
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    name?: unknown;
    version?: unknown;
    bin?: unknown;
  };
  if (pkg.name !== BUILTIN_PI_ACP_NAME || pkg.version !== BUILTIN_PI_ACP_VERSION) {
    throw new Error(
      `[acp] builtin Pi runtime expected ${BUILTIN_PI_ACP_NAME}@${BUILTIN_PI_ACP_VERSION}, but resolved an unexpected package.`,
    );
  }

  const bin =
    typeof pkg.bin === 'string'
      ? pkg.bin
      : pkg.bin &&
          typeof pkg.bin === 'object' &&
          !Array.isArray(pkg.bin)
        ? (pkg.bin as Record<string, unknown>)['pi-acp']
        : undefined;
  if (typeof bin !== 'string' || bin.trim() === '') {
    throw new Error(
      `[acp] ${BUILTIN_PI_ACP_NAME}@${BUILTIN_PI_ACP_VERSION} does not declare its \`pi-acp\` bin.`,
    );
  }

  const entrypoint = resolve(packageDirectory, bin);
  const relativeEntrypoint = relative(packageDirectory, entrypoint);
  if (
    relativeEntrypoint === '..' ||
    relativeEntrypoint.startsWith(`..${sep}`) ||
    !existsSync(entrypoint)
  ) {
    throw new Error(
      `[acp] ${BUILTIN_PI_ACP_NAME}@${BUILTIN_PI_ACP_VERSION} declares a missing or invalid \`pi-acp\` bin.`,
    );
  }
  return entrypoint;
}

/** Resolve the core-owned wrapper shipped beside the compiled ACP runtime. */
export function resolveBuiltinPiAcpWrapperPath(
  fromModuleUrl: string | URL = import.meta.url,
): string {
  const packageDirectory = resolve(
    dirname(fileURLToPath(fromModuleUrl)),
    '..',
    '..',
  );
  return join(packageDirectory, 'dist', 'acp', 'pi-acp-wrapper.js');
}

/** Resolve the small launcher that restores the operator home for Pi and shell children. */
export function resolveBuiltinPiCliEnvWrapperPath(
  fromModuleUrl: string | URL = import.meta.url,
): string {
  const packageDirectory = resolve(
    dirname(fileURLToPath(fromModuleUrl)),
    '..',
    '..',
  );
  const wrapperPath = join(
    packageDirectory,
    'assets',
    'pi',
    process.platform === 'win32'
      ? 'pi-cli-env-wrapper.cmd'
      : 'pi-cli-env-wrapper.sh',
  );
  if (!existsSync(wrapperPath)) {
    throw new Error(
      `[acp] builtin Pi runtime could not find its Pi CLI environment wrapper: ${wrapperPath}`,
    );
  }
  // Windows launchers (.cmd) are executed through the shell and have no
  // POSIX executable bit, so only POSIX wrappers are checked here.
  if (process.platform !== 'win32') {
    try {
      accessSync(wrapperPath, constants.X_OK);
    } catch {
      throw new Error(
        `[acp] builtin Pi runtime Pi CLI environment wrapper is not executable: ${wrapperPath}. Reinstall @agents-ensemble/core so the wrapper keeps its executable bit.`,
      );
    }
  }
  return wrapperPath;
}

/** Resolve the packaged judge extension from either the source or dist layout. */
export function resolveBundledPiJudgeExtensionPath(fromModuleUrl: string | URL = import.meta.url): string {
  return fileURLToPath(new URL('../../dist/pi/model-judge/extension.js', fromModuleUrl));
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => value !== undefined && value.trim() !== '');
}

function resolvePiCliHome(spawn: ResolvedAcpSpawn): {
  home: string;
  userProfile: string;
} {
  const configuredHome = firstNonEmpty(spawn.env?.HOME);
  const configuredUserProfile = firstNonEmpty(spawn.env?.USERPROFILE);
  const hostHome = firstNonEmpty(
    process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME,
    process.env.HOME,
    process.env.USERPROFILE,
    homedir(),
  )!;
  const hostUserProfile = firstNonEmpty(
    process.env.USERPROFILE,
    process.env.HOME,
    hostHome,
  )!;

  const home = configuredHome ?? configuredUserProfile ?? hostHome;
  const userProfile =
    configuredUserProfile ?? configuredHome ?? hostUserProfile ?? home;
  return { home, userProfile };
}

/**
 * Isolate upstream pi-acp's HOME-based map while preserving the operator's
 * home for the Pi CLI and its shell children. Internal paths override matching
 * acp.env values; explicit acp.env HOME / USERPROFILE become Pi CLI homes.
 */
export function configurePiWorkerRuntime(
  spawn: ResolvedAcpSpawn,
  input: {
    repoRoot: string;
    /** Trust snapshot from the source project, not the worker cwd. */
    projectTrusted?: boolean;
    /** Repository identity that owns an existing saved worker home. */
    storageRepoRoot?: string;
    issueNumber?: number;
    workspaceSlugKey?: string;
    workerName: string;
    agentDir?: string;
    /** Existing builtin worker home to use when resuming a saved session. */
    workerHome?: string;
    resumeSessionId?: string;
    resumeCwd?: string;
    /** 解決済み user層の acp.pi.autoReview。builtinのときだけenv注入する。 */
    autoReview?: EnsembleAcpPiAutoReviewConfig;
  },
): ResolvedAcpSpawn {
  if (spawn.preset !== 'pi' || spawn.piRuntime !== 'builtin') return spawn;

  assertBuiltinPiNodeVersionSupported();
  const storageRepoRoot = input.storageRepoRoot ?? input.repoRoot;
  const paths = resolveEnsemblePaths({
    repoRoot: storageRepoRoot,
    ...(input.agentDir ? { piAgentDir: input.agentDir } : {}),
  });
  const generatedWorkerHome = input.workspaceSlugKey
    ? paths.piWorkspaceWorkerDir(input.workerName, input.workspaceSlugKey)
    : paths.piWorkerDir(input.workerName, input.issueNumber!);
  const workerHome = input.workerHome ?? generatedWorkerHome;
  assertBuiltinPiWorkerHome(input, workerHome, generatedWorkerHome);
  const legacyPaths = resolveEnsemblePaths({ repoRoot: storageRepoRoot });
  const legacyWorkerHome =
    workerHomeStorageRoot({
      workerHome,
      workspaceSlugKey: input.workspaceSlugKey,
    }) === legacyPaths.piWorkerRoot
      ? legacyPaths.legacyPiWorkerDir(input.workerName)
      : undefined;
  const piCliHome = resolvePiCliHome(spawn);
  const env = { ...(spawn.env ?? {}) };
  // Upstream pi-acp has no map path override; HOME determines its map location.
  delete env.PI_ACP_SESSION_MAP_PATH;
  // 継承された旧世代の judge 注入値を残さない。autoReview があるときだけ載せ直す。
  delete env.ENSEMBLE_PI_JUDGE_CONFIG_JSON;
  return {
    ...spawn,
    env: {
      ...env,
      ENSEMBLE_PI_BUILTIN_RUNTIME: '1',
      ENSEMBLE_PI_PROJECT_TRUSTED: input.projectTrusted === true ? '1' : '0',
      ENSEMBLE_PI_CLI_HOME: piCliHome.home,
      ENSEMBLE_PI_CLI_USERPROFILE: piCliHome.userProfile,
      ENSEMBLE_PI_CLI_NODE: process.execPath,
      ENSEMBLE_PI_CLI_EXECUTABLE: resolveBundledPiCliPath(),
      ENSEMBLE_PI_PERMISSION_EXTENSION: resolveBundledPiPermissionExtensionPath(),
      ENSEMBLE_PI_SANDBOX_EXTENSION: resolveBundledPiSandboxExtensionPath(),
      ENSEMBLE_PI_JUDGE_EXTENSION: resolveBundledPiJudgeExtensionPath(),
      HOME: workerHome,
      USERPROFILE: workerHome,
      ENSEMBLE_PI_WORKER_STORAGE_ROOT: workerHomeStorageRoot({
        workerHome,
        workspaceSlugKey: input.workspaceSlugKey,
      }),
      ENSEMBLE_PI_WORKER_STORAGE_PARENT: dirname(
        workerHomeStorageRoot({
          workerHome,
          workspaceSlugKey: input.workspaceSlugKey,
        }),
      ),
      ...(legacyWorkerHome
        ? { ENSEMBLE_PI_LEGACY_WORKER_HOME: legacyWorkerHome }
        : {}),
      ...(input.resumeSessionId
        ? { ENSEMBLE_PI_RESUME_SESSION_ID: input.resumeSessionId }
        : {}),
      ...(input.resumeCwd
        ? { ENSEMBLE_PI_RESUME_CWD: input.resumeCwd }
        : {}),
      ...(input.autoReview !== undefined
        ? { ENSEMBLE_PI_JUDGE_CONFIG_JSON: JSON.stringify(input.autoReview) }
        : {}),
      PI_CODING_AGENT_DIR: input.agentDir ?? paths.piUserDir,
      PI_CODING_AGENT_SESSION_DIR: join(workerHome, 'sessions'),
      PI_ACP_PI_COMMAND: resolveBuiltinPiCliEnvWrapperPath(),
    },
  };
}

function workerHomeStorageRoot(input: {
  workerHome: string;
  workspaceSlugKey?: string;
}): string {
  return input.workspaceSlugKey
    ? dirname(dirname(dirname(input.workerHome)))
    : dirname(dirname(input.workerHome));
}

/** Validate a saved HOME against the identity that created its session. */
export function assertBuiltinPiWorkerHome(
  input: {
    workerName: string;
    issueNumber?: number;
    workspaceSlugKey?: string;
  },
  workerHome: string,
  generatedWorkerHome: string,
): void {
  const normalizedHome = normalize(resolve(workerHome));
  const expectedSuffix = input.workspaceSlugKey
    ? join(
        'workspace',
        input.workspaceSlugKey,
        basename(generatedWorkerHome),
      )
    : join(`issue-${input.issueNumber}`, basename(generatedWorkerHome));
  if (
    !isAbsolute(workerHome) ||
    normalizedHome !== workerHome ||
    !normalizedHome.endsWith(`${sep}${expectedSuffix}`)
  ) {
    throw new Error(
      `[acp] saved builtin Pi worker home does not match worker identity "${input.workerName}".`,
    );
  }
}
