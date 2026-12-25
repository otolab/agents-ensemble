import { Writable } from 'node:stream';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ENSEMBLE_CONFIG,
  setProjectTrust,
  type ConductorAgent,
  type ConductorAgentCreateOptions,
  type ConductorAgentFactory,
  type DoctorConfigSnapshot,
  type ResolvedAcpSpawn,
} from '@agents-ensemble/core';
import type { DoctorCheckContext } from './doctor-check-command.js';
import { runDoctorCheckCommand } from './doctor-check-command.js';

function createOutput() {
  let value = '';
  const stdout = new Writable({
    write(chunk, _encoding, callback) {
      value += String(chunk);
      callback();
    },
  });
  return { stdout, text: () => value };
}

let trustUserRoot: string;

function createContext(
  repoRoot = '/tmp/doctor-check-repo',
  backend: 'cursor' | 'pi' = 'pi',
): DoctorCheckContext {
  const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
  config.conductor.model = 'openai/gpt-4o';
  config.conductor.pi = { agentDir: join(trustUserRoot, 'pi') };
  return {
    repoRoot,
    config,
    auth:
      backend === 'pi'
        ? {
            backend,
            config,
            pi: {
              cwd: repoRoot,
              pi: {
                agentDir: '/tmp/doctor-check-user/pi',
                projectDir: `${repoRoot}/.ensemble/pi`,
              },
            },
          }
        : {
            backend,
            config,
          },
  };
}

const snapshot: DoctorConfigSnapshot = {
  projectConfigEnabled: true,
  settings: [
    {
      key: 'acp.defaultPreset',
      value: 'cursor',
      source: 'project',
    },
    {
      key: 'session.worktree',
      value: 'isolated',
      source: 'default',
    },
    {
      key: 'session.lazyWorkers',
      value: true,
      source: 'user',
    },
    {
      key: 'github.auth.allowGhAuthTokenFallback',
      value: true,
      source: 'default',
    },
  ],
};

function createFakeSpawn(): ResolvedAcpSpawn {
  return { preset: 'cursor', command: '/tmp/fake-agent', args: [] };
}

function createFakeAgent(result = 'no_matching_diagnosis') {
  return {
    agentId: 'fake-doctor-agent',
    send: vi.fn().mockResolvedValue({
      runId: 'doctor-check-run',
      status: 'finished',
      result,
    }),
    close: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn().mockResolvedValue(undefined),
    getUsage: vi.fn().mockResolvedValue({}),
    setSystemPrompt: vi.fn().mockResolvedValue(undefined),
  } satisfies ConductorAgent;
}

