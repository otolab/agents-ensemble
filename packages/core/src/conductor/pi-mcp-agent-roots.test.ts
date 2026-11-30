import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { createPiMcpAgentRootOptions } from './pi-mcp-agent-roots.js';

describe('Pi MCP agent root options', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('stores OAuth state and refresh locks in agentDir despite the SDK default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pi-mcp-agent-roots-'));
    const home = join(root, 'isolated-home');
    const agentDir = join(root, 'ensemble-pi');
    vi.stubEnv('HOME', home);
    vi.stubEnv('PI_CODING_AGENT_DIR', '');

    try {
      const { credentials, logPath } =
        await createPiMcpAgentRootOptions(agentDir);
      const serverUrl = 'https://mcp.example.test/server';
      const serverStore = credentials!.forServer('fixture', serverUrl);

      await serverStore.save({
        serverUrl,
        tokens: {
          access_token: 'isolated-access-token',
          refresh_token: 'isolated-refresh-token',
          token_type: 'Bearer',
        },
      });
      expect(logPath).toBe(join(agentDir, 'mcp.log'));
      expect(
        JSON.parse(await readFile(join(agentDir, 'mcp-auth.json'), 'utf8')),
      ).toMatchObject({
        'mcp__fixture|https://mcp.example.test/server': {
          serverUrl,
          tokens: { access_token: 'isolated-access-token' },
        },
      });

      await serverStore.withRefreshLock(async () => {
        const files = await readdir(agentDir);
        expect(files.some((file) => file.startsWith('mcp-auth-refresh-'))).toBe(
          true,
        );
        expect(getAgentDir()).toBe(join(home, '.pi', 'agent'));
        await expect(access(join(home, '.pi', 'agent'))).rejects.toMatchObject({
          code: 'ENOENT',
        });
      });

      expect(
        (await readdir(agentDir)).some((file) =>
          file.startsWith('mcp-auth-refresh-'),
        ),
      ).toBe(false);
      await expect(access(`${agentDir}.lock`)).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
