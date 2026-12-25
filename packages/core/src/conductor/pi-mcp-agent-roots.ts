import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMcpExtension } from '@earendil-works/pi-coding-agent';

type PiMcpExtensionOptions = NonNullable<
  Parameters<typeof createMcpExtension>[0]
>;

/**
 * Pi 1.11.0 doesn't export its MCP credential store or auth-file backend from
 * the package root. Resolve those bundled modules relative to the installed
 * package entry so MCP storage follows ensemble's explicit agentDir instead
 * of the SDK's process-global getAgentDir() fallback.
 */
export async function createPiMcpAgentRootOptions(
  agentDir: string,
): Promise<Pick<PiMcpExtensionOptions, 'credentials' | 'logPath'>> {
  const packageEntry = resolvePiCodingAgentEntry();
  const [runtime, authStorage] = await Promise.all([
    import(new URL('./extensions/mcp/runtime.js', packageEntry).href),
    import(new URL('./core/auth-storage.js', packageEntry).href),
  ]);
  const backend = new authStorage.FileAuthStorageBackend(
    join(agentDir, 'mcp-auth.json'),
  );

  return {
    credentials: new runtime.McpOAuthCredentialStore(backend, agentDir),
    logPath: join(agentDir, 'mcp.log'),
  };
}

function resolvePiCodingAgentEntry(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (true) {
    const packageRoot = join(
      directory,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
    );
    try {
      const packageJson = JSON.parse(
        readFileSync(join(packageRoot, 'package.json'), 'utf8'),
      ) as {
        exports?: Record<
          string,
          { import?: string } | undefined
        >;
      };
      const rootExport = packageJson.exports?.['.'];
      const entry =
        typeof rootExport === 'object' ? rootExport?.import : undefined;
      if (!entry) {
        throw new Error(
          'Pi coding-agent package has no ESM package-root export.',
        );
      }
      return pathToFileURL(join(packageRoot, entry)).href;
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        const parent = dirname(directory);
        if (parent === directory) break;
        directory = parent;
        continue;
      }
      throw error;
    }
  }
  throw new Error(
    'Could not resolve @earendil-works/pi-coding-agent from the core package.',
  );
}
