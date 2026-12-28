import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundledDefaultProfilePath, bundledProfilePath } from './profile-paths.js';
import {
  listTeamProfiles,
  resolveTeamProfilePath,
  teamProfileId,
  teamProfileRoots,
} from './team-profile-resolution.js';
import { loadProfile, resolveProfilePath } from './load-profile.js';

async function writeTeamProfile(
  teamDir: string,
  workers: string,
  meta?: string,
): Promise<void> {
  await mkdir(teamDir, { recursive: true });
  await writeFile(
    join(teamDir, 'profile.yaml'),
    `${meta ?? ''}workers:\n${workers}`,
  );
}

describe('resolveTeamProfilePath', () => {
  let repoRoot = '';
  let userEnsembleRoot = '';

  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-team-profile-repo-'));
    userEnsembleRoot = await mkdtemp(join(tmpdir(), 'ensemble-team-profile-user-'));
  });

  afterEach(() => {
    repoRoot = '';
    userEnsembleRoot = '';
  });

  it('resolves project .ensemble/teams/<name>/profile.yaml first', async () => {
    await writeTeamProfile(
      join(repoRoot, '.ensemble', 'teams', 'my-team'),
      '  - name: project-worker\n    kind: implementer\n',
    );
    await writeTeamProfile(
      join(userEnsembleRoot, 'teams', 'my-team'),
      '  - name: user-worker\n    kind: implementer\n',
    );
    await writeTeamProfile(join(repoRoot, 'profiles', 'my-team'), '  - legacy\n');

    const path = resolveTeamProfilePath('my-team', { repoRoot, userEnsembleRoot, projectTrusted: true });

    expect(path).toBe(join(repoRoot, '.ensemble', 'teams', 'my-team', 'profile.yaml'));
  });

  it('falls back to user ~/.ensemble/teams when project is missing', async () => {
    await writeTeamProfile(
      join(userEnsembleRoot, 'teams', 'shared-team'),
      '  - name: user-worker\n    kind: implementer\n',
    );

    const path = resolveTeamProfilePath('shared-team', { repoRoot, userEnsembleRoot });

    expect(path).toBe(join(userEnsembleRoot, 'teams', 'shared-team', 'profile.yaml'));
  });

  it('resolves bundled default alias and canonical name', () => {
    expect(resolveTeamProfilePath('default', { repoRoot })).toBe(bundledDefaultProfilePath());
    expect(resolveTeamProfilePath('implementer-and-reviewer-v2', { repoRoot })).toBe(
      bundledDefaultProfilePath(),
    );
    expect(bundledProfilePath('default')).toBe(
      bundledProfilePath('implementer-and-reviewer-v2'),
    );
  });

  it('resolves the bundled with-architect profile by name', () => {
    expect(resolveTeamProfilePath('with-architect', { repoRoot })).toBe(
      bundledProfilePath('with-architect'),
    );
  });

  it('continues to resolve the bundled v1 profile by its explicit name', () => {
    expect(resolveTeamProfilePath('implementer-and-reviewer', { repoRoot })).toBe(
      bundledProfilePath('implementer-and-reviewer'),
    );
  });

  it('falls back to legacy profiles/<name>/profile.yaml', async () => {
    await writeTeamProfile(join(repoRoot, 'profiles', 'legacy-team'), '  - legacy\n');

    const path = resolveTeamProfilePath('legacy-team', { repoRoot, userEnsembleRoot, projectTrusted: true });

    expect(path).toBe(join(repoRoot, 'profiles', 'legacy-team', 'profile.yaml'));
  });

  it('accepts explicit relative and absolute paths', async () => {
    const customPath = join(repoRoot, 'custom', 'profile.yaml');
    await mkdir(join(repoRoot, 'custom'), { recursive: true });
    await writeFile(customPath, 'workers: []\n');

    expect(resolveTeamProfilePath('custom/profile.yaml', { repoRoot })).toBe(customPath);
    expect(resolveTeamProfilePath(customPath, { repoRoot })).toBe(customPath);
  });

  it('prefers project over bundled and legacy for same name', async () => {
    await writeTeamProfile(
      join(repoRoot, '.ensemble', 'teams', 'dup'),
      '  - project\n',
    );
    await writeTeamProfile(join(repoRoot, 'profiles', 'dup'), '  - legacy\n');

    const path = resolveTeamProfilePath('dup', { repoRoot, userEnsembleRoot, projectTrusted: true });
    expect(path).toContain('.ensemble/teams/dup');
  });
});

