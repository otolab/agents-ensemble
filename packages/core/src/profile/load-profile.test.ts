import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bundledDefaultProfilePath,
  bundledProfilePath,
  ENSEMBLE_DEFAULT_PROFILE_ENV,
  loadProfile,
  loadProfileFromFile,
  parseProfile,
  profileDirectoryPath,
  resolveDefaultProfilePath,
  resolveProfilePath,
  resolveProfileRef,
} from './load-profile.js';
import {
  normalizeProfileWorker,
  profileWorkersToSessionSpecs,
  resolveAgentPromptModule,
} from './types.js';
import { parseEnsembleConfig } from '../config/parse-config.js';
import type { EnsembleConfig } from '../config/types.js';
import { compileConductorSystemPrompt } from '../prompt/compile-system-prompt.js';
import { loadUserInstructions } from '../prompt/load-user-instructions.js';

describe('bundled reflection settings', () => {
  it.each(['implementer-and-reviewer-v2', 'with-architect'])('enables the 50-turn reflection in %s', async (name) => {
    const path = fileURLToPath(new URL(`../../../../profiles/${name}/profile.yaml`, import.meta.url));
    const profile = await loadProfileFromFile(path);
    expect(profile.conductor?.reflection?.intervalTurns).toBe(50);
    expect(profile.conductor?.reflection?.message).toMatch(/Issue の目的/);
    expect(profile.conductor?.reflection?.message).toMatch(/オペレータへのエスカレーション/);
  });
});

describe('profile modes', () => {
  it.each([['issue'], ['run'], ['issue', 'run']])('accepts %j', (...modes) => {
    expect(parseProfile({ workers: [], meta: { modes } }, 'test').meta?.modes).toEqual(modes);
  });

  it('keeps omitted modes unspecified', () => {
    expect(parseProfile({ workers: [] }, 'test').meta?.modes).toBeUndefined();
  });

  it.each([null, 'issue', [], ['issue', 'issue'], ['other'], ['run', 1]])(
    'rejects invalid modes %j', (modes) => {
      expect(() => parseProfile({ workers: [], meta: { modes } }, 'test')).toThrow(/meta\.modes/);
    },
  );
});

describe('normalizeProfileWorker', () => {
  it('expands kind string to name=kind', () => {
    expect(normalizeProfileWorker('ping', 'test', 0)).toEqual({
      name: 'ping',
      kind: 'ping',
    });
  });

  it('uses explicit name and kind', () => {
    expect(normalizeProfileWorker({ name: 'main', kind: 'worker' }, 'test', 0)).toEqual({
      name: 'main',
      kind: 'worker',
    });
  });

  it('defaults name to kind when name omitted', () => {
    expect(normalizeProfileWorker({ kind: 'worker' }, 'test', 0)).toEqual({
      name: 'worker',
      kind: 'worker',
    });
  });

  it.each(['high', 'default', 'low', 'lite', 'urgent'])(
    'accepts modelTag %s on a worker object',
    (modelTag) => {
      expect(
        normalizeProfileWorker(
          { name: 'main', kind: 'worker', modelTag },
          'test',
          0,
        ),
      ).toEqual({ name: 'main', kind: 'worker', modelTag });
    },
  );

  it.each(['', '  '])(
    'accepts an empty or whitespace-only modelTag %j',
    (modelTag) => {
      expect(
        normalizeProfileWorker({ kind: 'worker', modelTag }, 'test', 0),
      ).toEqual({ name: 'worker', kind: 'worker', modelTag });
    },
  );

  it.each([null, 1])('rejects non-string modelTag %s', (modelTag) => {
    expect(() =>
      normalizeProfileWorker({ kind: 'worker', modelTag }, 'test', 0),
    ).toThrow(/modelTag.*string/);
  });
});

