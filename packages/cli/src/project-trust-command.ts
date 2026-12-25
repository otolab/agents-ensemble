import * as readline from 'node:readline/promises';
import { stdin, stderr } from 'node:process';
import { getProjectTrust, setProjectTrust, type ProjectTrustStatus } from '@agents-ensemble/core';

export function formatProjectTrust(status: ProjectTrustStatus, saved = false): string {
  const decision = status.decision === null ? 'unconfirmed' : status.decision ? 'allowed' : 'denied';
  const error = status.error ? `\n${saved ? 'Decision saved, but rereading failed' : 'Trust store read failed'}: ${status.error}` : '';
  return `Project root: ${status.projectRoot}\nDecision: ${decision} (direct)\nEffective: ${status.trusted ? 'project and user resources' : 'user resources only'}${error}\nChanges apply on the next start or resume.`;
}

/** Resolve once before loading project resources. Noninteractive unknown is user-only. */
export async function resolveStartupProjectTrust(repoRoot: string): Promise<ProjectTrustStatus> {
  let status = getProjectTrust(repoRoot);
  if (status.error) stderr.write(`ensemble: trust store read failed: ${status.error}\n`);
  if (status.decision === null && stdin.isTTY) {
    const rl = readline.createInterface({ input: stdin, output: stderr });
    try {
      const answer = (await rl.question(
        `Trust project ${status.projectRoot}? This permits its .ensemble and .agents definitions.\n[y] allow, [n] deny, [Enter] continue user-only without saving: `,
      )).trim().toLowerCase();
      if (answer === 'y' || answer === 'yes') status = setProjectTrust(status.projectRoot, true);
      else if (answer === 'n' || answer === 'no') status = setProjectTrust(status.projectRoot, false);
      if (status.error && (answer === 'y' || answer === 'yes' || answer === 'n' || answer === 'no')) {
        stderr.write(`ensemble: decision saved, but trust store rereading failed: ${status.error}\n`);
      }
    } finally {
      rl.close();
    }
  }
  stderr.write(`ensemble: project ${status.projectRoot}: ${status.trusted ? 'trusted' : 'user-only'} (${status.decision === null ? 'unconfirmed' : status.decision ? 'allowed' : 'denied'})\n`);
  return status;
}
