import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSandboxConfig } from '../../assets/pi-sandbox/src/config';

let root = '';
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

describe('builtin sandbox effective configuration', () => {
  it('defaults to workspace-write and ignores configured unsandboxed mode and custom runner', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-sandbox-config-'));
    const agent = join(root, 'agent');
    const workspace = join(root, 'workspace');
    await Promise.all([mkdir(agent), mkdir(join(workspace, '.pi'), { recursive: true })]);
    expect(loadSandboxConfig(workspace, agent).mode).toBe('workspace-write');
    await writeFile(join(agent, 'pi-sandbox.json'), JSON.stringify({ mode: 'danger-full-access' }));
    await writeFile(join(workspace, '.pi', 'pi-sandbox.json'), JSON.stringify({
      mode: 'danger-full-access', runnerCommand: ['custom'], runnerFailureSignatures: ['denied'],
    }));
    const effective = loadSandboxConfig(workspace, agent);
    expect(effective.mode).toBe('workspace-write');
    expect(effective.runnerCommand).toBeNull();
    expect(effective.runnerFailureSignatures).toBeNull();
  });
});
