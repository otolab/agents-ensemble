import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getModels } from '@earendil-works/pi-ai/compat';
import { diagnosePiExtractionModel } from './pi-extraction-diagnostic.js';
import { createPiRangeExtractionContext } from './pi-range-extraction-model.js';
import { extractSessionRange } from '../dispatch/session-range-extraction.js';

const roots: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), 'extraction-diagnostic-'));
  roots.push(cwd);
  const agentDir = join(cwd, 'user');
  const projectDir = join(cwd, 'project');
  await Promise.all([mkdir(agentDir), mkdir(projectDir)]);
  return { cwd, pi: { agentDir, projectDir }, env: {}, modelId: 'local/example' };
}

const provider = (model: Record<string, unknown>) => ({
  api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'example', ...model }],
});
const writeModels = (dir: string, value: unknown) => writeFile(join(dir, 'models.json'), JSON.stringify(value));

describe('local extraction model diagnostic', () => {
  it('checks raw custom limits, project overrides, and rechecks changed settings at execution', async () => {
    const options = await fixture();
    await writeModels(options.pi.agentDir, { providers: { local: provider({ contextWindow: 4096 }) } });
    const initial = await diagnosePiExtractionModel(options);
    expect(initial.status).toBe('fail');
    expect(initial.checks).toContainEqual(expect.objectContaining({ id: 'maxTokens', status: 'fail', message: expect.stringContaining('explicitly') }));
    await expect(createPiRangeExtractionContext(options)).rejects.toThrow(/contextWindow and maxTokens.*explicitly/);

    await writeModels(options.pi.projectDir, { providers: { local: { modelOverrides: { example: { maxTokens: 512 } } } } });
    const fixed = await diagnosePiExtractionModel(options);
    expect(fixed.status).toBe('ok');
    expect(fixed.checks).toContainEqual(expect.objectContaining({ id: 'maxTokens', status: 'ok', message: expect.stringContaining('512') }));
    const context = await createPiRangeExtractionContext(options);
    expect(context.model.maxTokens).toBe(512);
    await context.close();

    await writeModels(options.pi.projectDir, { providers: {} });
    await expect(createPiRangeExtractionContext(options)).rejects.toThrow(/contextWindow and maxTokens.*explicitly/);
    await writeModels(options.pi.projectDir, { providers: { local: { modelOverrides: { example: { maxTokens: 0 } } } } });
    expect((await diagnosePiExtractionModel(options)).checks).toContainEqual(expect.objectContaining({ id: 'maxTokens', status: 'fail' }));
    const changed = await createPiRangeExtractionContext(options);
    await expect(extractSessionRange({ snapshot: {} as never, selection: {} as never, focus: 'x', model: changed.model })).rejects.toThrow(/positive integers/);
    await changed.close();
  });

  it.each(['contextWindow', 'maxTokens'] as const)('uses runtime override precedence for %s, including null and other falsy values', async (field) => {
    const options = await fixture();
    await writeModels(options.pi.agentDir, { providers: { local: provider({ contextWindow: 4096, maxTokens: 512 }) } });
    const original = field === 'contextWindow' ? 4096 : 512;
    for (const value of [undefined, null, 0, false, '', 1024]) {
      await writeModels(options.pi.projectDir, { providers: { local: { modelOverrides: { example: { [field]: value } } } } });
      const expected = value === undefined ? original : value;
      const result = await diagnosePiExtractionModel(options);
      const context = await createPiRangeExtractionContext(options);
      try {
        expect(context.model[field]).toBe(expected);
        const valid = typeof expected === 'number' && Number.isSafeInteger(expected) && expected > 0;
        expect(result.status).toBe(valid ? 'ok' : 'fail');
        expect(result.checks).toContainEqual(expect.objectContaining({ id: field, status: valid ? 'ok' : 'fail' }));
        if (!valid) {
          await expect(extractSessionRange({ snapshot: {} as never, selection: {} as never, focus: 'x', model: context.model })).rejects.toThrow(/positive integers/);
        }
      } finally {
        await context.close();
      }
    }
  });

  it.each([0, -1, 1.5, '512', Number.MAX_SAFE_INTEGER + 1])('rejects invalid limits: %s', async (value) => {
    const options = await fixture();
    await writeModels(options.pi.projectDir, { providers: { local: provider({ contextWindow: 4096, maxTokens: value }) } });
    const result = await diagnosePiExtractionModel(options);
    expect(result.status).toBe('fail');
    expect(result.checks).toContainEqual(expect.objectContaining({ id: 'maxTokens', status: 'fail' }));
  });

  it('uses built-in limits and project overrides, and reports missing contextWindow independently', async () => {
    const options = await fixture();
    const builtin = getModels('openai')[0]!;
    const builtInOptions = { ...options, modelId: `openai/${builtin.id}` };
    expect((await diagnosePiExtractionModel(builtInOptions)).status).toBe('ok');
    await writeModels(options.pi.projectDir, { providers: { openai: { modelOverrides: { [builtin.id]: { maxTokens: 0 } } } } });
    expect((await diagnosePiExtractionModel(builtInOptions)).checks).toContainEqual(expect.objectContaining({ id: 'maxTokens', status: 'fail' }));
    for (const field of ['contextWindow', 'maxTokens'] as const) {
      await writeModels(options.pi.projectDir, { providers: { openai: { modelOverrides: { [builtin.id]: { [field]: null } } } } });
      const diagnostic = await diagnosePiExtractionModel(builtInOptions);
      expect(diagnostic.checks).toContainEqual(expect.objectContaining({ id: field, status: 'fail' }));
      const context = await createPiRangeExtractionContext(builtInOptions);
      expect(context.model[field]).toBeNull();
      await context.close();
    }
    await writeModels(options.pi.projectDir, { providers: { local: provider({ maxTokens: 512 }) } });
    const missing = await diagnosePiExtractionModel(options);
    expect(missing.checks).toContainEqual(expect.objectContaining({ id: 'contextWindow', status: 'fail', message: expect.stringContaining('explicitly') }));
    expect(missing.checks).toContainEqual(expect.objectContaining({ id: 'maxTokens', status: 'ok' }));
  });

  it('distinguishes malformed, locally virtual, and unknown models', async () => {
    const options = await fixture();
    expect((await diagnosePiExtractionModel({ ...options, modelId: 'unqualified' })).status).toBe('fail');
    expect((await diagnosePiExtractionModel(options)).status).toBe('unknown');
    expect((await diagnosePiExtractionModel({ ...options, modelId: ' local/example ' })).status).toBe('unknown');
    await writeModels(options.pi.projectDir, { providers: { local: { ...provider({ contextWindow: 4096, maxTokens: 512 }), api: 'pi-virtual' } } });
    const virtual = await diagnosePiExtractionModel(options);
    expect(virtual.checks).toContainEqual(expect.objectContaining({ id: 'physical', status: 'fail' }));
    await expect(createPiRangeExtractionContext(options)).rejects.toThrow(/Virtual models/);
  });

  it('does not execute extensions or credential commands, contact providers, or expose credentials', async () => {
    const options = await fixture();
    const marker = join(options.cwd, 'ran');
    await mkdir(join(options.pi.agentDir, 'extensions'));
    await writeFile(join(options.pi.agentDir, 'extensions', 'fixture.js'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'extension'); export default () => {};`);
    await writeModels(options.pi.agentDir, { providers: { local: { ...provider({ contextWindow: 4096, maxTokens: 512 }), apiKey: `!touch ${marker}`, headers: { secret: 'SECRET_SENTINEL' } } } });
    await writeFile(join(options.pi.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { local: `!touch ${marker}` } }));
    const fetch = vi.fn(() => { throw new Error('network'); });
    vi.stubGlobal('fetch', fetch);
    const result = await diagnosePiExtractionModel(options);
    expect(result.status).toBe('ok');
    expect(JSON.stringify(result)).not.toContain('SECRET_SENTINEL');
    expect(fetch).not.toHaveBeenCalled();
    await expect(access(marker)).rejects.toThrow();
  });
});
