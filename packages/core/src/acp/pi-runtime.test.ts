import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveEnsemblePaths } from '../ensemble-paths.js';
import {
  assertBuiltinPiNodeVersionSupported,
  configurePiWorkerRuntime,
  isBuiltinPiNodeVersionSupported,
  resolveBuiltinPiAcpEntrypointPath,
  resolveBuiltinPiAcpWrapperPath,
  resolveBuiltinPiCliEnvWrapperPath,
  resolveBundledPiCliPath,
  resolveBundledPiJudgeExtensionPath,
  resolveBundledPiPermissionExtensionPath,
  resolveBundledPiSandboxExtensionPath,
} from './pi-runtime.js';
import { acpSpawnFingerprint, assertAcpSpawnMatchesResume, type ResolvedAcpSpawn } from './resolve-acp-spawn.js';

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return { ...actual, createRequire: vi.fn(actual.createRequire) };
});

describe('builtin Pi runtime helpers', () => {
  let tempRoot = '';

  afterEach(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
      tempRoot = '';
    }
  });

  it.each([
    ['22.18.9', false],
    ['22.19.0-rc.1', false],
    ['22.19.0', true],
    ['22.20.0', true],
    ['23.0.0', true],
  ])('checks the Pi CLI Node.js engine range for %s', (version, supported) => {
    expect(isBuiltinPiNodeVersionSupported(version)).toBe(supported);
    if (supported) {
      expect(() => assertBuiltinPiNodeVersionSupported(version)).not.toThrow();
    } else {
      expect(() => assertBuiltinPiNodeVersionSupported(version)).toThrow(
        /requires Node\.js 22\.19\.0 or later/,
      );
    }
  });

  it('resolves the pi bin declared by the bundled Pi package', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-cli-'));
    const packageRoot = join(
      tempRoot,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
    );
    const callerPath = join(tempRoot, 'app', 'entry.mjs');
    const cliPath = join(packageRoot, 'dist', 'bundle', 'cli.js');
    await Promise.all([
      mkdir(join(packageRoot, 'dist', 'bundle'), { recursive: true }),
      mkdir(join(tempRoot, 'app'), { recursive: true }),
    ]);
    await writeFile(
      join(packageRoot, 'package.json'),
      JSON.stringify({
        name: '@earendil-works/pi-coding-agent',
        main: 'dist/index.js',
        bin: { pi: 'dist/bundle/cli.js' },
      }),
    );
    await writeFile(join(packageRoot, 'dist', 'index.js'), '');
    await writeFile(cliPath, '');
    await writeFile(callerPath, '');

    expect(resolveBundledPiCliPath(pathToFileURL(callerPath))).toBe(cliPath);
  });

  it('resolves and validates the pinned permission extension manifest', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-permission-'));
    const packageRoot = join(tempRoot, 'node_modules', '@gotgenes', 'pi-permission-system');
    const callerPath = join(tempRoot, 'app', 'entry.mjs');
    const entrypoint = join(packageRoot, 'src', 'index.ts');
    await mkdir(dirname(entrypoint), { recursive: true });
    await mkdir(dirname(callerPath), { recursive: true });
    await writeFile(callerPath, '');
    await writeFile(entrypoint, '');
    const manifestPath = join(packageRoot, 'package.json');
    const manifest = { name: '@otolab/pi-permission-system', version: '46.1.1-otolab.0', pi: { extensions: ['./src/index.ts'] } };
    await writeFile(manifestPath, JSON.stringify(manifest));
    expect(resolveBundledPiPermissionExtensionPath(pathToFileURL(callerPath))).toBe(entrypoint);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, name: '@gotgenes/pi-permission-system' }));
    expect(() => resolveBundledPiPermissionExtensionPath(pathToFileURL(callerPath))).toThrow(/invalid.*manifest/);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: '1.0.0' }));
    expect(() => resolveBundledPiPermissionExtensionPath(pathToFileURL(callerPath))).toThrow(/invalid.*manifest/);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, pi: { extensions: ['../../outside.ts'] } }));
    expect(() => resolveBundledPiPermissionExtensionPath(pathToFileURL(callerPath))).toThrow(/missing or invalid/);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, pi: { extensions: ['./src/missing.ts'] } }));
    expect(() => resolveBundledPiPermissionExtensionPath(pathToFileURL(callerPath))).toThrow(/missing or invalid/);
  });

  it('resolves the pinned sandbox extension and refuses missing or invalid packages', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-sandbox-'));
    const callerPath = join(tempRoot, 'app', 'entry.mjs');
    await mkdir(dirname(callerPath), { recursive: true });
    await writeFile(callerPath, '');
    // pnpm's NODE_PATH can expose the installed package even from an empty fixture.
    // Inject only the resolution error; other cases use the real Node resolver.
    const missing = vi.fn(() => { throw new Error('injected MODULE_NOT_FOUND'); });
    vi.mocked(createRequire).mockReturnValueOnce({ resolve: missing } as unknown as NodeRequire);
    expect(() => resolveBundledPiSandboxExtensionPath(pathToFileURL(callerPath))).toThrow(/could not resolve @yuru7\/pi-sandbox/);
    expect(missing).toHaveBeenCalledWith('@yuru7/pi-sandbox/package.json');
    const packageRoot = join(tempRoot, 'node_modules', '@yuru7', 'pi-sandbox');
    await mkdir(packageRoot, { recursive: true });
    const manifestPath = join(packageRoot, 'package.json');
    const manifest = { name: '@yuru7/pi-sandbox', version: '0.5.0', pi: { extensions: ['./index.ts'] } };
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(join(packageRoot, 'index.ts'), '');
    expect(resolveBundledPiSandboxExtensionPath(pathToFileURL(callerPath))).toBe(join(realpathSync(packageRoot), 'index.ts'));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: '0.6.0' }));
    expect(() => resolveBundledPiSandboxExtensionPath(pathToFileURL(callerPath))).toThrow(/invalid.*manifest/);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, pi: { extensions: ['../../outside.ts'] } }));
    expect(() => resolveBundledPiSandboxExtensionPath(pathToFileURL(callerPath))).toThrow(/missing or invalid/);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, pi: { extensions: ['./missing.ts'] } }));
    expect(() => resolveBundledPiSandboxExtensionPath(pathToFileURL(callerPath))).toThrow(/missing or invalid/);
  });

  it('resolves the builtin-only alias to the pinned fork adapter bin', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-acp-'));
    const packageRoot = join(tempRoot, 'node_modules', 'pi-acp-builtin');
    const callerPath = join(tempRoot, 'app', 'entry.mjs');
    const entrypoint = join(packageRoot, 'dist', 'index.js');
    await Promise.all([
      mkdir(dirname(entrypoint), { recursive: true }),
      mkdir(join(tempRoot, 'app'), { recursive: true }),
    ]);
    await writeFile(
      join(packageRoot, 'package.json'),
      JSON.stringify({
        name: '@otolab/pi-acp',
        version: '0.0.35-otolab.4',
        bin: { 'pi-acp': 'dist/index.js' },
      }),
    );
    await writeFile(entrypoint, '');
    await writeFile(callerPath, '');

    expect(
      resolveBuiltinPiAcpEntrypointPath(pathToFileURL(callerPath)),
    ).toBe(realpathSync(entrypoint));
  });

  it('resolves the installed builtin adapter alias to @otolab/pi-acp@0.0.35-otolab.4', () => {
    const require = createRequire(import.meta.url);
    const manifestPath = require.resolve('pi-acp-builtin/package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name: string;
      version: string;
    };

    expect(manifest).toMatchObject({ name: '@otolab/pi-acp', version: '0.0.35-otolab.4' });
    expect(resolveBuiltinPiAcpEntrypointPath()).toBe(
      realpathSync(join(dirname(manifestPath), 'dist', 'index.js')),
    );
  });

  it.each([
    { name: 'pi-acp', version: '0.0.35-otolab.4' },
    { name: '@otolab/pi-acp', version: '0.0.35-otolab.3' },
    { name: '@otolab/pi-acp', version: '0.0.35-otolab.2' },
    { name: '@otolab/pi-acp', version: '0.0.35-otolab.1' },
    { name: '@otolab/pi-acp', version: '0.0.35' },
  ])('rejects an unexpected builtin adapter package $name@$version', async (manifest) => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-acp-invalid-'));
    const packageRoot = join(tempRoot, 'node_modules', 'pi-acp-builtin');
    const callerPath = join(tempRoot, 'app', 'entry.mjs');
    await mkdir(packageRoot, { recursive: true });
    await mkdir(dirname(callerPath), { recursive: true });
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify(manifest));
    await writeFile(callerPath, '');

    expect(() => resolveBuiltinPiAcpEntrypointPath(pathToFileURL(callerPath)))
      .toThrow('expected @otolab/pi-acp@0.0.35-otolab.4');
  });

  it('resolves core wrappers from the published dist layout', async () => {
    const packageDirectory = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
    );
    expect(resolveBuiltinPiAcpWrapperPath()).toBe(
      join(packageDirectory, 'dist', 'acp', 'pi-acp-wrapper.js'),
    );

    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-wrapper-'));
    const publishedPackage = join(tempRoot, 'package');
    const runtimePath = join(
      publishedPackage,
      'dist',
      'acp',
      'pi-runtime.js',
    );
    const wrapperName =
      process.platform === 'win32'
        ? 'pi-cli-env-wrapper.cmd'
        : 'pi-cli-env-wrapper.sh';
    const wrapperPath = join(publishedPackage, 'assets', 'pi', wrapperName);
    await mkdir(dirname(runtimePath), { recursive: true });
    await mkdir(dirname(wrapperPath), { recursive: true });
    await writeFile(runtimePath, '');
    await writeFile(wrapperPath, '');
    if (process.platform !== 'win32') {
      await chmod(wrapperPath, 0o755);
    }

    expect(resolveBuiltinPiCliEnvWrapperPath(pathToFileURL(runtimePath))).toBe(
      wrapperPath,
    );
    expect(resolveBundledPiJudgeExtensionPath(pathToFileURL(runtimePath))).toBe(
      join(publishedPackage, 'dist', 'pi', 'model-judge', 'extension.js'),
    );
  });

  it('resolves the installed original sandbox extension', () => {
    const manifestPath = createRequire(import.meta.url).resolve('@yuru7/pi-sandbox/package.json');
    expect(realpathSync(resolveBundledPiSandboxExtensionPath())).toBe(
      realpathSync(join(dirname(manifestPath), 'index.ts')),
    );
  });

  it('loads the original sandbox extension in the Pi RPC CLI', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-sandbox-load-'));
    const agentDir = join(tempRoot, 'agent');
    await mkdir(agentDir, { recursive: true });
    const child = spawn(process.execPath, [resolveBundledPiCliPath(), '-e', resolveBundledPiSandboxExtensionPath(), '--mode', 'rpc', '--no-session'], {
      cwd: tempRoot,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tempRoot, USERPROFILE: tempRoot,
        PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15_000);
      child.stdout.on('data', (data: Buffer) => {
        stdout += data.toString();
        if (stdout.includes('"command":"get_commands"')) child.stdin.end();
      });
      child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
      child.stdin.on('error', () => { /* process failure is reported on close */ });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
      child.stdin.write('{"id":"fixture","type":"get_commands"}\n');
    });
    expect(result.timedOut, result.stderr).toBe(false);
    expect(result.code, result.stderr).toBe(0);
    const response = result.stdout.trim().split('\n').map((line) => JSON.parse(line))
      .find((message) => message.id === 'fixture');
    expect(response).toMatchObject({ success: true, command: 'get_commands' });
    expect(response.data.commands.map((command: { name: string }) => command.name)).toContain('pi-sandbox');
  }, 20_000);

  it('fails RPC startup when the required sandbox extension throws while loading', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-load-failure-'));
    const agentDir = join(tempRoot, 'agent');
    const extension = join(tempRoot, 'broken-sandbox.ts');
    await mkdir(agentDir, { recursive: true });
    await writeFile(extension, 'throw new Error("sandbox-load-fixture");');
    const result = spawnSync(process.execPath, [resolveBundledPiCliPath(), '-e', extension, '--mode', 'rpc', '--no-session'], {
      cwd: tempRoot,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tempRoot, USERPROFILE: tempRoot,
        PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
      encoding: 'utf8', timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('sandbox-load-fixture');
    expect(result.stderr).toContain('Failed to load extension');
  });

  it.each([[undefined, '--no-approve'], ['0', '--no-approve'], ['1', '--approve']] as const)(
    'passes required extensions and trust %s through the platform wrapper', async (trusted, trustArg) => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin pi launcher '));
    const fakeCli = join(tempRoot, 'fake cli.cjs');
    const extension = join(tempRoot, 'permission extension.ts');
    const sandboxExtension = join(tempRoot, 'sandbox extension.ts');
    const judgeExtension = join(tempRoot, 'judge extension.ts');
    const home = join(tempRoot, 'pi home');
    await writeFile(fakeCli, 'process.stdout.write(JSON.stringify({args:process.argv.slice(2),home:process.env.HOME,extensionEnv:process.env.ENSEMBLE_PI_PERMISSION_EXTENSION,sandboxEnv:process.env.ENSEMBLE_PI_SANDBOX_EXTENSION,judgeEnv:process.env.ENSEMBLE_PI_JUDGE_EXTENSION}));');
    let wrapper = resolveBuiltinPiCliEnvWrapperPath();
    if (process.platform === 'win32') {
      const spacedWrapper = join(tempRoot, 'pi wrapper.cmd');
      await copyFile(wrapper, spacedWrapper);
      wrapper = spacedWrapper;
    }
    const env = { ...process.env, ENSEMBLE_PI_PROJECT_TRUSTED: trusted, ENSEMBLE_PI_CLI_NODE: process.execPath, ENSEMBLE_PI_CLI_EXECUTABLE: fakeCli, ENSEMBLE_PI_CLI_HOME: home, ENSEMBLE_PI_CLI_USERPROFILE: home, ENSEMBLE_PI_PERMISSION_EXTENSION: extension, ENSEMBLE_PI_SANDBOX_EXTENSION: sandboxExtension, ENSEMBLE_PI_JUDGE_EXTENSION: judgeExtension };
    // cmd.exe /s /c needs its outer quotes passed verbatim; Node's usual
    // Windows argument escaping would add another layer before cmd parses it.
    const result = process.platform === 'win32'
      ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${wrapper}" --mode rpc "argument with spaces""`], { env, encoding: 'utf8', windowsVerbatimArguments: true })
      : spawnSync(wrapper, ['--mode', 'rpc', 'argument with spaces'], { env, encoding: 'utf8' });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ args: ['-e', sandboxExtension, '-e', judgeExtension, '-e', extension, trustArg, '--mode', 'rpc', 'argument with spaces'], home });
  });

  it.each([[true, '--approve'], [false, '--no-approve']] as const)(
    'preserves user skills and Pi trust store for %s through the real wrapper and CLI', async (trusted) => {
      tempRoot = await mkdtemp(join(tmpdir(), 'pi-wrapper-trust-'));
      const cwd = join(tempRoot, 'project');
      const agentDir = join(tempRoot, 'agent');
      const home = join(tempRoot, 'home');
      await mkdir(join(agentDir, 'skills', 'user-sentinel'), { recursive: true });
      await mkdir(join(cwd, '.agents', 'skills', 'project-sentinel'), { recursive: true });
      await mkdir(home);
      await writeFile(join(agentDir, 'skills', 'user-sentinel', 'SKILL.md'), '---\nname: user-sentinel\ndescription: User sentinel\n---\nUser fixture\n');
      await writeFile(join(cwd, '.agents', 'skills', 'project-sentinel', 'SKILL.md'), '---\nname: project-sentinel\ndescription: Project sentinel\n---\nProject fixture\n');
      const trustFile = join(agentDir, 'trust.json');
      const trustContents = JSON.stringify({ [realpathSync(cwd)]: !trusted });
      await writeFile(trustFile, trustContents);
      const noopExtension = join(tempRoot, 'noop.mjs');
      await writeFile(noopExtension, 'export default function () {}\n');
      const configured = configurePiWorkerRuntime(
        { preset: 'pi', command: 'pi-acp', args: [], piRuntime: 'builtin' },
        { repoRoot: cwd, issueNumber: 1, workerName: 'fixture', agentDir, projectTrusted: trusted },
      );
      expect(configured.env?.ENSEMBLE_PI_PROJECT_TRUSTED).toBe(trusted ? '1' : '0');
      const env = {
        ...configured.env, PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home,
        PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1',
        ENSEMBLE_PI_CLI_NODE: process.execPath, ENSEMBLE_PI_CLI_EXECUTABLE: resolveBundledPiCliPath(),
        ENSEMBLE_PI_CLI_HOME: home, ENSEMBLE_PI_CLI_USERPROFILE: home,
        ENSEMBLE_PI_SANDBOX_EXTENSION: noopExtension, ENSEMBLE_PI_JUDGE_EXTENSION: noopExtension,
        ENSEMBLE_PI_PERMISSION_EXTENSION: noopExtension,
      };
      const wrapper = resolveBuiltinPiCliEnvWrapperPath();
      const child = process.platform === 'win32'
        ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${wrapper}" --mode rpc --no-session"`], { cwd, env, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn(wrapper, ['--mode', 'rpc', '--no-session'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>((resolve, reject) => {
        let stdout = '', stderr = '', timedOut = false;
        const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15_000);
        child.stdout.on('data', (data: Buffer) => { stdout += data; if (stdout.includes('"command":"get_commands"')) child.stdin.end(); });
        child.stderr.on('data', (data: Buffer) => { stderr += data; });
        child.stdin.on('error', () => {});
        child.once('error', (error) => { clearTimeout(timer); reject(error); });
        child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
        child.stdin.write('{"id":"fixture","type":"get_commands"}\n');
      });
      expect(result.timedOut, result.stderr).toBe(false);
      expect(result.code, result.stderr).toBe(0);
      const reply = result.stdout.trim().split('\n').map((line) => JSON.parse(line)).find((item) => item.id === 'fixture');
      expect(reply).toMatchObject({ success: true, command: 'get_commands' });
      const names = reply.data.commands.map((item: { name: string }) => item.name);
      expect(names).toContain('skill:user-sentinel');
      expect(names.includes('skill:project-sentinel')).toBe(trusted);
      expect(await readFile(trustFile, 'utf8')).toBe(trustContents);
    }, 20_000,
  );

  it.each(['ENSEMBLE_PI_PERMISSION_EXTENSION', 'ENSEMBLE_PI_SANDBOX_EXTENSION', 'ENSEMBLE_PI_JUDGE_EXTENSION'])(
    'refuses to launch if %s is missing',
    async (missing) => {
      tempRoot = await mkdtemp(join(tmpdir(), 'builtin pi missing extension '));
      const fakeCli = join(tempRoot, 'fake cli.cjs');
      const marker = join(tempRoot, 'executed');
      await writeFile(fakeCli, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`);
      const wrapper = resolveBuiltinPiCliEnvWrapperPath();
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ENSEMBLE_PI_CLI_NODE: process.execPath,
        ENSEMBLE_PI_CLI_EXECUTABLE: fakeCli,
        ENSEMBLE_PI_CLI_HOME: tempRoot,
        ENSEMBLE_PI_CLI_USERPROFILE: tempRoot,
        ENSEMBLE_PI_PERMISSION_EXTENSION: 'permission.ts',
        ENSEMBLE_PI_SANDBOX_EXTENSION: 'sandbox.ts',
        ENSEMBLE_PI_JUDGE_EXTENSION: 'judge.ts',
      };
      delete env[missing];
      const result = process.platform === 'win32'
        ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${wrapper}" --mode rpc"`], { env, encoding: 'utf8', windowsVerbatimArguments: true })
        : spawnSync(wrapper, ['--mode', 'rpc'], { env, encoding: 'utf8' });
      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  it('rejects a non-executable POSIX Pi CLI environment wrapper with its path', async () => {
    if (process.platform === 'win32') return;
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-wrapper-mode-'));
    const runtimePath = join(tempRoot, 'package', 'dist', 'acp', 'pi-runtime.js');
    const wrapperPath = join(
      tempRoot,
      'package',
      'assets',
      'pi',
      'pi-cli-env-wrapper.sh',
    );
    await mkdir(dirname(runtimePath), { recursive: true });
    await mkdir(dirname(wrapperPath), { recursive: true });
    await writeFile(runtimePath, '');
    await writeFile(wrapperPath, '#!/bin/sh\n', { mode: 0o644 });
    await chmod(wrapperPath, 0o644);

    expect(() =>
      resolveBuiltinPiCliEnvWrapperPath(pathToFileURL(runtimePath)),
    ).toThrow(
      `[acp] builtin Pi runtime Pi CLI environment wrapper is not executable: ${wrapperPath}`,
    );
  });

  it('reports the missing wrapper path', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'builtin-pi-wrapper-missing-'));
    const runtimePath = join(tempRoot, 'package', 'dist', 'acp', 'pi-runtime.js');
    const wrapperPath = join(
      tempRoot,
      'package',
      'assets',
      'pi',
      process.platform === 'win32'
        ? 'pi-cli-env-wrapper.cmd'
        : 'pi-cli-env-wrapper.sh',
    );
    expect(() =>
      resolveBuiltinPiCliEnvWrapperPath(pathToFileURL(runtimePath)),
    ).toThrow(
      `[acp] builtin Pi runtime could not find its Pi CLI environment wrapper: ${wrapperPath}`,
    );
  });
});

