import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runPiModelsRemove, runPiModelsSelect, runPiModelsStoreSync } from './pi-model-management-command.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'models-cli-'));
  const repoRoot = join(root, 'repo'), userRoot = join(root, 'user'), agentDir = join(root, 'user-pi'), projectAgent = join(root, 'project-agent');
  await mkdir(userRoot, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
  await writeFile(join(userRoot, 'config.yaml'), `conductor:\n  pi:\n    agentDir: ${agentDir}\n`);
  await writeFile(join(repoRoot, '.ensemble', 'config.yaml'), `conductor:\n  pi:\n    agentDir: ${projectAgent}\n`);
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'team/model' }] } } }));
  vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
  vi.stubEnv('PI_CODING_AGENT_DIR', '');
  return { root, repoRoot, agentDir, projectAgent };
}

describe('model management commands', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it('selects a slash-containing model and removes only its user definition', async () => {
    const f = await fixture();
    await runPiModelsSelect({ repoRoot: f.repoRoot }, 'local/team/model');
    expect(JSON.parse(await readFile(join(f.agentDir, 'settings.json'), 'utf8'))).toMatchObject({ defaultProvider: 'local', defaultModel: 'local/team/model' });
    await runPiModelsRemove({ repoRoot: f.repoRoot, provider: 'local' }, 'team/model');
    expect(JSON.parse(await readFile(join(f.agentDir, 'models.json'), 'utf8')).providers.local.models).toEqual([]);
    await expect(readFile(join(f.projectAgent, 'models.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(runPiModelsSelect({ repoRoot: f.repoRoot }, 'bad')).rejects.toThrow('<provider>/<model>');
  });
  it('syncs an empty unconfigured store without real network access', async () => {
    const f = await fixture();
    const fetch = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', fetch);
    const result = await runPiModelsStoreSync({ repoRoot: f.repoRoot, provider: 'openai' });
    expect(result.modelCount).toBe(0);
    expect(result.errors).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('writes models to the alternative config agentDir, not the standard one', async () => {
    const f = await fixture();
    const altAgentDir = join(f.root, 'alt-pi');
    await mkdir(altAgentDir, { recursive: true });
    await writeFile(join(altAgentDir, 'models.json'), JSON.stringify({ providers: { local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'team/model' }] } } }));
    const altConfigPath = join(f.root, 'config.personal.yaml');
    await writeFile(
      altConfigPath,
      `config:\n  loadProjectConfig: false\nconductor:\n  backend: pi\n  pi:\n    agentDir: ${altAgentDir}\n    projectDir: ${join(f.root, 'alt-project-pi')}\n`,
    );

    await runPiModelsSelect({ repoRoot: f.repoRoot, configPath: altConfigPath }, 'local/team/model');

    // 解決済み文脈（代替 config）の agentDir へ書かれ、標準側へは書かれない。
    expect(JSON.parse(await readFile(join(altAgentDir, 'settings.json'), 'utf8'))).toMatchObject({ defaultProvider: 'local', defaultModel: 'local/team/model' });
    await expect(readFile(join(f.agentDir, 'settings.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
