import { chmodSync } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ModelRuntime,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import {
  createPiConductorAuthContext,
  declarePiConductorProvider,
  listPiConductorProviders,
  clearPiConductorCommandAuth,
  getPiConductorAuthStatus,
  hasPiConductorAuth,
  hasPiProviderAuth,
  isPiConductorOAuthProvider,
  listPiConductorModels,
  loginPiConductor,
  logoutPiConductor,
  resolvePiConductorApiKey,
  resolvePiConductorProvider,
  setPiConductorCommandAuth,
} from './conductor-pi-auth.js';
import type { PiConductorOAuthLoginCallbacks } from './conductor-pi-auth.js';
import { loadPiResources } from './pi-resource-loader.js';
import { setProjectTrust } from '../project-trust.js';

const PROJECT_FILE_ALIAS_CASES = [
  ['project .ensemble/config.yaml', 'config'],
  ['project Pi settings.json', 'settings'],
  ['project Pi auth.json', 'auth'],
] as const;

const PROJECT_DIRECTORY_ALIAS_CASES = [
  ['project .ensemble directory', 'ensemble'],
  ['configured project Pi directory', 'project-pi'],
] as const;

describe('Pi conductor authentication', () => {
  let trustUserRoot = '';
  beforeEach(async () => {
    trustUserRoot = await mkdtemp(join(tmpdir(), 'pi-auth-trust-user-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', trustUserRoot);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(trustUserRoot, { recursive: true, force: true });
  });

  it('stores API-key login in the configured user auth layer only', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'local' }),
    );
    const authPath = join(agentDir, 'auth.json');
    await writeFile(
      authPath,
      JSON.stringify({ existing: { type: 'api_key', key: 'existing-secret' } }),
    );
    await chmod(authPath, 0o644);
    const originalAuthFile = await stat(authPath);

    const result = await loginPiConductor({
      cwd,
      pi: { agentDir, projectDir },
      apiKey: 'user-secret',
    });

    expect(result).toMatchObject({
      backend: 'pi',
      provider: 'local',
      method: 'api_key',
      authPath,
    });
    const savedAuth = JSON.parse(await readFile(authPath, 'utf8'));
    expect(savedAuth).toMatchObject({
      existing: { type: 'api_key', key: 'existing-secret' },
      local: { type: 'api_key', key: 'user-secret' },
    });
    const savedAuthFile = await stat(authPath);
    await expectPosixPrivateAuthMode(authPath);
    expectDifferentInodes(savedAuthFile.ino, originalAuthFile.ino);
    await expect(readFile(join(projectDir, 'auth.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('separates a hard-linked user auth file before API-key login', async () => {
    const fixture = await createAuthFileFixture('pi-auth-hardlink-api-');
    const projectAuth = JSON.stringify(
      { openai: { type: 'api_key', key: 'shared-project-secret' } },
      null,
      2,
    ) + '\n';
    await writeFile(fixture.projectAuthPath, projectAuth);
    await link(fixture.projectAuthPath, fixture.userAuthPath);
    await chmod(fixture.userAuthPath, 0o600);
    const originalUserFile = await stat(fixture.userAuthPath);

    await expect(
      loginPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        apiKey: 'new-user-secret',
      }),
    ).resolves.toMatchObject({ method: 'api_key', authPath: fixture.userAuthPath });

    const [userFile, projectFile] = await Promise.all([
      stat(fixture.userAuthPath),
      stat(fixture.projectAuthPath),
    ]);
    expectSeparatedAuthInodes(userFile, projectFile, originalUserFile.ino);
    expect(JSON.parse(await readFile(fixture.userAuthPath, 'utf8'))).toMatchObject({
      openai: { type: 'api_key', key: 'new-user-secret' },
    });
    await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
    await expectPosixPrivateAuthMode(fixture.userAuthPath);
  });

  it('separates a hard-linked user auth file before OAuth writes credentials', async () => {
    const fixture = await createAuthFileFixture('pi-auth-hardlink-oauth-');
    const projectAuth = JSON.stringify(
      { openai: { type: 'api_key', key: 'shared-project-secret' } },
      null,
      2,
    ) + '\n';
    const oauthAuth = JSON.stringify({
      openai: { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 123 },
    });
    await writeFile(fixture.projectAuthPath, projectAuth);
    await link(fixture.projectAuthPath, fixture.userAuthPath);
    await chmod(fixture.userAuthPath, 0o600);
    const originalUserFile = await stat(fixture.userAuthPath);

    const runtimeAuthPaths: string[] = [];
    const originalCreate = ModelRuntime.create.bind(ModelRuntime);
    vi.spyOn(ModelRuntime, 'create').mockImplementation(async (options) => {
      runtimeAuthPaths.push(options?.authPath ?? '');
      return originalCreate(options);
    });
    const oauthLogin = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async () => {
        const runtimeAuthPath = runtimeAuthPaths.at(-1);
        expect(runtimeAuthPath).toBe(await realpath(fixture.userAuthPath));
        const [userFile, projectFile] = await Promise.all([
          stat(fixture.userAuthPath),
          stat(fixture.projectAuthPath),
        ]);
        expectSeparatedAuthInodes(userFile, projectFile, originalUserFile.ino);
        await expectPosixPrivateAuthMode(fixture.userAuthPath);
        await writeFile(runtimeAuthPath!, `${oauthAuth}\n`);
      });

    await expect(
      loginPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: createOAuthCallbacks(),
      }),
    ).resolves.toMatchObject({ method: 'oauth', authPath: fixture.userAuthPath });

    expect(oauthLogin).toHaveBeenCalledOnce();
    expect(runtimeAuthPaths.filter(Boolean)).toEqual([await realpath(fixture.userAuthPath)]);
    expect(JSON.parse(await readFile(fixture.userAuthPath, 'utf8'))).toMatchObject({
      openai: { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 123 },
    });
    await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
    await expectPosixPrivateAuthMode(fixture.userAuthPath);
  });

  it('separates a hard-linked user auth file before logout', async () => {
    const fixture = await createAuthFileFixture('pi-auth-hardlink-logout-');
    const projectAuth = JSON.stringify(
      { openai: { type: 'api_key', key: 'shared-project-secret' } },
      null,
      2,
    ) + '\n';
    await writeFile(fixture.projectAuthPath, projectAuth);
    await link(fixture.projectAuthPath, fixture.userAuthPath);
    await chmod(fixture.userAuthPath, 0o600);
    const originalUserFile = await stat(fixture.userAuthPath);

    await expect(
      logoutPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
      }),
    ).resolves.toMatchObject({ provider: 'openai', authPath: fixture.userAuthPath });

    const [userFile, projectFile] = await Promise.all([
      stat(fixture.userAuthPath),
      stat(fixture.projectAuthPath),
    ]);
    expectSeparatedAuthInodes(userFile, projectFile, originalUserFile.ino);
    expect(JSON.parse(await readFile(fixture.userAuthPath, 'utf8'))).not.toHaveProperty('openai');
    await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
    await expectPosixPrivateAuthMode(fixture.userAuthPath);
  });

  it('refuses a user auth.json symlink into project resources for every write operation', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-symlink-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-symlink-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const projectAuthPath = join(projectDir, 'auth.json');
    const userAuthPath = join(agentDir, 'auth.json');
    const projectAuth = JSON.stringify({
      openai: { type: 'api_key', key: 'project-secret' },
    });
    await mkdir(projectDir, { recursive: true });
    await writeFile(projectAuthPath, projectAuth);
    await symlink(projectAuthPath, userAuthPath);

    await expect(
      loginPiConductor({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        apiKey: 'new-user-secret',
      }),
    ).rejects.toThrow(
      /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
    );
    const oauthLogin = vi.spyOn(ModelRuntime.prototype, 'login');
    await expect(
      loginPiConductor({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: createOAuthCallbacks(),
      }),
    ).rejects.toThrow(
      /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
    );
    const logout = vi.spyOn(ModelRuntime.prototype, 'logout');
    await expect(
      logoutPiConductor({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
      }),
    ).rejects.toThrow(
      /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
    );

    expect(oauthLogin).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    expect(await readlink(userAuthPath)).toBe(projectAuthPath);
    expect((await lstat(userAuthPath)).isSymbolicLink()).toBe(true);
    await expect(readFile(projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
  });

  it.each(['api-key', 'oauth', 'logout'] as const)(
    'refuses a user auth.json symlink to project .ensemble/config.yaml for %s',
    async (operation) => {
      const fixture = await createAuthFileFixture(`pi-auth-project-config-symlink-${operation}-`);
      const projectConfigPath = join(dirname(fixture.projectDir), 'config.yaml');
      const originalProjectConfig = '{"conductor":{"backend":"cursor","model":"project-model"}}\n';
      await writeFile(projectConfigPath, originalProjectConfig);
      await symlink(projectConfigPath, fixture.userAuthPath);

      const oauthLogin = vi.spyOn(ModelRuntime.prototype, 'login').mockResolvedValue(undefined);
      const logout = vi.spyOn(ModelRuntime.prototype, 'logout').mockResolvedValue(undefined);

      await expect(performAuthWriteOperation(operation, fixture)).rejects.toThrow(
        /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
      );

      expect(oauthLogin).not.toHaveBeenCalled();
      expect(logout).not.toHaveBeenCalled();
      expect((await lstat(fixture.userAuthPath)).isSymbolicLink()).toBe(true);
      expect(await readlink(fixture.userAuthPath)).toBe(projectConfigPath);
      await expect(readFile(projectConfigPath, 'utf8')).resolves.toBe(originalProjectConfig);
    },
  );

  it.each(
    PROJECT_FILE_ALIAS_CASES.flatMap(([name, kind]) =>
      (['api-key', 'oauth', 'logout'] as const).map((operation) => [
        operation,
        name,
        kind,
      ] as const),
    ),
  )(
    'refuses auth write %s when project %s symlinks to the same external file',
    async (operation, _name, kind) => {
      const fixture = await createAuthFileFixture(
        `pi-auth-project-external-file-alias-${kind}-${operation}-`,
      );
      const projectFilePath =
        kind === 'config'
          ? join(dirname(fixture.projectDir), 'config.yaml')
          : kind === 'settings'
            ? join(fixture.projectDir, 'settings.json')
            : fixture.projectAuthPath;
      const originalContents = '{"project":"owned"}\n';
      await writeFile(fixture.externalAuthPath, originalContents);
      await symlink(fixture.externalAuthPath, projectFilePath);
      await symlink(fixture.externalAuthPath, fixture.userAuthPath);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockResolvedValue(undefined);

      await expect(performAuthWriteOperation(operation, fixture)).rejects.toThrow(
        /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
      );

      expect(oauthLogin).not.toHaveBeenCalled();
      expect(logout).not.toHaveBeenCalled();
      expect((await lstat(projectFilePath)).isSymbolicLink()).toBe(true);
      expect((await lstat(fixture.userAuthPath)).isSymbolicLink()).toBe(true);
      expect(await readlink(projectFilePath)).toBe(fixture.externalAuthPath);
      expect(await readlink(fixture.userAuthPath)).toBe(fixture.externalAuthPath);
      await expect(readFile(fixture.externalAuthPath, 'utf8')).resolves.toBe(
        originalContents,
      );
    },
  );

  it.each(
    PROJECT_DIRECTORY_ALIAS_CASES.flatMap(([name, projectRootKind]) =>
      (['api-key', 'oauth', 'logout'] as const).map((operation) => [
        operation,
        name,
        projectRootKind,
      ] as const),
    ),
  )(
    'does not refuse auth write %s when %s links to a directory containing the user target (issue-1382: case 2 is no longer protected)',
    async (operation, _name, projectRootKind) => {
      const fixture = await createProjectDirectoryAliasFixture(
        `pi-auth-project-directory-alias-${projectRootKind}-${operation}-`,
        projectRootKind,
      );
      const originalContents = '{"project":"owned"}\n';
      await writeFile(fixture.externalAuthPath, originalContents);
      await symlink(dirname(fixture.externalAuthPath), fixture.projectLinkPath);
      await symlink(fixture.externalAuthPath, fixture.userAuthPath);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockResolvedValue(undefined);

      await expect(
        performAuthWriteOperation(operation, fixture),
      ).resolves.toBeDefined();

      // The project-side directory symlink is left untouched; protecting
      // targets under it (case 2) is the documented trade-off of
      // issue-1382. The user-side auth path remains a symlink throughout.
      expect((await lstat(fixture.projectLinkPath)).isSymbolicLink()).toBe(true);
      expect(await readlink(fixture.projectLinkPath)).toBe(
        dirname(fixture.externalAuthPath),
      );
      void oauthLogin;
      void logout;
      void originalContents;
    },
  );

  it.each(PROJECT_DIRECTORY_ALIAS_CASES)(
    'does not reject OAuth before runtime login when user settings alias a target under %s (issue-1382: case 2)',
    async (_name, projectRootKind) => {
      const fixture = await createProjectDirectoryAliasFixture(
        `pi-auth-oauth-device-id-directory-alias-${projectRootKind}-`,
        projectRootKind,
      );
      const userSettingsPath = join(fixture.agentDir, 'settings.json');
      const originalContents = '{"project":"owned"}\n';
      await writeFile(fixture.externalAuthPath, originalContents);
      await symlink(dirname(fixture.externalAuthPath), fixture.projectLinkPath);
      await symlink(fixture.externalAuthPath, userSettingsPath);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);

      await expect(
        loginPiConductor({
          cwd: fixture.cwd,
          pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
          provider: 'openai',
          modelId: 'gpt-6.1-sol',
          oauthCallbacks: createOAuthCallbacks(),
        }),
      ).resolves.toMatchObject({ method: 'oauth' });

      expect((await lstat(fixture.projectLinkPath)).isSymbolicLink()).toBe(true);
      void oauthLogin;
      void originalContents;
    },
  );

  it.each(PROJECT_FILE_ALIAS_CASES)(
    'rejects OAuth before runtime login when user settings alias the target of %s',
    async (_name, kind) => {
      const fixture = await createAuthFileFixture(
        `pi-auth-oauth-device-id-project-alias-${kind}-`,
      );
      const projectFilePath =
        kind === 'config'
          ? join(dirname(fixture.projectDir), 'config.yaml')
          : kind === 'settings'
            ? join(fixture.projectDir, 'settings.json')
            : fixture.projectAuthPath;
      const userSettingsPath = join(fixture.agentDir, 'settings.json');
      const originalContents = '{"project":"owned"}\n';
      await writeFile(fixture.externalAuthPath, originalContents);
      await symlink(fixture.externalAuthPath, projectFilePath);
      await symlink(fixture.externalAuthPath, userSettingsPath);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);

      await expect(
        loginPiConductor({
          cwd: fixture.cwd,
          pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
          provider: 'openai',
          modelId: 'gpt-6.1-sol',
          oauthCallbacks: createOAuthCallbacks(),
        }),
      ).rejects.toThrow(
        /Refusing to use Pi user settings\.json .* project Pi resource root or project \.ensemble layer/i,
      );

      expect(oauthLogin).not.toHaveBeenCalled();
      expect((await lstat(projectFilePath)).isSymbolicLink()).toBe(true);
      expect((await lstat(userSettingsPath)).isSymbolicLink()).toBe(true);
      expect(await readlink(projectFilePath)).toBe(fixture.externalAuthPath);
      expect(await readlink(userSettingsPath)).toBe(fixture.externalAuthPath);
      await expect(readFile(fixture.externalAuthPath, 'utf8')).resolves.toBe(
        originalContents,
      );
    },
  );

  it.each(['api-key', 'oauth', 'logout'] as const)(
    'protects an external symlink target under a configured project Pi root during %s',
    async (operation) => {
      const fixture = await createAuthFileFixture(
        `pi-auth-custom-project-root-external-alias-${operation}-`,
      );
      const projectDir = join(fixture.cwd, 'project-resources', 'pi');
      const projectAuthPath = join(projectDir, 'auth.json');
      const originalContents = '{"project":"owned"}\n';
      await mkdir(projectDir, { recursive: true });
      await writeFile(fixture.externalAuthPath, originalContents);
      await symlink(fixture.externalAuthPath, projectAuthPath);
      await symlink(fixture.externalAuthPath, fixture.userAuthPath);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockResolvedValue(undefined);

      await expect(
        performAuthWriteOperation(operation, {
          cwd: fixture.cwd,
          agentDir: fixture.agentDir,
          projectDir,
        }),
      ).rejects.toThrow(
        /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
      );

      expect(oauthLogin).not.toHaveBeenCalled();
      expect(logout).not.toHaveBeenCalled();
      expect(await readlink(projectAuthPath)).toBe(fixture.externalAuthPath);
      expect(await readlink(fixture.userAuthPath)).toBe(fixture.externalAuthPath);
      await expect(readFile(fixture.externalAuthPath, 'utf8')).resolves.toBe(
        originalContents,
      );
    },
  );

  it.each(['api-key', 'oauth', 'logout'] as const)(
    'keeps project .ensemble/config.yaml unchanged when user auth is hard-linked to it during %s',
    async (operation) => {
      const fixture = await createAuthFileFixture(`pi-auth-project-config-hardlink-${operation}-`);
      const projectConfigPath = join(dirname(fixture.projectDir), 'config.yaml');
      const originalProjectConfig =
        '{"conductor":{"backend":"cursor"},"projectMarker":"project-owned"}\n';
      await writeFile(projectConfigPath, originalProjectConfig);
      await link(projectConfigPath, fixture.userAuthPath);
      const originalProjectFile = await stat(projectConfigPath);
      expect((await stat(fixture.userAuthPath)).nlink).toBe(2);

      const assertProjectFileDetached = async () => {
        const [userFile, projectFile] = await Promise.all([
          stat(fixture.userAuthPath),
          stat(projectConfigPath),
        ]);
        expectSeparatedAuthInodes(userFile, projectFile, originalProjectFile.ino);
        await expect(readFile(projectConfigPath, 'utf8')).resolves.toBe(originalProjectConfig);
      };
      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockImplementation(assertProjectFileDetached);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockImplementation(assertProjectFileDetached);

      await expect(performAuthWriteOperation(operation, fixture)).resolves.toBeDefined();

      expect(oauthLogin).toHaveBeenCalledTimes(operation === 'oauth' ? 1 : 0);
      expect(logout).toHaveBeenCalledTimes(operation === 'logout' ? 1 : 0);
      await assertProjectFileDetached();
      if (operation === 'api-key') {
        expect(JSON.parse(await readFile(fixture.userAuthPath, 'utf8'))).toMatchObject({
          openai: { type: 'api_key', key: 'case-alias-api-key' },
        });
      }
    },
  );

  it.each(['api-key', 'oauth', 'logout'] as const)(
    'protects project .ensemble from a case-only user auth root alias during %s',
    async (operation) => {
      const fixture = await createAuthFileFixture(`pi-auth-project-ensemble-case-alias-${operation}-`);
      const projectEnsembleDir = dirname(fixture.projectDir);
      const projectConfigPath = join(projectEnsembleDir, 'config.yaml');
      const agentDir = join(fixture.cwd, '.Ensemble', 'user-pi');
      const userAuthPath = join(agentDir, 'auth.json');
      const originalProjectConfig = '{"conductor":{"backend":"cursor"}}\n';
      await writeFile(projectConfigPath, originalProjectConfig);

      const caseInsensitiveVolume = await directoryPathIsCaseInsensitive(projectEnsembleDir);
      const oauthLogin = vi.spyOn(ModelRuntime.prototype, 'login').mockResolvedValue(undefined);
      const logout = vi.spyOn(ModelRuntime.prototype, 'logout').mockResolvedValue(undefined);

      if (caseInsensitiveVolume) {
        await expect(
          performAuthWriteOperation(operation, {
            cwd: fixture.cwd,
            agentDir,
            projectDir: fixture.projectDir,
          }),
        ).rejects.toThrow(
          /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
        );
        expect(oauthLogin).not.toHaveBeenCalled();
        expect(logout).not.toHaveBeenCalled();
        await expect(stat(userAuthPath)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(projectConfigPath, 'utf8')).resolves.toBe(originalProjectConfig);
        return;
      }

      await expect(
        performAuthWriteOperation(operation, {
          cwd: fixture.cwd,
          agentDir,
          projectDir: fixture.projectDir,
        }),
      ).resolves.toBeDefined();
      await expect(stat(userAuthPath)).resolves.toBeDefined();
      await expect(readFile(projectConfigPath, 'utf8')).resolves.toBe(originalProjectConfig);
      expect(oauthLogin).toHaveBeenCalledTimes(operation === 'oauth' ? 1 : 0);
      expect(logout).toHaveBeenCalledTimes(operation === 'logout' ? 1 : 0);
    },
  );

  it.each(['api-key', 'oauth', 'logout'] as const)(
    'refuses a project-resident auth.json path that symlinks outward for %s',
    async (operation) => {
      const baseDir = await mkdtemp(join(tmpdir(), `pi-auth-project-outward-${operation}-`));
      const cwd = join(baseDir, 'project');
      const projectDir = join(cwd, '.ensemble', 'pi');
      const agentDir = join(projectDir, 'user');
      const externalAuthPath = join(baseDir, 'external', 'auth.json');
      const userAuthPath = join(agentDir, 'auth.json');
      const originalAuth = '{"openai":{"type":"api_key","key":"external-secret"}}\n';
      await mkdir(agentDir, { recursive: true });
      await mkdir(join(baseDir, 'external'), { recursive: true });
      await writeFile(externalAuthPath, originalAuth);
      await symlink(externalAuthPath, userAuthPath);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockResolvedValue(undefined);

      await expect(
        performAuthWriteOperation(operation, { cwd, agentDir, projectDir }),
      ).rejects.toThrow(
        /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
      );

      expect(oauthLogin).not.toHaveBeenCalled();
      expect(logout).not.toHaveBeenCalled();
      expect(await readlink(userAuthPath)).toBe(externalAuthPath);
      await expect(readFile(externalAuthPath, 'utf8')).resolves.toBe(originalAuth);
    },
  );

  it('preserves an external auth.json symlink during API-key login', async () => {
    const fixture = await createAuthFileFixture('pi-auth-external-symlink-api-');
    const projectAuth = '{"project-marker":"leave untouched"}\n';
    const originalExternalAuth = '{"existing":{"type":"api_key","key":"old-secret"}}\n';
    await writeFile(fixture.projectAuthPath, projectAuth);
    await writeFile(fixture.externalAuthPath, originalExternalAuth);
    await chmod(fixture.externalAuthPath, 0o644);
    await symlink(fixture.externalAuthPath, fixture.userAuthPath);

    await expect(
      loginPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        apiKey: 'new-user-secret',
      }),
    ).resolves.toMatchObject({ method: 'api_key', authPath: fixture.userAuthPath });

    expect(JSON.parse(await readFile(fixture.externalAuthPath, 'utf8'))).toMatchObject({
      existing: { type: 'api_key', key: 'old-secret' },
      openai: { type: 'api_key', key: 'new-user-secret' },
    });
    expect((await lstat(fixture.userAuthPath)).isSymbolicLink()).toBe(true);
    expect(await readlink(fixture.userAuthPath)).toBe(fixture.externalAuthPath);
    await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
    await expectPosixPrivateAuthMode(fixture.externalAuthPath);
  });

  it('preserves and secures an external auth.json symlink before OAuth login', async () => {
    const fixture = await createAuthFileFixture('pi-auth-external-symlink-oauth-');
    const projectAuth = '{"project-marker":"leave untouched"}\n';
    const originalExternalAuth = '{"existing":{"type":"api_key","key":"old-secret"}}\n';
    const oauthAuth = JSON.stringify({
      openai: { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 123 },
    });
    await writeFile(fixture.projectAuthPath, projectAuth);
    await writeFile(fixture.externalAuthPath, originalExternalAuth);
    await chmod(fixture.externalAuthPath, 0o644);
    await symlink(fixture.externalAuthPath, fixture.userAuthPath);

    const runtimeAuthPaths: string[] = [];
    const originalCreate = ModelRuntime.create.bind(ModelRuntime);
    vi.spyOn(ModelRuntime, 'create').mockImplementation(async (options) => {
      runtimeAuthPaths.push(options?.authPath ?? '');
      return originalCreate(options);
    });
    const oauthLogin = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async () => {
        const runtimeAuthPath = runtimeAuthPaths.at(-1);
        expect(runtimeAuthPath).toBe(await realpath(fixture.externalAuthPath));
        await expectPosixPrivateAuthMode(fixture.externalAuthPath);
        await writeFile(runtimeAuthPath!, `${oauthAuth}\n`);
      });

    await expect(
      loginPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: createOAuthCallbacks(),
      }),
    ).resolves.toMatchObject({ method: 'oauth', authPath: fixture.userAuthPath });

    expect(oauthLogin).toHaveBeenCalledOnce();
    expect(runtimeAuthPaths.filter(Boolean)).toEqual([await realpath(fixture.externalAuthPath)]);
    expect(JSON.parse(await readFile(fixture.externalAuthPath, 'utf8'))).toMatchObject({
      openai: { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 123 },
    });
    expect((await lstat(fixture.userAuthPath)).isSymbolicLink()).toBe(true);
    expect(await readlink(fixture.userAuthPath)).toBe(fixture.externalAuthPath);
    await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
    await expectPosixPrivateAuthMode(fixture.externalAuthPath);
  });

  it('preserves an external auth.json symlink during logout', async () => {
    const fixture = await createAuthFileFixture('pi-auth-external-symlink-logout-');
    const projectAuth = '{"project-marker":"leave untouched"}\n';
    const originalExternalAuth = JSON.stringify({
      openai: { type: 'api_key', key: 'user-secret' },
      other: { type: 'api_key', key: 'other-secret' },
    });
    await writeFile(fixture.projectAuthPath, projectAuth);
    await writeFile(fixture.externalAuthPath, `${originalExternalAuth}\n`);
    await symlink(fixture.externalAuthPath, fixture.userAuthPath);

    await expect(
      logoutPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
      }),
    ).resolves.toMatchObject({ authPath: fixture.userAuthPath, provider: 'openai' });

    expect(JSON.parse(await readFile(fixture.externalAuthPath, 'utf8'))).toEqual({
      other: { type: 'api_key', key: 'other-secret' },
    });
    expect((await lstat(fixture.userAuthPath)).isSymbolicLink()).toBe(true);
    expect(await readlink(fixture.userAuthPath)).toBe(fixture.externalAuthPath);
    await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
    await expectPosixPrivateAuthMode(fixture.externalAuthPath);
  });

  it('refuses a user auth path inside the project resource root before creating it', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-root-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const agentDir = join(projectDir, 'user');
    await mkdir(projectDir, { recursive: true });

    await expect(
      loginPiConductor({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        apiKey: 'new-user-secret',
      }),
    ).rejects.toThrow(
      /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
    );

    await expect(stat(agentDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(projectDir, 'auth.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it.each(['api-key', 'oauth', 'logout'] as const)(
    'protects a missing project Pi root against a case-only user path alias during %s',
    async (operation) => {
      const cwd = await mkdtemp(join(tmpdir(), `pi-auth-case-alias-${operation}-`));
      const projectParent = join(cwd, 'project-resources');
      const projectDir = join(projectParent, 'pi');
      const agentDir = join(projectParent, 'Pi');
      await mkdir(projectParent, { recursive: true });
      const caseInsensitiveVolume = await directoryPathIsCaseInsensitive(projectParent);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockResolvedValue(undefined);

      if (caseInsensitiveVolume) {
        await expect(
          performAuthWriteOperation(operation, { cwd, agentDir, projectDir }),
        ).rejects.toThrow(
          /configured path or a symlink target enters the project Pi resource root or project \.ensemble layer/i,
        );
        expect(oauthLogin).not.toHaveBeenCalled();
        expect(logout).not.toHaveBeenCalled();
        await expect(stat(agentDir)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(stat(projectDir)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(stat(join(projectDir, 'auth.json'))).rejects.toMatchObject({
          code: 'ENOENT',
        });
        return;
      }

      const result = await performAuthWriteOperation(operation, { cwd, agentDir, projectDir });
      if (operation === 'api-key') expect(result).toMatchObject({ method: 'api_key' });
      if (operation === 'oauth') expect(result).toMatchObject({ method: 'oauth' });
      if (operation === 'logout') expect(result).toMatchObject({ provider: 'openai' });
      if (operation === 'oauth') expect(oauthLogin).toHaveBeenCalledOnce();
      if (operation === 'logout') expect(logout).toHaveBeenCalledOnce();
      await expect(stat(join(agentDir, 'auth.json'))).resolves.toBeDefined();
      await expect(stat(projectDir)).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  it('stores an explicitly selected API key for an OAuth-capable provider', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-openai-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-openai-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'openai', defaultModel: 'gpt-6.1-sol' }),
    );

    const options = {
      cwd,
      pi: { agentDir, projectDir },
      provider: 'openai',
      modelId: 'gpt-6.1-sol',
    };
    await expect(isPiConductorOAuthProvider(options)).resolves.toBe(true);

    const result = await loginPiConductor({
      ...options,
      apiKey: 'openai-user-secret',
    });

    expect(result).toMatchObject({
      backend: 'pi',
      provider: 'openai',
      method: 'api_key',
      authPath: join(agentDir, 'auth.json'),
    });
    await expect(readFile(join(agentDir, 'auth.json'), 'utf8')).resolves.toContain(
      'openai-user-secret',
    );
    await expectPosixPrivateAuthMode(join(agentDir, 'auth.json'));
    await expect(readFile(join(projectDir, 'auth.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('keeps project auth above the user Pi runtime while resolving user auth dynamically', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'anthropic' }),
    );
    await writeFile(
      join(projectDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'project-key' } }),
    );

    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'user-key' } }),
    );
    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
    });

    const context = await createPiConductorAuthContext({
      cwd,
      pi: { agentDir, projectDir },
    }, resources);
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'anthropic',
      }),
    ).resolves.toBe('project-key');

    await writeFile(
      join(projectDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: '!printf project-command-key' } }),
    );
    const commandResources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
    });
    const commandContext = await createPiConductorAuthContext(
      { cwd, pi: { agentDir, projectDir } },
      commandResources,
    );
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: commandContext.modelRuntime,
        resources: commandResources,
        provider: 'anthropic',
      }),
    ).resolves.toBe('project-command-key');
    await expect(commandContext.modelRuntime.getAuth('anthropic')).resolves.toMatchObject({
      auth: { apiKey: 'project-command-key' },
    });

    await writeFile(join(projectDir, 'auth.json'), JSON.stringify({}));
    const userOnlyResources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
    });
    const userOnlyContext = await createPiConductorAuthContext({
      cwd,
      pi: { agentDir, projectDir },
    }, userOnlyResources);
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: userOnlyContext.modelRuntime,
        resources: userOnlyResources,
        provider: 'anthropic',
      }),
    ).resolves.toBe('user-key');
  });

  it('provides a persistent device ID to Pi OAuth login', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const deviceIds: string[] = [];
    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async (_provider, _method, _interaction, loginOptions) => {
        if (!loginOptions?.getDeviceId) {
          throw new Error('OAuth login did not receive getDeviceId');
        }
        deviceIds.push(await loginOptions.getDeviceId());
      });
    const callbacks = {
      onAuth: vi.fn(),
      onDeviceCode: vi.fn(),
      onPrompt: vi.fn().mockResolvedValue('answer'),
      onSelect: vi.fn().mockResolvedValue('option'),
    };

    const options = {
      cwd,
      pi: { agentDir },
      provider: 'openai',
      oauthCallbacks: callbacks,
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(loginPiConductor(options)).resolves.toMatchObject({
        backend: 'pi',
        provider: 'openai',
        method: 'oauth',
      });
    }

    expect(login).toHaveBeenCalledTimes(2);
    expect(login).toHaveBeenCalledWith(
      'openai',
      'oauth',
      expect.objectContaining({ prompt: expect.any(Function), notify: expect.any(Function) }),
      expect.objectContaining({ getDeviceId: expect.any(Function) }),
    );
    expect(deviceIds).toHaveLength(2);
    expect(deviceIds[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(deviceIds[1]).toBe(deviceIds[0]);
    const settings = JSON.parse(
      await readFile(join(agentDir, 'settings.json'), 'utf8'),
    ) as { deviceId?: string };
    expect(settings.deviceId).toBe(deviceIds[0]);
  });

  it('bridges Pi OAuth URL, device-code, manual-code, secret, and selection prompts', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-interaction-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-interaction-user-'));
    const manualCodeSignal = new AbortController().signal;
    const secretSignal = new AbortController().signal;
    const selectSignal = new AbortController().signal;
    const promptResponses: unknown[] = [];
    const callbacks: PiConductorOAuthLoginCallbacks = {
      onAuth: vi.fn(),
      onDeviceCode: vi.fn(),
      onProgress: vi.fn(),
      onManualCodeInput: vi.fn().mockResolvedValue('pasted-authorization-code'),
      onPrompt: vi.fn().mockResolvedValue('provider-secret'),
      onSelect: vi.fn().mockResolvedValue('chatgpt'),
    };
    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async (_provider, _method, interaction) => {
        interaction.notify({
          type: 'auth_url',
          url: 'https://auth.example.test/authorize?state=copyable',
          instructions: 'Open this URL on a device with a browser.',
        });
        interaction.notify({
          type: 'device_code',
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://auth.example.test/device',
          intervalSeconds: 5,
          expiresInSeconds: 300,
        });
        interaction.notify({ type: 'progress', message: 'Waiting for authorization.' });

        promptResponses.push(
          await interaction.prompt({
            type: 'manual_code',
            message: 'Paste the authorization code',
            placeholder: 'authorization code',
            signal: manualCodeSignal,
          }),
          await interaction.prompt({
            type: 'secret',
            message: 'Enter provider secret',
            placeholder: 'secret',
            signal: secretSignal,
          }),
          await interaction.prompt({
            type: 'select',
            message: 'Choose a login method',
            options: [
              { id: 'chatgpt', label: 'ChatGPT account' },
              { id: 'api-key', label: 'API key' },
            ],
            signal: selectSignal,
          }),
        );
      });

    await expect(
      loginPiConductor({
        cwd,
        pi: { agentDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: callbacks,
      }),
    ).resolves.toMatchObject({
      backend: 'pi',
      provider: 'openai',
      method: 'oauth',
    });

    expect(callbacks.onAuth).toHaveBeenCalledWith({
      url: 'https://auth.example.test/authorize?state=copyable',
      instructions: 'Open this URL on a device with a browser.',
    });
    expect(callbacks.onDeviceCode).toHaveBeenCalledWith({
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://auth.example.test/device',
      intervalSeconds: 5,
      expiresInSeconds: 300,
    });
    expect(callbacks.onProgress).toHaveBeenCalledWith('Waiting for authorization.');
    expect(callbacks.onManualCodeInput).toHaveBeenCalledWith({
      message: 'Paste the authorization code',
      placeholder: 'authorization code',
      signal: manualCodeSignal,
    });
    expect(callbacks.onPrompt).toHaveBeenCalledWith({
      type: 'secret',
      message: 'Enter provider secret',
      placeholder: 'secret',
      signal: secretSignal,
    });
    expect(callbacks.onSelect).toHaveBeenCalledWith({
      message: 'Choose a login method',
      options: [
        { id: 'chatgpt', label: 'ChatGPT account' },
        { id: 'api-key', label: 'API key' },
      ],
      signal: selectSignal,
    });
    expect(promptResponses).toEqual([
      'pasted-authorization-code',
      'provider-secret',
      'chatgpt',
    ]);
    expect(login).toHaveBeenCalledOnce();
  });

  it('reuses the persisted device ID across concurrent OpenAI OAuth logins', async () => {
    const fixture = await createAuthFileFixture(
      'pi-auth-concurrent-device-id-',
    );
    const deviceIds: string[] = [];
    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async (_provider, _method, _interaction, loginOptions) => {
        const deviceId = loginOptions?.getDeviceId?.();
        if (!deviceId) throw new Error('OAuth login did not receive getDeviceId');
        deviceIds.push(deviceId);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const options = {
      cwd: fixture.cwd,
      pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
      provider: 'openai',
      modelId: 'gpt-6.1-sol',
      oauthCallbacks: createOAuthCallbacks(),
    };

    const results = await Promise.all([
      loginPiConductor(options),
      loginPiConductor(options),
    ]);
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toMatchObject({ method: 'oauth', provider: 'openai' });
    }
    expect(deviceIds).toHaveLength(2);
    expect(deviceIds[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(deviceIds[1]).toBe(deviceIds[0]);

    await expect(loginPiConductor(options)).resolves.toMatchObject({
      method: 'oauth',
      provider: 'openai',
    });
    expect(deviceIds[2]).toBe(deviceIds[0]);
    const settings = JSON.parse(
      await readFile(join(fixture.agentDir, 'settings.json'), 'utf8'),
    ) as { deviceId?: string };
    expect(settings.deviceId).toBe(deviceIds[0]);
  });

  it.skipIf(process.platform === 'win32')(
    'preserves read-only user settings during Anthropic OAuth',
    async () => {
      const fixture = await createAuthFileFixture(
        'pi-auth-anthropic-readonly-settings-',
      );
      const userSettingsPath = join(fixture.agentDir, 'settings.json');
      const externalSettingsPath = join(
        dirname(fixture.externalAuthPath),
        'settings.json',
      );
      const originalSettings = '{"custom":"keep"}\n';
      await writeFile(externalSettingsPath, originalSettings);
      await chmod(externalSettingsPath, 0o400);
      await symlink(externalSettingsPath, userSettingsPath);

      const createSettingsManager = vi.spyOn(SettingsManager, 'create');
      const getOrCreateDeviceId = vi.spyOn(
        SettingsManager.prototype,
        'getOrCreateDeviceId',
      );
      const login = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);

      await expect(
        loginPiConductor({
          cwd: fixture.cwd,
          pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
          provider: 'anthropic',
          oauthCallbacks: createOAuthCallbacks(),
        }),
      ).resolves.toMatchObject({
        backend: 'pi',
        provider: 'anthropic',
        method: 'oauth',
      });

      expect(login).toHaveBeenCalledOnce();
      expect(login.mock.calls[0]?.[3]?.getDeviceId).toBeUndefined();
      expect(createSettingsManager).not.toHaveBeenCalled();
      expect(getOrCreateDeviceId).not.toHaveBeenCalled();
      expect((await lstat(userSettingsPath)).isSymbolicLink()).toBe(true);
      expect(await readlink(userSettingsPath)).toBe(externalSettingsPath);
      expect((await stat(externalSettingsPath)).mode & 0o777).toBe(0o400);
      await expect(readFile(externalSettingsPath, 'utf8')).resolves.toBe(
        originalSettings,
      );
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'does not report OAuth login success when saving the device ID fails',
    async () => {
      const fixture = await createAuthFileFixture('pi-auth-device-id-save-failure-');
      const userSettingsPath = join(fixture.agentDir, 'settings.json');
      const originalSettings = JSON.stringify({
        defaultProvider: 'openai',
        defaultModel: 'gpt-6.1-sol',
      }, null, 2) + '\n';
      await writeFile(userSettingsPath, originalSettings);
      await chmod(userSettingsPath, 0o600);

      const originalGetOrCreateDeviceId =
        SettingsManager.prototype.getOrCreateDeviceId;
      const failDeviceIdWrite = vi
        .spyOn(SettingsManager.prototype, 'getOrCreateDeviceId')
        .mockImplementation(function (this: SettingsManager) {
          // The OAuth path safety check has already run. Make the queued Pi write
          // fail so this exercises SettingsManager.flush()/drainErrors().
          chmodSync(userSettingsPath, 0o400);
          return originalGetOrCreateDeviceId.call(this);
        });
      const deviceIds: string[] = [];
      const login = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockImplementation(async (_provider, _method, _interaction, loginOptions) => {
          const getDeviceId = loginOptions?.getDeviceId;
          if (!getDeviceId) throw new Error('OAuth login did not receive getDeviceId');
          deviceIds.push(await getDeviceId());
        });
      const options = {
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: createOAuthCallbacks(),
      };

      try {
        await expect(loginPiConductor(options)).rejects.toThrow(
          /Failed to persist the Pi OAuth device ID.*login was not started/i,
        );
      } finally {
        await chmod(userSettingsPath, 0o600);
        failDeviceIdWrite.mockRestore();
      }

      expect(login).not.toHaveBeenCalled();
      expect(deviceIds).toEqual([]);
      await expect(readFile(userSettingsPath, 'utf8')).resolves.toBe(originalSettings);

      await expect(loginPiConductor(options)).resolves.toMatchObject({
        method: 'oauth',
        authPath: fixture.userAuthPath,
      });
      await expect(loginPiConductor(options)).resolves.toMatchObject({
        method: 'oauth',
        authPath: fixture.userAuthPath,
      });

      expect(login).toHaveBeenCalledTimes(2);
      expect(deviceIds).toHaveLength(2);
      expect(deviceIds[0]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(deviceIds[1]).toBe(deviceIds[0]);
      expect(JSON.parse(await readFile(userSettingsPath, 'utf8'))).toMatchObject({
        defaultProvider: 'openai',
        defaultModel: 'gpt-6.1-sol',
        deviceId: deviceIds[0],
      });
    },
  );

  it('preserves an independent external settings.json symlink during OAuth device-ID save', async () => {
    const fixture = await createAuthFileFixture('pi-auth-device-id-settings-external-link-');
    const userSettingsPath = join(fixture.agentDir, 'settings.json');
    const originalSettings =
      '{"apiKeys":{"openai":"existing-user-key"},"custom":"keep"}\n';
    await writeFile(fixture.externalAuthPath, originalSettings);
    await chmod(fixture.externalAuthPath, 0o644);
    await symlink(fixture.externalAuthPath, userSettingsPath);
    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async (_provider, _method, _interaction, loginOptions) => {
        expect(loginOptions?.getDeviceId?.()).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
      });

    await expect(
      loginPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: createOAuthCallbacks(),
      }),
    ).resolves.toMatchObject({ method: 'oauth', authPath: fixture.userAuthPath });

    expect(login).toHaveBeenCalledOnce();
    expect((await lstat(userSettingsPath)).isSymbolicLink()).toBe(true);
    expect(await readlink(userSettingsPath)).toBe(fixture.externalAuthPath);
    expect(JSON.parse(await readFile(fixture.externalAuthPath, 'utf8'))).toMatchObject({
      apiKeys: { openai: 'existing-user-key' },
      custom: 'keep',
      deviceId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
    });
    await expectPosixPrivateAuthMode(fixture.externalAuthPath);
    await expect(readFile(fixture.projectAuthPath, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('does not replace a single-link settings.json for mode bits in the simulated Windows branch', async () => {
    const fixture = await createAuthFileFixture('pi-auth-device-id-settings-windows-mode-');
    const userSettingsPath = join(fixture.agentDir, 'settings.json');
    await writeFile(userSettingsPath, '{"custom":"keep"}\n');
    await chmod(userSettingsPath, 0o644);
    const originalSettings = await stat(userSettingsPath);
    let settingsInodeAtLogin: number | undefined;

    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async (_provider, _method, _interaction, loginOptions) => {
        settingsInodeAtLogin = (await stat(userSettingsPath)).ino;
        expect(loginOptions?.getDeviceId?.()).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
      });

    await withProcessPlatform('win32', async () => {
      await expect(
        loginPiConductor({
          cwd: fixture.cwd,
          pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
          provider: 'openai',
          modelId: 'gpt-6.1-sol',
          oauthCallbacks: createOAuthCallbacks(),
        }),
      ).resolves.toMatchObject({ method: 'oauth' });
    });

    expect(login).toHaveBeenCalledOnce();
    expectSameInodes(settingsInodeAtLogin, originalSettings.ino);
    expectSameInodes((await stat(userSettingsPath)).ino, originalSettings.ino);
    // This simulates only the process.platform branch; it does not test Windows ACL behavior.
  });

  it('separates a hard-linked user settings.json before OAuth writes the device ID', async () => {
    const fixture = await createAuthFileFixture('pi-auth-device-id-settings-hardlink-');
    const projectSettingsPath = join(fixture.projectDir, 'settings.json');
    const userSettingsPath = join(fixture.agentDir, 'settings.json');
    const originalProjectSettings =
      '{"defaultProvider":"openai","defaultModel":"gpt-6.1-sol","projectMarker":"owned"}\n';
    await writeFile(projectSettingsPath, originalProjectSettings);
    await link(projectSettingsPath, userSettingsPath);
    const originalProjectFile = await stat(projectSettingsPath);
    expect((await stat(userSettingsPath)).nlink).toBe(2);

    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async (_provider, _method, _interaction, loginOptions) => {
        const [userSettings, projectSettings] = await Promise.all([
          stat(userSettingsPath),
          stat(projectSettingsPath),
        ]);
        expect(userSettings.nlink).toBe(1);
        expect(projectSettings.nlink).toBe(1);
        expectDifferentInodes(userSettings.ino, projectSettings.ino);
        expectDifferentInodes(userSettings.ino, originalProjectFile.ino);
        expect(projectSettings.ino).toBe(originalProjectFile.ino);
        expect(await readFile(projectSettingsPath, 'utf8')).toBe(
          originalProjectSettings,
        );
        const deviceId = loginOptions?.getDeviceId?.();
        expect(deviceId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
      });

    await expect(
      loginPiConductor({
        cwd: fixture.cwd,
        pi: { agentDir: fixture.agentDir, projectDir: fixture.projectDir },
        provider: 'openai',
        modelId: 'gpt-6.1-sol',
        oauthCallbacks: createOAuthCallbacks(),
      }),
    ).resolves.toMatchObject({ method: 'oauth', authPath: fixture.userAuthPath });

    expect(login).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(userSettingsPath, 'utf8'))).toMatchObject({
      deviceId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
      projectMarker: 'owned',
    });
    await expect(readFile(projectSettingsPath, 'utf8')).resolves.toBe(
      originalProjectSettings,
    );
  });

  it('applies platform-appropriate protection before Pi OAuth can write credentials', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-oauth-permissions-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-oauth-permissions-user-'));
    const authPath = join(agentDir, 'auth.json');
    const originalAuth = JSON.stringify({
      openai: { type: 'api_key', key: 'existing-secret' },
    });
    await writeFile(authPath, originalAuth);
    await chmod(authPath, 0o644);
    const originalAuthFile = await stat(authPath);
    let modeAtLogin: number | undefined;
    let inodeAtLogin: number | undefined;
    const login = vi
      .spyOn(ModelRuntime.prototype, 'login')
      .mockImplementation(async () => {
        const authFile = await stat(authPath);
        modeAtLogin = authFile.mode & 0o777;
        inodeAtLogin = authFile.ino;
      });
    const callbacks = {
      onAuth: vi.fn(),
      onDeviceCode: vi.fn(),
      onPrompt: vi.fn().mockResolvedValue('answer'),
      onSelect: vi.fn().mockResolvedValue('option'),
    };

    await expect(
      loginPiConductor({
        cwd,
        pi: { agentDir },
        provider: 'openai',
        oauthCallbacks: callbacks,
      }),
    ).resolves.toMatchObject({ provider: 'openai', method: 'oauth' });

    if (process.platform === 'win32') {
      expectSameInodes(inodeAtLogin, originalAuthFile.ino);
    } else {
      expect(modeAtLogin).toBe(0o600);
      expectDifferentInodes(inodeAtLogin, originalAuthFile.ino);
    }
    await expectPosixPrivateAuthMode(authPath);
    expect(await readFile(authPath, 'utf8')).toBe(originalAuth);
  });

  it.each(['oauth', 'logout'] as const)(
    'does not replace an ordinary auth.json for Windows mode bits during %s',
    async (operation) => {
      const fixture = await createAuthFileFixture(`pi-auth-win32-mode-${operation}-`);
      const originalAuth = JSON.stringify({
        openai: { type: 'api_key', key: 'existing-secret' },
      });
      await writeFile(fixture.userAuthPath, originalAuth);
      await chmod(fixture.userAuthPath, 0o666);
      const originalAuthFile = await stat(fixture.userAuthPath);
      expect(originalAuthFile.mode & 0o777).not.toBe(0o600);

      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockResolvedValue(undefined);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockResolvedValue(undefined);

      await withProcessPlatform('win32', async () => {
        await performAuthWriteOperation(operation, fixture);
      });

      const authFileAfter = await stat(fixture.userAuthPath);
      expectSameInodes(authFileAfter.ino, originalAuthFile.ino);
      expect(authFileAfter.nlink).toBe(1);
      expect(authFileAfter.mode & 0o777).toBe(originalAuthFile.mode & 0o777);
      expect(await readFile(fixture.userAuthPath, 'utf8')).toBe(originalAuth);
      if (operation === 'oauth') expect(oauthLogin).toHaveBeenCalledOnce();
      else expect(logout).toHaveBeenCalledOnce();
    },
  );

  it.each(['oauth', 'logout'] as const)(
    'still separates a project hardlink before Windows-mode %s',
    async (operation) => {
      const fixture = await createAuthFileFixture(`pi-auth-win32-hardlink-${operation}-`);
      const projectAuth = JSON.stringify({
        openai: { type: 'api_key', key: 'shared-project-secret' },
      }) + '\n';
      await writeFile(fixture.projectAuthPath, projectAuth);
      await link(fixture.projectAuthPath, fixture.userAuthPath);
      await chmod(fixture.userAuthPath, 0o666);
      const originalUserFile = await stat(fixture.userAuthPath);
      const assertSeparated = async () => {
        const [userFile, projectFile] = await Promise.all([
          stat(fixture.userAuthPath),
          stat(fixture.projectAuthPath),
        ]);
        expectSeparatedAuthInodes(userFile, projectFile, originalUserFile.ino);
      };
      const oauthLogin = vi
        .spyOn(ModelRuntime.prototype, 'login')
        .mockImplementation(assertSeparated);
      const logout = vi
        .spyOn(ModelRuntime.prototype, 'logout')
        .mockImplementation(assertSeparated);

      await withProcessPlatform('win32', async () => {
        await performAuthWriteOperation(operation, fixture);
      });

      const [userFile, projectFile] = await Promise.all([
        stat(fixture.userAuthPath),
        stat(fixture.projectAuthPath),
      ]);
      expectSeparatedAuthInodes(userFile, projectFile, originalUserFile.ino);
      expect(await readFile(fixture.userAuthPath, 'utf8')).toBe(projectAuth);
      await expect(readFile(fixture.projectAuthPath, 'utf8')).resolves.toBe(projectAuth);
      if (operation === 'oauth') expect(oauthLogin).toHaveBeenCalledOnce();
      else expect(logout).toHaveBeenCalledOnce();
      await expectPosixPrivateAuthMode(fixture.userAuthPath);
    },
  );

  it('asks the Pi runtime for the key at request time so OAuth refresh can take effect', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
    });
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'initial-key' } }),
    );
    const context = await createPiConductorAuthContext({
      cwd,
      pi: { agentDir, projectDir },
    }, resources);

    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'anthropic',
      }),
    ).resolves.toBe('initial-key');
  });

  it('rejects project OAuth credentials instead of sending an unrefreshable access token', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'auth.json'),
      JSON.stringify({
        anthropic: {
          type: 'oauth',
          access: 'stale-access-token',
          refresh: 'refresh-token',
          expires: 0,
        },
      }),
    );
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'user-key' } }),
    );
    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
    });

    const context = await createPiConductorAuthContext({
      cwd,
      pi: { agentDir, projectDir },
    }, resources);
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'anthropic',
      }),
    ).rejects.toThrow(/project .*OAuth.*ensemble auth login --provider anthropic/i);

    expect(
      await hasPiConductorAuth({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'anthropic',
      }),
    ).toBe(false);
    await expect(
      getPiConductorAuthStatus({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'anthropic',
      }),
    ).resolves.toMatchObject({
      providers: [
        {
          provider: 'anthropic',
          configured: false,
          source: 'project_oauth_unsupported',
        },
      ],
    });
  });

  it('resolves the configured provider and reports non-secret status', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-test' }),
    );
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'secret-value' } }),
    );

    await expect(
      resolvePiConductorProvider({ cwd, pi: { agentDir } }),
    ).resolves.toBe('anthropic');

    const status = await getPiConductorAuthStatus({ cwd, pi: { agentDir } });
    expect(status.providers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        provider: 'anthropic',
        configured: true,
        source: 'stored',
        mode: 'api_key',
        modelDefinitionPresent: true,
      }),
      expect.objectContaining({ provider: 'openai' }),
    ]));
    expect(JSON.stringify(status)).not.toContain('secret-value');

    await expect(
      logoutPiConductor({ cwd, pi: { agentDir }, provider: 'anthropic' }),
    ).resolves.toMatchObject({ provider: 'anthropic', backend: 'pi' });
    await expect(readFile(join(agentDir, 'auth.json'), 'utf8')).resolves.not.toContain(
      'secret-value',
    );
  });

  it('lists all sources and retains a selected provider absent from the other sources', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-list-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-list-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, 'settings.json'), JSON.stringify({
      defaultProvider: 'missing-selected',
      apiKeys: { 'z-fixture': '!printf secret-command', 'a-fixture': 'secret-key' },
    }));
    const options = { cwd, pi: { agentDir, projectDir }, env: {}, projectTrusted: true };
    const status = await getPiConductorAuthStatus(options);
    expect(status.providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'missing-selected', configured: false, modelDefinitionPresent: false }),
      expect.objectContaining({ provider: 'a-fixture', configured: true, modelDefinitionPresent: false }),
      expect.objectContaining({ provider: 'z-fixture', configured: true, mode: 'command', modelDefinitionPresent: false }),
      expect.objectContaining({ provider: 'anthropic', modelDefinitionPresent: true }),
    ]));
    const configured = status.providers.filter((p) => p.configured);
    const unconfigured = status.providers.filter((p) => !p.configured);
    expect(status.providers).toEqual([...configured, ...unconfigured]);
    for (const group of [configured, unconfigured]) {
      expect(group.map((p) => p.provider)).toEqual(group.map((p) => p.provider).sort((a, b) => a.localeCompare(b)));
    }
    expect(JSON.stringify(status)).not.toContain('secret-command');
    expect(JSON.stringify(status)).not.toContain('secret-key');
    const explicit = await getPiConductorAuthStatus({ ...options, provider: 'missing-selected' });
    expect(explicit.providers).toEqual([expect.objectContaining({
      provider: 'missing-selected', configured: false, modelDefinitionPresent: false,
    })]);
    const modelSelection = await getPiConductorAuthStatus({ ...options, modelId: 'missing-model-provider/unknown-model' });
    expect(modelSelection.providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'missing-model-provider', configured: false, modelDefinitionPresent: false }),
      expect.objectContaining({ provider: 'anthropic', modelDefinitionPresent: true }),
    ]));
  });

  it('checks readiness only for the provider selected by default settings', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-test' }),
    );
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ openai: { type: 'api_key', key: 'openai-key' } }),
    );

    const options = { cwd, pi: { agentDir, projectDir } };
    expect(await hasPiConductorAuth(options)).toBe(false);

    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'anthropic-key' } }),
    );
    expect(await hasPiConductorAuth(options)).toBe(true);

    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'openai/gpt-test' }),
    );
    await writeFile(
      join(agentDir, 'auth.json'),
      JSON.stringify({ openai: { type: 'api_key', key: 'openai-key' } }),
    );
    expect(await hasPiConductorAuth(options)).toBe(true);
  });

  it('answers boolean from the asynchronous guard even when handwritten models.json is malformed', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-test' }),
    );
    // baseUrl must be a string and models must carry an id: both malformed.
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, 'models.json'),
      JSON.stringify({ providers: { anthropic: { baseUrl: 42, models: [{ name: 'no-id' }] } } }),
    );
    const options = { cwd, pi: { agentDir, projectDir } };
    await expect(hasPiConductorAuth(options)).resolves.toBe(false);
  });

  it('lists authenticated custom project models and gives a Pi-specific empty hint', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          local: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            apiKey: '$LOCAL_MODEL_KEY',
            models: [{ id: 'review-model', name: 'Review model' }],
          },
        },
      }),
    );

    await expect(
      listPiConductorModels({
        cwd,
        home: await mkdtemp(join(tmpdir(), 'pi-auth-home-')),
        pi: { agentDir, projectDir },
        provider: 'local',
        env: { LOCAL_MODEL_KEY: 'local-key' },
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'local/review-model',
        provider: 'local',
        displayName: 'Review model',
      }),
    ]);

    await expect(
      listPiConductorModels({
        cwd,
        home: await mkdtemp(join(tmpdir(), 'pi-auth-home-')),
        pi: { agentDir, projectDir },
        modelId: 'local/review-model',
        env: { LOCAL_MODEL_KEY: 'local-key' },
      }),
    ).resolves.toEqual([
      expect.objectContaining({ id: 'local/review-model', provider: 'local' }),
    ]);

    await writeFile(
      join(projectDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api_key', key: 'project-key' } }),
    );
    expect(
      await hasPiConductorAuth({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'anthropic',
      }),
    ).toBe(true);
    await expect(
      listPiConductorModels({
        cwd,
        home: await mkdtemp(join(tmpdir(), 'pi-auth-home-')),
        pi: { agentDir, projectDir },
        provider: 'anthropic',
        env: {},
      }),
    ).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'anthropic' }),
    ]));

    await expect(
      listPiConductorModels({
        cwd,
        home: await mkdtemp(join(tmpdir(), 'pi-auth-home-')),
        pi: { agentDir },
        provider: 'local',
        env: {},
      }),
    ).rejects.toThrow(/No authenticated Pi models.*ensemble auth login/);
  });

  it('resolves a custom models.json apiKey command through the Pi runtime', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture-model' }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            apiKey: '!printf command-key',
            models: [{ id: 'fixture-model', name: 'Fixture model' }],
          },
        },
      }),
    );

    const options = {
      cwd,
      pi: { agentDir, projectDir },
      env: {},
    };
    const resources = await loadPiResources(options);
    const context = await createPiConductorAuthContext(options, resources);

    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toBe('command-key');
    expect(await hasPiConductorAuth({ ...options, provider: 'fixture' })).toBe(true);
    expect(
      hasPiProviderAuth('fixture', context, resources, {}),
    ).toBe(true);
    await expect(
      listPiConductorModels({ ...options, provider: 'fixture' }),
    ).resolves.toEqual([
      expect.objectContaining({ id: 'fixture/fixture-model', provider: 'fixture' }),
    ]);
    const modelsStatus = await getPiConductorAuthStatus({
      ...options,
      provider: 'fixture',
    });
    expect(modelsStatus.providers).toEqual([
      expect.objectContaining({
        provider: 'fixture',
        source: 'models_json_command',
        mode: 'command',
        scope: 'project',
        configurationPath: join(projectDir, 'models.json'),
      }),
    ]);
    expect(JSON.stringify(modelsStatus)).not.toContain('!printf command-key');

    const settingsCommand = '!printf settings-command-sentinel';
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ apiKeys: { fixture: settingsCommand } }),
    );
    const settingsCommandStatus = await getPiConductorAuthStatus({
      ...options,
      provider: 'fixture',
    });
    expect(settingsCommandStatus.providers).toEqual([
      expect.objectContaining({
        provider: 'fixture',
        source: 'settings_json',
        mode: 'command',
        scope: 'user',
        configurationPath: join(agentDir, 'settings.json'),
      }),
    ]);
    expect(JSON.stringify(settingsCommandStatus)).not.toContain('!printf command-key');
    expect(JSON.stringify(settingsCommandStatus)).not.toContain(settingsCommand);
  });

  it('reports the apiKeys runtime source separately from a scalar command setting', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-runtime-source-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-runtime-source-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ apiKeys: { fixture: 'runtime-fixture-key' } }),
    );
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ apiKey: '!printf scalar-command-sentinel' }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'fixture-model' }],
          },
        },
      }),
    );

    const status = await getPiConductorAuthStatus({
      cwd,
      pi: { agentDir, projectDir },
      provider: 'fixture',
      env: {},
    });
    expect(status.providers).toEqual([
      expect.objectContaining({
        provider: 'fixture',
        source: 'runtime',
        mode: 'api_key',
        scope: 'user',
        configurationPath: join(agentDir, 'settings.json'),
        commandConfiguration: {
          source: 'settings_json',
          scope: 'project',
          path: join(projectDir, 'settings.json'),
          effective: false,
        },
      }),
    ]);
    expect(JSON.stringify(status)).not.toContain('runtime-fixture-key');
    expect(JSON.stringify(status)).not.toContain('scalar-command-sentinel');
  });

  it('resolves a settings.json apiKeys command through the Pi runtime', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'fixture',
        defaultModel: 'fixture-model',
        apiKeys: { fixture: '!printf settings-key' },
      }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'fixture-model', name: 'Fixture model' }],
          },
        },
      }),
    );

    const options = { cwd, pi: { agentDir, projectDir }, env: {} };
    const resources = await loadPiResources(options);
    const context = await createPiConductorAuthContext(options, resources);

    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toBe('settings-key');

    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'fixture',
        defaultModel: 'fixture-model',
        apiKey: '!printf settings-global-key',
      }),
    );
    const globalResources = await loadPiResources(options);
    const globalContext = await createPiConductorAuthContext(options, globalResources);
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: globalContext.modelRuntime,
        resources: globalResources,
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toBe('settings-global-key');
  });

  it('registers a user settings command without executing it or writing auth.json', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-registration-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-registration-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const command = '!printf fixture-command-key';
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture-model' }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'fixture-model', name: 'Fixture model' }],
          },
        },
      }),
    );

    const getAuth = vi.spyOn(ModelRuntime.prototype, 'getAuth');
    const result = await setPiConductorCommandAuth({
      cwd,
      pi: { agentDir, projectDir },
      provider: 'fixture',
      command,
      env: {},
    });

    expect(result).toMatchObject({
      backend: 'pi',
      provider: 'fixture',
      target: 'user',
      settingsPath: join(agentDir, 'settings.json'),
    });
    expect(JSON.parse(await readFile(join(agentDir, 'settings.json'), 'utf8'))).toEqual({
      apiKeys: { fixture: command },
    });
    await expect(readFile(join(agentDir, 'auth.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const status = await getPiConductorAuthStatus({
      cwd,
      pi: { agentDir, projectDir },
      provider: 'fixture',
      env: {},
    });
    expect(status.providers).toEqual([
      expect.objectContaining({
        provider: 'fixture',
        configured: true,
        source: 'settings_json',
        mode: 'command',
        scope: 'user',
        configurationPath: join(agentDir, 'settings.json'),
      }),
    ]);
    expect(JSON.stringify(status)).not.toContain(command);
    expect(getAuth).not.toHaveBeenCalled();
    getAuth.mockRestore();

    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
      env: {},
    });
    const context = await createPiConductorAuthContext(
      { cwd, pi: { agentDir, projectDir }, env: {} },
      resources,
    );
    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toBe('fixture-command-key');
    await expect(
      listPiConductorModels({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'fixture/fixture-model',
        provider: 'fixture',
      }),
    ]);
  });

  it('lists a settings command in auth status when no provider is selected by default', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-status-list-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-status-list-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const command = '!printf command-status-list-sentinel';
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ apiKeys: { fixture: command } }),
    );

    const status = await getPiConductorAuthStatus({
      cwd,
      pi: { agentDir, projectDir },
      env: {},
    });
    expect(status.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: 'fixture',
          configured: true,
          source: 'settings_json',
          mode: 'command',
          scope: 'user',
          configurationPath: join(agentDir, 'settings.json'),
        }),
      ]),
    );
    expect(JSON.stringify(status)).not.toContain(command);
  });

  it('clears only a command entry and leaves plain API keys and other providers intact', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-clear-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-clear-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const settingsPath = join(agentDir, 'settings.json');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify({
        apiKeys: {
          fixture: 'plain-key-sentinel',
          other: '!printf other-key',
        },
        custom: 'keep',
      }),
    );

    await expect(
      clearPiConductorCommandAuth({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toMatchObject({ cleared: false, target: 'user' });
    await expect(readFile(settingsPath, 'utf8')).resolves.toContain(
      'plain-key-sentinel',
    );

    await writeFile(
      settingsPath,
      JSON.stringify({
        apiKeys: {
          fixture: '!printf fixture-key',
          other: '!printf other-key',
        },
        custom: 'keep',
      }),
    );
    await expect(
      clearPiConductorCommandAuth({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'fixture',
        env: {},
      }),
    ).resolves.toMatchObject({ cleared: true, target: 'user' });
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({
      apiKeys: { other: '!printf other-key' },
      custom: 'keep',
    });
    await expect(readFile(join(agentDir, 'auth.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('writes command credentials to project settings only when explicitly targeted', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-project-target-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-project-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });

    await expect(
      setPiConductorCommandAuth({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'fixture',
        command: '!printf project-fixture-key',
        target: 'project',
        env: {},
      }),
    ).resolves.toMatchObject({
      target: 'project',
      settingsPath: join(projectDir, 'settings.json'),
    });
    expect(
      JSON.parse(await readFile(join(projectDir, 'settings.json'), 'utf8')),
    ).toEqual({ apiKeys: { fixture: '!printf project-fixture-key' } });
    const status = await getPiConductorAuthStatus({
      cwd,
      pi: { agentDir, projectDir },
      provider: 'fixture',
      env: {},
    });
    expect(status.providers).toEqual([
      expect.objectContaining({
        provider: 'fixture',
        source: 'settings_json',
        mode: 'command',
        scope: 'project',
        configurationPath: join(projectDir, 'settings.json'),
      }),
    ]);
    expect(JSON.stringify(status)).not.toContain('project-fixture-key');
    await expect(readFile(join(agentDir, 'settings.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('ignores untrusted project settings while registering a user command', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-untrusted-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, 'settings.json'), '{invalid');
    await expect(setPiConductorCommandAuth({ cwd, pi: { agentDir, projectDir }, provider: 'fixture', command: '!printf fixture', projectTrusted: false })).resolves.toMatchObject({ backend: 'pi' });
    expect(await readFile(join(projectDir, 'settings.json'), 'utf8')).toBe('{invalid');
  });

  it('refuses registration when a higher-priority scalar apiKey would shadow the command', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-scalar-conflict-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-scalar-conflict-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const scalarKey = 'scalar-key-must-not-be-overwritten';
    const projectSettingsPath = join(projectDir, 'settings.json');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      projectSettingsPath,
      JSON.stringify({ apiKey: scalarKey }),
    );

    await expect(
      setPiConductorCommandAuth({
        cwd,
        pi: { agentDir, projectDir },
        provider: 'fixture',
        command: '!printf fixture-command-key',
        env: {},
        projectTrusted: true,
      }),
    ).rejects.toThrow(
      'Pi settings apiKey takes precedence over apiKeys[provider]; remove or change the scalar setting before registering a provider command.',
    );
    expect(await readFile(projectSettingsPath, 'utf8')).toContain(scalarKey);
    await expect(readFile(join(agentDir, 'settings.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('reports a clear error when a Pi apiKey command cannot be resolved', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-project-'));
    setProjectTrust(cwd, true);
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            apiKey: "!sh -c 'exit 7'",
            models: [{ id: 'fixture-model' }],
          },
        },
      }),
    );

    const options = { cwd, pi: { agentDir, projectDir }, env: {} };
    const resources = await loadPiResources(options);
    const context = await createPiConductorAuthContext(options, resources);

    const error = await resolvePiConductorApiKey({
      modelRuntime: context.modelRuntime,
      resources,
      provider: 'fixture',
      env: {},
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
    );
    expect((error as Error).cause).toBeUndefined();
  });

  it('keeps command resolution errors free of command, cause, stdout, and stderr data', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-redaction-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-redaction-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const commandSentinel = 'COMMAND_SENTINEL_683';
    const causeSentinel = 'CAUSE_SENTINEL_683';
    const credentialSentinel = 'CREDENTIAL_SENTINEL_683';
    const stdoutSentinel = 'STDOUT_SENTINEL_683';
    const stderrSentinel = 'STDERR_SENTINEL_683';
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({
        apiKeys: { fixture: `!printf ${commandSentinel}` },
      }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'fixture-model' }],
          },
        },
      }),
    );

    const resources = await loadPiResources({
      cwd,
      pi: { agentDir, projectDir },
      env: {},
    });
    const context = await createPiConductorAuthContext(
      { cwd, pi: { agentDir, projectDir }, env: {} },
      resources,
    );
    const rawCause = Object.assign(new Error(causeSentinel), {
      cause: new Error('NESTED_CAUSE_SENTINEL_683'),
      credential: credentialSentinel,
      stdout: Buffer.from(stdoutSentinel),
      stderr: Buffer.from(stderrSentinel),
    });
    vi.spyOn(context.modelRuntime, 'getAuth').mockRejectedValue(rawCause);

    const caught = await resolvePiConductorApiKey({
      modelRuntime: context.modelRuntime,
      resources,
      provider: 'fixture',
      env: {},
    }).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(Error);
    const errorText = [
      (caught as Error).message,
      (caught as Error).stack,
      (caught as Error).cause,
      JSON.stringify(caught),
    ].join('\n');
    for (const sentinel of [
      commandSentinel,
      causeSentinel,
      credentialSentinel,
      'NESTED_CAUSE_SENTINEL_683',
      stdoutSentinel,
      stderrSentinel,
    ]) {
      expect(errorText).not.toContain(sentinel);
    }
    expect((caught as Error).message).toBe(
      'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
    );
    expect((caught as Error).cause).toBeUndefined();
  });

  it('does not report the raw command on a failed settings credential', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-command-safe-error-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-auth-command-safe-error-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    const commandSentinel = 'COMMAND_FAILURE_SENTINEL_683';
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ apiKeys: { fixture: `!sh -c '${commandSentinel}'` } }),
    );
    await writeFile(
      join(projectDir, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'fixture-model' }],
          },
        },
      }),
    );
    const options = { cwd, pi: { agentDir, projectDir }, env: {} };
    const resources = await loadPiResources(options);
    const context = await createPiConductorAuthContext(options, resources);

    await expect(
      resolvePiConductorApiKey({
        modelRuntime: context.modelRuntime,
        resources,
        provider: 'fixture',
        env: {},
      }),
    ).rejects.toThrow(
      'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
    );
  });
});