describe('listTeamProfiles', () => {
  let repoRoot = '';
  let userEnsembleRoot = '';

  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-team-list-repo-'));
    userEnsembleRoot = await mkdtemp(join(tmpdir(), 'ensemble-team-list-user-'));
  });

  it('lists empty and comment-only profiles with fallback metadata', async () => {
    for (const [name, contents] of [['empty', ''], ['whitespace', '  \n'], ['comment', '# comment\n']]) {
      const dir = join(repoRoot, '.ensemble', 'teams', name!);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'profile.yaml'), contents!);
    }
    const entries = await listTeamProfiles({ repoRoot, userEnsembleRoot });
    for (const name of ['empty', 'whitespace', 'comment']) {
      expect(entries.find((entry) => entry.id === `${name}@project`)).toMatchObject({
        workersPreview: [], availability: 'available', modesStatus: 'unspecified',
        meta: { id: name, title: name },
      });
    }
  });

  it('lists profiles from all layers with source and id', async () => {
    await writeTeamProfile(
      join(repoRoot, '.ensemble', 'teams', 'proj'),
      '  - implementer\n',
      `meta:\n  title: Project team\n`,
    );
    await writeTeamProfile(
      join(userEnsembleRoot, 'teams', 'user-team'),
      '  - reviewer\n',
    );
    await writeTeamProfile(join(repoRoot, 'profiles', 'legacy'), '  - legacy\n');

    const entries = await listTeamProfiles({ repoRoot, userEnsembleRoot });
    const byId = Object.fromEntries(entries.map((entry) => [entry.id, entry]));

    expect(byId['proj@project']).toMatchObject({
      name: 'proj',
      source: 'project',
      workersPreview: ['implementer'],
      availability: 'available',
      meta: { id: 'proj', title: 'Project team' },
    });
    expect(byId['user-team@user']).toMatchObject({
      source: 'user',
      workersPreview: ['reviewer'],
      availability: 'available',
    });
    expect(byId['legacy@legacy']).toMatchObject({
      source: 'legacy',
      workersPreview: ['legacy'],
      availability: 'available',
    });
    expect(byId['implementer-and-reviewer@bundled']).toMatchObject({
      source: 'bundled',
      name: 'implementer-and-reviewer',
      availability: 'available',
    });
    expect(byId['implementer-and-reviewer-v2@bundled']).toMatchObject({
      source: 'bundled',
      name: 'implementer-and-reviewer-v2',
      availability: 'available',
    });
    expect(byId['with-architect@bundled']).toMatchObject({
      source: 'bundled',
      name: 'with-architect',
      workersPreview: ['implementer', 'reviewer', 'architect'],
      availability: 'available',
    });
  });

  it('reports declared, unspecified and invalid modes without hiding entries', async () => {
    for (const [name, modes] of [
      ['issue', '[issue]'], ['run', '[run]'], ['both', '[issue, run]'],
      ['bad', '[run, other]'],
    ]) {
      await writeTeamProfile(join(repoRoot, '.ensemble', 'teams', name!), '  - worker\n',
        `meta:\n  modes: ${modes}\n`);
    }
    await writeTeamProfile(join(repoRoot, '.ensemble', 'teams', 'old'), '  - worker\n');
    const entries = await listTeamProfiles({ repoRoot, userEnsembleRoot });
    const byId = Object.fromEntries(entries.map((entry) => [entry.id, entry]));
    expect(byId['issue@project']).toMatchObject({ modesStatus: 'declared', meta: { modes: ['issue'] } });
    expect(byId['run@project']).toMatchObject({ modesStatus: 'declared', meta: { modes: ['run'] } });
    expect(byId['both@project']).toMatchObject({ modesStatus: 'declared', meta: { modes: ['issue', 'run'] } });
    expect(byId['bad@project']).toMatchObject({ modesStatus: 'invalid' });
    expect(byId['old@project']).toMatchObject({ modesStatus: 'unspecified' });
    expect(byId['implementer-and-reviewer@bundled']).toMatchObject({ meta: { modes: ['issue'] } });
    expect(byId['implementer-and-reviewer-v2@bundled']).toMatchObject({ meta: { modes: ['issue'] } });
    expect(byId['with-architect@bundled']).toMatchObject({ meta: { modes: ['issue'] } });
    expect(byId['workspace-research@bundled']).toMatchObject({ meta: { modes: ['run'] } });
  });

  it('marks profile unusable when workspace is missing', async () => {
    await writeTeamProfile(
      join(repoRoot, '.ensemble', 'teams', 'broken'),
      '  - name: librarian\n    kind: librarian\n    workspace: missing-docs\n',
    );

    const entries = await listTeamProfiles({ repoRoot, userEnsembleRoot });
    const broken = entries.find((entry) => entry.id === 'broken@project');

    expect(broken).toMatchObject({
      availability: 'unusable',
    });
    expect(broken?.issues?.[0]).toMatchObject({
      worker: 'librarian',
      kind: 'librarian',
      reason: 'missing',
    });
  });
});

describe('teamProfileRoots', () => {
  it('returns roots in priority order', () => {
    const roots = teamProfileRoots('/repo', { userEnsembleRoot: '/home/user/.ensemble' });

    expect(roots.map((root) => root.source)).toEqual(['project', 'user', 'bundled', 'legacy']);
    expect(roots[0]?.root).toBe('/repo/.ensemble/teams');
    expect(roots[1]?.root).toBe('/home/user/.ensemble/teams');
  });
});

describe('teamProfileId', () => {
  it('normalizes default alias in id', () => {
    expect(teamProfileId('default', 'bundled')).toBe('implementer-and-reviewer-v2@bundled');
  });
});

describe('loadProfile integration', () => {
  it('loads project team profile via resolveProfilePath', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-team-load-'));
    await writeTeamProfile(
      join(repoRoot, '.ensemble', 'teams', 'cli-team'),
      '  - name: main\n    kind: worker\n',
    );

    const { profile, profilePath } = await loadProfile({
      profile: 'cli-team',
      cwd: repoRoot,
      projectTrusted: true,
    });

    expect(profilePath).toBe(join(repoRoot, '.ensemble', 'teams', 'cli-team', 'profile.yaml'));
    expect(profile.workers).toEqual([{ name: 'main', kind: 'worker' }]);
    expect(resolveProfilePath('cli-team', repoRoot, true)).toBe(profilePath);
  });
});
