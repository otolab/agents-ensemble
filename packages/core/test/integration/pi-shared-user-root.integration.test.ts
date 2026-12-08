import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../src/config/defaults.js';
import type { ConductorAgentCreateOptions } from '../../src/conductor/conductor-agent.js';
import { runConductorSession } from '../../src/conductor/conductor-session.js';
import { loadPiResources } from '../../src/conductor/pi-resource-loader.js';
import { piConductorSessionDir } from '../../src/conductor/pi-conductor-session-dir.js';
import { resolveEnsemblePaths } from '../../src/ensemble-paths.js';
import * as issueContext from '../../src/github/issue-context.js';
import * as githubAuth from '../../src/github/resolve-github-auth-token.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { createMockConductorGetUsage } from '../../src/testing/mock-conductor-get-usage.js';

const issue = { owner: 'org', repo: 'repo', number: 1097, url: 'https://github.com/org/repo/issues/1097' };

// Run only in an isolated process environment: the adapter and CLI inherit env.
describe.skipIf(process.platform === 'win32' || process.env.ENSEMBLE_PI_ROOT_PROCESS_TEST !== '1')('builtin Pi session root through real processes', () => {
  let root = '';
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('loads the conductor user root in the adapter and Pi child, with separate session storage', async () => {
    root = await mkdtemp(join(tmpdir(), 'ensemble-pi-shared-root-'));
    const home = join(root, 'home');
    const ensembleRoot = join(root, 'ensemble');
    const repoRoot = join(root, 'repo');
    const userPi = join(home, '.ensemble', 'pi');
    const oldPi = join(ensembleRoot, 'pi');
    const marker = join(root, 'child.json');
    await Promise.all([mkdir(join(userPi, 'extensions'), { recursive: true }), mkdir(oldPi, { recursive: true }), mkdir(repoRoot, { recursive: true })]);
    const auth = { openai: { type: 'api_key', key: 'fixture-not-a-real-key' } };
    await writeFile(join(userPi, 'auth.json'), JSON.stringify(auth));
    await writeFile(join(userPi, 'settings.json'), JSON.stringify({ defaultProvider: 'openai', defaultModel: 'gpt-4.1', extensions: [join(userPi, 'extensions', 'marker.mjs')] }));
    await writeFile(join(oldPi, 'auth.json'), JSON.stringify({ old: { type: 'api_key', key: 'old-marker' } }));
    await writeFile(join(userPi, 'extensions', 'marker.mjs'), `import { readFileSync, writeFileSync } from 'node:fs';\nexport default function () { const root = process.env.PI_CODING_AGENT_DIR; writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ root, home: process.env.HOME, auth: JSON.parse(readFileSync(root + '/auth.json', 'utf8')) })); }\n`);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('ENSEMBLE_USER_ROOT', ensembleRoot);
    vi.stubEnv('PI_CODING_AGENT_DIR', undefined);
    vi.stubEnv('PI_OFFLINE', '1');
    vi.stubEnv('PI_SKIP_VERSION_CHECK', '1');
    vi.spyOn(issueContext, 'fetchIssueContext').mockResolvedValue({ issue, title: 'fixture', body: '', state: 'OPEN', labels: [], comments: [] });
    vi.spyOn(githubAuth, 'resolveGitHubAuthToken').mockResolvedValue({ token: 'fixture', source: 'GITHUB_TOKEN' });

    const config = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'pi' as const },
      acp: { ...DEFAULT_ENSEMBLE_CONFIG.acp, defaultPreset: 'pi' as const, pi: { runtime: 'builtin' as const } },
      session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
    };
    let options: ConductorAgentCreateOptions | undefined;
    let finalEnv: NodeJS.ProcessEnv | undefined;
    let workerSessionId = '';
    let dispatched = false;
    const create = vi.fn(async (input: ConductorAgentCreateOptions) => {
      options = input;
      return {
        agentId: 'fixture-conductor',
        getUsage: createMockConductorGetUsage(),
        close: async () => {},
        send: async () => {
          if (!dispatched) {
            dispatched = true;
            await input.customTools!.prompt_worker!.execute({ worker: 'worker', instruction: 'fixture' });
            await vi.waitFor(() => expect(workerSessionId).not.toBe(''), { timeout: 15_000 });
          }
          return { runId: 'fixture-run', status: 'finished' as const, result: 'done' };
        },
      };
    });
    await runConductorSession({
      issueUrl: issue.url, repoRoot,
      profile: { conductor: { backend: 'pi' }, workers: [{ name: 'worker', kind: 'worker' }] },
      ensembleConfig: config, defaultAcp: { config, env: {} },
      conductorAgentFactory: { create, resume: async () => { throw new Error('unexpected resume'); } },
      workerWorktree: { path: repoRoot, branch: 'fixture', issue, inRepo: true },
      connectAcp: async ({ cwd, spawn, permissionHandler }) => {
        finalEnv = spawn?.env;
        const bridge = await AcpBridge.connect({ cwd, permissionHandler, ...spawn });
        const realNewSession = bridge.newSession.bind(bridge);
        vi.spyOn(bridge, 'newSession').mockImplementation(async (sessionCwd) => {
          workerSessionId = await realNewSession(sessionCwd);
          return workerSessionId;
        });
        // Do not send model requests: exercise real initialize/session-new/CLI startup only.
        vi.spyOn(bridge, 'promptSession').mockResolvedValue({ stopReason: 'end_turn', responseText: 'fixture' });
        return bridge;
      },
      permissionPipeline: new PermissionPipeline({}), disableGitHubMonitor: true,
      maxTurns: 2, registerProcessSignalHandlers: false, waitForOperatorExit: false,
    });
    expect(options).toBeDefined();
    const resources = await loadPiResources({ cwd: options!.cwd, pi: options!.pi, loadExtensions: false });
    expect(resources.roots.agentDir).toBe(userPi);
    expect(resources.auth).toEqual(auth);
    const paths = resolveEnsemblePaths({ repoRoot, piAgentDir: userPi });
    const workerHome = paths.piWorkerDir('worker', issue.number);
    expect(finalEnv).toMatchObject({ HOME: workerHome, PI_CODING_AGENT_DIR: userPi, PI_CODING_AGENT_SESSION_DIR: join(workerHome, 'sessions') });
    expect(workerSessionId).not.toBe('');
    const child = JSON.parse(await readFile(marker, 'utf8'));
    expect(child).toEqual({ root: userPi, home, auth });
    const mapPath = paths.piWorkerSessionMapPath('worker', issue.number);
    const map = await readFile(mapPath, 'utf8');
    expect(map).toContain(workerSessionId);
    await access(join(workerHome, 'sessions'));
    expect(piConductorSessionDir({ cwd: repoRoot, issueUrl: issue.url })).toContain(join(ensembleRoot, 'sessions'));
    await expect(access(join(oldPi, 'worker'))).rejects.toThrow();
  }, 30_000);
});
