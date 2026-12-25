import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import {
  expandPiResourcePrompt,
  formatPiModelConflictWarnings,
  loadPiResources,
  composePiResourceModels,
  normalizePiModelsStore,
  resolvePiResourceRoots,
} from './pi-resource-loader.js';

const EXTENSION = (name: string, text: string): string => `
export default (pi) => pi.registerTool({
  name: '${name}',
  description: '${text}',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ content: [{ type: 'text', text: '${text}' }] }),
});
`;

describe('Pi resource loader', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('distinguishes the Pi SDK default agentDir from ensemble resource defaults', () => {
    const home = join(tmpdir(), 'pi-resource-isolated-home');
    vi.stubEnv('HOME', home);
    vi.stubEnv('PI_CODING_AGENT_DIR', '');

    expect(getAgentDir()).toBe(join(home, '.pi', 'agent'));
    expect(resolvePiResourceRoots({ cwd: '/workspace', home }).agentDir).toBe(
      join(home, '.ensemble', 'pi'),
    );
  });

  it('uses PI_CODING_AGENT_DIR for the Pi SDK default resolver', () => {
    const agentDir = join(tmpdir(), 'pi-sdk-env-agent');
    vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);

    expect(getAgentDir()).toBe(agentDir);
  });

  it('resolves user/project roots and loads standard resources with project precedence', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-resource-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-resource-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(join(agentDir, 'extensions'), { recursive: true });
    await mkdir(join(projectDir, 'extensions'), { recursive: true });
    await mkdir(join(projectDir, 'skills', 'review'), { recursive: true });
    await mkdir(join(projectDir, 'prompts'), { recursive: true });
    await mkdir(join(projectDir, 'themes'), { recursive: true });
    await mkdir(join(agentDir, 'skills', 'review'), { recursive: true });

    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'anthropic',
        defaultModel: 'user-model',
        nested: { user: true, shared: 'user' },
      }),
    );
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({
        defaultModel: 'project-model',
        nested: { project: true, shared: 'project' },
      }),
    );
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ anthropic: { key: 'user-key' } }),
    );
    await writeFile(
      join(projectDir, 'auth.json'),
      JSON.stringify({ anthropic: { token: 'project-token' } }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          local: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'review-model' }],
          },
        },
      }),
    );
    await writeFile(
      join(agentDir, 'extensions', 'user-extension.mjs'),
      EXTENSION('user_extension', 'user'),
    );
    await writeFile(
      join(projectDir, 'extensions', 'project-extension.mjs'),
      EXTENSION('project_extension', 'project'),
    );
    await writeFile(
      join(projectDir, 'extensions', 'project-override.mjs'),
      EXTENSION('user_extension', 'project override'),
    );
    await writeFile(
      join(agentDir, 'skills', 'review', 'SKILL.md'),
      '---\ndescription: user review\n---\nuser skill',
    );
    await writeFile(
      join(projectDir, 'skills', 'review', 'SKILL.md'),
      '---\ndescription: project review\n---\nproject skill',
    );
    await writeFile(
      join(projectDir, 'prompts', 'prompt.md'),
      '---\ndescription: review prompt\nargument-hint: issue\n---\nReview $1',
    );
    await writeFile(
      join(projectDir, 'themes', 'theme.json'),
      JSON.stringify({ name: 'project-theme', colors: { accent: '#fff' } }),
    );
    await writeFile(join(projectDir, 'SYSTEM.md'), 'not loaded by the conductor');

    const resources = await loadPiResources({ cwd, pi: { agentDir, projectDir }, projectTrusted: true });

    expect(resources.roots).toEqual({ agentDir, projectDir });
    expect(resources.settings).toMatchObject({
      defaultProvider: 'anthropic',
      defaultModel: 'project-model',
      nested: { user: true, project: true, shared: 'project' },
    });
    expect(resources.auth).toEqual({
      anthropic: { key: 'user-key', token: 'project-token' },
    });
    expect(resources.authLayers).toEqual([
      { anthropic: { key: 'user-key' } },
      { anthropic: { token: 'project-token' } },
    ]);
    expect(resources.models.providers.local).toMatchObject({
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: [{ id: 'review-model' }],
    });
    expect(resources.extensionTools.map((tool) => tool.name)).toEqual([
      'user_extension',
      'project_extension',
    ]);
    expect(resources.skillPaths).toContain(join(projectDir, 'skills', 'review'));
    expect(resources.promptPaths).toContain(join(projectDir, 'prompts', 'prompt.md'));
    expect(resources.themePaths).toContain(join(projectDir, 'themes', 'theme.json'));
    expect(resources.skills).toEqual([
      expect.objectContaining({
        name: 'review',
        description: 'project review',
        content: 'project skill',
      }),
    ]);
    expect(resources.prompts).toEqual([
      expect.objectContaining({
        name: 'prompt',
        description: 'review prompt',
        argumentHint: 'issue',
        content: 'Review $1',
      }),
    ]);
    expect(resources.themes).toEqual([
      expect.objectContaining({
        name: 'project-theme',
        value: { name: 'project-theme', colors: { accent: '#fff' } },
      }),
    ]);
    await expect(
      resources.extensionTools[0]!.execute('call-1', {}),
    ).resolves.toMatchObject({
      content: [{ type: 'text', text: 'project override' }],
      details: {},
    });
  });

  it('skips /skill: expansion when expandSkills is false', () => {
    const prompt = expandPiResourcePrompt(
      '/skill:review extra',
      {
        prompts: [],
        skills: [
          {
            name: 'review',
            description: 'review',
            filePath: '/tmp/review/SKILL.md',
            content: 'skill body',
            disableModelInvocation: false,
          },
        ],
      },
      { expandSkills: false },
    );
    expect(prompt).toBe('/skill:review extra');
  });

  it('does not discover or load Pi prompt and skill resources when disabled', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-resource-disabled-'));
    const agentDir = join(cwd, 'user-pi');
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(join(agentDir, 'prompts'), { recursive: true });
    await mkdir(join(agentDir, 'skills', 'private'), { recursive: true });
    await mkdir(join(projectDir, 'prompts'), { recursive: true });
    await mkdir(join(projectDir, 'skills', 'private'), { recursive: true });
    await writeFile(
      join(agentDir, 'prompts', 'private.md'),
      'user prompt secret sentinel',
    );
    await writeFile(
      join(agentDir, 'skills', 'private', 'SKILL.md'),
      'user skill secret sentinel',
    );
    await writeFile(
      join(projectDir, 'prompts', 'private.md'),
      'project prompt secret sentinel',
    );
    await writeFile(
      join(projectDir, 'skills', 'private', 'SKILL.md'),
      'project skill secret sentinel',
    );

    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
      loadPromptResources: false,
    });

    expect(resources.promptPaths).toEqual([]);
    expect(resources.skillPaths).toEqual([]);
    expect(resources.prompts).toEqual([]);
    expect(resources.skills).toEqual([]);
    expect(JSON.stringify(resources)).not.toMatch(/secret sentinel/);
  });

  it('expands Pi prompt and skill invocations by default', () => {
    const resources = {
      prompts: [
        {
          name: 'review',
          description: 'review',
          filePath: '/tmp/review.md',
          content: 'prompt template body',
        },
      ],
      skills: [
        {
          name: 'review',
          description: 'review',
          filePath: '/tmp/SKILL.md',
          content: 'skill body',
          disableModelInvocation: false,
        },
      ],
    };

    expect(expandPiResourcePrompt('/review', resources)).toBe(
      'prompt template body',
    );
    expect(expandPiResourcePrompt('/skill:review', resources)).toBe(
      'skill body',
    );
  });

  it('uses the ensemble defaults and PI_CODING_AGENT_DIR compatibility override', async () => {
    const cwd = '/repo';
    const home = '/home/tester';
    expect(resolvePiResourceRoots({ cwd, home, env: {} })).toEqual({
      agentDir: '/home/tester/.ensemble/pi',
      projectDir: '/repo/.ensemble/pi',
    });
    expect(
      resolvePiResourceRoots({
        cwd,
        home,
        env: { PI_CODING_AGENT_DIR: '/custom/pi' },
      }),
    ).toEqual({
      agentDir: '/custom/pi',
      projectDir: '/repo/.ensemble/pi',
    });
  });

  it('normalizes the models store: only entries with a models array become providers', () => {
    const store = normalizePiModelsStore({
      'custom-meta': { checkedAt: 'x', etag: 'y', lastModified: 'z', models: [{ id: 'm1', api: 'openai-completions', baseUrl: 'https://example.invalid' }] },
      cacheOnly: { checkedAt: 'x', etag: 'y' },
      broken: { models: 'nope' },
      custom: { models: [{ id: 'gpt-x' }, { noId: true }] },
    });
    expect(Object.keys(store.providers).sort()).toEqual(['custom', 'custom-meta']);
    expect(store.providers['custom-meta']?.models?.map((m) => m.id)).toEqual(['m1']);
    expect(store.providers['custom-meta']?.apiKey).toBeUndefined();
    expect(store.providers['custom-meta']?.baseUrl).toBeUndefined();
    expect(store.providers.custom?.models?.map((m) => m.id)).toEqual(['gpt-x']);
  });

  it('replaces whole model definitions across store, user, and project layers', () => {
    const { models, warnings } = composePiResourceModels([
      { providers: { p: { models: [{ id: 'a', contextWindow: 100, maxTokens: 10, name: 'store-a' }, { id: 'store-only', contextWindow: 5 }] } } },
      { providers: { p: { baseUrl: 'https://user.invalid', apiKey: 'user-secret', models: [{ id: 'a', maxTokens: 20 }] } } },
      { providers: { p: { models: [{ id: 'a', name: 'project-a' }, { id: 'project-only' }] } } },
    ]);
    expect(warnings).toEqual([{ provider: 'p', modelId: 'a', field: 'maxTokens' }]);
    const provider = models.providers.p!;
    expect(provider.models).toEqual([
      { id: 'a', name: 'project-a' },
      { id: 'store-only', contextWindow: 5 },
      { id: 'project-only' },
    ]);
    expect(provider.baseUrl).toBe('https://user.invalid');
    expect(provider.apiKey).toBe('user-secret');
  });

  it('includes store-only providers and never derives credentials from the store', () => {
    const { models } = composePiResourceModels([
      normalizePiModelsStore({ 'custom-store': { models: [{ id: 'hf-1', api: 'openai-completions', baseUrl: 'https://hf.invalid' }] } }),
      { providers: { other: { apiKey: 'handwritten-secret' } } },
    ]);
    expect(models.providers['custom-store']?.models?.map((m) => m.id)).toEqual(['hf-1']);
    expect(models.providers['custom-store']?.apiKey).toBeUndefined();
    expect(models.providers.other?.apiKey).toBe('handwritten-secret');
  });

  it('prefers handwritten provider settings field by field', () => {
    const { models } = composePiResourceModels([
      { providers: { p: { baseUrl: 'https://store.invalid', headers: { a: '1', b: 'store' } } } },
      { providers: { p: { baseUrl: 'https://hand.invalid', headers: { b: 'hand' } } } },
    ]);
    expect(models.providers.p?.baseUrl).toBe('https://hand.invalid');
    expect(models.providers.p?.headers).toEqual({ a: '1', b: 'hand' });
  });

  it('reports overwritten fields by name only, deduplicated, without values', () => {
    const { warnings } = composePiResourceModels([
      { providers: { p: { models: [{ id: 'a', maxTokens: 10, apiKey: undefined as never }] } } },
      { providers: { p: { apiKey: 'super-secret-value', models: [{ id: 'a', maxTokens: 10 }], modelOverrides: { a: { maxTokens: 99, contextWindow: 500 }, ghost: { maxTokens: 1 } } } } },
    ]);
    expect(warnings).toEqual([{ provider: 'p', modelId: 'a', field: 'maxTokens' }]);
    const rendered = formatPiModelConflictWarnings(warnings).join('\n');
    expect(rendered).toContain('p/a');
    expect(rendered).not.toContain('super-secret-value');
    expect(rendered).not.toContain('99');
  });

  it('connects modelOverrides on top of merged models and ignores unknown models', () => {
    const { models, warnings } = composePiResourceModels([
      { providers: { p: { models: [{ id: 'a', contextWindow: 100, cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, thinkingLevelMap: { off: 'off' } }] } } },
      { providers: { p: { modelOverrides: { a: { contextWindow: 200, cost: { input: 9 } as never, thinkingLevelMap: { low: 'low' } }, missing: { name: 'nope' } } } } },
    ]);
    const model = models.providers.p?.models?.[0]!;
    expect(model.contextWindow).toBe(200);
    expect(model.cost).toEqual({ input: 9, output: 2, cacheRead: 3, cacheWrite: 4 });
    expect(model.thinkingLevelMap).toEqual({ off: 'off', low: 'low' });
    expect(models.providers.p?.models).toHaveLength(1);
    expect(warnings).toEqual(expect.arrayContaining([
      { provider: 'p', modelId: 'a', field: 'contextWindow' },
    ]));
  });

  it('ignores modelOverride fields outside the Pi applyModelOverride whitelist', () => {
    const { models, warnings } = composePiResourceModels([
      { providers: { p: { models: [{ id: 'a', api: 'openai-completions', baseUrl: 'https://store.invalid', contextWindow: 100 }] } } },
      { providers: { p: { modelOverrides: { a: { id: 'hijacked', api: 'evil-api', baseUrl: 'https://evil.invalid', unknownField: 'x', maxTokens: 55 } as never } } } },
    ]);
    const model = models.providers.p?.models?.[0]!;
    expect(model.id).toBe('a');
    expect(model.api).toBe('openai-completions');
    expect(model.baseUrl).toBe('https://store.invalid');
    expect(model.unknownField).toBeUndefined();
    expect(model.maxTokens).toBe(55);
    expect(warnings).toEqual([]);
    expect(models.providers.p?.modelOverrides?.a).toEqual({ id: 'hijacked', api: 'evil-api', baseUrl: 'https://evil.invalid', unknownField: 'x', maxTokens: 55 });
  });

  it('loads the user-root models store under handwritten layers and tolerates a broken store', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-resource-store-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-resource-store-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(agentDir, 'models-store.json'), JSON.stringify({
      storeprov: { models: [{ id: 's1', contextWindow: 42 }] },
    }));
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({
      providers: { storeprov: { models: [{ id: 's1', maxTokens: 7 }] } },
    }));
    const resources = await loadPiResources({ cwd, pi: { agentDir, projectDir }, loadExtensions: false, loadPromptResources: false });
    expect(resources.models.providers.storeprov?.models).toEqual([
      { id: 's1', maxTokens: 7 },
    ]);
    await writeFile(join(agentDir, 'models-store.json'), '{broken json');
    const again = await loadPiResources({ cwd, pi: { agentDir, projectDir }, loadExtensions: false, loadPromptResources: false });
    expect(again.models.providers.storeprov?.models).toEqual([{ id: 's1', maxTokens: 7 }]);
  });

  it('uses HOME for tilde paths when HOME is injected without an OS home override', () => {
    expect(
      resolvePiResourceRoots({
        cwd: '/repo',
        env: { HOME: '/isolated-home' },
        pi: { agentDir: '~/pi-agent' },
      }),
    ).toEqual({
      agentDir: '/isolated-home/pi-agent',
      projectDir: '/repo/.ensemble/pi',
    });
  });
});
