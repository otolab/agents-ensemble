import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as issueContextModule from '../github/issue-context.js';
import * as resolveGitHubAuthTokenModule from '../github/resolve-github-auth-token.js';
import { PermissionPipeline } from '../permission/permission-pipeline.js';
import { MAX_TURNS_OPEN_QUESTION_TEXT } from '../escalation/enqueue-max-turns-question.js';
import type { OperatorInputBindingApi } from './operator-input-binding.js';
import { createTestOperatorInputBinding } from './testing/test-operator-input-binding.js';
import { runIssueSession } from './issue-session.js';
import { createMockConductorGetUsage } from '../testing/mock-conductor-get-usage.js';
import type { ConductorAgentCreateOptions } from './conductor-agent.js';

const TEST_ISSUE = {
  owner: 'org',
  repo: 'repo',
  number: 1,
  url: 'https://github.com/org/repo/issues/1',
};

const {
  mockSend,
  mockClose,
  mockCreate,
  mockCreateCursorSdkConductorAgentFactory,
} = vi.hoisted(() => {
  const mockSend = vi.fn();
  const mockClose = vi.fn().mockResolvedValue(undefined);
  const mockCreate = vi.fn();
  const mockCreateCursorSdkConductorAgentFactory = vi.fn();
  return {
    mockSend,
    mockClose,
    mockCreate,
    mockCreateCursorSdkConductorAgentFactory,
  };
});

let conductorTools: NonNullable<ConductorAgentCreateOptions['customTools']> = {};
let userEnsembleRoot = '';
let repoRoot = '';

vi.mock('./cursor-sdk-conductor-agent.js', () => ({
  createCursorSdkConductorAgentFactory: mockCreateCursorSdkConductorAgentFactory,
}));

