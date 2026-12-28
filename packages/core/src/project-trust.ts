import { realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent';
import { resolveUserEnsembleRoot } from './resolve-user-ensemble-root.js';

/** A project identity and the decision stored directly for that identity. */
export interface ProjectTrustStatus {
  projectRoot: string;
  decision: boolean | null;
  trusted: boolean;
  /** Store could not be read; the effective decision remains user-only. */
  error?: string;
}

export interface ProjectTrustOptions {
  /** Explicit user root, primarily for isolated callers and tests. */
  userEnsembleRoot?: string;
}

function store(options: ProjectTrustOptions): ProjectTrustStore {
  return new ProjectTrustStore(join(resolveUserEnsembleRoot(options), 'project-trust'));
}

/** Resolve an existing project root to its filesystem identity. */
export function canonicalProjectRoot(projectRoot: string): string {
  return realpathSync(resolve(projectRoot));
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

/** Do not interpret a decision on a parent directory as a project decision. */
export function getProjectTrust(
  projectRoot: string,
  options: ProjectTrustOptions = {},
): ProjectTrustStatus {
  const root = canonicalProjectRoot(projectRoot);
  const trustPath = join(resolveUserEnsembleRoot(options), 'project-trust', 'trust.json');
  const unknown = (error: unknown): ProjectTrustStatus => ({
    projectRoot: root,
    decision: null,
    trusted: false,
    error: error instanceof Error ? error.message : String(error),
  });
  try {
    statSync(trustPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { projectRoot: root, decision: null, trusted: false };
    }
    return unknown(error);
  }
  try {
    const entry = store(options).getEntry(root);
    const decision = entry && samePath(entry.path, root) ? entry.decision : null;
    return { projectRoot: root, decision, trusted: decision === true };
  } catch (error) {
    return unknown(error);
  }
}

/** Set or remove only the decision for this project, not its ancestors. */
export function setProjectTrust(
  projectRoot: string,
  decision: boolean | null,
  options: ProjectTrustOptions = {},
): ProjectTrustStatus {
  const root = canonicalProjectRoot(projectRoot);
  store(options).set(root, decision);
  return getProjectTrust(root, options);
}
