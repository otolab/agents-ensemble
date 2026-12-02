import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveBundledPiCliPath } from '../../src/acp/pi-runtime.js';

describe('Pi RPC explicit extension loader failures', () => {
  let root = '';
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  it.each([
    ['missing file', null],
    ['invalid syntax', 'export default function ('],
    ['missing import', "import 'nonexistent-fixture-973'; export default function() {}"],
    ['factory exception', "export default function() { throw new Error('fixture failure'); }"],
    ['missing default export', 'export const fixture = 1;'],
  ])('fails without an RPC response for %s', async (_name, source) => {
    root = await mkdtemp(join(tmpdir(), 'ensemble-pi-loader-'));
    const agentDir = join(root, 'agent');
    await mkdir(agentDir);
    const extension = join(root, 'extension.ts');
    if (source !== null) await writeFile(extension, source);
    const result = spawnSync(process.execPath, [resolveBundledPiCliPath(), '-e', extension, '--mode', 'rpc'], {
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: agentDir },
      input: JSON.stringify({ id: 'fixture', type: 'get_state' }) + '\n',
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('"id":"fixture"');
    expect(result.stderr.length).toBeGreaterThan(0);
  }, 15000);
});