describe('runIssueSession', () => {
  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'ensemble-issue-session-repo-'));
    userEnsembleRoot = await mkdtemp(
      join(tmpdir(), 'ensemble-issue-session-user-'),
    );
    vi.stubEnv('ENSEMBLE_USER_ROOT', userEnsembleRoot);
    vi.spyOn(issueContextModule, 'fetchIssueContext').mockResolvedValue({
      issue: TEST_ISSUE,
      title: 'Test',
      body: 'Test issue body for conductor.',
      state: 'OPEN',
      labels: [],
      comments: [],
    });
    vi.spyOn(resolveGitHubAuthTokenModule, 'resolveGitHubAuthToken').mockResolvedValue({
      token: 'test-github-token',
      source: 'GITHUB_TOKEN',
    });
    mockSend.mockReset();
    mockClose.mockClear();
    mockCreate.mockReset();
    mockCreateCursorSdkConductorAgentFactory.mockReset();
    mockCreateCursorSdkConductorAgentFactory.mockReturnValue({
      create: mockCreate,
      resume: mockCreate,
    });
    mockCreate.mockImplementation(async (options) => {
      conductorTools = options.customTools ?? {};
      return {
        agentId: 'agent-test',
        send: mockSend,
        close: mockClose,
        getUsage: createMockConductorGetUsage(),
      };
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(userEnsembleRoot, { recursive: true, force: true });
    await rm(repoRoot, { recursive: true, force: true });
    userEnsembleRoot = '';
    repoRoot = '';
  });

  it('enqueues max-turns open question and resumes after operator input', async () => {
    mockSend
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'completed autonomous turn',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'conductor-ok',
      });

    const operator = createTestOperatorInputBinding((context) => {
      const maxTurnsQuestion = context.openQuestions.find(
        (question) => question.source === 'max_turns',
      );
      return maxTurnsQuestion ? 'continue with tests' : undefined;
    });

    const result = await runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      maxTurns: 1,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: operator.bindOperatorInput,
      onOpenQuestionEnqueued: operator.onOpenQuestionEnqueued,
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    const initialInput = String(mockSend.mock.calls[0]![0]);
    const rolePrompt = String(mockCreate.mock.calls[0]![0].systemPrompt);
    expect(rolePrompt).toContain('作業フローの連鎖');
    expect(rolePrompt).not.toContain('Test issue body for conductor.');
    expect(initialInput.startsWith(`${rolePrompt}\n\n---\n\n# Issue 資料（起動時）`)).toBe(true);
    expect(initialInput).toContain('Test issue body for conductor.');
    expect(String(mockSend.mock.calls[1]![0])).toContain('continue with tests');
    expect(result.sendCount).toBe(2);
    expect(result.stopReason).toBe('completed');
    expect(result.lastResult).toBe('conductor-ok');
    expect(
      result.openQuestions.some(
        (question) =>
          question.source === 'max_turns' &&
          question.question === MAX_TURNS_OPEN_QUESTION_TEXT &&
          question.status === 'answered',
      ),
    ).toBe(true);
  });

  it('waits for operator input after ask_human even when conductor finishes', async () => {
    mockSend
      .mockImplementationOnce(async () => {
        await conductorTools.ask_human!.execute({
          question: 'Should we continue?',
        });
        return {
          runId: 'run-1',
          status: 'finished',
          result: 'waiting for operator',
        };
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'conductor-ok',
      });

    const operator = createTestOperatorInputBinding((context) => {
      if (context.openQuestions.some((question) => question.id === 'inq-1')) {
        return 'yes, continue';
      }
      return undefined;
    });

    const result = await runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: operator.bindOperatorInput,
      onOpenQuestionEnqueued: operator.onOpenQuestionEnqueued,
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    const operatorMessage = String(mockSend.mock.calls[1]![0]);
    expect(operatorMessage).toContain('yes, continue');
    expect(operatorMessage).not.toMatch(/完了した worker/);
    expect(result.sendCount).toBe(2);
    expect(result.stopReason).toBe('completed');
    expect(
      result.openQuestions.some(
        (question) =>
          question.id === 'inq-1' &&
          question.status === 'answered' &&
          question.answer === 'yes, continue',
      ),
    ).toBe(true);
  });

  it('stops on conductor error without operator input', async () => {
    mockSend.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'error',
      error: { message: 'Model Blocked' },
    });
    const result = await runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
    });

    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe('error');
    expect(result.lastError?.message).toBe('Model Blocked');
  });

  it('reconnects after an incomplete no-batch initial send and includes bootstrap with the next input', async () => {
    mockSend.mockResolvedValueOnce({ runId: 'run-1', status: 'error', error: { message: 'Model Blocked' } });
    const resumedSend = vi.fn().mockResolvedValue({ runId: 'run-2', status: 'finished', result: 'recovered' });
    let releaseResume!: () => void;
    const resumeGate = new Promise<void>(resolve => { releaseResume = resolve; });
    const resume = vi.fn(async () => {
      await resumeGate;
      return { agentId: 'agent-test', send: resumedSend, close: vi.fn(), getUsage: createMockConductorGetUsage() };
    });
    mockCreateCursorSdkConductorAgentFactory.mockReturnValue({ create: mockCreate, resume });
    const shutdown = new AbortController();
    let bindingApi: OperatorInputBindingApi | undefined;
    const sessionPromise = runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      continueOnConductorError: true,
      operatorCanInspectRecovery: true,
      shutdownSignal: shutdown.signal,
      bindOperatorInput: api => { bindingApi = api; },
    });
    try {
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(bindingApi?.getCursorBootstrapStatus?.()).toBe('incomplete'));
      expect(bindingApi!.submit('retry with another model')).toBe(true);
      await vi.waitFor(() => expect(bindingApi!.getContext().queuedMessages?.map(item => item.text)).toContain('retry with another model'));
      expect(mockSend).toHaveBeenCalledOnce();
      expect(resumedSend).not.toHaveBeenCalled();
      expect(bindingApi!.submit('/reconnect')).toBe(true);
      await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce());
      expect(mockSend).toHaveBeenCalledOnce();
      expect(resumedSend).not.toHaveBeenCalled();
      expect(bindingApi!.listRecoverySnapshots?.()).toEqual([]);
      releaseResume();
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledOnce());
      const initialPrompt = String(mockSend.mock.calls[0]![0]);
      const prompt = String(resumedSend.mock.calls[0]![0]);
      expect(initialPrompt).toContain('Test issue body for conductor.');
      expect(prompt).toContain(initialPrompt);
      expect(prompt).toContain('## 今回のセッションイベント');
      expect(prompt).toContain('retry with another model');
      expect(prompt.match(/Test issue body for conductor\./gu)).toHaveLength(1);
      const result = await sessionPromise;
      expect(result.stopReason).toBe('completed');
      expect(result.lastResult).toBe('recovered');
    } finally {
      releaseResume();
      shutdown.abort();
      await sessionPromise;
    }
  });

  it('stops on conductor error when continueOnConductorError is false', async () => {
    mockSend.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'error',
      error: { message: 'Model Blocked' },
    });

    const operator = createTestOperatorInputBinding(() => undefined);
    const result = await runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: operator.bindOperatorInput,
    });

    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe('error');
  });

  it('stops after one-shot input when ask_human leaves an open question', async () => {
    mockSend.mockImplementationOnce(async () => {
      await conductorTools.ask_human!.execute({
        question: 'Should we continue?',
      });
      return {
        runId: 'run-1',
        status: 'finished',
        result: 'waiting for operator',
      };
    });

    const result = await runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      maxTurns: 0,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: () => {},
      continueOnConductorError: false,
      stopOnUnansweredInput: true,
    });

    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe('completed');
    expect(result.openQuestions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question: 'Should we continue?',
          status: 'open',
        }),
      ]),
    );
  });

  it('bindOperatorInput resumes after async submit without blocking the loop', async () => {
    mockSend
      .mockImplementationOnce(async () => {
        await conductorTools.ask_human!.execute({
          question: 'Should we continue?',
        });
        return {
          runId: 'run-1',
          status: 'finished',
          result: 'waiting for operator',
        };
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'conductor-ok',
      });

    let bindingApi: OperatorInputBindingApi | undefined;
    const sessionPromise = runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      maxTurns: 5,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: (api) => {
        bindingApi = api;
      },
    });

    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(bindingApi).toBeDefined();
    expect(bindingApi!.submit('yes, continue')).toBe(true);

    const result = await sessionPromise;
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(String(mockSend.mock.calls[1]![0])).toContain('yes, continue');
    expect(result.stopReason).toBe('completed');
    expect(
      result.openQuestions.some(
        (question) =>
          question.id === 'inq-1' &&
          question.status === 'answered' &&
          question.answer === 'yes, continue',
      ),
    ).toBe(true);
  });

  it('bindOperatorInput resumes after max-turns with async submit', async () => {
    mockSend
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'completed autonomous turn',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'conductor-ok',
      });

    let bindingApi: OperatorInputBindingApi | undefined;
    const sessionPromise = runIssueSession({
      issueUrl: TEST_ISSUE.url,
      repoRoot,
      profile: { conductor: { backend: 'cursor' }, workers: [] },
      maxTurns: 1,
      permissionPipeline: new PermissionPipeline({}),
      bindOperatorInput: (api) => {
        bindingApi = api;
      },
    });

    await vi.waitFor(() => expect(bindingApi?.getContext().openQuestions.some(q => q.source === 'max_turns')).toBe(true));
    expect(bindingApi!.submit('continue with tests')).toBe(true);

    const result = await sessionPromise;
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(String(mockSend.mock.calls[1]![0])).toContain('continue with tests');
    expect(result.stopReason).toBe('completed');
    expect(
      result.openQuestions.some(
        (question) =>
          question.source === 'max_turns' &&
          question.question === MAX_TURNS_OPEN_QUESTION_TEXT &&
          question.status === 'answered',
      ),
    ).toBe(true);
  });
});
