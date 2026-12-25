import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ENSEMBLE_CONFIG } from '@agents-ensemble/core';
import { afterEach, describe, expect, it } from 'vitest';
import { checkJudgeModel } from './judge-model-check.js';

describe('builtin Pi worker judge model check', () => {
  let root: string | undefined;
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it('separates configuration validity, worker selection and local registry evidence', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-judge-'));
    const dir = join(root, 'extensions', 'ensemble-model-judge');
    await mkdir(dir, { recursive: true });
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.acp.defaultPreset = 'pi';
    config.acp.pi = { runtime: 'builtin' };
    config.conductor.pi = { agentDir: root };
    const input = { config, repoRoot: root, env: {} };
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'skipped', details: { reason: 'not_configured' } });
    await writeFile(join(dir, 'config.json'), JSON.stringify({ provider: '', model: '' }));
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'fail', details: { reason: 'empty_template', selection: 'profile_and_authorizer_not_checked' } });
    await writeFile(join(dir, 'config.json'), JSON.stringify({ provider: 'openai', model: 'gpt-4o' }));
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'ok', details: { provider: 'openai', model: 'gpt-4o', localCatalog: 'builtin' } });
    await writeFile(join(dir, 'config.json'), JSON.stringify({ provider: 'custom', model: 'model' }));
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'fail', details: { localCatalog: 'not_found', reason: 'registry_not_found' } });
    await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { custom: { api: 'openai-completions', baseUrl: 'https://example.invalid/v1', models: [{ id: 'model' }] } } }));
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'ok', details: { localCatalog: 'models_json_declaration', registry: 'found' } });
    await writeFile(join(root, 'models.json'), '{bad');
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'fail', details: { reason: 'invalid_models_resource', localCatalog: 'unavailable' } });
    expect(await checkJudgeModel({ ...input, env: { ENSEMBLE_DEFAULT_ACP_CLI: 'cursor' } })).toMatchObject({ status: 'skipped', details: { reason: 'not_applicable' } });
  });

  it('prefers acp.pi.autoReview over config.json and fails on invalid autoReview', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-judge-'));
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.acp.defaultPreset = 'pi';
    config.acp.pi = { runtime: 'builtin', autoReview: { provider: 'openai', model: 'gpt-4o' } };
    config.conductor.pi = { agentDir: root };
    const input = { config, repoRoot: root, env: {} };
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'ok', details: { provider: 'openai', model: 'gpt-4o', localCatalog: 'builtin' } });
    config.acp.pi.autoReview = { provider: 'only' };
    expect(await checkJudgeModel(input)).toMatchObject({ status: 'fail', details: { reason: 'invalid_configuration' } });
  });
});
