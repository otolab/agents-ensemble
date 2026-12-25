import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ENSEMBLE_CONFIG, setProjectTrust } from '@agents-ensemble/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPiConductorModel } from './pi-model-check.js';

describe('Pi conductor model check', () => {
  let root: string | undefined;
  afterEach(async () => { vi.unstubAllEnvs(); if (root) await rm(root, { recursive: true, force: true }); });

  it('resolves default and environment selection without authentication or executable resources', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-pi-model-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'ensemble'));
    const user = join(root, 'user');
    const project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    await writeFile(join(user, 'settings.json'), '{"defaultProvider":"openai","defaultModel":"gpt-4o"}');
    await writeFile(join(user, 'auth.json'), '{broken');
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.conductor.pi = { agentDir: user, projectDir: project };
    const base = { repoRoot: root, config, backend: 'pi' as const, env: {} };
    expect(await checkPiConductorModel(base)).toMatchObject({
      status: 'ok', details: { requested: 'default', source: 'merged_config', provider: 'openai', model: 'gpt-4o', modelSelection: 'settings.defaultModel' },
    });
    expect(await checkPiConductorModel({ ...base, env: { CONDUCTOR_MODEL_ID: 'openai/definitely-not-a-model' } })).toMatchObject({
      status: 'fail', details: { source: 'environment', reason: 'not_found' },
    });
    expect(await checkPiConductorModel({ ...base, backend: 'cursor' })).toMatchObject({
      status: 'skipped', details: { reason: 'not_applicable' },
    });
  });

  it('does not confuse user registry defaults with a broken project model definition', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-pi-precedence-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'ensemble'));
    setProjectTrust(root, true);
    const user = join(root, 'user');
    const project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.conductor.model = 'openai/gpt-4o';
    config.conductor.pi = { agentDir: user, projectDir: project };
    const input = { repoRoot: root, config, backend: 'pi' as const, env: {} };
    const source = JSON.stringify({ providers: { openai: { models: [{ id: 'gpt-4o' }] } } });
    await writeFile(join(user, 'models.json'), source);
    expect(await checkPiConductorModel(input)).toMatchObject({ status: 'skipped', details: { reason: 'runtime_registry_required' } });
    await writeFile(join(project, 'models.json'), source);
    expect(await checkPiConductorModel(input)).toMatchObject({ status: 'fail', details: { reason: 'invalid_definition', provider: 'openai', model: 'gpt-4o' } });
  });

  it('fails an unset default and preserves ambiguous ID and unreadable resource distinctions', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-pi-model-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'ensemble'));
    setProjectTrust(root, true);
    const user = join(root, 'user');
    const project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.conductor.pi = { agentDir: user, projectDir: project };
    const base = { repoRoot: root, config, backend: 'pi' as const, env: {} };
    expect(await checkPiConductorModel(base)).toMatchObject({ status: 'fail', details: { reason: 'unconfigured' } });
    await writeFile(join(user, 'models.json'), JSON.stringify({ providers: {
      one: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'shared' }] },
      two: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'shared' }] },
    } }));
    config.conductor.model = 'shared';
    expect(await checkPiConductorModel(base)).toMatchObject({ status: 'fail', details: { reason: 'ambiguous' } });
    await writeFile(join(project, 'settings.json'), '{invalid SECRET_BODY_SENTINEL');
    const invalid = await checkPiConductorModel(base);
    expect(invalid).toMatchObject({ status: 'fail', details: { reason: 'invalid_resource' } });
    expect(JSON.stringify(invalid)).not.toContain('SECRET_BODY_SENTINEL');
    await mkdir(join(user, 'settings.json'));
    expect(await checkPiConductorModel(base)).toMatchObject({ status: 'fail', details: { reason: 'invalid_resource' } });
    await rm(join(project, 'settings.json'));
    expect(await checkPiConductorModel(base)).toMatchObject({ status: 'skipped', details: { reason: 'insufficient_information' } });
  });
});