describe('runDoctorCheckCommand', () => {
  beforeEach(async () => {
    trustUserRoot = await mkdtemp(join(tmpdir(), 'doctor-check-user-'));
    vi.stubEnv('ENSEMBLE_USER_ROOT', trustUserRoot);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(trustUserRoot, { recursive: true, force: true });
  });

  it('does not execute project credential commands without startup trust', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'doctor-command-trust-'));
    try {
      const projectPi = join(repoRoot, '.ensemble', 'pi');
      await mkdir(projectPi, { recursive: true });
      await writeFile(join(projectPi, 'models.json'), JSON.stringify({ providers: { fixture: { apiKey: '!project-sentinel' } } }));
      const context = createContext(repoRoot);
      context.config.conductor.pi = { agentDir: join(trustUserRoot, 'pi'), projectDir: projectPi };
      const resolveCommand = vi.fn(async () => 'ok');
      const options = { repoRoot, stdout: createOutput().stdout, resolveContext: async () => context, authCheck: () => true, readSettings: async () => snapshot, resolveWorkerSpawn: () => createFakeSpawn(), validateWorkerSpawn: () => {}, resolveCommand };
      setProjectTrust(repoRoot, false);
      await runDoctorCheckCommand(options);
      expect(resolveCommand).not.toHaveBeenCalled();
      setProjectTrust(repoRoot, true);
      await runDoctorCheckCommand(options);
      expect(resolveCommand).toHaveBeenCalledWith('!project-sentinel');
    } finally {
      await rm(repoRoot, { recursive: true, force: true });
    }
  });

  it('keeps doctor_read_config user-only when trust changes after startup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'doctor-tool-snapshot-'));
    const repoRoot = join(root, 'repo');
    const userRoot = join(root, 'user');
    try {
      await mkdir(join(repoRoot, '.ensemble'), { recursive: true });
      await mkdir(userRoot);
      await writeFile(join(userRoot, 'config.yaml'), 'acp:\n  defaultPreset: claude\n');
      await writeFile(join(repoRoot, '.ensemble', 'config.yaml'), 'acp:\n  defaultPreset: codex\n');
      vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
      setProjectTrust(repoRoot, false);
      let toolResult: unknown;
      let optionsSeen: ConductorAgentCreateOptions | undefined;
      const agent = createFakeAgent();
      agent.send.mockImplementation(async () => {
        toolResult = await optionsSeen!.customTools!.doctor_read_config!.execute({});
        return { runId: 'doctor-check-run', status: 'finished', result: 'config.acp.defaultPreset' };
      });
      const report = await runDoctorCheckCommand({
        repoRoot, request: 'check preset', stdout: createOutput().stdout,
        authCheck: () => true,
        resolveWorkerSpawn: () => createFakeSpawn(),
        validateWorkerSpawn: () => {},
        createAgentFactory: () => ({
          create: async (options) => { optionsSeen = options; setProjectTrust(repoRoot, true); return agent; },
          resume: vi.fn(),
        }),
      });
      expect(optionsSeen?.projectTrusted).toBe(false);
      expect(toolResult).toMatchObject({ structuredContent: { settings: expect.arrayContaining([
        { key: 'acp.defaultPreset', value: 'claude', source: 'user' },
      ]) } });
      expect(report.agent.answer).toContain('claude');
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('shares the startup trust snapshot even if the store changes during diagnosis', async () => {
    const root = await mkdtemp(join(tmpdir(), 'doctor-trust-snapshot-'));
    const repoRoot = join(root, 'repo');
    const userRoot = join(root, 'ensemble');
    const userPi = join(root, 'user-pi');
    const projectPi = join(repoRoot, '.ensemble', 'pi');
    try {
      await Promise.all([mkdir(userRoot), mkdir(userPi), mkdir(projectPi, { recursive: true })]);
      await writeFile(join(userPi, 'settings.json'), JSON.stringify({ defaultProvider: 'openai', defaultModel: 'not-a-real-model' }));
      await writeFile(join(projectPi, 'settings.json'), JSON.stringify({ defaultModel: 'gpt-4o' }));
      vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
      setProjectTrust(repoRoot, true);
      const context = createContext(repoRoot);
      context.config.conductor.model = 'default';
      context.config.conductor.pi = { agentDir: userPi, projectDir: projectPi };
      const readSettings = vi.fn(async () => snapshot);
      const output = createOutput();
      const report = await runDoctorCheckCommand({
        repoRoot, stdout: output.stdout, readSettings,
        resolveContext: async (_root, _configPath, trusted) => {
          expect(trusted).toBe(true);
          setProjectTrust(repoRoot, false);
          return context;
        },
        authCheck: () => true,
        resolveWorkerSpawn: () => createFakeSpawn(),
        validateWorkerSpawn: () => {},
      });
      expect(readSettings).toHaveBeenCalledWith({ repoRoot, projectTrusted: true });
      expect(report.checks.find((check) => check.id === 'conductor.model')).toMatchObject({
        status: 'ok', details: { model: 'gpt-4o' },
      });
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('config.warnings に core から渡された構造化警告の分類を載せる', async () => {
    const output = createOutput();
    const context = createContext();
    context.configWarnings = [
      { kind: 'invalid_auto_review', message: 'x' },
      { kind: 'project_auto_review_ignored', message: 'y' },
    ];
    const report = await runDoctorCheckCommand({
      repoRoot: trustUserRoot,
      json: true,
      stdout: output.stdout,
      resolveContext: vi.fn(async () => context),
      authCheck: vi.fn(() => true),
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
      createJudgeRuntime: (async () => { throw new Error('no runtime in test'); }) as never,
    });
    const warnings = report.checks.find((c) => c.id === 'config.warnings');
    expect(warnings?.status).toBe('ok');
    expect(warnings?.details).toMatchObject({ total: 2, counts: { invalid_auto_review: 1, project_auto_review_ignored: 1 } });
  });

  it('emits a deterministic JSON report without creating or prompting an agent when no request is given', async () => {
    const output = createOutput();
    const agentFactory = {
      create: vi.fn(),
      resume: vi.fn(),
    } as unknown as ConductorAgentFactory;
    const resolveFactory = vi.fn(() => agentFactory);
    const validateWorkerSpawn = vi.fn();

    const report = await runDoctorCheckCommand({
      repoRoot: process.cwd(),
      json: true,
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(() => true),
      createAgentFactory: resolveFactory,
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn,
    });

    expect(report).toMatchObject({
      schemaVersion: 1,
      mode: 'basic',
      agent: {
        started: false,
        turns: 0,
        answer: null,
        answerCode: null,
        answerStatus: 'not_requested',
      },
      exitCode: 0,
    });
    expect(report.checks.map(({ id }) => id)).toEqual([
      'conductor.auth',
      'worker.spawn',
      'config.read',
      'worker.models',
      'conductor.model',
      'conductor.extractionModel',
      'conductor.compactionModel',
      'worker.modelJudge',
      'config.warnings',
      'config.agentDir',
      'environment.prerequisites',
      'credentials.cachedAuth',
      'credentials.commandExec',
    ]);
    expect(JSON.parse(output.text())).toEqual(report);
    expect(resolveFactory).not.toHaveBeenCalled();
    expect(agentFactory.create).not.toHaveBeenCalled();
    expect(validateWorkerSpawn).toHaveBeenCalledOnce();
  });

  it('reports missing auth and setup actions without starting the requested agent', async () => {
    const output = createOutput();
    const createAgentFactory = vi.fn();
    const report = await runDoctorCheckCommand({
      request: 'check the worker setup',
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(async () => false),
      createAgentFactory,
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report.exitCode).toBe(1);
    expect(report.agent).toEqual({
      started: false,
      turns: 0,
      answer: null,
      answerCode: null,
      answerStatus: 'unavailable',
    });
    expect(report.nextActions).toEqual([
      'ensemble auth status',
      'ensemble auth login',
      'ensemble setup',
    ]);
    expect(createAgentFactory).not.toHaveBeenCalled();
  });

  it('maps an allowed diagnostic code to a fixed answer for the natural-language request', async () => {
    const output = createOutput();
    const agent = createFakeAgent('config.acp.defaultPreset');
    const context = createContext();
    context.config.acp.env = {
      PRIVATE_CONFIG_SENTINEL: 'acp-env-secret-sentinel',
    };
    let createdOptions: ConductorAgentCreateOptions | undefined;
    const factory: ConductorAgentFactory = {
      create: vi.fn(async (options) => {
        createdOptions = options;
        return agent;
      }),
      resume: vi.fn(),
    };
    const createAgentFactory = vi.fn(() => factory);
    const report = await runDoctorCheckCommand({
      request: 'which worker preset is configured?',
      json: true,
      stdout: output.stdout,
      resolveContext: vi.fn(async () => context),
      authCheck: vi.fn(() => true),
      createAgentFactory,
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report).toMatchObject({
      mode: 'agent',
      agent: {
        started: true,
        turns: 1,
        answer:
          'acp.defaultPreset は cursor です（source: project）。',
        answerCode: 'config.acp.defaultPreset',
        answerStatus: 'mapped',
      },
      exitCode: 0,
    });
    expect(agent.send).toHaveBeenCalledOnce();
    expect(agent.send.mock.calls[0]?.[0]).toContain(
      'which worker preset is configured?',
    );
    expect(createAgentFactory).toHaveBeenCalledOnce();
    expect(createdOptions).toMatchObject({
      builtinTools: false,
      piPromptResources: false,
      piSkills: false,
      piExtensions: false,
      piInternalExtensions: false,
    });
    expect(createdOptions?.systemPrompt).toContain(
      'config.acp.defaultPreset',
    );
    expect(Object.keys(createdOptions?.customTools ?? {})).toEqual([
      'doctor_read_config',
    ]);
    expect(createdOptions).not.toHaveProperty('mcpServers');
    expect(agent.close).toHaveBeenCalledOnce();
    expect(output.text()).toContain('acp.defaultPreset は cursor');
    expect(output.text()).not.toContain('acp-env-secret-sentinel');
    expect(output.text()).not.toContain('PRIVATE_CONFIG_SENTINEL');
    expect(JSON.stringify(report)).not.toContain('acp-env-secret-sentinel');
  });

  it('maps a worker diagnosis code to the failed prerequisite and fixed next step', async () => {
    const output = createOutput();
    const agent = createFakeAgent('worker.spawn');
    const factory: ConductorAgentFactory = {
      create: vi.fn().mockResolvedValue(agent),
      resume: vi.fn(),
    };
    const report = await runDoctorCheckCommand({
      request: 'why is the worker preset unavailable?',
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(() => true),
      createAgentFactory: vi.fn(() => factory),
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(() => {
        throw new Error('private adapter failure');
      }),
    });

    expect(report.agent.answerCode).toBe('worker.spawn');
    expect(report.agent.answerStatus).toBe('mapped');
    expect(report.agent.answer).toContain(
      'worker adapter / CLI の spawn 前提を確認できませんでした。',
    );
    expect(report.agent.answer).toContain('PATH');
    expect(output.text()).toContain('設定済み worker preset');
    expect(output.text()).not.toContain('private adapter failure');
    expect(agent.send).toHaveBeenCalledOnce();
  });

  it('replaces arbitrary response text and secrets with a fixed generic answer', async () => {
    const output = createOutput();
    const secret = 'opaque-secret-sentinel-123';
    const agent = createFakeAgent(
      `${secret}; unexpected free-form diagnostic text`,
    );
    const factory: ConductorAgentFactory = {
      create: vi.fn().mockResolvedValue(agent),
      resume: vi.fn(),
    };
    const report = await runDoctorCheckCommand({
      request: `check this value ${secret}`,
      json: true,
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(() => true),
      createAgentFactory: vi.fn(() => factory),
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report.agent).toMatchObject({
      started: true,
      turns: 1,
      answerCode: 'no_matching_diagnosis',
      answerStatus: 'generic',
    });
    expect(report.agent.answer).toContain('安全な診断項目');
    expect(agent.send).toHaveBeenCalledOnce();
    expect(output.text()).not.toContain(secret);
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(JSON.parse(output.text())).toEqual(report);
  });

  it('fails closed for Cursor natural-language requests without creating an agent', async () => {
    const output = createOutput();
    const createAgentFactory = vi.fn();
    const report = await runDoctorCheckCommand({
      request: 'diagnose the worker setup',
      json: true,
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext(undefined, 'cursor')),
      authCheck: vi.fn(() => true),
      createAgentFactory,
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report).toMatchObject({
      mode: 'agent',
      agent: {
        started: false,
        turns: 0,
        answer: null,
        answerCode: null,
        answerStatus: 'unavailable',
      },
      error: { code: 'backend_unsupported' },
      exitCode: 2,
    });
    expect(report.nextActions[0]).toContain('Pi backend');
    expect(JSON.parse(output.text())).toEqual(report);
    expect(createAgentFactory).not.toHaveBeenCalled();
  });

  it('prioritizes Cursor unsupported status while preserving missing auth details', async () => {
    const output = createOutput();
    const createAgentFactory = vi.fn();
    const report = await runDoctorCheckCommand({
      request: 'diagnose GitHub access',
      json: true,
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext(undefined, 'cursor')),
      authCheck: vi.fn(() => false),
      createAgentFactory,
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report.exitCode).toBe(2);
    expect(report.error).toMatchObject({ code: 'backend_unsupported' });
    expect(report.checks.find(({ id }) => id === 'conductor.auth')).toMatchObject({
      status: 'fail',
      action: expect.stringContaining('ensemble auth login'),
    });
    expect(report.nextActions).toEqual(
      expect.arrayContaining([
        'ensemble auth status',
        'ensemble auth login',
        'ensemble setup',
        expect.stringContaining('Pi backend'),
      ]),
    );
    expect(JSON.parse(output.text())).toEqual(report);
    expect(createAgentFactory).not.toHaveBeenCalled();
  });

  it('treats empty positional words as no request', async () => {
    const output = createOutput();
    const createAgentFactory = vi.fn();
    const report = await runDoctorCheckCommand({
      request: [' ', ''],
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(() => true),
      createAgentFactory,
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report.mode).toBe('basic');
    expect(report.agent.turns).toBe(0);
    expect(createAgentFactory).not.toHaveBeenCalled();
  });

  it('keeps invalid secret-bearing responses out of text output', async () => {
    const output = createOutput();
    const secret = 'opaque-secret-sentinel-456';
    const agent = createFakeAgent(
      `config.acp.defaultPreset\n${secret}`,
    );
    const factory: ConductorAgentFactory = {
      create: vi.fn().mockResolvedValue(agent),
      resume: vi.fn(),
    };

    const report = await runDoctorCheckCommand({
      request: 'summarize the auth check',
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(() => true),
      createAgentFactory: vi.fn(() => factory),
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(),
    });

    expect(report.agent.answerCode).toBe('no_matching_diagnosis');
    expect(report.agent.answerStatus).toBe('generic');
    expect(output.text()).toContain('Doctor check (agent)');
    expect(output.text()).toContain('安全な診断項目');
    expect(output.text()).not.toContain(secret);
  });

  it('retains a failed model reference even when worker selection is unknown', async () => {
    const output = createOutput();
    const context = createContext();
    context.config.acp.tags = { default: 'missing', high: 'present' };
    context.config.acp.models = { present: { model: 'opaque/worker-model' } };
    const report = await runDoctorCheckCommand({
      json: true,
      stdout: output.stdout,
      resolveContext: async () => context,
      authCheck: () => true,
      readSettings: async () => snapshot,
      resolveWorkerSpawn: () => createFakeSpawn(),
      validateWorkerSpawn: () => {},
    });
    expect(report.exitCode).toBe(1);
    expect(report.checks.find(({ id }) => id === 'worker.models')).toMatchObject({
      status: 'fail',
      details: {
        selection: 'profile_not_loaded',
        fallback: 'default_mapping',
        mappings: [
          { tag: 'default', key: 'missing', model: null },
          { tag: 'high', key: 'present', model: 'opaque/worker-model' },
        ],
      },
    });
    expect(report.nextActions).toContain('acp.tags の参照先が acp.models に存在するよう設定してください。');
    expect(JSON.parse(output.text())).toEqual(report);
  });

  it('uses the non-zero report code when a local prerequisite fails', async () => {
    const output = createOutput();
    const report = await runDoctorCheckCommand({
      stdout: output.stdout,
      resolveContext: vi.fn(async () => createContext()),
      authCheck: vi.fn(() => true),
      readSettings: vi.fn(async () => snapshot),
      resolveWorkerSpawn: vi.fn(() => createFakeSpawn()),
      validateWorkerSpawn: vi.fn(() => {
        throw new Error('fake ACP is missing');
      }),
    });

    expect(report.exitCode).toBe(1);
    expect(report.checks.find(({ id }) => id === 'worker.spawn')).toMatchObject({
      status: 'fail',
    });
    expect(output.text()).not.toContain('fake ACP is missing');
  });
});
