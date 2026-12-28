import { PassThrough, Writable } from 'node:stream';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as core from '@agents-ensemble/core';
import { runSetupCommand } from './setup-command.js';
import { resolveConductorCommandContext } from './conductor-auth-command.js';
import { runPiModelsSelect } from './pi-model-management-command.js';

function terminal(answers: string[]) {
  const input = new PassThrough() as PassThrough & { isTTY: boolean };
  input.isTTY = true;
  let out = '', prompts = '', index = 0;
  const promptOutput = new Writable({ write(chunk, _encoding, callback) {
    const text = String(chunk); prompts += text;
    if (text.includes('選択 [') || text.includes('独自 provider の ID') || text.includes('baseUrl を入力') || text.includes('表示名を入力') || text.includes('プロトコルタイプ（api）を入力') || text.includes('認証 command')) {
      let answer = answers[index++];
      if (answer === '@openai') answer = prompts.match(/\s+(\d+)\) [^\n]*\(openai\)/)?.[1];
      if (answer !== undefined) setImmediate(() => input.write(`${answer}\n`));
    }
    callback();
  }});
  const stdout = new Writable({ write(chunk, _encoding, callback) { out += String(chunk); callback(); }});
  return { input, promptOutput, stdout, get out() { return out; }, get prompts() { return prompts; } };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'setup-cli-'));
  const repoRoot = join(root, 'repo');
  const userRoot = join(root, 'user');
  const agentDir = join(root, 'user-pi');
  const projectAgent = join(root, 'project-override');
  await mkdir(userRoot, { recursive: true });
  await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
  await writeFile(join(userRoot, 'config.yaml'), `# keep\nconductor:\n  pi:\n    agentDir: ${agentDir}\n`);
  const projectConfig = `conductor:\n  pi:\n    agentDir: ${projectAgent}\n`;
  await writeFile(join(repoRoot, '.ensemble', 'config.yaml'), projectConfig);
  vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
  vi.stubEnv('PI_CODING_AGENT_DIR', '');
  vi.stubEnv('CONDUCTOR_MODEL_ID', '');
  return { root, repoRoot, userRoot, agentDir, projectAgent, projectConfig };
}

