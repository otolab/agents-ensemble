import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ENSEMBLE_CONFIG } from './defaults.js';
import { deepMerge } from './deep-merge.js';
import { computeEnsembleConfigDigest } from './ensemble-config-digest.js';
import { loadEnsembleConfig, ENSEMBLE_CONFIG_FILE } from './load-ensemble-config.js';
import { parseEnsembleConfig } from './parse-config.js';

describe('deepMerge', () => {
  it('merges nested objects recursively', () => {
    const base = {
      github: {
        auth: {
          allowGhAuthTokenFallback: true,
        },
        monitor: {
          enabled: true,
        },
      },
      future: {
        enabled: true,
      },
    };

    const merged = deepMerge(base, {
      github: {
        auth: {
          allowGhAuthTokenFallback: false,
        },
      },
    });

    expect(merged).toEqual({
      github: {
        auth: {
          allowGhAuthTokenFallback: false,
        },
        monitor: {
          enabled: true,
        },
      },
      future: {
        enabled: true,
      },
    });
  });
});

describe('deepMerge with arbitrary keys', () => {
  it('preserves arbitrary map keys as own properties while merging', () => {
    const base = { tags: { default: 'standard' } };
    const customKeys = Object.fromEntries([
      ['__proto__', { selected: true }],
      ['constructor', 'custom-model'],
    ]);

    const merged = deepMerge(base, { tags: customKeys });

    expect(Object.getPrototypeOf(merged.tags)).toBe(Object.prototype);
    expect(Object.hasOwn(merged.tags, '__proto__')).toBe(true);
    expect(merged.tags.__proto__).toEqual({ selected: true });
    expect(merged.tags.constructor).toBe('custom-model');
  });
});

