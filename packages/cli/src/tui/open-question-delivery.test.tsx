import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  element: undefined as React.ReactElement | undefined,
  send: vi.fn(),
  close: vi.fn(),
  resume: vi.fn(),
}));

vi.mock('ink', async (importOriginal) => {
  const ink = await importOriginal<typeof import('ink')>();
  return {
    ...ink,
    render: (element: React.ReactElement, options: Parameters<typeof ink.render>[1]) => {
      if (options && 'debug' in options && options.debug) return ink.render(element, options);
      mocks.element = element;
      return { unmount: vi.fn(), clear: vi.fn() };
    },
  };
});
vi.mock('./operator-text-area.js', () => import('./operator-text-area.test-double.js'));
vi.mock('../../../core/src/conductor/cursor-sdk-conductor-agent.js', () => ({
  createCursorSdkConductorAgentFactory: () => ({ create: mocks.resume, resume: mocks.resume }),
}));
vi.mock('../../../core/src/github/issue-context.js', () => ({
  fetchIssueContext: vi.fn(async () => ({
    issue: { owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1' },
    title: 'Test', body: 'body', state: 'OPEN', labels: [], comments: [],
  })),
}));
vi.mock('../../../core/src/github/resolve-github-auth-token.js', () => ({
  resolveGitHubAuthToken: vi.fn(async () => ({ token: 'test', source: 'GITHUB_TOKEN' })),
}));
vi.mock('../../../core/src/github/github-monitor.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../core/src/github/github-monitor.js')>(),
  createGitHubMonitor: () => ({
    start: vi.fn(), stop: vi.fn().mockResolvedValue(undefined), flush: vi.fn(),
    getCursor: () => ({ pullRequests: {} }), acknowledgeUpdates: vi.fn(),
    registerPullRequest: vi.fn(), unregisterPullRequest: vi.fn(),
  }),
}));

import { cleanup, render } from 'ink-testing-library';
import { createIssueSessionTuiHost } from './create-issue-session-tui-host.js';
import { createSessionDisplaySink } from '../display/create-session-display-sink.js';
import type { TuiViewModel } from './tui-view-model.js';
import { SessionLogger } from '../../../core/src/conductor/session/session-logger.js';
import type { SessionLogEvent } from '../../../core/src/conductor/session/events/session-log-event.js';
import { flushInkStdin } from './ink-test-keys.js';
import { runConductorSession } from '../../../core/src/conductor/conductor-session.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../../core/src/config/defaults.js';
import type { OperatorInputBindingApi } from '../../../core/src/conductor/operator-input-binding.js';
import type { ConductorAgentCreateOptions } from '../../../core/src/conductor/conductor-agent.js';
import type { AcpBridge } from '../../../core/src/acp/acp-bridge.js';
import { PermissionPipeline } from '../../../core/src/permission/permission-pipeline.js';
import { resolveEnsemblePaths } from '../../../core/src/ensemble-paths.js';
import { saveSessionResumeStore, SESSION_RESUME_STORE_VERSION } from '../../../core/src/session/session-resume-store.js';
import { SessionOwnership } from '../../../core/src/session/session-ownership.js';

const issueUrl = 'https://github.com/org/repo/issues/1';
let tempRoot = '';
const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');

afterEach(async () => {
  cleanup();
  if (stdinTty) Object.defineProperty(process.stdin, 'isTTY', stdinTty);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
  vi.unstubAllEnvs();
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
});