describe('configurePiWorkerRuntime', () => {
  let tempRoot = '';

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
      tempRoot = '';
    }
  });

  async function setupHome() {
    tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-pi-runtime-'));
    const hostHome = join(tempRoot, 'operator-home');
    const userRoot = join(tempRoot, 'ensemble-user');
    const repoRoot = join(tempRoot, 'repo');
    const hostUserProfile = join(tempRoot, 'operator-profile');
    vi.stubEnv('HOME', hostHome);
    vi.stubEnv('USERPROFILE', hostUserProfile);
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    return { hostHome, hostUserProfile, repoRoot };
  }

  const builtinSpawn = (): ResolvedAcpSpawn => ({
    preset: 'pi',
    command: 'pi-acp',
    args: [],
    piRuntime: 'builtin',
  });

  it('uses the latest trust decision in the worker fingerprint without blocking resume', async () => {
    const { repoRoot } = await setupHome();
    const input = { repoRoot, issueNumber: 1, workerName: 'implementer' };
    const allowed = configurePiWorkerRuntime(builtinSpawn(), { ...input, projectTrusted: true });
    const denied = configurePiWorkerRuntime(builtinSpawn(), { ...input, projectTrusted: false });
    expect(allowed.env?.ENSEMBLE_PI_PROJECT_TRUSTED).toBe('1');
    expect(denied.env?.ENSEMBLE_PI_PROJECT_TRUSTED).toBe('0');
    const saved = acpSpawnFingerprint(allowed);
    const current = acpSpawnFingerprint(denied);
    expect(saved.envDigest).not.toBe(current.envDigest);
    expect(() => assertAcpSpawnMatchesResume({ expected: saved, actual: current })).not.toThrow();
  });

  it('injects autoReview as env only for builtin runtime', async () => {
    const { repoRoot } = await setupHome();
    const configured = configurePiWorkerRuntime(builtinSpawn(), {
      repoRoot, issueNumber: 1, workerName: 'implementer',
      autoReview: { provider: 'p', model: 'm', reasoning: 'low' },
    });
    expect(configured.env?.ENSEMBLE_PI_JUDGE_CONFIG_JSON).toBe(JSON.stringify({ provider: 'p', model: 'm', reasoning: 'low' }));
    const without = configurePiWorkerRuntime(builtinSpawn(), { repoRoot, issueNumber: 1, workerName: 'implementer' });
    expect(without.env).not.toHaveProperty('ENSEMBLE_PI_JUDGE_CONFIG_JSON');
    const invalid = configurePiWorkerRuntime(builtinSpawn(), { repoRoot, issueNumber: 1, workerName: 'implementer', autoReview: { provider: 'only' } });
    expect(invalid.env?.ENSEMBLE_PI_JUDGE_CONFIG_JSON).toBe(JSON.stringify({ provider: 'only' }));
  });

  it('drops inherited judge config env when autoReview is not given, and never injects for non-builtin', async () => {
    const { repoRoot } = await setupHome();
    const inherited: ResolvedAcpSpawn = {
      ...builtinSpawn(),
      env: { ENSEMBLE_PI_JUDGE_CONFIG_JSON: JSON.stringify({ provider: 'stale', model: 'stale' }) },
    };
    const configured = configurePiWorkerRuntime(inherited, { repoRoot, issueNumber: 1, workerName: 'implementer' });
    expect(configured.env).not.toHaveProperty('ENSEMBLE_PI_JUDGE_CONFIG_JSON');
    const byo: ResolvedAcpSpawn = { preset: 'pi', command: 'pi-acp', args: [], piRuntime: 'byo' };
    const byoConfigured = configurePiWorkerRuntime(byo, {
      repoRoot, issueNumber: 1, workerName: 'implementer',
      autoReview: { provider: 'p', model: 'm' },
    });
    expect(byoConfigured.env?.ENSEMBLE_PI_JUDGE_CONFIG_JSON).toBeUndefined();
  });

  it('keeps adapter map storage isolated and gives Pi the operator home', async () => {
    const { hostHome, hostUserProfile, repoRoot } = await setupHome();
    const configured = configurePiWorkerRuntime(builtinSpawn(), {
      repoRoot,
      issueNumber: 1,
      workerName: 'implementer',
    });
    const workerHome = resolveEnsemblePaths({ repoRoot }).piWorkerDir(
      'implementer',
      1,
    );

    expect(configured.env).toMatchObject({
      HOME: workerHome,
      USERPROFILE: workerHome,
      ENSEMBLE_PI_LEGACY_WORKER_HOME:
        resolveEnsemblePaths({ repoRoot }).legacyPiWorkerDir('implementer'),
      ENSEMBLE_PI_CLI_HOME:
        process.platform === 'win32' ? hostUserProfile : hostHome,
      ENSEMBLE_PI_CLI_USERPROFILE: hostUserProfile,
      ENSEMBLE_PI_CLI_NODE: process.execPath,
      ENSEMBLE_PI_PERMISSION_EXTENSION: resolveBundledPiPermissionExtensionPath(),
      ENSEMBLE_PI_SANDBOX_EXTENSION: resolveBundledPiSandboxExtensionPath(),
      PI_CODING_AGENT_SESSION_DIR:
        resolveEnsemblePaths({ repoRoot }).piWorkerSessionsDir(
          'implementer',
          1,
        ),
    });
    expect(configured.env?.PI_ACP_PI_COMMAND).toBe(
      resolveBuiltinPiCliEnvWrapperPath(),
    );
    expect(configured.env?.PI_ACP_PI_COMMAND).not.toBe(
      configured.env?.ENSEMBLE_PI_CLI_EXECUTABLE,
    );
  });

  it('roots new Issue and workspace storage under the effective Pi agentDir', async () => {
    const { repoRoot } = await setupHome();
    const agentDir = join(tempRoot, 'custom-pi-agent');
    const issue = configurePiWorkerRuntime(builtinSpawn(), {
      repoRoot,
      issueNumber: 915,
      workerName: 'implementer',
      agentDir,
    });
    const workspace = configurePiWorkerRuntime(builtinSpawn(), {
      repoRoot,
      workspaceSlugKey: 'named-workspace',
      workerName: 'reviewer',
      agentDir,
    });
    const customPaths = resolveEnsemblePaths({ repoRoot, piAgentDir: agentDir });
    const issueHome = customPaths.piWorkerDir('implementer', 915);
    const workspaceHome = customPaths.piWorkspaceWorkerDir(
      'reviewer',
      'named-workspace',
    );

    expect(issue.env).toMatchObject({
      HOME: issueHome,
      USERPROFILE: issueHome,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(issueHome, 'sessions'),
      ENSEMBLE_PI_WORKER_STORAGE_ROOT: customPaths.piWorkerRoot,
      ENSEMBLE_PI_WORKER_STORAGE_PARENT: dirname(customPaths.piWorkerRoot),
    });
    expect(issue.env).not.toHaveProperty('ENSEMBLE_PI_LEGACY_WORKER_HOME');
    expect(workspace.env).toMatchObject({
      HOME: workspaceHome,
      USERPROFILE: workspaceHome,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(workspaceHome, 'sessions'),
      ENSEMBLE_PI_WORKER_STORAGE_ROOT: customPaths.piWorkerRoot,
      ENSEMBLE_PI_WORKER_STORAGE_PARENT: dirname(customPaths.piWorkerRoot),
    });
  });

  it('keeps a resumed session on its saved home after the config root changes', async () => {
    const { repoRoot } = await setupHome();
    const savedHome = resolveEnsemblePaths({ repoRoot }).piWorkerDir(
      'implementer',
      915,
    );
    const configured = configurePiWorkerRuntime(builtinSpawn(), {
      repoRoot,
      storageRepoRoot: repoRoot,
      issueNumber: 915,
      workerName: 'implementer',
      agentDir: join(tempRoot, 'new-agent-dir'),
      workerHome: savedHome,
      resumeSessionId: 'saved-session',
      resumeCwd: '/tmp/saved-worker-cwd',
    });

    expect(configured.env).toMatchObject({
      HOME: savedHome,
      USERPROFILE: savedHome,
      PI_CODING_AGENT_SESSION_DIR: join(savedHome, 'sessions'),
      PI_CODING_AGENT_DIR: join(tempRoot, 'new-agent-dir'),
      ENSEMBLE_PI_RESUME_SESSION_ID: 'saved-session',
      ENSEMBLE_PI_RESUME_CWD: '/tmp/saved-worker-cwd',
      ENSEMBLE_PI_WORKER_STORAGE_ROOT:
        resolveEnsemblePaths({ repoRoot }).piWorkerRoot,
    });
  });

  it('uses explicit acp.env home values for the Pi CLI process only', async () => {
    const { repoRoot } = await setupHome();
    const configured = configurePiWorkerRuntime(
      {
        ...builtinSpawn(),
        env: { HOME: join(tempRoot, 'acp-home') },
      },
      {
        repoRoot,
        issueNumber: 1,
        workerName: 'implementer',
      },
    );
    const workerHome = resolveEnsemblePaths({ repoRoot }).piWorkerDir(
      'implementer',
      1,
    );

    expect(configured.env?.HOME).toBe(workerHome);
    expect(configured.env?.USERPROFILE).toBe(workerHome);
    expect(configured.env?.ENSEMBLE_PI_CLI_HOME).toBe(
      join(tempRoot, 'acp-home'),
    );
    expect(configured.env?.ENSEMBLE_PI_CLI_USERPROFILE).toBe(
      join(tempRoot, 'acp-home'),
    );
  });

  it('uses explicit acp.env.USERPROFILE for the Pi CLI process', async () => {
    const { repoRoot } = await setupHome();
    const configured = configurePiWorkerRuntime(
      {
        ...builtinSpawn(),
        env: { USERPROFILE: join(tempRoot, 'acp-profile') },
      },
      {
        repoRoot,
        issueNumber: 1,
        workerName: 'implementer',
      },
    );

    expect(configured.env?.HOME).toBe(
      resolveEnsemblePaths({ repoRoot }).piWorkerDir('implementer', 1),
    );
    expect(configured.env?.USERPROFILE).toBe(
      resolveEnsemblePaths({ repoRoot }).piWorkerDir('implementer', 1),
    );
    expect(configured.env?.ENSEMBLE_PI_CLI_HOME).toBe(
      join(tempRoot, 'acp-profile'),
    );
    expect(configured.env?.ENSEMBLE_PI_CLI_USERPROFILE).toBe(
      join(tempRoot, 'acp-profile'),
    );
  });

  it('leaves BYO Pi spawn settings unchanged', async () => {
    const { repoRoot } = await setupHome();
    const byoSpawn: ResolvedAcpSpawn = {
      preset: 'pi',
      command: 'pi-acp',
      args: [],
      env: { HOME: join(tempRoot, 'byo-home') },
    };

    expect(
      configurePiWorkerRuntime(byoSpawn, {
        repoRoot,
        issueNumber: 1,
        workerName: 'implementer',
      }),
    ).toBe(byoSpawn);
  });
});
