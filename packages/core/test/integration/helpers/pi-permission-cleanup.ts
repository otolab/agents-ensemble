import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { inspect } from 'node:util';

interface CleanupResources {
  client?: { close(): Promise<void> };
  server?: Server;
  root: string;
}

interface RemovalOperations {
  remove(root: string): Promise<void>;
  remaining(root: string): Promise<string[]>;
  delay(ms: number): Promise<void>;
}

const removalOperations: RemovalOperations = {
  remove: (root) => rm(root, { recursive: true, force: true }),
  remaining: (root) => readdir(root, { recursive: true }),
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Remove a test root with a bounded retry for concurrent directory writes. */
export async function removePiPermissionRoot(
  root: string,
  operations: RemovalOperations = removalOperations,
): Promise<void> {
  if (!root) return;

  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await operations.remove(root);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOTEMPTY' || attempt >= 3) throw error;
        await operations.delay((attempt + 1) * 100);
      }
    }
  } catch (error) {
    let details: string;
    try {
      const paths = await operations.remaining(root);
      const listed = paths.slice(0, 50).map((path) => join(root, path));
      details = listed.length ? listed.join('\n') : '(none found)';
      if (paths.length > listed.length) details += `\n... ${paths.length - listed.length} more`;
    } catch (diagnosticError) {
      details = `could not list remaining paths: ${String(diagnosticError)}`;
    }
    throw new Error(`Failed to remove Pi permission test root ${root}; remaining paths:\n${details}`, { cause: error });
  }
}

/** Try every cleanup step, retaining all errors for Vitest to report. */
export async function cleanupPiPermissionResources(
  resources: CleanupResources,
  removeRoot: (root: string) => Promise<void> = removePiPermissionRoot,
): Promise<void> {
  const errors: unknown[] = [];
  for (const cleanup of [
    () => resources.client?.close(),
    () => resources.server?.listening
      ? new Promise<void>((resolve, reject) => resources.server!.close((error) => error ? reject(error) : resolve()))
      : undefined,
    () => removeRoot(resources.root),
  ]) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) {
    // Vitest reports the AggregateError message but does not print its errors array.
    const details = errors.map((error) => inspect(error, { depth: 5 })).join('\n');
    throw new AggregateError(errors, `Pi permission test cleanup failed:\n${details}`);
  }
}