type AuthWriteOperation = 'api-key' | 'oauth' | 'logout';

interface AuthOperationPaths {
  cwd: string;
  agentDir: string;
  projectDir: string;
}

interface AuthFileFixture extends AuthOperationPaths {
  projectAuthPath: string;
  userAuthPath: string;
  externalAuthPath: string;
}

type ProjectDirectoryAliasKind =
  (typeof PROJECT_DIRECTORY_ALIAS_CASES)[number][1];

interface ProjectDirectoryAliasFixture extends AuthFileFixture {
  projectLinkPath: string;
}

function createOAuthCallbacks() {
  return {
    onAuth: vi.fn(),
    onDeviceCode: vi.fn(),
    onPrompt: vi.fn().mockResolvedValue('answer'),
    onSelect: vi.fn().mockResolvedValue('option'),
  };
}

async function performAuthWriteOperation(
  operation: AuthWriteOperation,
  paths: AuthOperationPaths,
): Promise<unknown> {
  const options = {
    cwd: paths.cwd,
    pi: { agentDir: paths.agentDir, projectDir: paths.projectDir },
    provider: 'openai',
    modelId: 'gpt-6.1-sol',
  };
  if (operation === 'api-key') {
    return loginPiConductor({ ...options, apiKey: 'case-alias-api-key' });
  }
  if (operation === 'oauth') {
    return loginPiConductor({ ...options, oauthCallbacks: createOAuthCallbacks() });
  }
  return logoutPiConductor(options);
}