describe('loadProfileFromFile', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ensemble-profile-'));
  });

  afterEach(async () => {
    dir = '';
  });

  it('rejects an empty profile', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(path, '');
    await expect(loadProfileFromFile(path)).rejects.toThrow();
  });

  it('loads workers and agents from profile YAML', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(
      path,
      `workers:
  - name: ping-1
    kind: ping
agents:
  ping:
    prompt:
      instructions:
        - pong only
materials:
  - id: flow
    title: Flow
    content: step 1
`,
    );

    const profile = await loadProfileFromFile(path);

    expect(profile.workers).toEqual([{ name: 'ping-1', kind: 'ping' }]);
    expect(profile.agents?.ping?.prompt?.instructions).toEqual(['pong only']);
    expect(profile.materials?.[0]?.content).toBe('step 1');
  });

  it('resolves empty and whitespace-only tags from profile YAML through ACP spawn', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(
      path,
      `workers:
  - name: blank-tag
    kind: worker
    modelTag: ""
  - name: whitespace-tag
    kind: worker
    modelTag: "  "
`,
    );

    const profile = await loadProfileFromFile(path);
    const config = parseEnsembleConfig({
      acp: {
        defaultPreset: 'cursor',
        models: {
          blank: 'cursor/blank-tag-model',
          spaces: 'cursor/whitespace-tag-model',
        },
        tags: {
          '': 'blank',
          '  ': 'spaces',
        },
      },
    }) as EnsembleConfig;
    const specs = profileWorkersToSessionSpecs(profile, {
      defaultAcp: { defaultAcpCli: 'cursor', config },
    });

    expect(profile.workers.map((worker) => worker.modelTag)).toEqual([
      '',
      '  ',
    ]);
    expect(
      specs.map(({ name, modelTag, spawn, acpFingerprint }) => ({
        name,
        modelTag,
        args: spawn?.args,
        fingerprint: acpFingerprint,
      })),
    ).toEqual([
      {
        name: 'blank-tag',
        modelTag: '',
        args: ['--model', 'cursor/blank-tag-model', 'acp'],
        fingerprint: {
          preset: 'cursor',
          command: 'agent',
          args: ['--model', 'cursor/blank-tag-model', 'acp'],
          modelTag: '',
          model: 'cursor/blank-tag-model',
        },
      },
      {
        name: 'whitespace-tag',
        modelTag: '  ',
        args: ['--model', 'cursor/whitespace-tag-model', 'acp'],
        fingerprint: {
          preset: 'cursor',
          command: 'agent',
          args: ['--model', 'cursor/whitespace-tag-model', 'acp'],
          modelTag: '  ',
          model: 'cursor/whitespace-tag-model',
        },
      },
    ]);
  });

  it('accepts kind-only shorthand', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(path, 'workers:\n  - ping\n');

    const profile = await loadProfileFromFile(path);

    expect(profile.workers).toEqual([{ name: 'ping', kind: 'ping' }]);
  });

  it('loads the conductor backend from profile YAML', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(path, 'conductor:\n  backend: pi\nworkers: []\n');

    const profile = await loadProfileFromFile(path);

    expect(profile.conductor).toEqual({ backend: 'pi' });
  });

  it('loads conductor builtinTools and validates its boolean shape', async () => {
    const disabledPath = join(dir, 'profile-disabled.yaml');
    await writeFile(
      disabledPath,
      'conductor:\n  builtinTools: false\nworkers: []\n',
    );
    await expect(loadProfileFromFile(disabledPath)).resolves.toMatchObject({
      conductor: { builtinTools: false },
    });

    const enabledPath = join(dir, 'profile-enabled.yaml');
    await writeFile(enabledPath, 'conductor:\n  builtinTools: true\nworkers: []\n');
    await expect(loadProfileFromFile(enabledPath)).resolves.toMatchObject({
      conductor: { builtinTools: true },
    });

    const invalidPath = join(dir, 'profile-invalid.yaml');
    await writeFile(
      invalidPath,
      'conductor:\n  builtinTools: "false"\nworkers: []\n',
    );
    await expect(loadProfileFromFile(invalidPath)).rejects.toThrow(
      /profile conductor\.builtinTools.*boolean/,
    );
  });

  it('loads conductor piSkills and validates its boolean shape', async () => {
    const disabledPath = join(dir, 'profile-pi-skills-off.yaml');
    await writeFile(
      disabledPath,
      'conductor:\n  piSkills: false\nworkers: []\n',
    );
    await expect(loadProfileFromFile(disabledPath)).resolves.toMatchObject({
      conductor: { piSkills: false },
    });

    const invalidPath = join(dir, 'profile-pi-skills-invalid.yaml');
    await writeFile(
      invalidPath,
      'conductor:\n  piSkills: "false"\nworkers: []\n',
    );
    await expect(loadProfileFromFile(invalidPath)).rejects.toThrow(
      /profile conductor\.piSkills.*boolean/,
    );
  });

  it('loads and validates conductor reflection settings', async () => {
    const path = join(dir, 'reflection.yaml');
    await writeFile(path, 'conductor:\n  reflection:\n    intervalTurns: 50\n    message: |\n      振り返りましょう。\nworkers: []\n');
    await expect(loadProfileFromFile(path)).resolves.toMatchObject({
      conductor: { reflection: { intervalTurns: 50, message: '振り返りましょう。\n' } },
    });
    expect(parseProfile({ workers: [] }, 'test').conductor).toBeUndefined();
    for (const reflection of [null, false, [], {}, { intervalTurns: 0, message: 'x' },
      { intervalTurns: -1, message: 'x' }, { intervalTurns: 1.5, message: 'x' },
      { intervalTurns: Number.MAX_SAFE_INTEGER + 1, message: 'x' },
      { intervalTurns: '50', message: 'x' }, { intervalTurns: 1, message: '' },
      { intervalTurns: 1, message: '  ' }, { intervalTurns: 1, message: 1 }]) {
      expect(() => parseProfile({ workers: [], conductor: { reflection } }, 'test')).toThrow(/conductor\.reflection/);
    }
  });

  it('rejects profile acp blocks', async () => {
    const path = join(dir, 'profile-acp.yaml');
    await writeFile(
      path,
      `acp:
  preset: claude
workers:
  - name: implementer
    kind: implementer
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(/"acp" is removed from team profile/);
  });

  it('rejects worker acp blocks', async () => {
    const path = join(dir, 'profile-worker-acp.yaml');
    await writeFile(
      path,
      `workers:
  - name: implementer
    kind: implementer
    acp:
      preset: codex
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(/"acp" is removed from team profile/);
  });

  it('rejects legacy worker acp.env alongside modelTag', async () => {
    const path = join(dir, 'profile-worker-acp-env.yaml');
    await writeFile(
      path,
      `workers:\n  - name: implementer\n    kind: implementer\n    modelTag: high\n    acp:\n      env:\n        MODEL: old-value\n`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(
      /"acp" is removed from team profile/,
    );
  });

  it('resolves worker workspace paths from profile and repo root', async () => {
    const repoRoot = join(dir, 'repo');
    const profileDir = join(repoRoot, 'profiles', 'team');
    const docsDir = join(repoRoot, 'docs-repo');
    await mkdir(docsDir, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers:
  - name: implementer
    kind: implementer
  - name: librarian
    kind: librarian
    workspace: docs-repo
  - name: local
    kind: librarian
    workspace: ../../docs-repo
`,
    );

    const profile = await loadProfileFromFile(join(profileDir, 'profile.yaml'), {
      repoRoot,
    });

    expect(profile.workers[0]).toEqual({
      name: 'implementer',
      kind: 'implementer',
    });
    expect(profile.workers[1]?.resolvedWorkspacePath).toBe(docsDir);
    expect(profile.workers[2]?.resolvedWorkspacePath).toBe(docsDir);
  });

  it('rejects duplicate worker names', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(
      path,
      `workers:
  - name: same
    kind: ping
  - name: same
    kind: worker
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(/duplicate worker name/);
  });

  it('loads material from file relative to profile directory', async () => {
    const profileDir = join(dir, 'profiles', 'sample');
    await mkdir(profileDir, { recursive: true });
    await writeFile(join(profileDir, 'notes.md'), 'from file\n');
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers: []
materials:
  - id: notes
    file: notes.md
`,
    );

    const profile = await loadProfileFromFile(join(profileDir, 'profile.yaml'));

    expect(profile.materials?.[0]?.content).toBe('from file\n');
  });

  it('loads and preserves material kinds', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(
      path,
      `agents:
  conductor: {}
  implementer: {}
workers:
  - implementer
materials:
  - id: common
    content: common
  - id: implementer-only
    content: implementer only
    kinds: [implementer]
`,
    );

    const profile = await loadProfileFromFile(path);

    expect(profile.materials?.[0]).toMatchObject({
      id: 'common',
      content: 'common',
    });
    expect(profile.materials?.[0]?.kinds).toBeUndefined();
    expect(profile.materials?.[1]).toMatchObject({
      id: 'implementer-only',
      content: 'implementer only',
      kinds: ['implementer'],
    });
  });

  it('accepts material kinds defined by workers without agent definitions', async () => {
    const path = join(dir, 'worker-kind-material.yaml');
    await writeFile(
      path,
      `agents:
  conductor: {}
workers:
  - implementer
materials:
  - id: implementer-only
    content: implementer only
    kinds: [implementer]
`,
    );

    const profile = await loadProfileFromFile(path);

    expect(profile.materials?.[0]).toMatchObject({
      id: 'implementer-only',
      content: 'implementer only',
      kinds: ['implementer'],
    });
  });

  it.each([
    ['empty', 'kinds: []', /"kinds" must not be empty/],
    ['unknown', 'kinds: [typo]', /unknown kind "typo"/],
    ['duplicate', 'kinds: [implementer, implementer]', /duplicate kind "implementer"/],
  ])('rejects %s material kinds', async (_name, kinds, error) => {
    const path = join(dir, 'invalid-kinds.yaml');
    await writeFile(
      path,
      `agents:
  implementer: {}
workers:
  - implementer
materials:
  - content: invalid
    ${kinds}
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(error);
  });

  it('loads agent prompt from promptFile', async () => {
    const profileDir = join(dir, 'profiles', 'worker');
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(profileDir, 'prompt.yaml'),
      `instructions:
  - worker prompt
`,
    );
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers:
  - main
agents:
  worker:
    promptFile: prompt.yaml
`,
    );

    const profile = await loadProfileFromFile(join(profileDir, 'profile.yaml'));

    expect(profile.agents?.worker?.prompt?.instructions).toEqual(['worker prompt']);
    expect(profile.workers).toEqual([{ name: 'main', kind: 'main' }]);
  });

  it('rejects legacy systemPrompt fields', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(
      path,
      `workers: []
agents:
  ping:
    systemPrompt: legacy
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(/systemPrompt/);
  });

  it('rejects legacy systemPromptFile fields', async () => {
    const profileDir = join(dir, 'profiles', 'legacy-file');
    await mkdir(profileDir, { recursive: true });
    await writeFile(join(profileDir, 'prompt.md'), 'legacy\n');
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers: []
agents:
  worker:
    systemPromptFile: prompt.md
`,
    );

    await expect(loadProfileFromFile(join(profileDir, 'profile.yaml'))).rejects.toThrow(
      /systemPrompt/,
    );
  });

  it('rejects agent with both prompt and promptFile', async () => {
    const path = join(dir, 'profile.yaml');
    await writeFile(
      path,
      `workers: []
agents:
  ping:
    prompt:
      instructions:
        - pong
    promptFile: prompt.yaml
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(/prompt or promptFile/);
  });

  it('rejects material with both content and file', async () => {
    const path = join(dir, 'bad.yaml');
    await writeFile(
      path,
      `workers: []
materials:
  - content: inline
    file: x.md
`,
    );

    await expect(loadProfileFromFile(path)).rejects.toThrow(/content or file/);
  });
});