describe('runSetupCommand', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('keeps the startup trust snapshot through setup and login', async () => {
    const f = await fixture();
    core.setProjectTrust(f.repoRoot, false);
    const t = terminal(['1', '1', '@openai', '1']);
    const resolveContext = vi.fn(async (options?: Parameters<typeof resolveConductorCommandContext>[0]) => {
      const context = await resolveConductorCommandContext(options);
      core.setProjectTrust(f.repoRoot, true);
      return context;
    });
    const login = vi.fn(async () => ({ backend: 'pi' as const, provider: 'openai', method: 'api_key' as const, authPath: join(f.agentDir, 'auth.json') }));
    await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, resolveContext, login });
    expect(resolveContext).toHaveBeenCalledTimes(2);
    for (const [options] of resolveContext.mock.calls) expect(options?.projectTrusted).toBe(false);
    expect(login).toHaveBeenCalledWith(expect.objectContaining({ projectTrusted: false, piAgentDir: f.agentDir }));
    await expect(readFile(join(f.projectAgent, 'models-store.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(f.repoRoot, '.ensemble', 'config.yaml'), 'utf8')).toBe(f.projectConfig);
  });

  it('sets API key through the existing login path with the user root, not the project override', async () => {
    const f = await fixture();
    const t = terminal(['1', '1', '@openai', '1']);
    const login = vi.fn(async () => ({ backend: 'pi' as const, provider: 'openai', method: 'api_key' as const, authPath: join(f.agentDir, 'auth.json') }));
    const fetch = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', fetch);
    const result = await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, login });
    expect(result.authMethod).toBe('api_key');
    expect(login).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openai', piAgentDir: f.agentDir, authMethod: 'api_key' }));
    expect(JSON.parse(await readFile(join(f.agentDir, 'models-store.json'), 'utf8'))).toEqual({});
    await expect(readFile(join(f.agentDir, 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(f.projectAgent, 'models-store.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(f.repoRoot, '.ensemble', 'config.yaml'), 'utf8')).toBe(f.projectConfig);
    expect(await readFile(join(f.userRoot, 'config.yaml'), 'utf8')).toContain('# keep');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stores a fake API key through the real login without displaying it', async () => {
    const f = await fixture();
    await writeFile(join(f.repoRoot, '.ensemble', 'config.yaml'), 'conductor:\n  backend: pi\n');
    const t = terminal(['1', '1', '@openai', '1']);
    const secret = 'synthetic-setup-secret';
    const oldIn = Object.getOwnPropertyDescriptor(process, 'stdin');
    const oldErr = Object.getOwnPropertyDescriptor(process, 'stderr');
    const input = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode(mode: boolean): PassThrough };
    input.isTTY = true; input.isRaw = false;
    input.setRawMode = (mode) => { input.isRaw = mode; return input; };
    let stderr = '';
    const output = new Writable({ write(chunk, _encoding, callback) {
      const text = String(chunk); stderr += text;
      if (text.includes('Pi API key for openai:')) setImmediate(() => input.end(`${secret}\n`));
      callback();
    }});
    Object.defineProperty(process, 'stdin', { configurable: true, value: input });
    Object.defineProperty(process, 'stderr', { configurable: true, value: output });
    try {
      await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout });
      expect(JSON.parse(await readFile(join(f.agentDir, 'auth.json'), 'utf8')).openai).toMatchObject({ type: 'api_key', key: secret });
      expect(`${t.out}${t.prompts}${stderr}`).not.toContain(secret);
      await runPiModelsSelect({ repoRoot: f.repoRoot }, 'openai/gpt-4o');
      for (const modelId of ['default', 'auto']) {
        await expect(core.resolvePiModelConfig({ cwd: f.repoRoot, pi: { agentDir: f.agentDir, projectDir: join(f.repoRoot, '.ensemble', 'pi') }, modelId, env: {} })).resolves.toMatchObject({ provider: 'openai', modelId: 'gpt-4o' });
      }
      await expect(readFile(join(f.projectAgent, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (oldIn) Object.defineProperty(process, 'stdin', oldIn);
      if (oldErr) Object.defineProperty(process, 'stderr', oldErr);
      input.destroy(); output.destroy();
    }
  });

  it('guides OAuth without invoking login', async () => {
    const f = await fixture();
    const t = terminal(['1', '1', '@openai', '2']);
    const login = vi.fn();
    const result = await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, login });
    expect(result.authMethod).toBe('oauth');
    expect(login).not.toHaveBeenCalled();
    expect(t.out).toContain('ensemble auth login --provider openai');
  });

  it('registers a command in user settings without running it', async () => {
    const f = await fixture();
    const marker = join(f.root, 'command-ran');
    const t = terminal(['1', '1', '@openai', '3', `!touch ${marker}`]);
    const login = vi.fn();
    const result = await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, login });
    expect(result.authMethod).toBe('command');
    expect(login).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(join(f.agentDir, 'settings.json'), 'utf8')).apiKeys.openai).toBe(`!touch ${marker}`);
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('declares a custom provider and uses user login', async () => {
    const f = await fixture();
    const t = terminal(['1', '2', 'myprov', '1', 'https://example.invalid', 'My Provider', '1']);
    const login = vi.fn(async () => ({ backend: 'pi' as const, provider: 'myprov', method: 'api_key' as const, authPath: join(f.agentDir, 'auth.json') }));
    await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, login });
    expect(JSON.parse(await readFile(join(f.agentDir, 'models.json'), 'utf8')).providers.myprov).toMatchObject({ baseUrl: 'https://example.invalid', name: 'My Provider' });
    expect(login).toHaveBeenCalledWith(expect.objectContaining({ provider: 'myprov', piAgentDir: f.agentDir }));
  });

  it('warns about project settings and credentials without modifying them', async () => {
    const f = await fixture();
    const project = join(f.repoRoot, '.ensemble', 'pi');
    await mkdir(project, { recursive: true });
    const settings = JSON.stringify({ defaultProvider: 'other', defaultModel: 'existing' });
    const auth = JSON.stringify({ openai: { type: 'api_key', key: 'fake-project-key' } });
    await writeFile(join(project, 'settings.json'), settings);
    await writeFile(join(project, 'auth.json'), auth);
    const t = terminal(['1', '1', '@openai', '2']);
    const result = await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout });
    expect(result.warnings.some((warning) => warning.includes('project Pi settings'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('project Pi auth.json'))).toBe(true);
    expect(await readFile(join(project, 'settings.json'), 'utf8')).toBe(settings);
    expect(await readFile(join(project, 'auth.json'), 'utf8')).toBe(auth);
    expect(`${t.out}${t.prompts}`).not.toContain('fake-project-key');
  });

  it('warns when a configured model overrides the later Pi default', async () => {
    const f = await fixture();
    vi.stubEnv('CONDUCTOR_MODEL_ID', 'fake-provider/fake-model');
    const t = terminal(['1', '1', '@openai', '2']);
    const result = await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout });
    expect(result.warnings.some((warning) => warning.includes('CONDUCTOR_MODEL_ID=fake-provider/fake-model'))).toBe(true);
    await expect(readFile(join(f.agentDir, 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('retains the Cursor login path', async () => {
    const f = await fixture();
    const t = terminal(['2']);
    const login = vi.fn(async () => ({ email: 'test@example.invalid', apiKeyExpiresAtMs: 123 }));
    await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, login });
    expect(login).toHaveBeenCalledWith(expect.objectContaining({ backend: 'cursor' }));
  });

  it('uses the real Cursor login dispatch after saving the backend', async () => {
    const f = await fixture();
    const t = terminal(['2']);
    const login = vi.spyOn(core, 'loginConductor').mockResolvedValue({ email: 'operator@example.invalid', apiKeyExpiresAtMs: 123 });
    const result = await runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout });
    expect(result.backend).toBe('cursor');
    expect(login).toHaveBeenCalledWith(expect.objectContaining({ backend: 'cursor' }));
    expect(await readFile(join(f.userRoot, 'config.yaml'), 'utf8')).toContain('backend: cursor');
  });

  it('requires a TTY before writing anything', async () => {
    const f = await fixture();
    const t = terminal([]); t.input.isTTY = false;
    const writer = vi.fn();
    await expect(runSetupCommand({ repoRoot: f.repoRoot, input: t.input, promptOutput: t.promptOutput, stdout: t.stdout, writeFiles: writer })).rejects.toThrow('TTY');
    expect(writer).not.toHaveBeenCalled();
  });

  it('uses the standard user Pi root even when an alternative config is given for reading', async () => {
    const f = await fixture();
    const altAgentDir = join(f.root, 'alt-pi');
    const altConfigPath = join(f.root, 'config.personal.yaml');
    await writeFile(
      altConfigPath,
      `config:\n  loadProjectConfig: false\nconductor:\n  backend: pi\n  pi:\n    agentDir: ${altAgentDir}\n    projectDir: ${join(f.repoRoot, '.ensemble', 'pi')}\n`,
    );
    const t = terminal(['1', '1', '@openai', '1']);
    const login = vi.fn(async () => ({ backend: 'pi' as const, provider: 'openai', method: 'api_key' as const, authPath: join(f.agentDir, 'auth.json') }));
    const fetch = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', fetch);

    const result = await runSetupCommand({
      repoRoot: f.repoRoot,
      configPath: altConfigPath,
      input: t.input,
      promptOutput: t.promptOutput,
      stdout: t.stdout,
      login,
    });

    // 書込先も Pi root の基準も標準 user config のまま。代替側の agentDir は使われず、
    // 「User Pi root changed during setup」のような誤解を招くエラーにもならない。
    expect(result.files.configPath).toBe(join(f.userRoot, 'config.yaml'));
    expect(login).toHaveBeenCalledWith(expect.objectContaining({ piAgentDir: f.agentDir }));
    expect(JSON.parse(await readFile(join(f.agentDir, 'models-store.json'), 'utf8'))).toEqual({});
    await expect(readFile(join(altAgentDir, 'models-store.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
