import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { loadProfile } from './index.js';

// #1351: ContractChecks.lean と同じ入力を公開 API に渡す。観測は Lean とは別に実行する。
const projectYaml =
  'workers:\n  - name: project-worker\n    kind: implementer\n  - helper\nagents:\n  implementer:\n    promptFile: role.prompt.yaml\nmaterials:\n  - id: notes\n    file: material.md\n    kinds: [implementer]\n';
const userYaml =
  'workers:\n  - name: user-worker\n    kind: reviewer\n  - helper\nagents:\n  reviewer:\n    promptFile: role.prompt.yaml\nmaterials:\n  - id: notes\n    file: material.md\n    kinds: [reviewer]\n';
const invalidKindsYaml = projectYaml.replace('kinds: [implementer]', 'kinds: [unknown-kind]');

it('observes profile loading and limited failures for the lower-model fixture', async () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const tmp = join(repo, '.tmp');
  await mkdir(tmp, { recursive: true });
  const fixture = await mkdtemp(join(tmp, 'profile-1351-'));
  const repoRoot = join(fixture, 'repo');
  const userRoot = join(fixture, 'user');
  const projectDir = join(repoRoot, '.ensemble', 'teams', 'demo');
  const userDir = join(userRoot, 'teams', 'demo');
  const previousUserRoot = process.env.ENSEMBLE_USER_ROOT;

  try {
    await mkdir(projectDir, { recursive: true });
    await mkdir(userDir, { recursive: true });
    await writeFile(join(projectDir, 'profile.yaml'), projectYaml);
    await writeFile(join(projectDir, 'role.prompt.yaml'), 'instructions:\n  - project prompt\n');
    await writeFile(join(projectDir, 'material.md'), 'project material');
    await writeFile(join(userDir, 'profile.yaml'), userYaml);
    await writeFile(join(userDir, 'role.prompt.yaml'), 'instructions:\n  - user prompt\n');
    await writeFile(join(userDir, 'material.md'), 'user material');
    // loadProfile の env オプションとは別に user root は process.env から解決される。
    process.env.ENSEMBLE_USER_ROOT = userRoot;

    const observe = async () => {
      const { profile, profilePath } = await loadProfile({
        profile: 'demo',
        cwd: repoRoot,
        projectTrusted: true,
        env: { ENSEMBLE_DEFAULT_PROFILE: 'other-team' },
      });
      const localPath = relative(fixture, profilePath);
      return {
        path: `/fixture/${localPath.split(sep).join('/')}`,
        workers: profile.workers.map(({ name, kind }) => ({ name, kind })),
        agents: Object.entries(profile.agents ?? {}).map(([kind, agent]) => ({
          kind,
          instructions: agent.prompt?.instructions ?? null,
        })),
        materials: (profile.materials ?? []).map(({ id, content, kinds }) => ({
          id,
          content,
          kinds: kinds ?? null,
        })),
      };
    };

    const project = await observe();
    await unlink(join(projectDir, 'profile.yaml'));
    const user = await observe();
    await writeFile(join(projectDir, 'profile.yaml'), projectYaml);
    await writeFile(join(projectDir, 'role.prompt.yaml'), 'instructions:\n  - changed prompt\n');
    await writeFile(join(projectDir, 'material.md'), 'changed material');
    const changed = await observe();

    // エラーの射影は、実際の例外と対象 path から作る。想定外の例外も診断を残す。
    const observeFailure = async () => {
      try {
        return { category: 'unexpectedSuccess', result: await observe() };
      } catch (error) {
        if (!(error instanceof Error)) {
          return { category: 'unexpectedThrownValue', value: String(error) };
        }
        const ioError = error as NodeJS.ErrnoException;
        const message = error.message.replace(fixture, '/fixture');
        const path = ioError.path?.replace(fixture, '/fixture');
        if (ioError.code === 'ENOENT' && ioError.path === join(projectDir, 'role.prompt.yaml')) {
          return { category: 'missingPrompt', code: ioError.code, path, message };
        }
        if (ioError.code === 'ENOENT' && ioError.path === join(projectDir, 'material.md')) {
          return { category: 'missingMaterial', code: ioError.code, path, message };
        }
        if (error.message.includes('unknown kind "unknown-kind"')) {
          return { category: 'invalidDefinition', message };
        }
        return { category: 'unclassified', code: ioError.code, path, message };
      }
    };

    // kinds 不正では参照先の両方を復元し、欠損例では同時に一つしか欠かない。
    await writeFile(join(projectDir, 'role.prompt.yaml'), 'instructions:\n  - project prompt\n');
    await writeFile(join(projectDir, 'material.md'), 'project material');
    await writeFile(join(projectDir, 'profile.yaml'), invalidKindsYaml);
    const invalidKinds = await observeFailure();
    await writeFile(join(projectDir, 'profile.yaml'), projectYaml);
    await unlink(join(projectDir, 'role.prompt.yaml'));
    const missingPrompt = await observeFailure();
    await writeFile(join(projectDir, 'role.prompt.yaml'), 'instructions:\n  - project prompt\n');
    await unlink(join(projectDir, 'material.md'));
    const missingMaterial = await observeFailure();

    // 観測値を先に表示し、手で Lean の #eval と比較する。自動配送ではない。
    console.log('PROFILE_1351_OBSERVATION', JSON.stringify({
      project, user, changed, invalidKinds, missingPrompt, missingMaterial,
    }));

    expect(project).toEqual({
      path: '/fixture/repo/.ensemble/teams/demo/profile.yaml',
      workers: [{ name: 'project-worker', kind: 'implementer' }, { name: 'helper', kind: 'helper' }],
      agents: [{ kind: 'implementer', instructions: ['project prompt'] }],
      materials: [{ id: 'notes', content: 'project material', kinds: ['implementer'] }],
    });
    expect(user).toEqual({
      path: '/fixture/user/teams/demo/profile.yaml',
      workers: [{ name: 'user-worker', kind: 'reviewer' }, { name: 'helper', kind: 'helper' }],
      agents: [{ kind: 'reviewer', instructions: ['user prompt'] }],
      materials: [{ id: 'notes', content: 'user material', kinds: ['reviewer'] }],
    });
    expect(changed).toEqual({
      ...project,
      agents: [{ kind: 'implementer', instructions: ['changed prompt'] }],
      materials: [{ id: 'notes', content: 'changed material', kinds: ['implementer'] }],
    });
    expect(project.path).not.toBe(user.path);
    expect(project.workers).not.toEqual(user.workers);
    expect(project.agents).not.toEqual(user.agents);
    expect(project.materials).not.toEqual(user.materials);
    expect(changed.agents).not.toEqual(project.agents);
    expect(changed.materials).not.toEqual(project.materials);
    expect(invalidKinds.category).toBe('invalidDefinition');
    expect(missingPrompt.category).toBe('missingPrompt');
    expect(missingMaterial.category).toBe('missingMaterial');
  } finally {
    if (previousUserRoot === undefined) delete process.env.ENSEMBLE_USER_ROOT;
    else process.env.ENSEMBLE_USER_ROOT = previousUserRoot;
    await rm(fixture, { recursive: true, force: true });
  }
});