describe('profileWorkersToSessionSpecs', () => {
  it('resolves agent prompt modules by kind', () => {
    const specs = profileWorkersToSessionSpecs({
      workers: [
        { name: 'ping-1', kind: 'ping' },
        { name: 'main', kind: 'other' },
      ],
      agents: {
        ping: { prompt: { instructions: ['pong'] } },
        default: { prompt: { instructions: ['fallback'] } },
      },
    });

    expect(specs).toEqual([
      {
        name: 'ping-1',
        kind: 'ping',
        modelTag: 'default',
        prompt: { instructions: ['pong'] },
        spawn: {
          command: 'agent',
          args: ['acp'],
          authenticate: { kind: 'method', methodId: 'cursor_login' },
        },
        acpFingerprint: {
          preset: 'cursor',
          command: 'agent',
          args: ['acp'],
          modelTag: 'default',
        },
      },
      {
        name: 'main',
        kind: 'other',
        modelTag: 'default',
        prompt: { instructions: ['fallback'] },
        spawn: {
          command: 'agent',
          args: ['acp'],
          authenticate: { kind: 'method', methodId: 'cursor_login' },
        },
        acpFingerprint: {
          preset: 'cursor',
          command: 'agent',
          args: ['acp'],
          modelTag: 'default',
        },
      },
    ]);
  });

  it('uses undefined prompt when no agent definition exists', () => {
    expect(resolveAgentPromptModule('worker', undefined)).toBeUndefined();
  });
});