async function createAuthFileFixture(prefix: string): Promise<AuthFileFixture> {
  const baseDir = await mkdtemp(join(tmpdir(), prefix));
  const cwd = join(baseDir, 'project');
  const agentDir = join(baseDir, 'user-pi');
  const projectDir = join(cwd, '.ensemble', 'pi');
  const projectAuthPath = join(projectDir, 'auth.json');
  const userAuthPath = join(agentDir, 'auth.json');
  const externalAuthPath = join(baseDir, 'external', 'auth.json');
  await Promise.all([
    mkdir(cwd, { recursive: true }),
    mkdir(agentDir, { recursive: true }),
    mkdir(projectDir, { recursive: true }),
    mkdir(dirname(externalAuthPath), { recursive: true }),
  ]);
  return {
    cwd,
    agentDir,
    projectDir,
    projectAuthPath,
    userAuthPath,
    externalAuthPath,
  };
}

async function createProjectDirectoryAliasFixture(
  prefix: string,
  projectRootKind: ProjectDirectoryAliasKind,
): Promise<ProjectDirectoryAliasFixture> {
  const fixture = await createAuthFileFixture(prefix);
  const projectDir =
    projectRootKind === 'project-pi'
      ? join(fixture.cwd, 'project-resources', 'pi')
      : fixture.projectDir;
  const projectLinkPath =
    projectRootKind === 'project-pi'
      ? join(projectDir, 'linked-resources')
      : join(dirname(projectDir), 'linked-resources');
  await mkdir(dirname(projectLinkPath), { recursive: true });
  return { ...fixture, projectDir, projectLinkPath };
}

