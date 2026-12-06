import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface EnsureBuiltinPiConfigOptions {
  agentDir?: string;
  defaultsPath?: string;
}

function bundledDefaultsPath(): string {
  const path = fileURLToPath(
    new URL('../../assets/pi/settings.json', import.meta.url),
  );
  if (!existsSync(path)) {
    throw new Error('builtin Pi wrapper: bundled settings.json is missing.');
  }
  return path;
}

/**
 * Install the builtin Pi defaults only when the configured user root has no
 * settings file. Existing Pi settings remain the user's source of truth.
 */
export function ensureBuiltinPiConfig(
  options: EnsureBuiltinPiConfigOptions = {},
): void {
  const agentDir = resolve(
    options.agentDir ??
      process.env.PI_CODING_AGENT_DIR ??
      join(homedir(), '.pi', 'agent'),
  );
  const permissionDir = join(agentDir, 'extensions', 'pi-permission-system');
  const judgeDir = join(agentDir, 'extensions', 'ensemble-model-judge');
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(permissionDir, { recursive: true });
  mkdirSync(judgeDir, { recursive: true });
  const files: Array<[string, string]> = [
    [options.defaultsPath ?? bundledDefaultsPath(), join(agentDir, 'settings.json')],
    [
      fileURLToPath(new URL('../../assets/pi/permission-config.json', import.meta.url)),
      join(permissionDir, 'config.json'),
    ],
    [
      fileURLToPath(new URL('../../assets/pi/sandbox-config.json', import.meta.url)),
      join(agentDir, 'pi-sandbox.json'),
    ],
    [
      fileURLToPath(new URL('../../assets/pi/model-judge-config.json', import.meta.url)),
      join(judgeDir, 'config.json'),
    ],
  ];
  for (const [source, destination] of files) {
    try {
      copyFileSync(source, destination, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
        continue;
      }
      throw error;
    }
  }
}
