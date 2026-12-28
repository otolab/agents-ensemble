import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ENSEMBLE_CONFIG, setProjectTrust } from '@agents-ensemble/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPiConductorModel } from './pi-model-check.js';
import { checkPiAuxiliaryModels } from './pi-auxiliary-model-check.js';

describe('Pi auxiliary model diagnostics', () => {
  let root: string | undefined;
  afterEach(async () => { vi.unstubAllEnvs(); if (root) await rm(root, { recursive: true, force: true }); });
  async function fixture() {
    root = await mkdtemp(join(tmpdir(), 'doctor-pi-aux-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'ensemble'));
    setProjectTrust(root, true);
    const user = join(root, 'user'); const project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.conductor.pi = { agentDir: user, projectDir: project };
    const input = { repoRoot: root, config, backend: 'pi' as const, env: {} as NodeJS.ProcessEnv };
    const check = async () => checkPiAuxiliaryModels({ ...input, conductor: await checkPiConductorModel(input) });
    const models = async (providers: object) => writeFile(join(project, 'models.json'), JSON.stringify({ providers }));
    return { input, config, user, project, check, models };
  }

  it('inherits the effective environment override, otherwise settings default, and delegates compaction', async () => {
    const f = await fixture();
    f.config.conductor.model = 'anthropic/claude-sonnet-4-6';
    f.input.env.CONDUCTOR_MODEL_ID = 'openai/gpt-4o';
    let result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'ok', details: { selection: 'inherited_conductor', provider: 'openai', model: 'gpt-4o' }, summary: expect.stringContaining('起動時の実効 conductor から継承') });
    expect(result.compaction).toMatchObject({ status: 'skipped', details: { selection: 'session_or_history', reason: 'runtime_session_or_history' }, summary: expect.stringContaining('直近 assistant 履歴') });
    delete f.input.env.CONDUCTOR_MODEL_ID;
    f.config.conductor.model = 'default';
    await writeFile(join(f.user, 'settings.json'), JSON.stringify({ defaultProvider: 'openai', defaultModel: 'gpt-4o' }));
    result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'ok', details: { provider: 'openai', model: 'gpt-4o' } });
    f.config.conductor.pi!.compaction = { enabled: false, model: 'invalid/missing' };
    expect((await f.check()).compaction).toMatchObject({ status: 'skipped', details: { selection: 'pi_standard', reason: 'disabled' }, summary: expect.stringContaining('Pi 標準に委譲') });
    expect((await checkPiAuxiliaryModels({ ...f.input, backend: 'cursor', conductor: await checkPiConductorModel(f.input) })).extraction.details.reason).toBe('not_applicable');
  });

  it('reports dedicated nonexistent models even when conductor cannot start', async () => {
    const f = await fixture();
    f.config.conductor.model = 'openai/missing-main';
    f.config.conductor.pi!.extraction = { model: 'openai/missing-extract' };
    f.config.conductor.pi!.compaction = { model: 'openai/missing-compact' };
    const result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { reason: 'not_found', selection: 'dedicated', provider: 'openai', model: 'missing-extract' }, summary: expect.stringContaining('openai/missing-extract') });
    expect(result.compaction).toMatchObject({ status: 'fail', details: { reason: 'not_found', model: 'missing-compact' } });
    delete f.config.conductor.pi!.extraction;
    expect((await f.check()).extraction).toMatchObject({ status: 'skipped', details: { reason: 'conductor_unavailable' } });
  });

  it('checks custom explicit limits, overrides, invalid values, and virtual models independently', async () => {
    const f = await fixture();
    f.config.conductor.model = 'openai/gpt-4o';
    f.config.conductor.pi!.extraction = { model: 'local/aux' };
    f.config.conductor.pi!.compaction = { model: 'local/aux' };
    const base = { api: 'openai-completions', baseUrl: 'https://example.invalid' };
    await f.models({ local: { ...base, models: [{ id: 'aux', contextWindow: 8000 }] } });
    let result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { reason: 'missing_limits' } });
    expect(result.compaction).toMatchObject({ status: 'fail', details: { reason: 'missing_limits' } });
    await f.models({ local: { ...base, models: [{ id: 'aux', contextWindow: 8000 }], modelOverrides: { aux: { maxTokens: 500 } } } });
    result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'ok', details: { provider: 'local', model: 'aux', selection: 'dedicated' } });
    expect(result.compaction.status).toBe('ok');
    for (const bad of [0, -1, 1.5, 'invalid', null]) {
      await f.models({ local: { ...base, models: [{ id: 'aux', contextWindow: 8000, maxTokens: 500 }], modelOverrides: { aux: { contextWindow: bad } } } });
      result = await f.check();
      // Pi rejects malformed or non-positive schema values before model
      // selection; accepted fractional values still fail auxiliary limits.
      const reason = bad === 1.5 ? 'invalid_limits' : 'invalid_resource';
      expect(result.extraction).toMatchObject({ status: 'fail', details: { reason } });
      expect(result.compaction).toMatchObject({ status: 'fail', details: { reason } });
    }
    await f.models({ local: { ...base, api: 'pi-virtual', models: [{ id: 'aux', contextWindow: 8000, maxTokens: 500 }] } });
    result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { reason: 'virtual' } });
    expect(result.compaction).toMatchObject({ status: 'fail', details: { reason: 'virtual' } });
  });

  it('rejects only extraction when effective positive limits leave no input budget', async () => {
    const f = await fixture();
    f.config.conductor.model = 'openai/gpt-4o';
    f.config.conductor.pi!.extraction = { model: 'local/aux' };
    f.config.conductor.pi!.compaction = { model: 'local/aux' };
    const provider = { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'aux', contextWindow: 512, maxTokens: 512 }] };
    await f.models({ local: provider });
    let result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', summary: expect.stringContaining('入力予算がありません'), action: expect.stringContaining('contextWindow を maxTokens より大きく'), details: { selection: 'dedicated', reason: 'insufficient_input_budget', provider: 'local', model: 'aux' } });
    expect(result.compaction.status).toBe('ok');

    f.config.conductor.model = 'local/aux';
    delete f.config.conductor.pi!.extraction;
    await f.models({ local: { ...provider, modelOverrides: { aux: { maxTokens: 513 } } } });
    result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { selection: 'inherited_conductor', reason: 'insufficient_input_budget' } });
    expect(result.compaction.status).toBe('ok');

    await f.models({ local: { ...provider, modelOverrides: { aux: { maxTokens: 511 } } } });
    result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'ok', details: { selection: 'inherited_conductor' }, summary: expect.stringContaining('入力依存の成功は未確認') });
    await f.models({ local: { ...provider, modelOverrides: { aux: { maxTokens: 0 } } } });
    expect((await f.check()).extraction).toMatchObject({ status: 'fail', details: { reason: 'invalid_resource' } });
  });

  it('detects a zero budget even when user registry defaults are unavailable', async () => {
    const f = await fixture();
    f.config.conductor.model = 'openai/custom';
    await writeFile(join(f.user, 'models.json'), JSON.stringify({ providers: { openai: { models: [{ id: 'custom', contextWindow: 512, maxTokens: 512 }] } } }));
    expect((await f.check()).extraction).toMatchObject({ status: 'fail', details: { selection: 'inherited_conductor', reason: 'insufficient_input_budget' } });
  });

  it('rejects a virtual inherited conductor and reports unreadable versus malformed resources', async () => {
    const f = await fixture();
    f.config.conductor.model = 'local/router';
    await f.models({ local: { api: 'pi-virtual', baseUrl: 'https://example.invalid', models: [{ id: 'router', contextWindow: 8000, maxTokens: 500 }] } });
    expect((await f.check()).extraction).toMatchObject({ status: 'fail', details: { selection: 'inherited_conductor', reason: 'virtual' } });
    f.config.conductor.pi!.compaction = { enabled: false };
    await writeFile(join(f.project, 'models.json'), '{invalid');
    let result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { reason: 'invalid_resource' } });
    expect(result.compaction).toMatchObject({ status: 'skipped', details: { reason: 'disabled' } });
    await rm(join(f.project, 'models.json'));
    await mkdir(join(f.project, 'models.json'));
    result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'skipped', details: { reason: 'insufficient_information' } });
    expect(result.compaction).toMatchObject({ status: 'skipped', details: { reason: 'disabled' } });
  });

  it('applies builtin overrides, including invalid limits', async () => {
    const f = await fixture();
    f.config.conductor.model = 'openai/gpt-4o';
    f.config.conductor.pi!.compaction = { model: 'openai/gpt-4o' };
    await f.models({ openai: { modelOverrides: { 'gpt-4o': { maxTokens: 0 } } } });
    const result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { selection: 'inherited_conductor', reason: 'invalid_resource' } });
    expect(result.compaction).toMatchObject({ status: 'fail', details: { reason: 'invalid_resource' } });
  });

  it('does not mask known custom limit failures with uncertain user registry defaults', async () => {
    const f = await fixture();
    f.config.conductor.model = 'openai/custom';
    await writeFile(join(f.user, 'models.json'), JSON.stringify({ providers: { openai: { models: [{ id: 'custom' }] } } }));
    const result = await f.check();
    expect(result.extraction).toMatchObject({ status: 'fail', details: { reason: 'missing_limits', selection: 'inherited_conductor' } });
  });
});