async function directoryPathIsCaseInsensitive(directory: string): Promise<boolean> {
  const name = basename(directory);
  const alternateName = name.replace(/[a-z]/, (letter) => letter.toUpperCase());
  if (alternateName === name) return false;
  try {
    const [original, alternate] = await Promise.all([
      stat(directory),
      stat(join(dirname(directory), alternateName)),
    ]);
    return original.dev === alternate.dev && original.ino === alternate.ino;
  } catch {
    return false;
  }
}

function expectSeparatedAuthInodes(
  userFile: Awaited<ReturnType<typeof stat>>,
  projectFile: Awaited<ReturnType<typeof stat>>,
  originalInode: number,
): void {
  expect(userFile.nlink).toBe(1);
  expect(projectFile.nlink).toBe(1);
  expectDifferentInodes(userFile.ino, projectFile.ino);
  expectDifferentInodes(userFile.ino, originalInode);
  if (originalInode !== 0) expect(projectFile.ino).toBe(originalInode);
}

function expectDifferentInodes(first: number | undefined, second: number): void {
  if (first !== undefined && first !== 0 && second !== 0) {
    expect(first).not.toBe(second);
  }
}

function expectSameInodes(first: number | undefined, second: number): void {
  if (first !== undefined && first !== 0 && second !== 0) {
    expect(first).toBe(second);
  }
}

