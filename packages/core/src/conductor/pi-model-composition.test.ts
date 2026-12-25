import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { composePiModelLayers, validatePiModelLayer } from './pi-model-composition.js';
import type { PiModelsFile } from './pi-resource-loader.js';

describe('composePiModelLayers', () => {
  it('unions models and replaces a duplicate definition as a whole', () => {
    const layers: PiModelsFile[] = [
      { providers: { team: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', models: [
        { id: 'shared', name: 'old', contextWindow: 1000 }, { id: 'user-only' },
      ] } } },
      { providers: { team: { models: [{ id: 'shared', maxTokens: 12 }, { id: 'project-only' }] } } },
    ];
    const result = composePiModelLayers(layers);
    expect(result.providers.team).toMatchObject({ api: 'openai-completions', baseUrl: 'https://fixture.invalid' });
    expect(result.providers.team?.models).toEqual([
      { id: 'shared', maxTokens: 12 }, { id: 'user-only' }, { id: 'project-only' },
    ]);
    expect(layers[0]?.providers.team?.models?.[0]?.name).toBe('old');
  });

  it('retains unknown provider fields and composes headers and overrides', () => {
    const layers = [
      { providers: { p: { oauth: 'radius', future: { a: 1 }, headers: { A: 'a' }, modelOverrides: { m: { headers: { A: 'a' }, contextWindow: 2000 } } } } },
      { providers: { p: { future: { b: 2 }, headers: { B: 'b' }, modelOverrides: { m: { headers: { B: 'b' } } } } } },
    ] as unknown as PiModelsFile[];
    expect(composePiModelLayers(layers).providers.p).toEqual({
      oauth: 'radius', future: { a: 1, b: 2 }, headers: { A: 'a', B: 'b' },
      modelOverrides: { m: { headers: { A: 'a', B: 'b' }, contextWindow: 2000 } },
    });
  });

  it('preserves special object keys without changing object prototypes', () => {
    const layer = JSON.parse('{"providers":{"__proto__":{"models":[{"id":"m"}],"future":{"__proto__":{"fixture":true}}}}}') as PiModelsFile;
    const result = composePiModelLayers([layer]);
    expect(Object.hasOwn(result.providers, '__proto__')).toBe(true);
    expect(result.providers['__proto__']?.models).toEqual([{ id: 'm' }]);
    expect(({} as { fixture?: boolean }).fixture).toBeUndefined();
    expect(Object.hasOwn((result.providers['__proto__'] as unknown as { future: object }).future, '__proto__')).toBe(true);
  });

  it('keeps same-id models of different types distinct', () => {
    const result = composePiModelLayers([
      { providers: { p: { models: [{ id: 'm' }, { id: 'm', type: 'image' }] } } },
      { providers: { p: { models: [{ id: 'm', type: 'image', name: 'new' }] } } },
    ]);
    expect(result.providers.p?.models).toEqual([{ id: 'm' }, { id: 'm', type: 'image', name: 'new' }]);
  });
});

describe('validatePiModelLayer', () => {
  it('rejects negative contextWindow like Pi models.json before registration', async () => {
    const tempRoot = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(tempRoot, { recursive: true });
    const directory = await mkdtemp(resolve(tempRoot, 'schema-'));
    try {
      const path = resolve(directory, 'models.json');
      const layer = { providers: { p: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', models: [{ id: 'm', contextWindow: -1 }] } } };
      await writeFile(path, JSON.stringify(layer));
      const runtime = await ModelRuntime.create({
        modelsPath: path, credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
        allowModelNetwork: false, refreshOnCreate: false,
      });
      try {
        expect(runtime.getError()).toContain('contextWindow');
        expect(() => composePiModelLayers([layer])).toThrow('contextWindow');
      } finally {
        await runtime.dispose();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [{ providers: { p: { models: [{ id: 'm', contextWindow: -1 }] } } }, 'contextWindow'],
    [{ providers: { p: { models: [{ id: 'm', maxTokens: 0 }] } } }, 'maxTokens'],
    [{ providers: { p: { models: [{}] } } }, 'id'],
    [{ providers: { p: { models: [{ id: 'm', reasoning: 'yes' }] } } }, 'reasoning'],
    [{ providers: { p: { headers: { X: 1 } } } }, 'headers'],
    [{ providers: { p: { authHeader: 'yes' } } }, 'authHeader'],
    [{ providers: { p: { modelOverrides: { m: { contextWindow: -1 } } } } }, 'contextWindow'],
  ])('rejects representative invalid input %#', (value, field) => {
    expect(() => validatePiModelLayer(value)).toThrow(field);
    expect(() => composePiModelLayers([value as PiModelsFile])).toThrow(field);
  });
});
