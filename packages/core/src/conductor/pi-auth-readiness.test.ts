import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hasPiConductorAuth } from './conductor-pi-auth.js';

describe('Pi async auth readiness', () => {
  it('recognizes a configured provider command without executing it', async () => {
    const tempRoot = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(tempRoot, { recursive: true });
    const root = await mkdtemp(join(tempRoot, 'readiness-'));
    try {
      const cwd = join(root, 'project');
      const agentDir = join(root, 'user');
      const projectDir = join(cwd, '.ensemble', 'pi');
      await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
      const script = join(root, 'command.cjs');
      const marker = join(root, 'executed');
      await writeFile(script, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`);
      await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { fixture: {
        api: 'openai-completions', baseUrl: 'https://fixture.invalid',
        apiKey: `!${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`,
        models: [{ id: 'model' }],
      } } }));
      const options = { cwd, home: root, pi: { agentDir, projectDir }, env: {}, provider: 'fixture', modelId: 'model' };
      await expect(hasPiConductorAuth(options)).resolves.toBe(true);
      await expect(hasPiConductorAuth(options)).resolves.toBe(true);
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