/** Simulate only the process.platform branch; this does not emulate Windows ACLs. */
async function withProcessPlatform<T>(
  platform: NodeJS.Platform,
  action: () => Promise<T>,
): Promise<T> {
  if (process.platform === platform) return action();
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!descriptor?.configurable) {
    throw new Error(`Cannot simulate process.platform=${platform} in this test process.`);
  }
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
  try {
    return await action();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
}

async function expectPosixPrivateAuthMode(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  expect((await stat(path)).mode & 0o777).toBe(0o600);
}

describe('Pi custom provider declaration', () => {
  it('declares a model-less custom provider without overwriting handwritten entries', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-declare-project-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-declare-user-'));
    const projectDir = join(cwd, '.ensemble', 'pi');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({
      providers: {
        existing: { api: 'anthropic-messages', baseUrl: 'https://keep.example' },
        myprov: { api: 'openai-responses' },
      },
    }));
    const result = await declarePiConductorProvider({
      cwd, pi: { agentDir, projectDir },
      providerId: 'myprov', api: 'openai-completions', baseUrl: 'https://example.invalid/v1',
    });
    expect(result).toMatchObject({ backend: 'pi', provider: 'myprov' });
    const models = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'));
    expect(models.providers.existing).toEqual({ api: 'anthropic-messages', baseUrl: 'https://keep.example' });
    expect(models.providers.myprov).toEqual({ api: 'openai-responses', baseUrl: 'https://example.invalid/v1' });
    const providers = await listPiConductorProviders({ cwd, pi: { agentDir, projectDir } });
    expect(providers).toContainEqual(expect.objectContaining({ id: 'myprov', baseUrl: 'https://example.invalid/v1' }));
    const login = await loginPiConductor({ cwd, pi: { agentDir, projectDir }, provider: 'myprov', apiKey: 'user-secret' });
    expect(login).toMatchObject({ backend: 'pi', provider: 'myprov', method: 'api_key' });
  });

  it('rejects blank custom provider declarations', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-declare-blank-'));
    const agentDir = await mkdtemp(join(tmpdir(), 'pi-declare-blank-user-'));
    await expect(declarePiConductorProvider({ cwd, pi: { agentDir }, providerId: 'x', api: '  ' }))
      .rejects.toThrow('must not be empty');
    await expect(declarePiConductorProvider({ cwd, pi: { agentDir }, providerId: 'a/b', api: 'openai-completions' }))
      .rejects.toThrow('provider ID');
  });
});