describe('parseEnsembleConfig', () => {
  it('normalizes and validates conductor connection headers even for Cursor', () => {
    expect(parseEnsembleConfig({ conductor: { backend: 'cursor', connection: { headers: { 'User-Agent': 'fixture', ORIGINATOR: '' } } } }).conductor?.connection)
      .toEqual({ headers: { 'user-agent': 'fixture', originator: '' } });
    for (const connection of [null, [], { headers: null }, { headers: [] }, { headers: { Test: 123 } }, { headers: { 'bad name': 'value' } }, { headers: { Test: 'secret\r\nvalue' } }, { headers: { 'User-Agent': 'a', 'user-agent': 'b' } }]) {
      try {
        parseEnsembleConfig({ conductor: { backend: 'cursor', connection } });
        throw new Error('invalid connection was accepted');
      } catch (error) {
        expect(String(error)).toMatch(/conductor.connection/);
        expect(String(error)).not.toContain('secret');
      }
    }
  });

  it('validates conductor MCP server names', () => {
    expect(parseEnsembleConfig({ conductor: { mcp: { servers: [] } } }).conductor?.mcp).toEqual({ servers: [] });
    for (const servers of [null, 'server', [''], [1]]) {
      expect(() => parseEnsembleConfig({ conductor: { mcp: { servers } } })).toThrow('conductor.mcp.servers');
    }
  });

  it('ignores unknown top-level keys', () => {
    expect(
      parseEnsembleConfig({
        config: { loadProjectConfig: false },
        conductor: { proxyFromCursorSettings: true },
        github: {
          auth: {
            allowGhAuthTokenFallback: false,
          },
        },
      }),
    ).toEqual({
      config: { loadProjectConfig: false },
      github: {
        auth: {
          allowGhAuthTokenFallback: false,
        },
      },
    });
  });

  it('ignores invalid known key types', () => {
    expect(
      parseEnsembleConfig({
        github: {
          auth: {
            allowGhAuthTokenFallback: 'no',
          },
        },
      }),
    ).toEqual({});

    expect(
      parseEnsembleConfig({ conductor: { backend: 'unsupported' } }),
    ).toEqual({});
  });

  it('parses shorthand, structured, and partial ACP model entries', () => {
    expect(
      parseEnsembleConfig({
        acp: {
          models: {
            fast: ' provider/fast ',
            high: { model: ' provider/large ', reasoning: ' high ' },
            override: { reasoning: 'low', cursorFast: false },
          },
        },
      }),
    ).toEqual({
      acp: {
        models: {
          fast: 'provider/fast',
          high: { model: 'provider/large', reasoning: 'high' },
          override: { reasoning: 'low', cursorFast: false },
        },
      },
    });
  });

  it('parses built-in and custom ACP model tag keys', () => {
    expect(
      parseEnsembleConfig({
        acp: {
          tags: {
            high: 'opus',
            default: 'sonnet',
            low: 'budget',
            lite: 'short-reasoning',
            urgent: 'priority',
          },
        },
      }),
    ).toEqual({
      acp: {
        tags: {
          high: 'opus',
          default: 'sonnet',
          low: 'budget',
          lite: 'short-reasoning',
          urgent: 'priority',
        },
      },
    });
  });

  it.each([null, '', '  ', 42, false])(
    'rejects invalid configured model reasoning %s instead of silently dropping it',
    (reasoning) => {
      expect(() =>
        parseEnsembleConfig({ acp: { models: { high: { model: 'm', reasoning } } } }),
      ).toThrow(/acp\.models\.high\.reasoning must be a non-empty string/);
    },
  );

  it.each([null, '', 'false', 0])(
    'rejects invalid configured Cursor fast option %s',
    (cursorFast) => {
      expect(() =>
        parseEnsembleConfig({
          acp: { models: { high: { model: 'm', cursorFast } } },
        }),
      ).toThrow(/acp\.models\.high\.cursorFast must be a boolean/);
    },
  );

  it.each([null, '', '  ', 42, false, {}])(
    'rejects invalid configured conductor reasoning %s instead of silently dropping it',
    (reasoning) => {
      expect(() =>
        parseEnsembleConfig({ conductor: { reasoning } }),
      ).toThrow(/conductor\.reasoning must be a non-empty string/);
    },
  );

  it('rejects an invalid model ID inside a structured entry', () => {
    expect(() =>
      parseEnsembleConfig({ acp: { models: { high: { model: '', reasoning: 'high' } } } }),
    ).toThrow(/acp\.models\.high\.model must be a non-empty string/);
  });

  it('rejects legacy compaction settings instead of silently enabling it', () => {
    expect(() => parseEnsembleConfig({ conductor: { pi: { chunkedCompaction: { enabled: false } } } }))
      .toThrow(/chunkedCompaction.*migrate.*compaction/);
    expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { chunkTokens: 100 } } } }))
      .toThrow(/compaction\.chunkTokens.*removed/);
  });

  it.each(['', 'model', '/model', 'provider/', 42])('rejects invalid auxiliary model %s', (model) => {
    for (const key of ['extraction', 'compaction']) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { [key]: { model } } } })).toThrow(/provider\/model/);
    }
  });

  it.each(['topics', 'continuation', 'instructions'])('validates conductor %s stage limit', stage => {
    for (const value of [null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '100', NaN, Infinity]) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { stageMaxTokens: { [stage]: value } } } } })).toThrow(`stageMaxTokens.${stage}`);
    }
    expect(parseEnsembleConfig({ conductor: { pi: { compaction: { stageMaxTokens: { [stage]: 1234 } } } } })).toMatchObject({ conductor: { pi: { compaction: { stageMaxTokens: { [stage]: 1234 } } } } });
  });

  it.each(['highMark', 'lowMark'])('validates conductor thresholds.%s', key => {
    for (const value of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '100', NaN, Infinity]) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { thresholds: { [key]: value } } } } })).toThrow(`thresholds.${key}`);
    }
    expect(parseEnsembleConfig({ conductor: { pi: { compaction: { thresholds: { [key]: 0 } } } } })).toMatchObject({ conductor: { pi: { compaction: { thresholds: { [key]: 0 } } } } });
    for (const thresholds of [null, [], 1, { typo: 1 }]) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { thresholds } } } })).toThrow(/thresholds/);
    }
  });

  it('does not accept a public compaction mode before one is implemented', () => {
    for (const mode of ['chunked', 'truncate']) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { mode } } } })).toThrow(/compaction.mode/);
    }
  });

  it('validates the per-tool-result compaction cap', () => {
    for (const value of [null, 0, -1, 31, 32.5, Number.MAX_SAFE_INTEGER + 1, '2000', NaN, Infinity]) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { toolResultTruncateTokens: value } } } })).toThrow(/toolResultTruncateTokens/);
    }
    for (const value of [32, 2000, Number.MAX_SAFE_INTEGER]) {
      expect(parseEnsembleConfig({ conductor: { pi: { compaction: { toolResultTruncateTokens: value } } } })).toMatchObject({ conductor: { pi: { compaction: { toolResultTruncateTokens: value } } } });
    }
  });

  it('validates the conductor work reference limit', () => {
    for (const value of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '5', NaN, Infinity]) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { maxWorkReferences: value } } } })).toThrow(/maxWorkReferences/);
    }
    for (const value of [0, 5, Number.MAX_SAFE_INTEGER]) {
      expect(parseEnsembleConfig({ conductor: { pi: { compaction: { maxWorkReferences: value } } } })).toMatchObject({ conductor: { pi: { compaction: { maxWorkReferences: value } } } });
    }
  });

  it('rejects invalid conductor stage maps and unknown stage names', () => {
    for (const stageMaxTokens of [null, [], 1, 'invalid', { typo: 42 }]) {
      expect(() => parseEnsembleConfig({ conductor: { pi: { compaction: { stageMaxTokens } } } })).toThrow(/stageMaxTokens/);
    }
  });

  it('rejects a non-boolean conductor compaction toggle', () => {
    expect(() =>
      parseEnsembleConfig({
        conductor: { pi: { compaction: { enabled: 'yes' } } },
      }),
    ).toThrow(/conductor\.pi\.compaction\.enabled/);
  });

  it('parses Phase 1 keys', () => {
    expect(
      parseEnsembleConfig({
        profile: { default: 'my-team' },
        conductor: {
          model: 'composer-2.5',
          reasoning: ' high ',
          backend: 'pi',
          verbose: true,
          pi: {
            agentDir: '~/.ensemble/pi',
            projectDir: '.ensemble/pi',
            extraction: { model: 'extract/model' },
            compaction: { enabled: false, model: 'compact/model' },
          },
        },
        acp: {
          defaultPreset: 'claude',
          env: { MODEL_PROVIDER: 'litellm' },
          models: { opus: 'provider/opus', sonnet: 'provider/sonnet' },
          tags: { high: 'opus', default: 'sonnet', low: 'sonnet' },
        },
        session: {
          worktree: 'in-repo',
          lazyWorkers: true,
          maxTurns: { tty: 2, nonTty: 8 },
          postLoop: { wait: false },
        },
        github: {
          monitor: {
            enabled: false,
            debounceMs: 10_000,
          },
        },
        tui: {
          layout: 'stream',
          forceHyperlink: 'on',
        },
      }),
    ).toEqual({
      profile: { default: 'my-team' },
      conductor: {
        model: 'composer-2.5',
        reasoning: 'high',
        backend: 'pi',
        verbose: true,
        pi: {
          agentDir: '~/.ensemble/pi',
          projectDir: '.ensemble/pi',
          extraction: { model: 'extract/model' },
          compaction: { enabled: false, model: 'compact/model' },
        },
      },
      acp: {
        defaultPreset: 'claude',
        env: { MODEL_PROVIDER: 'litellm' },
        models: { opus: 'provider/opus', sonnet: 'provider/sonnet' },
        tags: { high: 'opus', default: 'sonnet', low: 'sonnet' },
      },
      session: {
        worktree: 'in_repo',
        lazyWorkers: true,
        maxTurns: { tty: 2, nonTty: 8 },
        postLoop: { wait: false },
      },
      github: {
        monitor: {
          enabled: false,
          debounceMs: 10_000,
        },
      },
      tui: {
        layout: 'stream',
        forceHyperlink: 'on',
      },
    });
  });

  it('preserves explicit Pi BYO and builtin runtime values while parsing config layers', () => {
    expect(
      parseEnsembleConfig({ acp: { pi: { runtime: 'builtin' } } }),
    ).toEqual({ acp: { pi: { runtime: 'builtin' } } });
    expect(
      parseEnsembleConfig({ acp: { pi: { runtime: 'byo' } } }),
    ).toEqual({ acp: { pi: { runtime: 'byo' } } });
    expect(() =>
      parseEnsembleConfig({ acp: { pi: { runtime: 'unknown' } } }),
    ).toThrow(/acp\.pi\.runtime must be "byo" or "builtin"/);
  });

  it('ignores invalid tui values', () => {
    expect(
      parseEnsembleConfig({
        tui: {
          layout: 'grid',
          forceHyperlink: 'maybe',
        },
      }),
    ).toEqual({});
  });

  it('ignores invalid session.lazyWorkers values', () => {
    expect(
      parseEnsembleConfig({ session: { lazyWorkers: 'yes' } }),
    ).toEqual({});
  });

  it('ignores invalid config.loadProjectConfig values', () => {
    expect(parseEnsembleConfig({ config: { loadProjectConfig: 'no' } })).toEqual({});
  });
});

