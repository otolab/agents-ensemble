import { chmod, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getProjectWriteBoundaryPaths,
  isPathWithinAnyRoot,
} from './conductor-path-safety.js';

describe('getProjectWriteBoundaryPaths', () => {
  it('returns only project roots and fixed-name files, regardless of tree size', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-'));
    const sessionsDir = join(repoRoot, '.ensemble', 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    // A large tree under .ensemble must not affect the boundary result:
    // no per-entry paths are collected any more.
    for (let dirIndex = 0; dirIndex < 20; dirIndex += 1) {
      const dir = join(sessionsDir, `d${dirIndex}`);
      await mkdir(dir);
      for (let fileIndex = 0; fileIndex < 50; fileIndex += 1) {
        await writeFile(join(dir, `f${fileIndex}.jsonl`), '');
      }
    }
    await symlink(sessionsDir, join(repoRoot, '.ensemble', 'linked-sessions'));

    const boundaries = await getProjectWriteBoundaryPaths(repoRoot, [
      join(repoRoot, '.ensemble', 'pi'),
    ]);

    expect(boundaries).toEqual([
      join(repoRoot, '.ensemble'),
      join(repoRoot, '.ensemble', 'pi'),
      join(repoRoot, '.ensemble', 'config.yaml'),
      join(repoRoot, '.ensemble', 'pi', 'settings.json'),
      join(repoRoot, '.ensemble', 'pi', 'auth.json'),
      join(repoRoot, '.ensemble', 'pi', 'models.json'),
      join(repoRoot, '.ensemble', 'pi', 'models-store.json'),
    ]);
    // A normal user target outside the project is not within the boundary.
    expect(
      await isPathWithinAnyRoot(join(tmpdir(), 'somewhere-else', 'settings.json'), boundaries),
    ).toBe(false);
  });

  it('detects a write target that resolves into the project via a symlink', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-target-'));
    const userRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-user-'));
    const projectSettings = join(repoRoot, '.ensemble', 'pi', 'settings.json');
    await mkdir(join(repoRoot, '.ensemble', 'pi'), { recursive: true });
    await writeFile(projectSettings, '{}\n');

    const boundaries = await getProjectWriteBoundaryPaths(repoRoot, [
      join(repoRoot, '.ensemble', 'pi'),
    ]);

    // The target file itself is a symlink into the project.
    const linkedFile = join(userRoot, 'settings.json');
    await symlink(projectSettings, linkedFile);
    expect(await isPathWithinAnyRoot(linkedFile, boundaries)).toBe(true);

    // An ancestor directory of the target is a symlink into the project.
    const linkedDir = join(userRoot, 'pi');
    await symlink(join(repoRoot, '.ensemble', 'pi'), linkedDir);
    expect(
      await isPathWithinAnyRoot(join(linkedDir, 'auth.json'), boundaries),
    ).toBe(true);
  });

  it.each(['models.json', 'models-store.json'])(
    'detects a user write matching the external target of a project %s symlink',
    async (fixedName) => {
      const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-models-'));
      const externalRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-models-external-'));
      const userRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-models-user-'));
      const projectPiDir = join(repoRoot, '.ensemble', 'pi');
      const externalTarget = join(externalRoot, fixedName);
      await mkdir(projectPiDir, { recursive: true });
      await writeFile(externalTarget, '{}\n');
      // The project-side fixed-name file is a symlink to an external file,
      // and the user-side write target resolves to that same file.
      await symlink(externalTarget, join(projectPiDir, fixedName));
      const userTarget = join(userRoot, fixedName);
      await symlink(externalTarget, userTarget);

      const boundaries = await getProjectWriteBoundaryPaths(repoRoot, [projectPiDir]);
      expect(await isPathWithinAnyRoot(userTarget, boundaries)).toBe(true);
    },
  );

  it('does not follow links stored inside the project tree (documented trade-off, case 2)', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-case2-'));
    const externalRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-external-'));
    const externalTarget = join(externalRoot, 'shared.json');
    await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
    await writeFile(externalTarget, '{}\n');
    await symlink(externalTarget, join(repoRoot, '.ensemble', 'shared.json'));

    const boundaries = await getProjectWriteBoundaryPaths(repoRoot, []);
    // The external target of a project-internal link is not project-owned
    // under the issue-1382 boundary definition.
    expect(await isPathWithinAnyRoot(externalTarget, boundaries)).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'fails closed when a project root cannot be inspected',
    async () => {
      const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-path-safety-failclosed-'));
      await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
      // Without execute permission on the parent, lstat of the project
      // root fails with EACCES instead of ENOENT.
      await chmod(repoRoot, 0);
      try {
        await expect(getProjectWriteBoundaryPaths(repoRoot, [])).rejects.toThrow(
          /Could not inspect project write boundary .* refusing the write/,
        );
      } finally {
        await chmod(repoRoot, 0o700);
      }
    },
  );
});
