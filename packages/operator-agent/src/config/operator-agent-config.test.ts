import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadOperatorAgentConfiguration,
  loadOperatorAgentConfigurationWithSource,
  normalizeRepositoryPattern,
  operatorAgentConfigPath,
  operatorAgentProfileDirectory,
  parseOperatorAgentConfiguration,
  repositoryMatchesPatterns,
  resolveOperatorAgentConfigScope,
  resolveOperatorAgentScheduling,
  resolveOperatorAgentPiCompaction,
  resolveOperatorPath,
  validateProfileName,
} from './operator-agent-config.js';

describe('operator-agent config', () => {
  let userRoot = '';

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (userRoot) await rm(userRoot, { recursive: true, force: true });
    userRoot = '';
  });

  it('loads the fixed operator config with profile includes and provider settings', async () => {
    userRoot = await mkdtemp(join(tmpdir(), 'ensemble-operator-config-'));
    await writeFile(
      operatorAgentConfigPath(userRoot),
      [
        'version: 1',
        'defaultProfile: work',
        'common:',
        '  conductor:',
        '    backend: pi',
        '    model: common-model',
        '  pi:',
        '    agentDir: ~/.ensemble/pi',
        '    compaction:',
        '      enabled: true',
        '      model: shared/model',
        '  mcp:',
        '    servers:',
        '      - shared',
        'profiles:',
        '  work:',
        '    include:',
        '      - otolab/*',
        '    conductor:',
        '      model: work-model',
        '    prompt:',
        '      instructions:',
        '        - Review saved sessions across selected repositories.',
        '    pi:',
        '      projectDir: pi',
        '      skills: false',
        '      compaction:',
        '        model: profile/model',
        '    mcp:',
        '      servers:',
        '        - github',
        '',
      ].join('\n'),
    );

    await expect(loadOperatorAgentConfiguration(userRoot)).resolves.toMatchObject({
      version: 1,
      defaultProfile: 'work',
      common: {
        conductor: { backend: 'pi', model: 'common-model' },
        pi: {
          agentDir: '~/.ensemble/pi',
          compaction: { enabled: true, model: 'shared/model' },
        },
        mcp: { servers: ['shared'] },
      },
      profiles: {
        work: {
          include: ['otolab/*'],
          conductor: { model: 'work-model' },
          prompt: {
            instructions: ['Review saved sessions across selected repositories.'],
          },
          pi: {
            projectDir: 'pi',
            skills: false,
            compaction: { model: 'profile/model' },
          },
          mcp: { servers: ['github'] },
        },
      },
    });
  });

  it('resolves operator compaction settings by profile field', () => {
    expect(resolveOperatorAgentPiCompaction({ enabled: false, model: 'shared/model' }, { enabled: true }))
      .toEqual({ enabled: true, model: 'shared/model' });
    expect(resolveOperatorAgentPiCompaction({ model: 'shared/model' }, { model: 'profile/model' }))
      .toEqual({ enabled: true, model: 'profile/model' });
    expect(resolveOperatorAgentPiCompaction()).toEqual({ enabled: true });
  });

  it('rejects legacy compaction settings with migration guidance', () => {
    for (const config of [
      { common: { pi: { chunkedCompaction: { enabled: false } } }, profiles: {} },
      { profiles: { work: { pi: { chunkedCompaction: { enabled: false } } } } },
    ]) {
      expect(() => parseOperatorAgentConfiguration({ version: 1, ...config })).toThrow(/chunkedCompaction.*migrate.*compaction/);
    }
  });

  it.each(['', 'model', '/model', 'provider/', 42])('rejects invalid compaction model %s', model => {
    expect(() => parseOperatorAgentConfiguration({ version: 1, common: { pi: { compaction: { model } } }, profiles: {} })).toThrow();
  });

  it('merges stage limits individually between common and profile', () => {
    expect(resolveOperatorAgentPiCompaction(
      { model: 'shared/model', stageMaxTokens: { topics: 11000, continuation: 5000 } },
      { stageMaxTokens: { continuation: 7000, instructions: 3000 } },
    )).toEqual({ enabled: true, model: 'shared/model', stageMaxTokens: { topics: 11000, continuation: 7000, instructions: 3000 } });
    expect(resolveOperatorAgentPiCompaction({}, { stageMaxTokens: {} })).toEqual({ enabled: true, stageMaxTokens: {} });
  });

  it.each(['topics', 'continuation', 'instructions'])('validates operator %s stage limit in common and profile', stage => {
    for (const value of [null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '100', NaN, Infinity]) {
      for (const config of [
        { common: { pi: { compaction: { stageMaxTokens: { [stage]: value } } } }, profiles: {} },
        { profiles: { work: { pi: { compaction: { stageMaxTokens: { [stage]: value } } } } } },
      ]) {
        expect(() => parseOperatorAgentConfiguration({ version: 1, ...config })).toThrow(`stageMaxTokens.${stage}`);
      }
    }
  });

  it('validates and merges operator thresholds', () => {
    for (const key of ['highMark', 'lowMark']) {
      for (const value of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '100', NaN, Infinity]) {
        for (const config of [
          { common: { pi: { compaction: { thresholds: { [key]: value } } } }, profiles: {} },
          { profiles: { work: { pi: { compaction: { thresholds: { [key]: value } } } } } },
        ]) expect(() => parseOperatorAgentConfiguration({ version: 1, ...config })).toThrow(`thresholds.${key}`);
      }
    }
    for (const thresholds of [null, [], 1, { typo: 1 }]) {
      expect(() => parseOperatorAgentConfiguration({ version: 1, common: { pi: { compaction: { thresholds } } }, profiles: {} })).toThrow(/thresholds/);
    }
    expect(resolveOperatorAgentPiCompaction({ thresholds: { highMark: 100 } }, { thresholds: { lowMark: 0 } })).toEqual({ enabled: true, thresholds: { highMark: 100, lowMark: 0 } });
    expect(() => resolveOperatorAgentPiCompaction({ thresholds: { highMark: 100 } }, { thresholds: { lowMark: 100 } })).toThrow(/lowMark.*less than highMark/);
  });

  it('validates and merges per-tool-result caps in common and profiles', () => {
    for (const value of [null, 0, -1, 31, 32.5, Number.MAX_SAFE_INTEGER + 1, '2000', NaN, Infinity]) {
      for (const config of [
        { common: { pi: { compaction: { toolResultTruncateTokens: value } } }, profiles: {} },
        { profiles: { work: { pi: { compaction: { toolResultTruncateTokens: value } } } } },
      ]) expect(() => parseOperatorAgentConfiguration({ version: 1, ...config })).toThrow(/toolResultTruncateTokens/);
    }
    expect(resolveOperatorAgentPiCompaction({ toolResultTruncateTokens: 2000 }, { toolResultTruncateTokens: 32 })).toEqual({ enabled: true, toolResultTruncateTokens: 32 });
    expect(resolveOperatorAgentPiCompaction({ toolResultTruncateTokens: 100 }, {})).toEqual({ enabled: true, toolResultTruncateTokens: 100 });
    expect(parseOperatorAgentConfiguration({ version: 1, common: { pi: { compaction: { toolResultTruncateTokens: 32 } } }, profiles: {} }).common.pi?.compaction?.toolResultTruncateTokens).toBe(32);
  });

  it('validates and merges operator work reference limits, including zero', () => {
    for (const value of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '5', NaN, Infinity]) {
      for (const config of [
        { common: { pi: { compaction: { maxWorkReferences: value } } }, profiles: {} },
        { profiles: { work: { pi: { compaction: { maxWorkReferences: value } } } } },
      ]) expect(() => parseOperatorAgentConfiguration({ version: 1, ...config })).toThrow(/maxWorkReferences/);
    }
    expect(resolveOperatorAgentPiCompaction({ maxWorkReferences: 5 }, { maxWorkReferences: 0 })).toEqual({ enabled: true, maxWorkReferences: 0 });
    expect(resolveOperatorAgentPiCompaction({ maxWorkReferences: 5 }, {})).toEqual({ enabled: true, maxWorkReferences: 5 });
    expect(parseOperatorAgentConfiguration({ version: 1, common: { pi: { compaction: { maxWorkReferences: 0 } } }, profiles: {} }).common.pi?.compaction?.maxWorkReferences).toBe(0);
  });

  it('rejects invalid operator stage maps and unknown names', () => {
    for (const stageMaxTokens of [null, [], 1, 'invalid', { typo: 42 }]) {
      expect(() => parseOperatorAgentConfiguration({ version: 1, common: { pi: { compaction: { stageMaxTokens } } }, profiles: {} })).toThrow(/stageMaxTokens/);
    }
  });

  it('keeps the default namespace for explicit default paths and symlink aliases', async () => {
    userRoot = await mkdtemp(join(tmpdir(), 'ensemble-operator-config-identity-'));
    const defaultPath = operatorAgentConfigPath(userRoot);
    await writeFile(defaultPath, 'version: 1\nprofiles:\n  work: {}\n');
    const aliasPath = join(userRoot, 'default-alias.yaml');
    await symlink(defaultPath, aliasPath);

    await expect(
      resolveOperatorAgentConfigScope(userRoot, defaultPath),
    ).resolves.toBeUndefined();
    await expect(
      resolveOperatorAgentConfigScope(userRoot, aliasPath),
    ).resolves.toBeUndefined();
    await expect(
      loadOperatorAgentConfigurationWithSource(userRoot, aliasPath),
    ).resolves.toMatchObject({ configPath: await realpath(defaultPath) });
    expect(operatorAgentProfileDirectory(userRoot, 'work')).toBe(
      join(userRoot, 'operator-agents', 'work'),
    );
    expect(operatorAgentProfileDirectory(userRoot, 'configs')).toBe(
      join(userRoot, 'operator-agents', 'configs'),
    );
  });

  it('separates other canonical config paths and rejects an explicit missing file', async () => {
    userRoot = await mkdtemp(join(tmpdir(), 'ensemble-operator-config-scope-'));
    const firstPath = join(userRoot, 'first.yaml');
    const secondPath = join(userRoot, 'second.yaml');
    const source = 'version: 1\nprofiles:\n  work: {}\n';
    await writeFile(firstPath, source);
    await writeFile(secondPath, source);
    const aliasPath = join(userRoot, 'first-alias.yaml');
    const hardLinkPath = join(userRoot, 'first-hardlink.yaml');
    await symlink(firstPath, aliasPath);
    await link(firstPath, hardLinkPath);

    const firstScope = await resolveOperatorAgentConfigScope(userRoot, firstPath);
    const secondScope = await resolveOperatorAgentConfigScope(userRoot, secondPath);
    const aliasScope = await resolveOperatorAgentConfigScope(userRoot, aliasPath);
    const hardLinkScope = await resolveOperatorAgentConfigScope(
      userRoot,
      hardLinkPath,
    );
    expect(firstScope).toMatch(/^[0-9a-f]{64}$/u);
    expect(secondScope).toMatch(/^[0-9a-f]{64}$/u);
    expect(firstScope).not.toBe(secondScope);
    expect(aliasScope).toBe(firstScope);
    expect(hardLinkScope).not.toBe(firstScope);
    expect(operatorAgentProfileDirectory(userRoot, 'work', firstScope)).toBe(
      join(
        userRoot,
        'operator-agents',
        '.config-scopes',
        firstScope!,
        'work',
      ),
    );
    await expect(
      loadOperatorAgentConfigurationWithSource(
        userRoot,
        join(userRoot, 'missing.yaml'),
      ),
    ).rejects.toThrow(/Operator-agent config not found/u);
    const previousCwd = process.cwd();
    const previousHome = process.env.HOME;
    try {
      process.chdir(userRoot);
      await expect(
        loadOperatorAgentConfigurationWithSource(userRoot, 'first.yaml'),
      ).resolves.toMatchObject({
        configPath: await realpath(firstPath),
        configScope: firstScope,
      });
      process.env.HOME = userRoot;
      await expect(
        resolveOperatorAgentConfigScope(userRoot, '~/first.yaml'),
      ).resolves.toBe(firstScope);
    } finally {
      process.chdir(previousCwd);
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });

  it('validates selected MCP server names', () => {
    expect(() =>
      parseOperatorAgentConfiguration({
        version: 1,
        profiles: {
          work: { mcp: { servers: ['github', '  '] } },
        },
      }),
    ).toThrow(/non-empty MCP server names/u);
    expect(() =>
      parseOperatorAgentConfiguration({
        version: 1,
        profiles: {
          work: { mcp: { servers: ['github', 'github'] } },
        },
      }),
    ).toThrow(/server names must be unique/u);
  });

  it('validates profile path segments and repository filters', () => {
    expect(validateProfileName('work.profile-1')).toBe('work.profile-1');
    expect(() => validateProfileName('../outside')).toThrow(/safe path segment/u);
    expect(normalizeRepositoryPattern('OtOlab/Agents-Ensemble')).toBe(
      'otolab/agents-ensemble',
    );
    expect(() => normalizeRepositoryPattern('owner/*/extra')).toThrow(
      /expected/u,
    );
    expect(
      repositoryMatchesPatterns('OtOlab/agents-ensemble', ['otolab/*']),
    ).toBe(true);
    expect(
      repositoryMatchesPatterns('other/agents-ensemble', ['otolab/*']),
    ).toBe(false);
  });

  it('rejects unknown keys and a default profile that is not defined', () => {
    expect(() =>
      parseOperatorAgentConfiguration({
        version: 1,
        defaultProfile: 'missing',
        profiles: { available: {} },
      }),
    ).toThrow(/not defined/u);
    expect(() =>
      parseOperatorAgentConfiguration({
        version: 1,
        profiles: { work: { repoRoot: '/tmp/repository' } },
      }),
    ).toThrow(/unknown key/u);
  });

  it('resolves explicit profile paths against the intended root', () => {
    expect(resolveOperatorPath('pi', '/home/user/.ensemble/operator-agents/work')).toBe(
      '/home/user/.ensemble/operator-agents/work/pi',
    );
    expect(
      resolveOperatorPath('~/shared-pi', '/home/user/.ensemble'),
    ).toBe(join(process.env.HOME ?? '/home/user', 'shared-pi'));
  });

  it('uses HOME consistently when expanding operator config and Pi paths', async () => {
    userRoot = await mkdtemp(join(tmpdir(), 'ensemble-operator-home-'));
    const configuredHome = join(userRoot, 'configured-home');
    const osHome = join(userRoot, 'os-home');
    const configPath = join(configuredHome, '.ensemble', 'operator.yaml');
    await mkdir(join(configuredHome, '.ensemble'), { recursive: true });
    await writeFile(configPath, 'version: 1\nprofiles:\n  work: {}\n');
    vi.stubEnv('HOME', configuredHome);
    vi.stubEnv('USERPROFILE', osHome);

    await expect(
      loadOperatorAgentConfigurationWithSource(
        join(userRoot, 'state'),
        '~/.ensemble/operator.yaml',
      ),
    ).resolves.toMatchObject({ configPath: await realpath(configPath) });
    expect(resolveOperatorPath('~/pi-agent', userRoot)).toBe(
      join(configuredHome, 'pi-agent'),
    );
  });

  it('resolves scheduling defaults with field-wise profile overrides', () => {
    expect(
      resolveOperatorAgentScheduling(
        {
          batchMaxWaitMs: 45_000,
          focusInactivityTimeoutMs: 12 * 60_000,
        },
        {
          idleAgingMs: 7 * 60_000,
        },
      ),
    ).toEqual({
      batchMaxWaitMs: 45_000,
      pushThreshold: 10,
      sessionStateWeight: 1,
      openQuestionWeight: 10,
      conductorMessageWeight: 5,
      idleCandidateWeight: 1,
      idlePhaseThresholdMs: 30 * 60_000,
      staleRunningThresholdMs: 60 * 60_000,
      idleAgingMs: 7 * 60_000,
      focusInactivityTimeoutMs: 12 * 60_000,
      idleReevaluationIntervalMs: 60_000,
    });
  });

  it('validates scheduling trial ranges in common and profile scopes', () => {
    expect(
      parseOperatorAgentConfiguration({
        version: 1,
        common: {
          scheduling: {
            batchMaxWaitMs: 30_000,
            idlePhaseThresholdMs: 30 * 60_000,
            staleRunningThresholdMs: 60 * 60_000,
            idleAgingMs: 5 * 60_000,
            focusInactivityTimeoutMs: 10 * 60_000,
            idleReevaluationIntervalMs: 60_000,
          },
        },
        profiles: {
          work: { scheduling: { idleAgingMs: 2 * 60_000 } },
        },
      }),
    ).toMatchObject({
      common: {
        scheduling: { batchMaxWaitMs: 30_000 },
      },
      profiles: {
        work: { scheduling: { idleAgingMs: 2 * 60_000 } },
      },
    });

    expect(() =>
      parseOperatorAgentConfiguration({
        version: 1,
        profiles: {
          work: { scheduling: { batchMaxWaitMs: 9_999 } },
        },
      }),
    ).toThrow(/batchMaxWaitMs.*10000.*120000/u);
  });

  it.each([
    ['batchMaxWaitMs', 9_999, 120_001],
    ['idlePhaseThresholdMs', 599_999, 7_200_001],
    ['staleRunningThresholdMs', 1_799_999, 14_400_001],
    ['idleAgingMs', 59_999, 1_800_001],
    ['focusInactivityTimeoutMs', 179_999, 1_800_001],
    ['idleReevaluationIntervalMs', 29_999, 300_001],
  ])('rejects out-of-range %s values', (key, belowMinimum, aboveMaximum) => {
    for (const value of [belowMinimum, aboveMaximum]) {
      expect(() =>
        parseOperatorAgentConfiguration({
          version: 1,
          profiles: {
            work: { scheduling: { [key]: value } },
          },
        }),
      ).toThrow(new RegExp(`${key}.*milliseconds`, 'u'));
    }
  });

  it.each([
    ['idlePhaseThresholdMs', 10 * 60_000, 120 * 60_000],
    ['staleRunningThresholdMs', 30 * 60_000, 240 * 60_000],
    ['idleAgingMs', 60_000, 30 * 60_000],
    ['idleReevaluationIntervalMs', 30_000, 5 * 60_000],
  ])('accepts the documented minimum and maximum for %s', (key, minimum, maximum) => {
    for (const value of [minimum, maximum]) {
      expect(() =>
        parseOperatorAgentConfiguration({
          version: 1,
          profiles: {
            work: { scheduling: { [key]: value } },
          },
        }),
      ).not.toThrow();
    }
  });
});