it.each(['pane', 'stream'] as const)('delivers TUI answers once through the %s host and core without running commands', async (layout) => {
  tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-tui-answer-'));
  vi.stubEnv('HOME', tempRoot);
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(tempRoot, '.ensemble'));
  vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  const agentId = 'answer-test';
  const inputs = [
    { input: 'close', id: 'close', label: 'Close option' },
    { input: 'exit', id: 'exit', label: 'Exit option' },
    { input: 'reconnect', id: 'reconnect', label: 'Reconnect option' },
    { input: 'close', id: 'option-close', label: 'close' },
    { input: 'exit', id: 'option-exit', label: 'exit' },
    { input: 'reconnect', id: 'option-reconnect', label: 'reconnect' },
    { input: '/recovery continue', id: '/recovery continue', label: 'Recovery' },
    { input: '/idle keep', id: '/idle keep', label: 'Delivery' },
    { input: '/recovery continue', id: '/recovery continue', label: '', text: true },
  ];
  const questions = inputs.map((item, index) => ({
    id: `inq-${index}`, question: 'Choose',
    responseType: 'text' in item ? 'text' as const : 'choice' as const,
    ...('text' in item ? {} : { choices: [{ id: item.id, label: item.label }] }),
    source: 'conductor' as const,
    status: 'open' as const, askedAt: index + 1,
  }));
  const storePath = resolveEnsemblePaths({ repoRoot: tempRoot }).canonicalSessionResumeStorePath(issueUrl, agentId);
  const owner = await SessionOwnership.acquire(storePath);
  await owner.runWrite((lease) => saveSessionResumeStore(storePath, {
    version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId, issueUrl, repoRoot: tempRoot,
    profile: { workers: [] }, openQuestions: questions, sequence: questions.length,
    workers: {}, updatedAt: 0, conductorBackend: 'cursor', cursorBootstrapComplete: true,
  }, owner, lease));
  await owner.closeWritesAndDrain();
  owner.release();
  mocks.send.mockReset().mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.resume.mockReset().mockResolvedValue({
    agentId, send: mocks.send, close: mocks.close,
    getUsage: vi.fn().mockResolvedValue({ usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }, runs: [] }),
  });
  const host = createIssueSessionTuiHost(undefined, { env: { ENSEMBLE_TUI_LAYOUT: layout } });
  const viewModel = (mocks.element!.props as { viewModel: TuiViewModel }).viewModel;
  const logger = new SessionLogger({ issueUrl, repoRoot: tempRoot });
  const events: SessionLogEvent[] = [];
  logger.subscribe(host.telemetrySink);
  logger.subscribe(createSessionDisplaySink({ backend: host.displayBackend }));
  logger.subscribe((event) => events.push(event));
  const tui = render(mocks.element!);
  let bound = false;
  let api: OperatorInputBindingApi | undefined;
  const session = runConductorSession({
    issueUrl, repoRoot: tempRoot, profile: { workers: [] }, resumeAgentId: agentId,
    ensembleConfig: { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' } },
    mcpConfigOptions: { userEnsembleRoot: join(tempRoot, 'user') },
    maxTurns: 20, permissionPipeline: new PermissionPipeline({}),
    registerProcessSignalHandlers: false, waitForOperatorExit: true,
    sessionLogger: logger,
    bindOperatorInput: (binding) => { api = binding; const dispose = host.bindOperatorInput(binding); bound = true; return dispose; },
  });
  try {
    await vi.waitFor(() => expect(bound).toBe(true));
    for (const [index, item] of inputs.entries()) {
      host.notifyReprompt();
      await flushInkStdin();
      tui.stdin.write(item.input);
      await flushInkStdin();
      tui.stdin.write('\r');
      await flushInkStdin();
      // Choice suggestions complete on the first Enter; slash-prefixed input submits directly.
      if (!item.input.startsWith('/')) {
        tui.stdin.write('\r');
        await flushInkStdin();
      }
      const report = `【open question 回答】inq-${index}: Choose → ${item.id} (by operator)`;
      await vi.waitFor(() => expect(mocks.send.mock.calls.filter(([text]) => String(text).includes(report))).toHaveLength(1));
      const dispatched = events.filter((event): event is Extract<SessionLogEvent, { type: 'operator.dispatched' }> =>
        event.type === 'operator.dispatched' && event.text.includes(report),
      );
      expect(dispatched).toHaveLength(1);
      const sentText = mocks.send.mock.calls.find(([text]) => String(text).includes(report))?.[0];
      expect(String(sentText)).toContain(dispatched[0].text);
      const activity = viewModel.getSnapshot().activityLog;
      expect(activity.filter((entry) => entry.label === 'operator' && entry.text === dispatched[0].text)).toHaveLength(1);
      expect(activity.filter((entry) => entry.label === 'observation' && entry.text.includes(`Choose → ${item.id}`))).toHaveLength(0);
      const recorded = events.filter((event) => event.type === 'escalation.recorded');
      expect(recorded).toHaveLength(index + 1);
      expect(recorded[index]).toMatchObject({ record: { question: 'Choose', answer: item.id } });
    }
    for (const [index, item] of inputs.entries()) {
      const report = `【open question 回答】inq-${index}: Choose → ${item.id} (by operator)`;
      expect(mocks.send.mock.calls.filter(([text]) => String(text).includes(report))).toHaveLength(1);
    }
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.resume).toHaveBeenCalledTimes(1);
  } finally {
    api?.submit('/close');
    await session;
    tui.unmount();
    host.dispose();
  }
}, 30_000);

