import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureBuiltinPiConfig } from './pi-builtin-config.js';

describe('ensureBuiltinPiConfig', () => {
  let tempRoot = '';

  afterEach(async () => {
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
    await writeFile(sandboxPath, '{"approvalMode":"auto-review"}\n');
    ensureBuiltinPiConfig({ agentDir });
    await expect(readFile(sandboxPath, 'utf8')).resolves.toBe('{"approvalMode":"auto-review"}\n');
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
