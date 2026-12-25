import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProjectTrust, setProjectTrust } from './project-trust.js';
import { loadEnsembleConfig } from './config/load-ensemble-config.js';
import { loadMcpConfig } from './mcp/load-mcp-config.js';
import { resolveTeamProfilePath } from './profile/team-profile-resolution.js';
import { loadPiResources } from './conductor/pi-resource-loader.js';

const tmpBase = resolve('../../.tmp');
let root: string;
let project: string;
let user: string;

beforeEach(async () => {
  await mkdir(tmpBase, { recursive: true });
  root = await mkdtemp(join(tmpBase, 'project-trust-'));
  project = join(root, 'project');
  user = join(root, 'user');
  await mkdir(join(project, '.ensemble', 'teams', 'team'), { recursive: true });
  await mkdir(join(project, '.ensemble', 'pi'), { recursive: true });
  await mkdir(join(project, '.agents'), { recursive: true });
  await mkdir(join(user, 'teams', 'team'), { recursive: true });
  await writeFile(join(user, 'config.yaml'), 'conductor:\n  model: user-model\n');
  await writeFile(join(project, '.ensemble', 'config.yaml'), 'conductor:\n  model: project-model\n');
  await writeFile(join(user, 'teams', 'team', 'profile.yaml'), 'workers: []\n');
  await writeFile(join(project, '.ensemble', 'teams', 'team', 'profile.yaml'), 'workers: [project]\n');
  await writeFile(join(user, 'mcp.json'), JSON.stringify({ mcpServers: { selected: { command: 'user' } } }));
  await writeFile(join(project, '.agents', 'mcp.json'), JSON.stringify({ mcpServers: { selected: { command: 'project' } } }));
  await mkdir(join(user, 'pi'), { recursive: true });
  await writeFile(join(user, 'pi', 'settings.json'), '{"defaultModel":"user"}');
  await writeFile(join(project, '.ensemble', 'pi', 'settings.json'), '{"defaultModel":"project"}');
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('project trust', () => {
  it('returns unknown without creating a store when none exists', async () => {
    expect(getProjectTrust(project, { userEnsembleRoot: user })).toEqual({ projectRoot: project, decision: null, trusted: false });
    await expect(access(join(user, 'project-trust'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports an unreadable store as unknown and propagates invalid roots and save failures', async () => {
    const trustDir = join(user, 'project-trust');
    await mkdir(trustDir);
    await writeFile(join(trustDir, 'trust.json'), '{invalid');
    const status = getProjectTrust(project, { userEnsembleRoot: user });
    expect(status).toMatchObject({ projectRoot: project, decision: null, trusted: false, error: expect.stringContaining('Failed to read trust store') });
    expect(() => getProjectTrust(join(root, 'missing'), { userEnsembleRoot: user })).toThrow();
    expect(() => setProjectTrust(project, true, { userEnsembleRoot: user })).toThrow();
  });

  it('reports stat errors other than a missing store', async () => {
    const notDirectory = join(root, 'not-a-directory');
    await writeFile(notDirectory, 'fixture');
    expect(getProjectTrust(project, { userEnsembleRoot: notDirectory })).toMatchObject({
      decision: null, trusted: false, error: expect.stringContaining('ENOTDIR'),
    });
  });

  it('distinguishes a successful save from a failed subsequent read', () => {
    const read = vi.spyOn(ProjectTrustStore.prototype, 'getEntry').mockImplementation(() => { throw new Error('read failed'); });
    try {
      const result = setProjectTrust(project, true, { userEnsembleRoot: user });
      expect(result).toMatchObject({ decision: null, trusted: false, error: 'read failed' });
    } finally {
      read.mockRestore();
    }
    expect(getProjectTrust(project, { userEnsembleRoot: user })).toMatchObject({ decision: true, trusted: true });
  });

  it('uses the real project root, not an ancestor or a sibling clone', async () => {
    const options = { userEnsembleRoot: user };
    const sibling = join(root, 'clone');
    const alias = join(root, 'alias');
    await mkdir(sibling);
    await symlink(project, alias, 'dir');
    setProjectTrust(root, true, options);
    expect(getProjectTrust(project, options).decision).toBeNull();
    setProjectTrust(alias, true, options);
    expect(getProjectTrust(project, options).trusted).toBe(true);
    expect(getProjectTrust(sibling, options).trusted).toBe(false);
    setProjectTrust(project, null, options);
    expect(getProjectTrust(alias, options).decision).toBeNull();
  });

  it('resolves one decision before config, profile, Pi and MCP project layers', async () => {
    const options = { userEnsembleRoot: user };
    for (const trusted of [false, true, false]) {
      setProjectTrust(project, trusted, options);
      const status = getProjectTrust(project, options);
      const config = await loadEnsembleConfig(project, { ...options, projectTrusted: status.trusted, writeStderr: () => {} });
      const profile = resolveTeamProfilePath('team', { repoRoot: project, ...options, projectTrusted: status.trusted });
      const mcp = await loadMcpConfig(project, { ...options, projectTrusted: status.trusted });
      const pi = await loadPiResources({ cwd: project, pi: { agentDir: join(user, 'pi') }, projectTrusted: status.trusted });
      expect(config.conductor.model).toBe(trusted ? 'project-model' : 'user-model');
      expect(profile).toContain(trusted ? '/project/.ensemble/' : '/user/teams/');
      expect(mcp.mcpServers.selected?.command).toBe(trusted ? 'project' : 'user');
      expect(pi.settings.defaultModel).toBe(trusted ? 'project' : 'user');
    }
  });
});
