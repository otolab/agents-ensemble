import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConductorPiResourcePaths } from '../config/resolve-settings.js';
import type { EnsembleConfig } from '../config/types.js';
import { ensureBuiltinPiConfig } from './pi-builtin-config.js';
import { configurePiWorkerRuntime } from './pi-runtime.js';
import { resolveWorkerAcpSpawn } from './resolve-acp-spawn.js';

describe('ensureBuiltinPiConfig', () => {
  let tempRoot = '';

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    tempRoot = '';
  });

  it('installs the packaged defaults into a new custom Pi agent root', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-config-'));
    const agentDir = join(tempRoot, 'custom-pi-agent');

    ensureBuiltinPiConfig({ agentDir });

    await expect(
      readFile(join(agentDir, 'settings.json'), 'utf8').then(JSON.parse),
    ).resolves.toEqual({
      defaultThinkingLevel: 'medium',
      enableSkillCommands: true,
    });
    await expect(readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8').then(JSON.parse))
      .resolves.toEqual({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'] });
    const sandboxPath = join(agentDir, 'pi-sandbox.json');
    await expect(readFile(sandboxPath, 'utf8').then(JSON.parse))
      .resolves.toEqual({ approvalMode: 'human' });
    const judgePath = join(agentDir, 'extensions/ensemble-model-judge/config.json');
    await expect(readFile(judgePath, 'utf8').then(JSON.parse))
      .resolves.toEqual({ provider: '', model: '' });
    const judgeConfig = '{"provider":"user","model":"custom","extra":true}\n';
    await writeFile(judgePath, judgeConfig);
    await writeFile(sandboxPath, '{"approvalMode":"auto-review"}\n');
    ensureBuiltinPiConfig({ agentDir });
    await expect(readFile(sandboxPath, 'utf8')).resolves.toBe('{"approvalMode":"auto-review"}\n');
    await expect(readFile(judgePath, 'utf8')).resolves.toBe(judgeConfig);
  });

  it('uses the environment agentDir unless an explicit agentDir is supplied', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-roots-'));
    const envDir = join(tempRoot, 'env');
    const explicitDir = join(tempRoot, 'explicit');
    vi.stubEnv('PI_CODING_AGENT_DIR', envDir);
    ensureBuiltinPiConfig({ agentDir: explicitDir });
    await expect(readFile(join(explicitDir, 'extensions/ensemble-model-judge/config.json'), 'utf8').then(JSON.parse))
      .resolves.toEqual({ provider: '', model: '' });
    await expect(readFile(join(envDir, 'extensions/ensemble-model-judge/config.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    ensureBuiltinPiConfig();
    await expect(readFile(join(envDir, 'extensions/ensemble-model-judge/config.json'), 'utf8').then(JSON.parse))
      .resolves.toEqual({ provider: '', model: '' });
  });

  it('places the judge config in the root resolved for the builtin worker', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-effective-root-'));
    const userRoot = join(tempRoot, 'ensemble');
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    const envDir = join(tempRoot, 'environment');
    const configuredDir = join(tempRoot, 'configured');
    for (const [configured, env, expected] of [
      [configuredDir, envDir, configuredDir], [undefined, envDir, envDir], [undefined, undefined, join(userRoot, 'pi')],
    ] as const) {
      const config = { acp: { pi: { runtime: 'builtin' } }, ...(configured ? { conductor: { pi: { agentDir: configured } } } : {}) } as EnsembleConfig;
      const resolved = resolveConductorPiResourcePaths({ repoRoot: tempRoot, config, env: env ? { PI_CODING_AGENT_DIR: env } : {} });
      const spawn = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), {
        repoRoot: tempRoot, issueNumber: 1036, workerName: 'fixture', agentDir: resolved.agentDir,
      });
      expect(spawn.env?.PI_CODING_AGENT_DIR).toBe(expected);
      ensureBuiltinPiConfig({ agentDir: spawn.env?.PI_CODING_AGENT_DIR });
      await expect(readFile(join(expected, 'extensions/ensemble-model-judge/config.json'), 'utf8').then(JSON.parse))
        .resolves.toEqual({ provider: '', model: '' });
    }
  });

  it('installs the human default even when a legacy sandbox.json exists', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-legacy-sandbox-'));
    const agentDir = join(tempRoot, 'agent');
    await mkdir(agentDir, { recursive: true });
    const legacy = '{"approvalMode":"auto-review","mode":"workspace-write"}\n';
    await writeFile(join(agentDir, 'sandbox.json'), legacy);

    ensureBuiltinPiConfig({ agentDir });

    await expect(readFile(join(agentDir, 'sandbox.json'), 'utf8')).resolves.toBe(legacy);
    await expect(readFile(join(agentDir, 'pi-sandbox.json'), 'utf8').then(JSON.parse))
      .resolves.toEqual({ approvalMode: 'human' });
  });

  it('preserves an existing permission policy even when settings are absent', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-policy-'));
    const agentDir = join(tempRoot, 'agent');
    const policyPath = join(agentDir, 'extensions/pi-permission-system/config.json');
    await mkdir(join(agentDir, 'extensions/pi-permission-system'), { recursive: true });
    const policy = '{"permission":{"*":"deny"}}\n';
    await writeFile(policyPath, policy);
    ensureBuiltinPiConfig({ agentDir });
    await expect(readFile(policyPath, 'utf8')).resolves.toBe(policy);
    await expect(readFile(join(agentDir, 'settings.json'), 'utf8')).resolves.toContain('defaultThinkingLevel');
  });

  it('preserves existing user settings', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-config-'));
    const agentDir = join(tempRoot, 'custom-pi-agent');
    const settingsPath = join(agentDir, 'settings.json');
    const userSettings = '{"defaultThinkingLevel":"high","custom":true}\n';
    const defaultsPath = join(tempRoot, 'defaults.json');
    await writeFile(defaultsPath, '{"defaultThinkingLevel":"medium"}\n');
    await mkdir(agentDir, { recursive: true });
    await writeFile(settingsPath, userSettings);
    const sandboxConfig = '{"mode":"danger-full-access"}\n';
    await writeFile(join(agentDir, 'pi-sandbox.json'), sandboxConfig);

    ensureBuiltinPiConfig({ agentDir, defaultsPath });

    await expect(readFile(settingsPath, 'utf8')).resolves.toBe(userSettings);
    await expect(readFile(join(agentDir, 'pi-sandbox.json'), 'utf8')).resolves.toBe(sandboxConfig);
    await expect(readFile(join(agentDir, 'extensions/pi-permission-system/config.json'), 'utf8').then(JSON.parse))
      .resolves.toEqual({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'] });
  });
});
