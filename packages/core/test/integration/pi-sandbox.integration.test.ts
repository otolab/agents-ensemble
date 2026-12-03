import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { DEFAULT_SANDBOX_CONFIG } from '../../assets/pi-sandbox/src/config';
import { createPermissionState } from '../../assets/pi-sandbox/src/permission';
import { createSandboxTools } from '../../assets/pi-sandbox/src/tools';

let external = '';
let work = '';
let previousAgentDir: string | undefined;
afterEach(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (external) await rm(external, { recursive: true, force: true });
  if (work) await rm(work, { recursive: true, force: true });
  external = '';
  work = '';
});

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

async function fixture() {
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const parent = process.env.ENSEMBLE_TEST_PI_AGENT_ROOT;
  if (!parent) throw new Error('safe runner must provide ENSEMBLE_TEST_PI_AGENT_ROOT outside workspace and tmp');
  const canonical = await realpath(parent);
  const fixtureRoot = process.env.ENSEMBLE_TEST_FIXTURE_ROOT;
  if (!fixtureRoot || canonical !== await realpath(join(fixtureRoot, 'external')) ||
      await realpath(tmpdir()) !== await realpath(join(fixtureRoot, 'tmp')) ||
      within(await realpath(tmpdir()), canonical) || within(await realpath('/tmp'), canonical)) {
    throw new Error('fixture external root must be the isolated sibling of the temporary root, outside /tmp');
  }
  external = await mkdtemp(join(canonical, 'sandbox-fixture-'));
  work = await mkdtemp(join(tmpdir(), 'sandbox-work-'));
  const agent = join(external, 'agent');
  await mkdir(agent);
  process.env.PI_CODING_AGENT_DIR = agent;
  const ctx = { cwd: work, hasUI: false, isProjectTrusted: () => false,
    sessionManager: { getSessionId: () => 'fixture', getSessionFile: () => undefined } } as unknown as ExtensionContext;
  const options = { cwd: work, permission: createPermissionState(),
    getConfig: () => ({ ...DEFAULT_SANDBOX_CONFIG, includeGitRoot: false }) };
  return { ctx, options };
}

describe.skipIf(process.platform === 'win32')('builtin sandbox bash', () => {
  it('allows workspace writes but rejects writes outside writable roots', async () => {
    const { ctx, options } = await fixture();
    const calls: Array<{ program: string; args: readonly string[] }> = [];
    const tool = createSandboxTools({ ...options, spawnFn: (program, args, spawnOptions) => {
      calls.push({ program, args });
      return spawn(program, [...args], spawnOptions);
    } }).bash;
    const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
    const allowed = join(work, 'allowed');
    const denied = join(external, 'denied');
    // The outer profile must allow this exact target before attributing its denial to the product sandbox.
    await writeFile(denied, 'outer-write-check');
    await unlink(denied);
    const first = await tool.execute('one', { command: `printf ok > ${quote(allowed)}`, timeout: 10 }, undefined, undefined, ctx);
    expect(first.isError).not.toBe(true);
    expect(await readFile(allowed, 'utf8')).toBe('ok');
    const second = await tool.execute('two', { command: `printf no > ${quote(denied)}`, timeout: 10 }, undefined, undefined, ctx);
    expect(second.isError).toBe(true);
    expect(second.content.map((part) => part.type === 'text' ? part.text : '').join('\n')).toMatch(/operation not permitted|permission denied/i);
    await expect(readFile(denied, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls).toHaveLength(2);
    if (process.platform === 'darwin') {
      for (const call of calls) {
        expect(call.program).toBe('sandbox-exec');
        expect(call.args[0]).toBe('-p');
        expect(call.args).toContain('bash');
      }
    }
  }, 30_000);

  it('does not spawn the command when no runner is available', async () => {
    const { ctx, options } = await fixture();
    let spawned = false;
    const tool = createSandboxTools({ ...options, selected: { runner: 'unavailable' },
      spawnFn: () => { spawned = true; throw new Error('unexpected spawn'); } }).bash;
    await expect(tool.execute('none', { command: 'true' }, undefined, undefined, ctx)).rejects.toThrow('SANDBOX_UNAVAILABLE');
    expect(spawned).toBe(false);
  }, 30_000);
});
