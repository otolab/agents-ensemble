import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPiConductorAuthContext,
  resolvePiConductorApiKey,
} from '../../src/conductor/conductor-pi-auth.js';
import { loadPiResources } from '../../src/conductor/pi-resource-loader.js';
import { setProjectTrust } from '../../src/project-trust.js';

describe('Pi conductor model registry integration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('registers project model metadata and resolves its auth key', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-runtime-project-'));
    const userRoot = join(cwd, 'ensemble-user');
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    setProjectTrust(cwd, true, { userEnsembleRoot: userRoot });
    const agentDir = join(cwd, 'user-pi');
    const projectDir = join(cwd, 'project-pi');
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ local: { type: 'api_key', key: 'runtime-key' } }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          local: {
            api: 'openai-completions',
            baseUrl: 'https://local.example/v1',
            headers: { 'X-Project': 'project' },
            models: [
              {
                id: 'review-model',
                name: 'Review model',
                reasoning: false,
                input: ['text'],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128_000,
                maxTokens: 1_024,
              },
            ],
          },
        },
      }),
    );

    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
    });
    const context = await createPiConductorAuthContext(
      { cwd, pi: { agentDir, projectDir } },
      resources,
    );
    const model = context.modelRegistry.find('local', 'review-model');

    expect(model).toMatchObject({
      provider: 'local',
      id: 'review-model',
      name: 'Review model',
      api: 'openai-completions',
      baseUrl: 'https://local.example/v1',
    });
    await expect(context.modelRuntime.getAuth('local')).resolves.toMatchObject({
      auth: { apiKey: 'runtime-key' },
    });
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'local',
      }),
    ).resolves.toBe('runtime-key');
  });
});