describe('loadEnsembleConfig', () => {
  let repoRoot = '';
  let userEnsembleRoot = '';
  let output: string[] = [];

  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-config-repo-'));
    userEnsembleRoot = await mkdtemp(join(tmpdir(), 'ensemble-config-user-'));
    output = [];
  });

  afterEach(() => {
    repoRoot = '';
    userEnsembleRoot = '';
  });

  async function writeConfig(root: string, body: string): Promise<void> {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, ENSEMBLE_CONFIG_FILE), body);
  }

  it('preserves empty and comment-only config semantics', async () => {
    const path = join(userEnsembleRoot, ENSEMBLE_CONFIG_FILE);
    for (const source of ['', '  \n']) {
      await writeConfig(userEnsembleRoot, source);
      await expect(loadEnsembleConfig(repoRoot, { userEnsembleRoot, configPath: path })).rejects.toThrow('Explicit ensemble config file not found');
      await expect(loadEnsembleConfig(repoRoot, { userEnsembleRoot })).resolves.toBeDefined();
    }
    await writeConfig(userEnsembleRoot, '# comment\n');
    await expect(loadEnsembleConfig(repoRoot, { userEnsembleRoot, configPath: path })).resolves.toBeDefined();
  });

  it('merges headers case-insensitively and preserves lower-layer entries for an empty map', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  connection:\n    headers:\n      User-Agent: user\n      X-Keep: retained\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  connection:\n    headers:\n      USER-AGENT: project\n      originator: project-app\n');
    const options = { userEnsembleRoot, projectTrusted: true, writeStderr: () => {} };
    expect((await loadEnsembleConfig(repoRoot, options)).conductor.connection?.headers)
      .toEqual({ 'user-agent': 'project', 'x-keep': 'retained', originator: 'project-app' });
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  connection:\n    headers: {}\n');
    expect((await loadEnsembleConfig(repoRoot, options)).conductor.connection?.headers)
      .toEqual({ 'user-agent': 'user', 'x-keep': 'retained' });
  });

  it('does not include YAML source in syntax errors', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  connection:\n    headers:\n      X-Test: secret-value\n      X-Test: other\n');
    await expect(loadEnsembleConfig(repoRoot, { userEnsembleRoot })).rejects.toThrow(/Invalid YAML in ensemble config.*:[0-9]+:[0-9]+/);
    await expect(loadEnsembleConfig(repoRoot, { userEnsembleRoot })).rejects.not.toThrow(/secret-value/);
  });

  it('merges auxiliary model settings across user and project layers', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  pi:\n    extraction:\n      model: user/extract\n    compaction:\n      enabled: false\n      model: user/compact\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  pi:\n    extraction:\n      model: project/extract\n    compaction:\n      enabled: true\n');
    const config = await loadEnsembleConfig(repoRoot, { userEnsembleRoot, projectTrusted: true });
    expect(config.conductor.pi).toEqual({ extraction: { model: 'project/extract' }, compaction: { enabled: true, model: 'user/compact' } });
  });

  it('replaces conductor MCP selections across user and project layers, including empty arrays', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  mcp:\n    servers: [user, shared]\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  mcp:\n    servers: [project]\n');
    expect((await loadEnsembleConfig(repoRoot, { userEnsembleRoot, projectTrusted: true })).conductor.mcp?.servers).toEqual(['project']);
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  mcp:\n    servers: []\n');
    expect((await loadEnsembleConfig(repoRoot, { userEnsembleRoot, projectTrusted: true })).conductor.mcp?.servers).toEqual([]);
  });


  async function loadConfig() {
    return loadEnsembleConfig(repoRoot, {
      userEnsembleRoot,
      projectTrusted: true,
      writeStderr: (message) => output.push(message),
    });
  }

  it('returns defaults when no config files exist', async () => {
    const config = await loadConfig();

    expect(config).toEqual(DEFAULT_ENSEMBLE_CONFIG);
    expect(config.conductor).toMatchObject({
      backend: 'pi',
      model: 'default',
    });
    expect(config.acp.defaultPreset).toBe('cursor');
    expect(output).toEqual([]);
  });

  it('merges compaction stage limits between user and project independently', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  pi:\n    compaction:\n      stageMaxTokens:\n        topics: 11000\n        continuation: 5000\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  pi:\n    compaction:\n      stageMaxTokens:\n        continuation: 7000\n        instructions: 3000\n');
    expect((await loadConfig()).conductor.pi?.compaction?.stageMaxTokens).toEqual({ topics: 11000, continuation: 7000, instructions: 3000 });
  });

  it('merges thresholds independently and validates the merged result', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  pi:\n    compaction:\n      thresholds:\n        highMark: 100\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  pi:\n    compaction:\n      thresholds:\n        lowMark: 50\n');
    expect((await loadConfig()).conductor.pi?.compaction?.thresholds).toEqual({ highMark: 100, lowMark: 50 });
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  pi:\n    compaction:\n      thresholds:\n        lowMark: 100\n');
    await expect(loadConfig()).rejects.toThrow(/lowMark.*less than highMark/);
  });

  it('loads user config only', async () => {
    await writeConfig(userEnsembleRoot, `github:\n  auth:\n    allowGhAuthTokenFallback: false\n`);

    const config = await loadConfig();

    expect(config.github.auth.allowGhAuthTokenFallback).toBe(false);
    expect(config.session.maxTurns.nonTty).toBe(DEFAULT_ENSEMBLE_CONFIG.session.maxTurns.nonTty);
    expect(output).toEqual([]);
  });

  it('deep merges project over user', async () => {
    await writeConfig(
      userEnsembleRoot,
      `profile:\n  default: user-team\nsession:\n  maxTurns:\n    nonTty: 9\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `conductor:\n  model: project-model\n  backend: pi\nsession:\n  worktree: in-repo\n`,
    );

    const config = await loadConfig();

    expect(config.profile.default).toBe('user-team');
    expect(config.conductor.model).toBe('project-model');
    expect(config.conductor.backend).toBe('pi');
    expect(config.session.worktree).toBe('in_repo');
    expect(config.session.maxTurns.nonTty).toBe(9);
    expect(output).toEqual([
      `ensemble: project config を読み込みました: ${join(repoRoot, '.ensemble', ENSEMBLE_CONFIG_FILE)}`,
    ]);
  });

  it('merges runDefault independently from the general profile default', async () => {
    await writeConfig(userEnsembleRoot, 'profile:\n  default: user-team\n  runDefault: user-run\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'profile:\n  default: project-team\n');
    expect((await loadConfig()).profile).toEqual({ default: 'project-team', runDefault: 'user-run' });
    await writeConfig(join(repoRoot, '.ensemble'), 'profile:\n  runDefault: project-run\n');
    expect((await loadConfig()).profile).toEqual({ default: 'user-team', runDefault: 'project-run' });
  });

  it('deep merges lazy worker attach setting and defaults to eager', async () => {
    await writeConfig(userEnsembleRoot, `session:\n  lazyWorkers: true\n`);
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `session:\n  lazyWorkers: false\n`,
    );

    const config = await loadConfig();

    expect(config.session.lazyWorkers).toBe(false);
    expect(DEFAULT_ENSEMBLE_CONFIG.session.lazyWorkers).toBe(false);
  });

  it('project overrides user partial merge for github auth', async () => {
    await writeConfig(userEnsembleRoot, `github:\n  auth:\n    allowGhAuthTokenFallback: false\n`);
    await writeConfig(join(repoRoot, '.ensemble'), `github:\n  auth:\n    allowGhAuthTokenFallback: true\n`);

    const config = await loadConfig();

    expect(config.github.auth.allowGhAuthTokenFallback).toBe(true);
  });

  it('overrides the tool-result cap per project while preserving other compaction fields', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  pi:\n    compaction:\n      toolResultTruncateTokens: 2000\n      maxWorkReferences: 3\n');
    await writeConfig(join(repoRoot, '.ensemble'), 'conductor:\n  pi:\n    compaction:\n      toolResultTruncateTokens: 64\n');
    const config = await loadConfig();
    expect(config.conductor.pi?.compaction).toMatchObject({ toolResultTruncateTokens: 64, maxWorkReferences: 3 });
  });

  it('deep merges conductor backend across user and project config', async () => {
    await writeConfig(userEnsembleRoot, `conductor:\n  backend: pi\n`);
    await writeConfig(join(repoRoot, '.ensemble'), `conductor:\n  model: project-model\n`);

    const config = await loadConfig();

    expect(config.conductor.model).toBe('project-model');
    expect(config.conductor.backend).toBe('pi');
  });

  it('lets project BYO override user builtin while preserving the default digest', async () => {
    await writeConfig(userEnsembleRoot, 'acp:\n  pi:\n    runtime: builtin\n');
    await writeConfig(
      join(repoRoot, '.ensemble'),
      'acp:\n  pi:\n    runtime: byo\n',
    );

    const config = await loadConfig();

    expect(config.acp.pi).toBeUndefined();
    expect(computeEnsembleConfigDigest(config)).toBe(
      computeEnsembleConfigDigest(DEFAULT_ENSEMBLE_CONFIG),
    );
  });

  it('lets project builtin override user BYO', async () => {
    await writeConfig(userEnsembleRoot, 'acp:\n  pi:\n    runtime: byo\n');
    await writeConfig(
      join(repoRoot, '.ensemble'),
      'acp:\n  pi:\n    runtime: builtin\n',
    );

    const config = await loadConfig();

    expect(config.acp.pi).toEqual({ runtime: 'builtin' });
  });

  it('keeps user-layer acp.pi.autoReview fixed against project layer', async () => {
    await writeConfig(userEnsembleRoot, `acp:
  pi:
    runtime: builtin
    autoReview:
      provider: user-provider
      model: user-model
`);
    await writeConfig(join(repoRoot, '.ensemble'), `acp:
  pi:
    autoReview:
      provider: project-provider
      model: project-model
`);
    const config = await loadConfig();
    expect(config.acp.pi).toEqual({
      runtime: 'builtin',
      autoReview: { provider: 'user-provider', model: 'user-model' },
    });
  });

  it('ignores project-only acp.pi.autoReview (user-layer fixed)', async () => {
    await writeConfig(join(repoRoot, '.ensemble'), `acp:
  pi:
    runtime: builtin
    autoReview:
      provider: project-provider
      model: project-model
`);
    const config = await loadConfig();
    expect(config.acp.pi?.autoReview).toBeUndefined();
  });

  it('warns and does not throw on invalid acp.pi.autoReview, and keeps it for defer', async () => {
    const warnings: string[] = [];
    await writeConfig(userEnsembleRoot, `acp:
  pi:
    runtime: builtin
    autoReview:
      provider: only-provider
`);
    const config = await loadEnsembleConfig(repoRoot, {
      userEnsembleRoot,
      writeStderr: (m) => warnings.push(m),
    });
    expect(config.acp.pi?.autoReview).toEqual({ provider: 'only-provider' });
    expect(warnings.some((w) => w.includes('acp.pi.autoReview'))).toBe(true);
  });

  it('onWarning でも writeStderr と同じ警告を kind 分類付きで渡す（doctor 配線の正本）', async () => {
    const structured: Array<{ kind: string; message: string }> = [];
    const stderr: string[] = [];
    await writeConfig(userEnsembleRoot, `acp:
  pi:
    runtime: builtin
    autoReview:
      provider: only-provider
`);
    await loadEnsembleConfig(repoRoot, {
      userEnsembleRoot,
      writeStderr: (m) => stderr.push(m),
      onWarning: (w) => structured.push(w),
    });
    expect(structured.map((w) => w.kind)).toContain('invalid_auto_review');
    expect(structured.map((w) => w.message)).toEqual(stderr.filter((m) => structured.some((w) => w.message === m)));
    expect(stderr.some((m) => m.includes('acp.pi.autoReview'))).toBe(true);
  });

  it('keeps autoReview when runtime resolves to BYO omission (non-builtinでは無効)', async () => {
    await writeConfig(userEnsembleRoot, `acp:
  pi:
    runtime: byo
    autoReview:
      provider: p
      model: m
`);
    const config = await loadConfig();
    // BYO省略表現: runtimeは落とすがautoReviewは残す（digest安定性はruntime不在で維持）
    expect(config.acp.pi).toEqual({ autoReview: { provider: 'p', model: 'm' } });
  });

  it('deep merges acp env across user and project config', async () => {
    await writeConfig(
      userEnsembleRoot,
      `acp:\n  defaultPreset: codex\n  env:\n    MODEL_PROVIDER: litellm\n    CODEX_CONFIG: ~/.codex/litellm.config.toml\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `acp:\n  env:\n    CODEX_CONFIG: /project/litellm.config.toml\n`,
    );

    const config = await loadConfig();

    expect(config.acp.defaultPreset).toBe('codex');
    expect(config.acp.env).toEqual({
      MODEL_PROVIDER: 'litellm',
      CODEX_CONFIG: '/project/litellm.config.toml',
    });
  });

  it('deep merges ACP model catalog and tag mappings across user and project config', async () => {
    await writeConfig(
      userEnsembleRoot,
      `acp:\n  models:\n    opus: provider/opus\n    sonnet: provider/sonnet\n  tags:\n    high: opus\n    default: sonnet\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `acp:\n  models:\n    opus: project/opus\n  tags:\n    low: sonnet\n`,
    );

    const config = await loadConfig();

    expect(config.acp.models).toEqual({
      opus: 'project/opus',
      sonnet: 'provider/sonnet',
    });
    expect(config.acp.tags).toEqual({
      high: 'opus',
      default: 'sonnet',
      low: 'sonnet',
    });
  });

  it('deep merges arbitrary ACP tag keys across user and project config', async () => {
    await writeConfig(
      userEnsembleRoot,
      'acp:\n  models:\n    standard: provider/model\n  tags:\n    default: standard\n    urgent: standard\n',
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      'acp:\n  tags:\n    lite: standard\n    urgent: project-model\n',
    );

    const config = await loadConfig();

    expect(config.acp.tags).toEqual({
      default: 'standard',
      lite: 'standard',
      urgent: 'project-model',
    });
  });

  it('preserves empty and whitespace-only ACP tag keys across config layers', async () => {
    await writeConfig(
      userEnsembleRoot,
      'acp:\n  tags:\n    "": user-model\n    "  ": spaced-model\n',
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      'acp:\n  tags:\n    "": project-model\n',
    );

    const config = await loadConfig();

    expect(config.acp.tags).toEqual({
      '': 'project-model',
      '  ': 'spaced-model',
    });
  });

  it('merges structured model attributes across layers and lets shorthand replace an entry', async () => {
    await writeConfig(
      userEnsembleRoot,
      `acp:\n  models:\n    shared: provider/shared\n    structured:\n      model: provider/large\n      reasoning: low\n    replace:\n      model: provider/old\n      reasoning: high\n    unchanged: provider/legacy\n  tags:\n    high: shared\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `acp:\n  models:\n    shared:\n      reasoning: high\n      cursorFast: false\n    structured:\n      model: project/large\n    replace: project/default\n  tags:\n    default: structured\n`,
    );

    const config = await loadConfig();

    expect(config.acp.models).toEqual({
      shared: { model: 'provider/shared', reasoning: 'high', cursorFast: false },
      structured: { model: 'project/large', reasoning: 'low' },
      replace: 'project/default',
      unchanged: 'provider/legacy',
    });
    expect(config.acp.tags).toEqual({ high: 'shared', default: 'structured' });
  });

  it('merges conductor reasoning from user config and project config', async () => {
    await writeConfig(userEnsembleRoot, 'conductor:\n  reasoning: low\n');
    await writeConfig(
      join(repoRoot, '.ensemble'),
      'conductor:\n  reasoning: high\n',
    );

    expect((await loadConfig()).conductor.reasoning).toBe('high');
  });

  it('preserves the resume digest of an unchanged legacy shorthand config', async () => {
    await writeConfig(
      userEnsembleRoot,
      'acp:\n  models:\n    standard: provider/model\n  tags:\n    default: standard\n',
    );

    const config = await loadConfig();
    const legacyConfig = {
      ...DEFAULT_ENSEMBLE_CONFIG,
      acp: {
        ...DEFAULT_ENSEMBLE_CONFIG.acp,
        models: { standard: 'provider/model' },
        tags: { default: 'standard' },
      },
    };

    expect(computeEnsembleConfigDigest(config)).toBe(computeEnsembleConfigDigest(legacyConfig));
  });

  it('accepts a model ID supplied by a higher layer', async () => {
    await writeConfig(userEnsembleRoot, `acp:\n  models:\n    shared:\n      reasoning: high\n`);
    await writeConfig(join(repoRoot, '.ensemble'), `acp:\n  models:\n    shared:\n      model: project/model\n`);

    expect((await loadConfig()).acp.models).toEqual({
      shared: { model: 'project/model', reasoning: 'high' },
    });
  });

  it('rejects a structured entry with no model after merging', async () => {
    await writeConfig(userEnsembleRoot, `acp:\n  models:\n    shared:\n      reasoning: high\n`);

    await expect(loadConfig()).rejects.toThrow(
      /acp\.models\.shared\.model is required after config layers are merged/,
    );
  });

  it('uses an explicit config as the user layer, then merges project over it', async () => {
    await writeConfig(
      userEnsembleRoot,
      `conductor:\n  model: standard-user-model\ngithub:\n  auth:\n    allowGhAuthTokenFallback: false\nacp:\n  env:\n    USER_ONLY: user\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `conductor:\n  model: project-model\n  backend: pi\nsession:\n  maxTurns:\n    nonTty: 12\nacp:\n  env:\n    PROJECT_ONLY: project\n    MODEL_PROVIDER: project-provider\n`,
    );
    const explicitPath = join(repoRoot, 'litellm.config.yaml');
    await writeFile(
      explicitPath,
      `conductor:\n  model: explicit-model\nsession:\n  maxTurns:\n    tty: 7\nacp:\n  env:\n    EXPLICIT_ONLY: explicit\n    MODEL_PROVIDER: litellm\ntui:\n  layout: pane\n`,
    );

    const config = await loadEnsembleConfig(repoRoot, {
      userEnsembleRoot,
      projectTrusted: true,
      configPath: explicitPath,
    });

    expect(config.conductor).toMatchObject({
      model: 'project-model',
      backend: 'pi',
    });
    expect(config.github.auth.allowGhAuthTokenFallback).toBe(true);
    expect(config.session.maxTurns).toEqual({ tty: 7, nonTty: 12 });
    expect(config.acp.env).toEqual({
      PROJECT_ONLY: 'project',
      EXPLICIT_ONLY: 'explicit',
      MODEL_PROVIDER: 'project-provider',
    });
    expect(config.tui.layout).toBe('pane');
  });

  it('keeps project config active when no explicit user config is selected', async () => {
    await writeConfig(userEnsembleRoot, `conductor:\n  model: user-model\n`);
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `conductor:\n  model: project-model\n`,
    );

    const config = await loadEnsembleConfig(repoRoot, { userEnsembleRoot, projectTrusted: true });

    expect(config.conductor.model).toBe('project-model');
  });

  it('fails clearly when an explicit config file does not exist', async () => {
    const missingPath = join(repoRoot, 'missing.config.yaml');

    await expect(
      loadEnsembleConfig(repoRoot, { userEnsembleRoot, configPath: missingPath }),
    ).rejects.toThrow(`Explicit ensemble config file not found: ${missingPath}`);
  });

  it('uses the explicit user config loadProjectConfig value to skip the project layer', async () => {
    await writeConfig(
      userEnsembleRoot,
      `config:\n  loadProjectConfig: true\nconductor:\n  model: standard-user-model\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `config:\n  loadProjectConfig: true\nconductor:\n  model: project-model\n`,
    );
    const explicitPath = join(repoRoot, 'litellm.config.yaml');
    await writeFile(
      explicitPath,
      `config:\n  loadProjectConfig: false\nconductor:\n  model: explicit-model\n`,
    );

    const config = await loadEnsembleConfig(repoRoot, {
      userEnsembleRoot,
      configPath: explicitPath,
      writeStderr: (message) => output.push(message),
    });

    expect(config.config.loadProjectConfig).toBe(false);
    expect(config.conductor.model).toBe('explicit-model');
    expect(output).toEqual([
      'ensemble: project config をスキップしました（user 設定）',
    ]);
  });

  it('does not inherit the standard user project-load toggle when an explicit config omits it', async () => {
    await writeConfig(
      userEnsembleRoot,
      `config:\n  loadProjectConfig: false\nconductor:\n  model: standard-user-model\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `conductor:\n  model: project-model\n`,
    );
    const explicitPath = join(repoRoot, 'litellm.config.yaml');
    await writeFile(
      explicitPath,
      `conductor:\n  model: explicit-model\n`,
    );

    const config = await loadEnsembleConfig(repoRoot, {
      userEnsembleRoot,
      projectTrusted: true,
      configPath: explicitPath,
      writeStderr: (message) => output.push(message),
    });

    expect(config.config.loadProjectConfig).toBe(true);
    expect(config.conductor.model).toBe('project-model');
    expect(output).toEqual([
      `ensemble: project config を読み込みました: ${join(repoRoot, '.ensemble', ENSEMBLE_CONFIG_FILE)}`,
    ]);
  });

  it('skips project config when disabled in user config, even if project config opts in', async () => {
    await writeConfig(
      userEnsembleRoot,
      `config:\n  loadProjectConfig: false\nconductor:\n  model: user-model\n`,
    );
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `config:\n  loadProjectConfig: true\nconductor:\n  model: project-model\n`,
    );

    const config = await loadConfig();

    expect(config.config.loadProjectConfig).toBe(false);
    expect(config.conductor.model).toBe('user-model');
    expect(output).toEqual([
      'ensemble: project config をスキップしました（user 設定）',
    ]);
  });

  it('ignores the project value for the user-only control setting', async () => {
    await writeConfig(userEnsembleRoot, `conductor:\n  model: user-model\n`);
    await writeConfig(
      join(repoRoot, '.ensemble'),
      `config:\n  loadProjectConfig: false\nconductor:\n  backend: pi\n`,
    );

    const config = await loadConfig();

    expect(config.config.loadProjectConfig).toBe(true);
    expect(config.conductor.model).toBe('user-model');
    expect(config.conductor.backend).toBe('pi');
    expect(output).toEqual([
      `ensemble: project config を読み込みました: ${join(repoRoot, '.ensemble', ENSEMBLE_CONFIG_FILE)}`,
    ]);
  });

  it('reports project config skip even when the file does not exist', async () => {
    await writeConfig(userEnsembleRoot, `config:\n  loadProjectConfig: false\n`);

    const config = await loadConfig();

    expect(config.config.loadProjectConfig).toBe(false);
    expect(output).toEqual([
      'ensemble: project config をスキップしました（user 設定）',
    ]);
  });
});