it.each(['pane', 'stream'] as const)('shows measured conductor and worker totals through core and the %s TUI', async (layout) => {
  tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-tui-worker-usage-'));
  vi.stubEnv('HOME', tempRoot);
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(tempRoot, '.ensemble'));
  vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  let tools: ConductorAgentCreateOptions['customTools'];
  mocks.send.mockReset().mockResolvedValue({ runId: 'run', status: 'finished', result: 'done', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: 500, cacheWriteTokens: 20 } });
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.resume.mockReset().mockImplementation(async (options) => {
    tools = options.customTools;
    return { agentId: 'usage-test', send: mocks.send, close: mocks.close, getUsage: vi.fn().mockResolvedValue({ usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }, runs: [] }) };
  });
  const host = createIssueSessionTuiHost(undefined, { env: { ENSEMBLE_TUI_LAYOUT: layout } });
  const viewModel = (mocks.element!.props as { viewModel: TuiViewModel }).viewModel;
  const logger = new SessionLogger({ issueUrl, repoRoot: tempRoot });
  logger.subscribe(host.telemetrySink);
  logger.subscribe(createSessionDisplaySink({ backend: host.displayBackend }));
  const tui = render(mocks.element!);
  let api: OperatorInputBindingApi | undefined;
  const config = {
    ...DEFAULT_ENSEMBLE_CONFIG,
    conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' as const },
    session: { ...DEFAULT_ENSEMBLE_CONFIG.session, lazyWorkers: true },
  };
  const bridge = {
    newSession: vi.fn().mockResolvedValue('session-worker'),
    promptSession: vi.fn(async (_id: string, prompt: string) => {
      if (prompt === 'estimated') return { stopReason: 'end_turn', responseText: 'estimated response' };
      if (prompt === 'measured') return { stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 50, cacheReadTokens: 999 } };
      if (prompt === 'invalid') return { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: -1 } };
      return { stopReason: 'end_turn', usage: { inputTokens: 12000, outputTokens: 0 } };
    }),
    cancelSession: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
  } as unknown as AcpBridge;
  const session = runConductorSession({
    issueUrl, repoRoot: tempRoot, profile: { workers: [{ name: 'impl', kind: 'implementer' }] },
    ensembleConfig: config, defaultAcp: { defaultAcpCommand: process.execPath },
    workerWorktree: { path: tempRoot, branch: 'main', issue: { owner: 'org', repo: 'repo', number: 1, url: issueUrl }, inRepo: true },
    connectAcp: vi.fn().mockResolvedValue(bridge), permissionPipeline: new PermissionPipeline({}),
    disableGitHubMonitor: true, disablePermissionDeadlockMonitor: true,
    maxTurns: 50, registerProcessSignalHandlers: false, waitForOperatorExit: true, sessionLogger: logger,
    bindOperatorInput: (binding) => { api = binding; return host.bindOperatorInput(binding); },
  });
  try {
    await vi.waitFor(() => { expect(api).toBeDefined(); expect(tools).toBeDefined(); });
    await vi.waitFor(() => expect(tui.lastFrame()).toMatch(/conductor:.*in 620 \/ out 10/));
    await tools!.prompt_worker!.execute({ worker: 'impl', instruction: 'estimated' });
    await vi.waitFor(() => expect(tui.lastFrame()).toContain('in 12k / out 0'));
    await tools!.prompt_worker!.execute({ worker: 'impl', instruction: 'measured' });
    await vi.waitFor(() => expect(tui.lastFrame()).toContain('in 13.3k / out 50'));
    expect(tui.lastFrame()).not.toContain('999');
    const expectWorkerUsageHidden = (outputTokens: number) => {
      expect(viewModel.getSnapshot().displayState.workers.impl?.tokenTotals).toEqual({ inputTokens: null, outputTokens });
      const workerRow = (tui.lastFrame() ?? '').split('\n').find((line) => line.includes('impl (implementer)'));
      expect(workerRow).toBeDefined();
      expect(workerRow).not.toMatch(/in \S+ \/ out|\?/);
    };
    await tools!.prompt_worker!.execute({ worker: 'impl', instruction: 'invalid' });
    await vi.waitFor(() => expectWorkerUsageHidden(51));
    await tools!.prompt_worker!.execute({ worker: 'impl', instruction: 'measured' });
    await vi.waitFor(() => expectWorkerUsageHidden(101));

    mocks.send.mockResolvedValue({ runId: 'invalid-conductor', status: 'finished', result: 'done', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, cacheReadTokens: -1 } });
    api!.submit('invalidate conductor usage');
    await vi.waitFor(() => expect(viewModel.getSnapshot().displayState.workers.conductor?.tokenTotals?.inputTokens).toBeNull());
    const afterInvalid = viewModel.getSnapshot().displayState.workers.conductor!.tokenTotals!.outputTokens!;
    const expectConductorUsageHidden = () => {
      const row = (tui.lastFrame() ?? '').split('\n').find((line) => line.includes('conductor:'));
      expect(row).toBeDefined();
      expect(row).not.toMatch(/in \S+ \/ out|\?/);
    };
    await vi.waitFor(expectConductorUsageHidden);
    mocks.send.mockResolvedValue({ runId: 'valid-conductor', status: 'finished', result: 'done', usage: { inputTokens: 1, outputTokens: 10, totalTokens: 11 } });
    api!.submit('valid conductor usage');
    await vi.waitFor(() => expect(viewModel.getSnapshot().displayState.workers.conductor?.tokenTotals).toEqual({ inputTokens: null, outputTokens: afterInvalid + 10 }));
    await vi.waitFor(expectConductorUsageHidden);
  } finally {
    api?.submit('/exit');
    await session;
    tui.unmount();
    host.dispose();
  }
}, 30_000);
