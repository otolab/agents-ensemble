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
import { flushInkStdin, INK_TEST_KEYS } from './ink-test-keys.js';
import { runConductorSession } from '../../../core/src/conductor/conductor-session.js';
import { DEFAULT_ENSEMBLE_CONFIG } from '../../../core/src/config/defaults.js';
import type { OperatorInputBindingApi } from '../../../core/src/conductor/operator-input-binding.js';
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

it('delivers TUI free input as a normal operator message without resolving the sole open question', async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-tui-general-'));
  vi.stubEnv('HOME', tempRoot);
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(tempRoot, '.ensemble'));
  vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  const agentId = 'general-test';
  const question = {
    id: 'inq-1',
    question: 'Proceed?',
    responseType: 'choice' as const,
    choices: [{ id: 'yes', label: 'Yes, proceed' }],
    source: 'conductor' as const,
    status: 'open' as const,
    askedAt: 1,
  };
  const storePath = resolveEnsemblePaths({ repoRoot: tempRoot }).canonicalSessionResumeStorePath(issueUrl, agentId);
  const owner = await SessionOwnership.acquire(storePath);
  await owner.runWrite((lease) => saveSessionResumeStore(storePath, {
    version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId, issueUrl, repoRoot: tempRoot,
    profile: { workers: [] }, openQuestions: [question], sequence: 1,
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
  const host = createIssueSessionTuiHost(undefined, { env: { ENSEMBLE_TUI_LAYOUT: 'pane' } });
  const tui = render(mocks.element!);
  let bound = false;
  let api: OperatorInputBindingApi | undefined;
  const session = runConductorSession({
    issueUrl, repoRoot: tempRoot, profile: { workers: [] }, resumeAgentId: agentId,
    ensembleConfig: { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' } },
    mcpConfigOptions: { userEnsembleRoot: join(tempRoot, 'user') },
    maxTurns: 20, permissionPipeline: new PermissionPipeline({}),
    registerProcessSignalHandlers: false, waitForOperatorExit: true,
    bindOperatorInput: (binding) => { api = binding; const dispose = host.bindOperatorInput(binding); bound = true; return dispose; },
  });
  try {
    await vi.waitFor(() => expect(bound).toBe(true));
    host.notifyReprompt();
    await flushInkStdin();
    // Select the trailing free-input entry, then submit ordinary text.
    tui.stdin.write(INK_TEST_KEYS.shiftUpArrow);
    await flushInkStdin();
    tui.stdin.write('general follow-up');
    await flushInkStdin();
    tui.stdin.write('\r');
    await flushInkStdin();
    await vi.waitFor(() => expect(mocks.send.mock.calls.some(([text]) => String(text).includes('general follow-up'))).toBe(true));
    const generalCall = mocks.send.mock.calls.find(([text]) => String(text).includes('general follow-up'));
    expect(String(generalCall?.[0])).not.toContain('【open question 回答】');
    // The sole open question remains unanswered after the general message.
    expect(api?.getContext().openQuestions).toHaveLength(1);
    expect(api?.getContext().openQuestions[0]).toMatchObject({ id: 'inq-1', status: 'open' });
  } finally {
    api?.submit('/close');
    await session;
    tui.unmount();
    host.dispose();
  }
}, 30_000);


it.each(['pane', 'stream'] as const)(
  'holds a typed draft as free input when the question arrives mid-session (%s)',
  async (layout) => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ensemble-tui-arrival-'));
    vi.stubEnv('HOME', tempRoot);
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(tempRoot, '.ensemble'));
    vi.stubEnv('ENSEMBLE_OPERATOR_MESSAGE', '');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    const agentId = 'arrival-test';
    const storePath = resolveEnsemblePaths({ repoRoot: tempRoot }).canonicalSessionResumeStorePath(issueUrl, agentId);
    const owner = await SessionOwnership.acquire(storePath);
    await owner.runWrite((lease) => saveSessionResumeStore(storePath, {
      version: SESSION_RESUME_STORE_VERSION, conductorAgentId: agentId, issueUrl, repoRoot: tempRoot,
      profile: { workers: [] }, openQuestions: [], sequence: 0,
      workers: {}, updatedAt: 0, conductorBackend: 'cursor', cursorBootstrapComplete: true,
    }, owner, lease));
    await owner.closeWritesAndDrain();
    owner.release();

    type AskHumanTool = {
      execute: (args: Record<string, unknown>) => Promise<{
        structuredContent?: { id?: string };
      }>;
    };
    let askHuman: AskHumanTool | undefined;
    mocks.send.mockReset().mockResolvedValue({ runId: 'run', status: 'finished', result: 'done' });
    mocks.close.mockReset().mockResolvedValue(undefined);
    mocks.resume.mockReset().mockImplementation(async (_id: string, options: { customTools?: Record<string, unknown> }) => {
      askHuman = options.customTools?.ask_human as AskHumanTool | undefined;
      return {
        agentId, send: mocks.send, close: mocks.close,
        getUsage: vi.fn().mockResolvedValue({ usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }, runs: [] }),
      };
    });

    const host = createIssueSessionTuiHost(undefined, { env: { ENSEMBLE_TUI_LAYOUT: layout } });
    const tui = render(mocks.element!);
    let bound = false;
    let api: OperatorInputBindingApi | undefined;
    const session = runConductorSession({
      issueUrl, repoRoot: tempRoot, profile: { workers: [] }, resumeAgentId: agentId,
      ensembleConfig: { ...DEFAULT_ENSEMBLE_CONFIG, conductor: { ...DEFAULT_ENSEMBLE_CONFIG.conductor, backend: 'cursor' } },
      mcpConfigOptions: { userEnsembleRoot: join(tempRoot, 'user') },
      maxTurns: 20, permissionPipeline: new PermissionPipeline({}),
      registerProcessSignalHandlers: false, waitForOperatorExit: true,
      bindOperatorInput: (binding) => { api = binding; const dispose = host.bindOperatorInput(binding); bound = true; return dispose; },
    });
    try {
      await vi.waitFor(() => expect(bound).toBe(true));
      host.notifyReprompt();
      await flushInkStdin();
      expect(api?.getContext().openQuestions).toHaveLength(0);

      // Type a draft while there are no questions.
      tui.stdin.write('general note for conductor');
      await flushInkStdin();

      // A question arrives in the running session.
      await vi.waitFor(() => expect(askHuman).toBeDefined());
      const enqueued = await askHuman!.execute({ question: 'Proceed?', responseType: 'yes_no' });
      host.notifyReprompt();
      await flushInkStdin();
      expect(api?.getContext().openQuestions.map((q) => q.id)).toEqual([enqueued.structuredContent?.id]);

      // Enter sends the draft as a normal operator message.
      tui.stdin.write('\r');
      await flushInkStdin();
      await vi.waitFor(() =>
        expect(mocks.send.mock.calls.some(([text]) => String(text).includes('general note for conductor'))).toBe(true),
      );
      const call = mocks.send.mock.calls.find(([text]) => String(text).includes('general note for conductor'));
      expect(String(call?.[0])).not.toContain('【open question 回答】');

      // The question is not resolved.
      await vi.waitFor(() => expect(api?.getContext().openQuestions).toHaveLength(1));
      expect(api?.getContext().openQuestions[0]).toMatchObject({
        id: enqueued.structuredContent?.id,
        status: 'open',
      });
    } finally {
      api?.submit('/close');
      await session;
      tui.unmount();
      host.dispose();
    }
  },
  30_000,
);
