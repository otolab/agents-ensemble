import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryCredentialStore, InMemoryModelsStore, type Model } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { composePiModelLayers } from './pi-model-composition.js';
import { toPiProviderRegistration } from './pi-model-registration.js';
import type { PiModelsFile } from './pi-resource-loader.js';

describe('Pi model registration conversion', () => {
  it('documents the remaining store-model command-header mismatch', async () => {
    const tempRoot = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(tempRoot, { recursive: true });
    const root = await mkdtemp(join(tempRoot, 'store-header-'));
    try {
      const marker = join(root, 'command-ran');
      const script = join(root, 'fixture.cjs');
      await writeFile(script, `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x');process.stdout.write('resolved')`);
      const command = `!${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
      const model: Model<'openai-responses'> = {
        id: 'store-fixture', name: 'store-fixture', provider: 'openai', api: 'openai-responses',
        baseUrl: 'https://fixture.invalid/v1', input: ['text'], reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100,
        headers: { 'X-Store': command },
      };
      const path = join(root, 'models.json');
      const config = { apiKey: 'fixture-key' };
      await writeFile(path, JSON.stringify({ providers: { openai: config } }));
      const storeA = new InMemoryModelsStore();
      const storeB = new InMemoryModelsStore();
      await Promise.all([storeA.write('openai', { models: [model], lastModified: 9_999_999_999_999 }),
        storeB.write('openai', { models: [model], lastModified: 9_999_999_999_999 })]);
      const options = { allowModelNetwork: false, refreshOnCreate: false };
      const standard = await ModelRuntime.create({ ...options, modelsPath: path, credentials: new InMemoryCredentialStore(), modelsStore: storeA });
      const registered = await ModelRuntime.create({ ...options, modelsPath: null, credentials: new InMemoryCredentialStore(), modelsStore: storeB });
      try {
        await Promise.all([standard.refresh({ allowNetwork: false }), registered.refresh({ allowNetwork: false })]);
        registered.registerProvider('openai', toPiProviderRegistration(config, registered.getAllModels('openai')));
        await registered.refresh({ allowNetwork: false });
        const native = await standard.getAuth(standard.getModel('openai', model.id)!);
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        const converted = await registered.getAuth(registered.getModel('openai', model.id)!);
        expect(native?.auth.headers?.['X-Store']).toBe(command);
        expect(converted?.auth.headers?.['X-Store']).toBe('resolved');
        expect(await readFile(marker, 'utf8')).toBe('x');
        let standardHeader: string | undefined;
        let registeredHeader: string | undefined;
        standard.getProvider('openai')!.streamSimple = (_model, _context, options) => {
          standardHeader = options?.headers?.['X-Store'];
          throw new Error('mock transport stop');
        };
        registered.getProvider('openai')!.streamSimple = (_model, _context, options) => {
          registeredHeader = options?.headers?.['X-Store'];
          throw new Error('mock transport stop');
        };
        await standard.streamSimple(standard.getModel('openai', model.id)!, { messages: [] }).result();
        await registered.streamSimple(registered.getModel('openai', model.id)!, { messages: [] }).result();
        expect(standardHeader).toBe(command);
        expect(registeredHeader).toBe('resolved');
        expect(await readFile(marker, 'utf8')).toBe('xx');
      } finally {
        await Promise.all([standard.dispose(), registered.dispose()]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('matches Pi models.json for handwritten chat definitions, headers and auth source', async () => {
    const tempRoot = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(tempRoot, { recursive: true });
    const root = await mkdtemp(join(tempRoot, 'registration-'));
    try {
      const layers = [
        { providers: { fixture: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: 'fixture-key',
          headers: { 'X-Provider': '$FIXTURE_HEADER' }, models: [{ id: 'shared', name: 'old', contextWindow: 999 }] } } },
        { providers: { fixture: { models: [{ id: 'shared', headers: { 'X-Model': '${FIXTURE_HEADER}' }, futureModelField: 'ignored' }],
          modelOverrides: { shared: { contextWindow: 2048, headers: { 'X-Override': 'override' } } }, futureProviderField: 'ignored' } } },
      ] as unknown as PiModelsFile[];
      const composed = composePiModelLayers(layers);
      expect((composed.providers.fixture?.models?.[0] as Record<string, unknown>).futureModelField).toBe('ignored');
      const path = join(root, 'models.json');
      await writeFile(path, JSON.stringify(composed));
      const options = { allowModelNetwork: false, refreshOnCreate: false };
      const standard = await ModelRuntime.create({ ...options, modelsPath: path, credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore() });
      const registered = await ModelRuntime.create({ ...options, modelsPath: null, credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore() });
      try {
        const config = composed.providers.fixture!;
        const registration = toPiProviderRegistration(config, registered.getAllModels('fixture'));
        expect(registration).not.toHaveProperty('futureProviderField');
        registered.registerProvider('fixture', registration);
        await Promise.all([standard.refresh({ allowNetwork: false }), registered.refresh({ allowNetwork: false })]);
        expect(standard.getError()).toBeUndefined();
        expect(registered.getError()).toBeUndefined();
        const expected = standard.getModel('fixture', 'shared')!;
        const actual = registered.getModel('fixture', 'shared')!;
        expect(actual).not.toHaveProperty('futureModelField');
        expect(expected).not.toHaveProperty('futureModelField');
        expect(actual).toMatchObject({ id: expected.id, name: expected.name, api: expected.api, baseUrl: expected.baseUrl,
          cost: expected.cost, input: expected.input, reasoning: expected.reasoning,
          contextWindow: expected.contextWindow, maxTokens: expected.maxTokens });
        const env = { FIXTURE_HEADER: 'fixture-value' };
        const expectedAuth = await standard.getAuth(expected, { env });
        const actualAuth = await registered.getAuth(actual, { env });
        expect(actualAuth?.source).toBe(expectedAuth?.source);
        expect(actualAuth?.auth).toEqual(expectedAuth?.auth);
      } finally {
        await Promise.all([standard.dispose(), registered.dispose()]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
