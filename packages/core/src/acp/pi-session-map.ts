import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { lock } from 'proper-lockfile';
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';

const OWNER_ONLY_DIRECTORY_MODE = 0o700;
const OWNER_ONLY_FILE_MODE = 0o600;

export interface PiAcpStorageSecurityOptions {
  /** Override the host platform in filesystem-security tests. */
  platform?: NodeJS.Platform;
  /** Replace Windows ACL operations in tests. */
  applyWindowsOwnerOnlyAcl?: (paths: readonly string[]) => void;
}

const WINDOWS_OWNER_ONLY_ACL_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  $reader = [System.IO.StreamReader]::new(
    [Console]::OpenStandardInput(),
    [System.Text.UTF8Encoding]::new($false)
  )
  $paths = $reader.ReadToEnd() | ConvertFrom-Json
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  if ($null -eq $identity -or $null -eq $identity.User) {
    throw 'Could not resolve the current Windows user SID.'
  }
  $sid = $identity.User

  foreach ($path in $paths) {
    if ([string]::IsNullOrWhiteSpace($path)) {
      throw 'A builtin Pi storage path was empty.'
    }
    $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw 'Builtin Pi storage cannot contain a reparse point.'
    }

    $ownerSid = '*' + $sid.Value
    $icacls = Join-Path (Join-Path $env:SystemRoot 'System32') 'icacls.exe'
    & $icacls $path /reset /Q
    if ($LASTEXITCODE -ne 0) {
      throw 'Could not reset the builtin Pi storage ACL.'
    }
    & $icacls $path /setowner $ownerSid /Q
    if ($LASTEXITCODE -ne 0) {
      throw 'Could not set the builtin Pi storage owner.'
    }
    & $icacls $path /inheritance:r /Q
    if ($LASTEXITCODE -ne 0) {
      throw 'Could not remove inherited builtin Pi storage ACL entries.'
    }

    $permission = if ($item.PSIsContainer) {
      '{0}:(OI)(CI)F' -f $ownerSid
    } else {
      '{0}:F' -f $ownerSid
    }
    & $icacls $path /grant:r $permission /Q
    if ($LASTEXITCODE -ne 0) {
      throw 'Could not grant owner-only access to builtin Pi storage.'
    }

    $actual = $item.GetAccessControl()
    $actualOwner = $actual.GetOwner(
      [System.Security.Principal.SecurityIdentifier]
    ).Value
    $inheritance = [System.Security.AccessControl.InheritanceFlags]::None
    if ($item.PSIsContainer) {
      $inheritance =
        [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
        [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    }
    $actualRules = @(
      $actual.GetAccessRules(
        $true,
        $true,
        [System.Security.Principal.SecurityIdentifier]
      )
    )
    if (
      -not $actual.AreAccessRulesProtected -or
      $actualOwner -ne $sid.Value -or
      $actualRules.Count -ne 1 -or
      $actualRules[0].IdentityReference.Value -ne $sid.Value -or
      $actualRules[0].AccessControlType -ne
        [System.Security.AccessControl.AccessControlType]::Allow -or
      $actualRules[0].FileSystemRights -ne
        [System.Security.AccessControl.FileSystemRights]::FullControl -or
      $actualRules[0].InheritanceFlags -ne $inheritance -or
      $actualRules[0].PropagationFlags -ne
        [System.Security.AccessControl.PropagationFlags]::None -or
      $actualRules[0].IsInherited
    ) {
      throw 'Builtin Pi storage ACL verification failed.'
    }
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;

export interface PiAcpSessionMapPaths {
  upstreamPath: string;
  /** Map path used by the earlier builtin wrapper before upstream pi-acp. */
  legacyPath: string;
  /** Previous shared worker map locations, retained for migration and reading. */
  compatibilityPaths: string[];
  compatibilitySources: Array<{
    path: string;
    workerHome: string;
  }>;
}

export function resolvePiAcpSessionMapPaths(
  homeDir: string,
  previousWorkerHome?: string,
): PiAcpSessionMapPaths {
  const upstreamPath = join(homeDir, '.pi', 'pi-acp', 'session-map.json');
  const legacyPath = join(homeDir, 'session-map.json');
  const compatibilitySources = [{ path: legacyPath, workerHome: homeDir }];
  if (previousWorkerHome) {
    compatibilitySources.push(
      {
        path: join(previousWorkerHome, '.pi', 'pi-acp', 'session-map.json'),
        workerHome: previousWorkerHome,
      },
      {
        path: join(previousWorkerHome, 'session-map.json'),
        workerHome: previousWorkerHome,
      },
    );
  }
  return {
    upstreamPath,
    legacyPath,
    compatibilityPaths: compatibilitySources.map(({ path }) => path),
    compatibilitySources,
  };
}

/** New files created by upstream Pi inherit this process umask on POSIX. */
export function setPrivatePiSessionStorageUmask(
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') process.umask(0o077);
}

/**
 * Prepare builtin Pi's issue-scoped storage, migrate an older shared map, and
 * restrict existing map/transcript files before upstream code opens them.
 */
export async function preparePiAcpSessionStorage(input: {
  /** Shared parent that contains repository-keyed worker storage roots. */
  workerStorageParent: string;
  /** Repository-scoped root beneath workerStorageParent. */
  workerStorageRoot: string;
  workerHome: string;
  sessionsDir: string;
  legacyWorkerHome?: string;
  mapPaths: PiAcpSessionMapPaths;
  resumeSession?: {
    sessionId: string;
    cwd: string;
  };
}, security: PiAcpStorageSecurityOptions = {}): Promise<() => Promise<void>> {
  const platform = security.platform ?? process.platform;
  const applyWindowsOwnerOnlyAcl =
    security.applyWindowsOwnerOnlyAcl ?? setWindowsOwnerOnlyAcl;

  // Protect the shared boundary without walking unrelated repository data.
  ensureDirectory(input.workerStorageParent, platform);
  if (platform === 'win32') {
    applyWindowsOwnerOnlyAcl([input.workerStorageParent]);
  }
  ensureDirectory(input.workerStorageRoot, platform);
  ensureDirectory(input.workerHome, platform);
  ensureDirectory(input.sessionsDir, platform);
  ensureDirectory(dirname(input.mapPaths.upstreamPath), platform);

  // One adapter process owns a worker map at a time. Different Issue and
  // workspace homes remain independent; a second run for the same home fails
  // closed instead of racing upstream's whole-map read-modify-write.
  const releaseLock = await lock(input.workerHome, {
    retries: 0,
    stale: 60_000,
    update: 20_000,
  });
  try {
    if (platform !== 'win32') {
      secureExistingTree(input.workerStorageRoot, platform);
      if (
        input.legacyWorkerHome &&
        !isWithin(input.workerStorageRoot, input.legacyWorkerHome)
      ) {
        secureExistingTree(input.legacyWorkerHome, platform);
      }
    } else {
      secureExistingTree(
        input.workerStorageRoot,
        platform,
        applyWindowsOwnerOnlyAcl,
      );
      if (
        input.legacyWorkerHome &&
        !isWithin(input.workerStorageRoot, input.legacyWorkerHome)
      ) {
        secureExistingTree(
          input.legacyWorkerHome,
          platform,
          applyWindowsOwnerOnlyAcl,
        );
      }
    }

    migrateLegacyPiAcpSessionMap(input.mapPaths, input.resumeSession);
    if (input.resumeSession) {
      const allowedHomes = [
        input.workerHome,
        ...input.mapPaths.compatibilitySources.map(
          ({ workerHome }) => workerHome,
        ),
      ];
      if (
        !validatePiAcpSessionMap(
          input.mapPaths.upstreamPath,
          input.resumeSession,
          allowedHomes,
        )
      ) {
        throw new Error(
          '[acp] saved builtin Pi session is not present with a matching identity in its session map.',
        );
      }
    }

    secureExistingTree(
      input.workerStorageRoot,
      platform,
      applyWindowsOwnerOnlyAcl,
    );
    return releaseLock;
  } catch (error) {
    try {
      await releaseLock();
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        '[acp] builtin Pi storage preparation failed and its lock could not be released.',
      );
    }
    throw error;
  }
}

/**
 * Copy the first available old map into upstream pi-acp's HOME-based location.
 * Sources remain intact so existing transcript paths and older readers work.
 */
export function migrateLegacyPiAcpSessionMap(
  paths: PiAcpSessionMapPaths,
  expectedSession?: { sessionId: string; cwd: string },
): boolean {
  if (existsSync(paths.upstreamPath)) return false;

  if (!expectedSession) return false;
  const source = paths.compatibilitySources.find(({ path }) => existsSync(path));
  if (!source) return false;

  const sourceStats = lstatSync(source.path);
  if (sourceStats.isSymbolicLink() || !sourceStats.isFile()) {
    throw new Error(
      '[acp] legacy builtin Pi session map must be a regular file.',
    );
  }
  const sessionEntry = readValidatedMapEntry(
    source.path,
    expectedSession,
    [source.workerHome],
  );
  if (!sessionEntry) return false;

  mkdirSync(dirname(paths.upstreamPath), {
    recursive: true,
    mode: OWNER_ONLY_DIRECTORY_MODE,
  });
  const temporaryPath = `${paths.upstreamPath}.${randomUUID()}.tmp`;
  try {
    const descriptor = openSync(temporaryPath, 'wx', OWNER_ONLY_FILE_MODE);
    try {
      writeFileSync(
        descriptor,
        `${JSON.stringify({
          version: 1,
          sessions: { [expectedSession.sessionId]: sessionEntry },
        })}\n`,
        'utf8',
      );
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    if (process.platform !== 'win32') {
      chmodSync(temporaryPath, OWNER_ONLY_FILE_MODE);
    }
    // `link` publishes the completed file atomically and refuses to replace a
    // map another process already created. The source and old transcript stay
    // untouched, and an interrupted temp write is never authoritative.
    linkSync(temporaryPath, paths.upstreamPath);
    return true;
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'EEXIST' || error.code === 'ENOENT')
    ) {
      return false;
    }
    throw error;
  } finally {
    try {
      unlinkSync(temporaryPath);
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
  }
}

/** Validate exact session identity and ensure the transcript remains in a known worker home. */
export function validatePiAcpSessionMap(
  mapPath: string,
  expectedSession: { sessionId: string; cwd: string },
  allowedWorkerHomes: readonly string[],
): boolean {
  return Boolean(
    readValidatedMapEntry(mapPath, expectedSession, allowedWorkerHomes),
  );
}

function readValidatedMapEntry(
  mapPath: string,
  expectedSession: { sessionId: string; cwd: string },
  allowedWorkerHomes: readonly string[],
): Record<string, unknown> | undefined {
  let stats;
  try {
    stats = lstatSync(mapPath);
  } catch {
    return undefined;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) return undefined;

  let value: unknown;
  try {
    value = JSON.parse(readFileSync(mapPath, 'utf8'));
  } catch {
    return undefined;
  }
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isRecord(value.sessions)
  ) {
    return undefined;
  }
  const entry = value.sessions[expectedSession.sessionId];
  if (
    !isRecord(entry) ||
    entry.sessionId !== expectedSession.sessionId ||
    typeof entry.cwd !== 'string' ||
    !isAbsolute(entry.cwd) ||
    resolve(entry.cwd) !== resolve(expectedSession.cwd) ||
    typeof entry.sessionFile !== 'string' ||
    !isAbsolute(entry.sessionFile) ||
    extname(entry.sessionFile).toLowerCase() !== '.jsonl'
  ) {
    return undefined;
  }

  let transcriptStats;
  let transcriptRealPath: string;
  try {
    transcriptStats = lstatSync(entry.sessionFile);
    transcriptRealPath = realpathSync(entry.sessionFile);
  } catch {
    return undefined;
  }
  if (transcriptStats.isSymbolicLink() || !transcriptStats.isFile()) {
    return undefined;
  }
  const allowedRealHomes = allowedWorkerHomes.flatMap((home) => {
    try {
      return [realpathSync(home)];
    } catch {
      return [];
    }
  });
  if (!allowedRealHomes.some((home) => isWithin(home, transcriptRealPath))) {
    return undefined;
  }

  const header = readPiTranscriptHeader(entry.sessionFile);
  if (
    !header ||
    header.id !== expectedSession.sessionId ||
    !isAbsolute(header.cwd) ||
    resolve(header.cwd) !== resolve(expectedSession.cwd)
  ) {
    return undefined;
  }
  return entry;
}

