import { executeIssueCommand as issue, issueCommandExitCode } from '../../dist/issue-command.js';
import { executeRunCommand as run, runCommandExitCode, listRunWorkspaces, formatRunWorkspaceListText } from '../../dist/run-command.js';
import { runConductorSession } from '../../../core/dist/conductor/conductor-session.js';
import { WorkerRuntime } from '../../../core/dist/runtime/worker-runtime.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../../core/dist/config/defaults.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export { issueCommandExitCode, runCommandExitCode, listRunWorkspaces, formatRunWorkspaceListText };

// Config, profile, brief, some GitHub responses, conductor and ACP are fake.
// CLI parsing/action, session, runtime, UDS and process exit remain real.
globalThis.fetch = async input => {
  const { pathname } = new URL(String(input));
  if (pathname === '/repos/org/repo/issues/1') return Response.json({ title: 'fixture', body: '', state: 'open', labels: [] });
  if (pathname === '/repos/org/repo/issues/1/comments') return Response.json([]);
  if (pathname === '/user') return Response.json({ login: 'fixture' });
  throw new Error(`Unexpected fixture fetch: ${pathname}`);
};
const originalShutdown = WorkerRuntime.prototype.shutdown;
WorkerRuntime.prototype.shutdown = function (options) {
  if (options?.force) process.stdout.write('FIXTURE_FORCE_TEARDOWN\n');
  return originalShutdown.call(this, options);
};
const mode = process.env.CLOSING_FIXTURE_MODE ?? 'idle';
let gated = false;
const input = mode === 'uds' ? createInterface({ input: process.stdin }) : undefined;
const nextInput = () => new Promise(resolve => input.once('line', resolve));
async function socketPath() {
  const directory = (await readdir(process.env.TMPDIR)).find(name => name.startsWith('ens-oq-'));
  if (!directory) throw new Error('fixture control socket missing');
  return join(process.env.TMPDIR, directory, 's.sock');
}
const cleanupFault = ['disposer', 'phase-workers', 'phase-conductor'].includes(mode);
const withWorker = ['active', 'stop-fail', 'close-fail'].includes(mode) || cleanupFault;
let finishWork;
let workStarted;
const started = new Promise(resolve => { workStarted = resolve; });
const work = new Promise(resolve => { finishWork = resolve; });
const bridge = {
  newSession: async () => 'worker-fixture',
  promptSession: async (_id, prompt) => {
    if (prompt === 'fixture work') { process.stdout.write('FIXTURE_WORK_STARTED\n'); workStarted(); return work; }
    if (prompt.includes('新しい業務を開始せず')) {
      process.stdout.write('FIXTURE_STOP_PROMPT\n');
      return { stopReason: mode === 'stop-fail' ? 'cancelled' : 'end_turn', responseText: 'PRIVATE_STOP_RESPONSE' };
    }
    return { stopReason: 'end_turn', responseText: 'ready' };
  },
  cancelSession: () => { process.stdout.write('FIXTURE_CANCEL\n'); finishWork({ stopReason: 'cancelled' }); },
  close: async () => { process.stdout.write('FIXTURE_CLOSE\n'); if (mode === 'close-fail') throw new Error('fixture close failure'); },
};
let customTools;
const conductor = {
  agentId: 'fixture-agent',
  send: async message => {
    if (mode === 'run-input') process.stdout.write(`FIXTURE_SEND ${JSON.stringify(message)}\n`);
    if (mode === 'ordinary-error') throw new Error('fixture ordinary error');
    if (withWorker) { await customTools.prompt_worker.execute({ worker: 'worker', instruction: 'fixture work' }); await started; }
    if (cleanupFault) process.stdout.write(`FIXTURE_SOCKET ${await socketPath()}\n`);
    if (mode === 'uds') {
      process.stdout.write(`FIXTURE_BOOTSTRAP_SOCKET ${await socketPath()}\n`);
      await nextInput();
    } else {
      process.stdout.write('FIXTURE_BOOTSTRAP_PENDING\n');
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return { runId: 'fixture-run', status: 'finished', promptCompleted: true, result: 'done' };
  },
  close: async () => { process.stdout.write('FIXTURE_CONDUCTOR_CLOSE\n'); },
  getUsage: async () => {
    if (mode === 'uds' && gated) {
      process.stdout.write(`FIXTURE_CLOSING_SOCKET ${await socketPath()}\n`);
      await nextInput();
      input.close();
    }
    return {};
  },
};
const factory = { create: async input => { customTools = input.customTools; return conductor; }, resume: async input => { customTools = input.customTools; return conductor; } };
const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
config.github.monitor.enabled = false;
const deps = {
  loadEnsembleConfig: async () => config,
  loadProfile: async () => { if (mode === 'ordinary-error') throw new Error('fixture ordinary error'); return { profile: { workers: withWorker ? [{ name: 'worker', kind: 'implementer' }] : [] } }; },
  isOperatorInputTty: () => mode === 'run-input' && Boolean(process.stdin.isTTY),
  isOperatorRecoveryInspectionTty: () => false,
};
function session(options) {
  if (mode === 'run-input') options.sessionLogger.subscribe(event => {
    if (event.type === 'session.post_loop_wait') process.stdout.write('FIXTURE_POST_LOOP\n');
  });
  if (mode.startsWith('phase-')) options.sessionLogger.subscribe(event => {
    if (event.type === 'harness.teardown.phase' && event.phase === mode.slice('phase-'.length)) throw new Error('PRIVATE_PHASE_FAILURE');
  });
  const bindOperatorInput = mode === 'disposer' ? api => {
    const dispose = options.bindOperatorInput?.(api);
    return () => { dispose?.(); throw new Error('PRIVATE_DISPOSER_FAILURE'); };
  } : options.bindOperatorInput;
  return runConductorSession({ ...options, bindOperatorInput, ensembleConfig: config, mcpConfigOptions: { userEnsembleRoot: process.env.CLOSING_FIXTURE_HOME },
    conductorAgentFactory: factory, connectAcp: async () => bridge, disableGitHubMonitor: true,
    disablePermissionDeadlockMonitor: true, registerProcessSignalHandlers: false,
    onSendComplete: () => { gated = true; if (mode === 'closing-exception') throw new Error('PRIVATE_CLOSING_EXCEPTION'); } });
}
export function executeIssueCommand(ref, options) { return issue(ref, options, { ...deps, runIssueSession: session }); }
export function executeRunCommand(options) { return run(options, { ...deps, runConductorSession: session, resolveWorkspaceSlugKey: async () => 'fixture', readBriefFile: async () => 'fixture brief' }); }
