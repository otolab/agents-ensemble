import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProjectTrust } from '@agents-ensemble/core';
import { executeRunCommand } from './run-command.js';

const cli = resolve('dist/index.js');
const trustEntry = resolve('dist/project-trust-command.js');
let root: string;
let project: string;
let user: string;
let worktree: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ensemble-cli-trust-'));
  project = join(root, 'project');
  user = join(root, 'user');
  worktree = join(project, 'issue-worktree');
  await Promise.all([
    mkdir(join(project, '.ensemble', 'teams', 'fixture'), { recursive: true }),
    mkdir(join(project, '.ensemble', 'teams', 'project-only'), { recursive: true }),
    mkdir(join(user, 'teams', 'fixture'), { recursive: true }),
    mkdir(worktree, { recursive: true }),
  ]);
  await writeFile(join(user, 'config.yaml'), 'conductor:\n  model: user-sentinel\n');
  await writeFile(join(project, '.ensemble', 'config.yaml'), 'conductor:\n  model: project-sentinel\n');
  await writeFile(join(user, 'teams', 'fixture', 'profile.yaml'), 'workers: []\n');
  await writeFile(join(project, '.ensemble', 'teams', 'fixture', 'profile.yaml'), 'workers: []\n');
  await writeFile(join(project, '.ensemble', 'teams', 'project-only', 'profile.yaml'), 'workers: []\n');
  vi.stubEnv('ENSEMBLE_USER_ROOT', user);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function runCli(action: string, repo = project) {
  const result = spawnSync(process.execPath, [cli, 'trust', action, '--repo-root', repo], {
    env: { ...process.env, ENSEMBLE_USER_ROOT: user }, encoding: 'utf8', timeout: 15_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

async function start(profile = 'fixture', resume?: string) {
  const runConductorSession = vi.fn().mockResolvedValue({ stopReason: 'completed' });
  await executeRunCommand({ repoRoot: project, conductorCwd: worktree, profile, ...(resume ? { resume } : {}) }, {
    resolveWorkspaceSlugKey: vi.fn().mockResolvedValue('fixture'),
    isOperatorInputInteractive: () => false,
    isOperatorInputTty: () => false,
    isOperatorRecoveryInspectionTty: () => false,
    runConductorSession,
    SessionLogger: vi.fn().mockImplementation(() => ({ subscribe: vi.fn(), emit: vi.fn() })),
  });
  return runConductorSession.mock.calls[0]![0];
}

describe('CLI project trust lifecycle', () => {
  it('starts unconfirmed noninteractively without saving, and uses user config and profile', async () => {
    const options = await start();
    expect(options).toMatchObject({ repoRoot: project, conductorCwd: worktree, projectTrusted: false, ensembleConfig: { conductor: { model: 'user-sentinel' } } });
    expect(options.profilePath).toBe(join(user, 'teams', 'fixture', 'profile.yaml'));
    expect(getProjectTrust(project).decision).toBeNull();
    expect(runCli('status')).toContain('Decision: unconfirmed (direct)');
  });

  // This case starts eight CLI processes; parallel CI runners can exceed the default timeout.
  it('persists explicit CLI decisions across processes and uses the current snapshot on restart/resume', async () => {
    for (const [action, decision, trusted, model] of [
      ['allow', 'allowed', true, 'project-sentinel'],
      ['deny', 'denied', false, 'user-sentinel'],
      ['allow', 'allowed', true, 'project-sentinel'],
      ['reset', 'unconfirmed', false, 'user-sentinel'],
    ] as const) {
      expect(runCli(action)).toContain(`Decision: ${decision} (direct)`);
      expect(runCli('status')).toContain(`Decision: ${decision} (direct)`);
      const options = await start('fixture', 'saved-session');
      expect(options).toMatchObject({ resumeAgentId: 'saved-session', projectTrusted: trusted, ensembleConfig: { conductor: { model } } });
      expect(options.profilePath).toBe(join(trusted ? join(project, '.ensemble') : user, 'teams', 'fixture', 'profile.yaml'));
    }
  }, 120_000);

  it('reports a corrupt store in status and noninteractive startup while remaining user-only', async () => {
    await mkdir(join(user, 'project-trust'), { recursive: true });
    await writeFile(join(user, 'project-trust', 'trust.json'), '{invalid');
    expect(runCli('status')).toContain('Trust store read failed:');
    const script = `const {resolveStartupProjectTrust}=await import(${JSON.stringify(new URL(`file://${trustEntry}`).href)}); const s=await resolveStartupProjectTrust(${JSON.stringify(project)}); console.log(JSON.stringify(s));`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, ENSEMBLE_USER_ROOT: user }, encoding: 'utf8', timeout: 15_000,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stderr).toContain('trust store read failed:');
    expect(JSON.parse(child.stdout)).toMatchObject({ decision: null, trusted: false, error: expect.any(String) });
  });

  it('reports a missing required project-only profile when denied', async () => {
    runCli('deny');
    await expect(start('project-only')).rejects.toThrow(/not found.*project profiles were skipped.*not trusted/i);
  });

  it.each([['y', true], ['n', false]] as const)('saves the interactive startup answer %s', async (answer, trusted) => {
    const script = `Object.defineProperty(process.stdin, 'isTTY', {value:true}); const {resolveStartupProjectTrust}=await import(${JSON.stringify(new URL(`file://${trustEntry}`).href)}); const s=await resolveStartupProjectTrust(${JSON.stringify(project)}); console.log(JSON.stringify(s));`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, ENSEMBLE_USER_ROOT: user }, input: `${answer}\n`, encoding: 'utf8', timeout: 15_000,
    });
    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toMatchObject({ projectRoot: project, decision: trusted, trusted });
    expect(getProjectTrust(project).decision).toBe(trusted);
    expect(runCli('status')).toContain(`Decision: ${trusted ? 'allowed' : 'denied'} (direct)`);
    const options = await start();
    expect(options).toMatchObject({ projectTrusted: trusted, ensembleConfig: { conductor: { model: trusted ? 'project-sentinel' : 'user-sentinel' } } });
  });
});