function readPiTranscriptHeader(
  transcriptPath: string,
): { id: string; cwd: string } | undefined {
  const descriptor = openSync(transcriptPath, 'r');
  try {
    const buffer = Buffer.alloc(16 * 1024);
    const bytesRead = readSync(descriptor, buffer, 0, buffer.length, 0);
    const lineEnd = buffer.subarray(0, bytesRead).indexOf(0x0a);
    if (lineEnd < 0) return undefined;
    const value = JSON.parse(buffer.toString('utf8', 0, lineEnd)) as unknown;
    if (
      !isRecord(value) ||
      value.type !== 'session' ||
      typeof value.id !== 'string' ||
      typeof value.cwd !== 'string'
    ) {
      return undefined;
    }
    return { id: value.id, cwd: value.cwd };
  } catch {
    return undefined;
  } finally {
    closeSync(descriptor);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function ensureDirectory(path: string, platform: NodeJS.Platform): void {
  mkdirSync(path, {
    recursive: true,
    mode: OWNER_ONLY_DIRECTORY_MODE,
  });

  const stats = lstatSync(path);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(
      '[acp] builtin Pi session storage must use regular directories without symbolic links.',
    );
  }
  if (platform !== 'win32') chmodSync(path, OWNER_ONLY_DIRECTORY_MODE);
}

function secureExistingTree(
  path: string,
  platform: NodeJS.Platform,
  applyWindowsOwnerOnlyAcl: (paths: readonly string[]) => void = setWindowsOwnerOnlyAcl,
): void {
  const stats = (() => {
    try {
      return lstatSync(path);
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw error;
    }
  })();
  if (!stats) return;

  if (platform === 'win32') {
    const paths: string[] = [];
    collectExistingTree(path, paths);
    applyWindowsOwnerOnlyAcl(paths);
    return;
  }

  securePosixTree(path, stats);
}

function securePosixTree(
  path: string,
  stats: NonNullable<ReturnType<typeof lstatSync>>,
): void {
  if (stats.isSymbolicLink()) {
    throw new Error(
      '[acp] builtin Pi session storage contains a symbolic link; use regular files and directories.',
    );
  }
  if (stats.isDirectory()) {
    chmodSync(path, OWNER_ONLY_DIRECTORY_MODE);
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const childPath = join(path, entry.name);
      securePosixTree(childPath, lstatSync(childPath));
    }
    return;
  }
  if (stats.isFile()) {
    chmodSync(path, OWNER_ONLY_FILE_MODE);
    return;
  }
  throw new Error(
    '[acp] builtin Pi session storage contains an unsupported file type.',
  );
}

function collectExistingTree(path: string, paths: string[]): void {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) {
    throw new Error(
      '[acp] builtin Pi session storage contains a symbolic link; use regular files and directories.',
    );
  }
  if (!stats.isDirectory() && !stats.isFile()) {
    throw new Error(
      '[acp] builtin Pi session storage contains an unsupported file type.',
    );
  }

  paths.push(path);
  if (!stats.isDirectory()) return;

  for (const entry of readdirSync(path, { withFileTypes: true })) {
    collectExistingTree(join(path, entry.name), paths);
  }
}

/** Restrict new private storage paths to the current Windows account. */
export function setWindowsOwnerOnlyAcl(paths: readonly string[]): void {
  if (paths.length === 0) return;
  execFileSync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(WINDOWS_OWNER_ONLY_ACL_SCRIPT, 'utf16le').toString('base64'),
    ],
    {
      encoding: 'utf8',
      input: JSON.stringify(paths),
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    },
  );
}

function isWithin(root: string, candidate: string): boolean {
  const relativePath = relative(resolve(root), resolve(candidate));
  return (
    relativePath === '' ||
    (relativePath !== '..' &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

function isEnoent(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT',
  );
}