describe('resolveProfilePath', () => {
  let repoRoot: string;
  beforeEach(async () => { repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-profile-repo-')); });
  afterEach(async () => { await rm(repoRoot, { recursive: true, force: true }); });

  it('resolves default alias to bundled implementer-and-reviewer-v2 profile', () => {
    expect(resolveProfilePath('default', repoRoot)).toBe(
      bundledProfilePath('implementer-and-reviewer-v2'),
    );
    expect(bundledDefaultProfilePath()).toBe(
      bundledProfilePath('implementer-and-reviewer-v2'),
    );
  });

  it('continues to resolve the bundled implementer-and-reviewer v1 profile by name', () => {
    expect(resolveProfilePath('implementer-and-reviewer', repoRoot)).toBe(
      bundledProfilePath('implementer-and-reviewer'),
    );
  });

  it('resolves profile name to bundled profiles/<name>/profile.yaml', () => {
    expect(resolveProfilePath('default', repoRoot)).toBe(bundledProfilePath('default'));
  });

  it('accepts explicit relative path', () => {
    expect(resolveProfilePath('profiles/custom/profile.yaml', repoRoot)).toBe(
      join(repoRoot, 'profiles/custom/profile.yaml'),
    );
  });

  it('falls back to cwd profiles/<name> when not bundled', () => {
    expect(resolveProfilePath('custom-only', repoRoot, true)).toBe(
      join(repoRoot, 'profiles/custom-only/profile.yaml'),
    );
  });
});

describe('resolveProfileRef', () => {
  it('prefers CLI profile over env', () => {
    expect(
      resolveProfileRef({
        profile: 'cli-profile',
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-profile' },
      }),
    ).toBe('cli-profile');
  });

  it('uses env when CLI profile is omitted', () => {
    expect(
      resolveProfileRef({
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-profile' },
      }),
    ).toBe('env-profile');
  });

  it('prefers env over config when CLI is omitted', () => {
    expect(
      resolveProfileRef({
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-profile' },
        config: {
          profile: { default: 'config-profile' },
        } as import('../config/types.js').EnsembleConfig,
      }),
    ).toBe('env-profile');
  });

  it('uses config when CLI and env are omitted', () => {
    expect(
      resolveProfileRef({
        config: {
          profile: { default: 'config-profile' },
        } as import('../config/types.js').EnsembleConfig,
      }),
    ).toBe('config-profile');
  });

  it('treats empty env as unset', () => {
    expect(
      resolveProfileRef({
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: '   ' },
      }),
    ).toBeUndefined();
  });

  it('trims whitespace from profile and env values', () => {
    expect(
      resolveProfileRef({
        profile: '  custom  ',
      }),
    ).toBe('custom');
    expect(
      resolveProfileRef({
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: '  my-team  ' },
      }),
    ).toBe('my-team');
  });
});

