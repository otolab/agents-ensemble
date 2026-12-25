import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getDefaultSdkAuthPath } from '@cursor/sdk';
import { afterAll, inject } from 'vitest';
import { hasConductorAuth } from '../../../src/conductor/conductor-auth.js';
import type {} from './integration-global-setup.js';

const SKIP_REASON_ENV = 'ENSEMBLE_CURSOR_SDK_INTEGRATION_SKIP';
const environmentKeys = [
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
  'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'ENSEMBLE_USER_ROOT',
  SKIP_REASON_ENV,
] as const;
const original = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));

function restoreEnvironment(): void {
  for (const key of environmentKeys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
}

/** Set HOME and clear the inherited product root before importing test files. */
async function prepareIsolatedHome(): Promise<void> {
  const skipRequested = Boolean(process.env[SKIP_REASON_ENV]);
  const originalAuthPath = skipRequested ? undefined : getDefaultSdkAuthPath();
  const hasAuth = !skipRequested && await hasConductorAuth();
  try {
    const home = mkdtempSync(join(inject('integrationTempRoot'), 'home-'));
    process.env.HOME = home;
    if (process.platform === 'win32') {
      process.env.USERPROFILE = home;
      process.env.APPDATA = join(home, 'AppData', 'Roaming');
      process.env.LOCALAPPDATA = join(home, 'AppData', 'Local');
    }
    process.env.XDG_CONFIG_HOME = join(home, '.config');
    process.env.XDG_DATA_HOME = join(home, '.local', 'share');
    process.env.XDG_STATE_HOME = join(home, '.local', 'state');
    process.env.XDG_CACHE_HOME = join(home, '.cache');
    delete process.env.ENSEMBLE_USER_ROOT;

    if (originalAuthPath) {
      const isolatedAuthPath = getDefaultSdkAuthPath();
      if (resolve(originalAuthPath) === resolve(isolatedAuthPath)) {
        throw new Error('Cursor SDK auth path did not follow the isolated HOME');
      }
      if (existsSync(originalAuthPath)) {
        mkdirSync(dirname(isolatedAuthPath), { recursive: true });
        copyFileSync(originalAuthPath, isolatedAuthPath);
      }
    }
    if (!skipRequested && !hasAuth) {
      process.env[SKIP_REASON_ENV] =
        'Cursor SDK authentication is unavailable; set CURSOR_API_KEY or log in with the Cursor SDK';
    }
    afterAll(restoreEnvironment);
  } catch (error) {
    restoreEnvironment();
    throw new Error('integration HOME setup failed; refusing to run tests', { cause: error });
  }
}

await prepareIsolatedHome();

/** A reason for skipping tests that require the real Cursor SDK, if any. */
export const cursorSdkIntegrationSkipReason = process.env[SKIP_REASON_ENV];
if (cursorSdkIntegrationSkipReason) {
  console.info(`[integration skip] Cursor SDK tests: ${cursorSdkIntegrationSkipReason}`);
}
