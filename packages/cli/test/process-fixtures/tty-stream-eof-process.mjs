import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeIssueCommand } from '../../dist/issue-command.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../../core/dist/config/defaults.js';
import { runConductorSession } from '../../../core/dist/conductor/conductor-session.js';
import { setProjectTrust } from '../../../core/dist/project-trust.js';

// A real PTY and Ink host, with EOF injected on Node's actual stdin stream.
// This is not an OS-level PTY hangup: stdout remains available for observations.
const repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-tty-eof-'));
const userEnsembleRoot = await mkdtemp(join(tmpdir(), 'ensemble-tty-eof-user-'));
const userRoot = join(userEnsembleRoot, '.ensemble');
process.env.HOME = userEnsembleRoot;
process.env.USERPROFILE = userEnsembleRoot;
process.env.ENSEMBLE_USER_ROOT = userRoot;
setProjectTrust(repoRoot, true, { userEnsembleRoot: userRoot });
process.env.GITHUB_TOKEN = 'process-test-token';
execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'tty-eof@example.test'], { cwd: repoRoot });
execFileSync('git', ['config', 'user.name', 'TTY EOF test'], { cwd: repoRoot });
execFileSync('git', ['commit', '--allow-empty', '-m', 'Initialize'], { cwd: repoRoot, stdio: 'ignore' });

const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
config.github.monitor.enabled = false;
config.github.auth.allowGhAuthTokenFallback = false;
globalThis.fetch = async (input) => {
  const { pathname } = new URL(String(input));
  if (pathname === '/repos/org/repo/issues/1') return Response.json({ title: 'EOF test', body: '', state: 'open', labels: [] });
  if (pathname === '/repos/org/repo/issues/1/comments') return Response.json([]);
  if (pathname === '/user') return Response.json({ login: 'process-test' });
  if (pathname === '/search/issues') return Response.json({ items: [] });
  throw new Error(`Unexpected GitHub API request: ${pathname}`);
};

const shutdown = new AbortController();
let api;
let releaseFirst;
let eofObserved = false;
let firstSent = false;
let laterSent = false;
let sessionReturned = false;
let teardownBeforeEof = false;
let failure;
const firstGate = new Promise(resolve => { releaseFirst = resolve; });
const onEnd = () => {
  try {
    if (!firstSent || sessionReturned || shutdown.signal.aborted) throw new Error('EOF occurred outside the leased send');
    eofObserved = true;
    const accepted = api.submit('later via session binding');
    if (!accepted) throw new Error('Session rejected input after stdin EOF');
    process.stdout.write('TTY_EOF_ACCEPTED_LATER\n');
  } catch (error) {
    failure = error;
    shutdown.abort();
  } finally { releaseFirst(); }
};
process.stdin.once('end', onEnd);
const conductor = {
  agentId: 'tty-eof-agent',
  send: async (message) => {
    if (message.includes('accepted before eof')) {
      if (firstSent) throw new Error('First input was replayed');
      firstSent = true;
      process.stdout.write('TTY_EOF_FIRST_SEND\n');
      // Real ReadStream end, not a fabricated Driver shutdown or a Ctrl-D key.
      process.stdin.push(null);
      await firstGate;
    } else if (message.includes('later via session binding')) {
      if (!eofObserved || laterSent) throw new Error('Unexpected later send');
      laterSent = true;
      process.stdout.write('TTY_EOF_LATER_SEND\n');
      queueMicrotask(() => shutdown.abort());
    }
    return { runId: 'tty-eof-run', status: 'finished', result: 'done' };
  },
  close: async () => {},
  getUsage: async () => ({}),
};

try {
  await executeIssueCommand(
    'https://github.com/org/repo/issues/1',
    { repoRoot, conductorCwd: repoRoot, worktree: 'in-repo', initialOperatorMessage: 'accepted before eof' },
    {
      loadEnsembleConfig: async () => config,
      loadProfile: async () => ({ profile: { workers: [] } }),
      runIssueSession: (sessionOptions) => {
        sessionOptions.sessionLogger?.subscribe(event => {
          if (event.type === 'harness.teardown.phase' && !eofObserved) teardownBeforeEof = true;
        });
        return runConductorSession({
          ...sessionOptions,
          ensembleConfig: config,
          mcpConfigOptions: { userEnsembleRoot: userRoot },
          conductorAgentFactory: { create: async () => conductor, resume: async () => conductor },
          shutdownSignal: shutdown.signal,
          registerProcessSignalHandlers: false,
          bindOperatorInput: binding => {
            api = binding;
            return sessionOptions.bindOperatorInput?.(binding);
          },
        });
      },
    },
  );
  sessionReturned = true;
  if (failure) throw failure;
  if (!firstSent || !eofObserved || !laterSent || teardownBeforeEof) {
    throw new Error(`EOF boundary not reached: ${JSON.stringify({ firstSent, eofObserved, laterSent, teardownBeforeEof })}`);
  }
  process.stdout.write('TTY_EOF_FIXTURE_DONE\n');
} finally {
  process.stdin.off('end', onEnd);
  await rm(repoRoot, { recursive: true, force: true });
  await rm(userEnsembleRoot, { recursive: true, force: true });
}