describe('resolveDefaultProfilePath', () => {
  it('returns bundled default profile', () => {
    expect(resolveDefaultProfilePath()).toBe(bundledDefaultProfilePath());
  });
});

describe('loadProfile', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('loads bundled default when profile is omitted', async () => {
    const { profile, profilePath } = await loadProfile({
      cwd: '/no-such-cwd',
      env: {},
    });

    expect(profilePath).toBe(bundledDefaultProfilePath());
    expect(profile.workers.length).toBeGreaterThan(0);
    expect(profile.agents?.conductor?.prompt).toBeUndefined();
    expect(profile.materials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'team-conductor',
          title: '標準動作モード（conductor）',
          content: expect.stringContaining('## 引き渡し'),
          kinds: ['conductor'],
        }),
      ]),
    );
  });

  it('loads project-local profile when name is not bundled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ensemble-profile-load-'));
    const profileDir = join(dir, 'profiles', 'custom');
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers:
  - name: main
    kind: worker
`,
    );

    const { profile, profilePath } = await loadProfile({
      profile: 'custom',
      cwd: dir,
      projectTrusted: true,
    });

    expect(profilePath).toBe(profileDirectoryPath(dir, 'custom'));
    expect(profile.workers).toEqual([{ name: 'main', kind: 'worker' }]);
  });

  it('loads profile from ENSEMBLE_DEFAULT_PROFILE when CLI profile is omitted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ensemble-profile-env-'));
    const profileDir = join(dir, 'profiles', 'env-team');
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers:
  - name: env-worker
    kind: worker
`,
    );

    const { profile, profilePath } = await loadProfile({
      cwd: dir,
      projectTrusted: true,
      env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-team' },
    });

    expect(profilePath).toBe(profileDirectoryPath(dir, 'env-team'));
    expect(profile.workers).toEqual([{ name: 'env-worker', kind: 'worker' }]);
  });

  it('prefers CLI profile over ENSEMBLE_DEFAULT_PROFILE', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ensemble-profile-env-cli-'));
    const cliDir = join(dir, 'profiles', 'cli-team');
    const envDir = join(dir, 'profiles', 'env-team');
    await mkdir(cliDir, { recursive: true });
    await mkdir(envDir, { recursive: true });
    await writeFile(
      join(cliDir, 'profile.yaml'),
      `workers:
  - name: cli-worker
    kind: worker
`,
    );
    await writeFile(
      join(envDir, 'profile.yaml'),
      `workers:
  - name: env-worker
    kind: worker
`,
    );

    const { profile, profilePath } = await loadProfile({
      profile: 'cli-team',
      cwd: dir,
      projectTrusted: true,
      env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-team' },
    });

    expect(profilePath).toBe(profileDirectoryPath(dir, 'cli-team'));
    expect(profile.workers).toEqual([{ name: 'cli-worker', kind: 'worker' }]);
  });

  it('loads profile from ENSEMBLE_DEFAULT_PROFILE path ref', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ensemble-profile-env-path-'));
    const profileDir = join(dir, 'profiles', 'path-team');
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers:
  - name: path-worker
    kind: worker
`,
    );

    const { profile, profilePath } = await loadProfile({
      cwd: dir,
      env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'profiles/path-team/profile.yaml' },
    });

    expect(profilePath).toBe(join(dir, 'profiles/path-team/profile.yaml'));
    expect(profile.workers).toEqual([{ name: 'path-worker', kind: 'worker' }]);
  });

  it('falls back to bundled default when ENSEMBLE_DEFAULT_PROFILE is empty', async () => {
    const { profile, profilePath } = await loadProfile({
      cwd: '/no-such-cwd',
      env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: '' },
    });

    expect(profilePath).toBe(bundledDefaultProfilePath());
    expect(profile.workers.length).toBeGreaterThan(0);
  });

  it('rejects profile with missing workspace before session start', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ensemble-profile-unusable-'));
    const profileDir = join(dir, 'profiles', 'broken-team');
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      join(profileDir, 'profile.yaml'),
      `workers:
  - name: librarian
    kind: librarian
    workspace: missing-docs
`,
    );

    await expect(
      loadProfile({
        profile: 'broken-team',
        cwd: dir,
        projectTrusted: true,
      }),
    ).rejects.toThrow(/Cannot use team profile "broken-team": worker "librarian" workspace does not exist/);
  });
});

describe('default profile compilation', () => {
  it('includes user-wide instructions and bundled v2 conductor materials in the compiled prompt', async () => {
    const userEnsembleRoot = await mkdtemp(
      join(tmpdir(), 'ensemble-user-instructions-'),
    );
    await writeFile(
      join(userEnsembleRoot, 'AGENTS.md'),
      'Operator-wide context shared by repositories.',
    );
    const userInstructions = await loadUserInstructions({ userEnsembleRoot });
    const { profile } = await loadProfile({ cwd: '/no-such-cwd' });
    const prompt = compileConductorSystemPrompt({
      issueUrl: 'https://github.com/org/repo/issues/150',
      profile,
      agentModule: resolveAgentPromptModule('conductor', profile.agents),
      userInstructions,
    });

    expect(prompt).toContain('**conductor**');
    expect(prompt).toContain('### User instructions (~/.ensemble/AGENTS.md)');
    expect(prompt).toContain('Operator-wide context shared by repositories.');
    expect(prompt).toContain('### 標準動作モード（conductor）');
    expect(prompt.indexOf('### User instructions')).toBeLessThan(
      prompt.indexOf('### 標準動作モード（conductor）'),
    );
    const bundledConductorMaterial = await readFile(
      join(dirname(bundledDefaultProfilePath()), 'team-conductor.md'),
      'utf8',
    );
    expect(prompt).toContain(bundledConductorMaterial.trim());
    expect(prompt).toContain('permission.pending');
    expect(prompt).toContain('resolve_permission');
    expect(prompt).toContain('operatorSummary');
    expect(prompt).toContain('relatedPermissionId');
  });
});
