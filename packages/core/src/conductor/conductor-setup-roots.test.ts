import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveConductorSetupRoots, writeConductorSetupFiles } from './conductor-setup.js';

describe('setup user Pi roots', () => {
  it.each(['default', 'environment', 'config'] as const)('uses the same %s user root for discovery and final writing', async (kind) => {
    const root = await mkdtemp(join(tmpdir(), 'setup-roots-'));
    const repoRoot = join(root, 'project');
    const userEnsembleRoot = join(root, 'user');
    const home = join(root, 'home');
    const envDir = join(root, 'env-pi');
    const configuredDir = join(root, 'configured-pi');
    const projectDir = join(repoRoot, 'project-pi');
    await mkdir(userEnsembleRoot, { recursive: true });
    await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
    const projectConfig = `conductor:\n  pi:\n    agentDir: ${join(root, 'project-override')}\n`;
    await writeFile(join(repoRoot, '.ensemble', 'config.yaml'), projectConfig);
    const config = kind === 'config' ? `# keep\nconductor:\n  pi:\n    agentDir: ${configuredDir}\n` : '# keep\n';
    await writeFile(join(userEnsembleRoot, 'config.yaml'), config);
    const env = { HOME: home, ...(kind !== 'default' ? { PI_CODING_AGENT_DIR: envDir } : {}) };
    const options = { repoRoot, userEnsembleRoot, home, env, readonlyProjectPiDir: projectDir };
    const preview = await resolveConductorSetupRoots(options);
    const expected = kind === 'config' ? configuredDir : kind === 'environment' ? envDir : join(home, '.ensemble', 'pi');
    expect(preview.roots.agentDir).toBe(expected);
    expect(await readFile(join(userEnsembleRoot, 'config.yaml'), 'utf8')).toBe(config);
    const files = await writeConductorSetupFiles({ ...options, backend: 'pi', pi: { provider: 'openai' }, expectedPiAgentDir: expected, savePiDefaults: false });
    expect(files.pi?.agentDir).toBe(expected);
    expect(await readFile(files.configPath, 'utf8')).toContain('# keep');
    expect(await readFile(join(repoRoot, '.ensemble', 'config.yaml'), 'utf8')).toBe(projectConfig);
    await expect(readFile(join(expected, 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(projectDir, 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a changed user root before final writer writes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'setup-roots-change-'));
    const options = { repoRoot: join(root, 'project'), userEnsembleRoot: join(root, 'user'), home: root, env: {} };
    await expect(writeConductorSetupFiles({ ...options, backend: 'pi', pi: { provider: 'openai' }, expectedPiAgentDir: join(root, 'other'), savePiDefaults: false })).rejects.toThrow('root changed');
    await expect(readFile(join(options.userEnsembleRoot, 'config.yaml'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
