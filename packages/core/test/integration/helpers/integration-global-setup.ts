import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    integrationTempRoot: string;
  }
}

// Vitest owns this root for the entire invocation, including skipped files.
export default function setup(project: TestProject): () => void {
  const root = mkdtempSync(join(tmpdir(), 'agents-ensemble-integration-'));
  try {
    project.provide('integrationTempRoot', root);
    return () => rmSync(root, { recursive: true, force: true });
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
