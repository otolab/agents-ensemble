import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { setProjectTrust } from '@agents-ensemble/core';
import { runEnsembleCli } from './test-helpers.js';

describe('ensemble doctor check e2e', () => {
  let fixtureRoot: string | undefined;

  afterEach(async () => {
    if (fixtureRoot) {
      await rm(fixtureRoot, { recursive: true, force: true });
      fixtureRoot = undefined;
    }
  });

  it('reports merged ACP references without loading a profile or starting a worker', async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'ensemble-doctor-models-e2e-'));
    const repoRoot = join(fixtureRoot, 'repo');
    const otherRoot = join(fixtureRoot, 'other');
    const userRoot = join(fixtureRoot, 'ensemble-user');
    const home = join(fixtureRoot, 'home');
    const binDir = join(fixtureRoot, 'bin');
    const marker = join(fixtureRoot, 'worker-started');
    await Promise.all([
      mkdir(join(repoRoot, '.ensemble'), { recursive: true }),
      mkdir(join(otherRoot, '.ensemble'), { recursive: true }),
      mkdir(userRoot, { recursive: true }),
      mkdir(home, { recursive: true }),
      mkdir(binDir, { recursive: true }),
    ]);
    await writeFile(join(userRoot, 'config.yaml'), [
      'profile:', '  default: missing-profile',
      'conductor:', '  backend: cursor',
      'acp:', '  defaultPreset: cursor', '  models:', '    standard: user-model',
      '  tags:', '    default: standard', '    high: missing', '',
    ].join('\n'));
    setProjectTrust(repoRoot, true, { userEnsembleRoot: userRoot });
    setProjectTrust(otherRoot, true, { userEnsembleRoot: userRoot });
    await writeFile(join(repoRoot, '.ensemble', 'config.yaml'), [
      'acp:', '  models:', '    standard: project-model', '',
    ].join('\n'));
    await writeFile(join(otherRoot, '.ensemble', 'config.yaml'), [
      'acp:', '  models:', '    standard: other-model', '',
    ].join('\n'));
    await writeFile(join(binDir, 'agent'), `#!/bin/sh\nprintf started > '${marker}'\n`);
    await chmod(join(binDir, 'agent'), 0o755);
    const env = { ...process.env, HOME: home, USERPROFILE: home, ENSEMBLE_USER_ROOT: userRoot,
      PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`, CURSOR_API_KEY: 'cursor-secret-sentinel' };
    delete env.ENSEMBLE_DEFAULT_ACP_CLI;
    const result = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    const report = JSON.parse(result.stdout);
    expect(result.exitCode).toBe(1);
    expect(report.checks).toEqual(expect.arrayContaining([expect.objectContaining({
      id: 'worker.models', status: 'fail', details: expect.objectContaining({
        selection: 'profile_not_loaded', fallback: 'default_mapping',
        mappings: [
          { tag: 'default', key: 'standard', model: 'project-model' },
          { tag: 'high', key: 'missing', model: null },
        ],
      }),
    })]));
    expect(result.stdout).not.toContain('cursor-secret-sentinel');
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const text = await runEnsembleCli(['doctor', 'check', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('standard → project-model');
    expect(text.stdout).toContain('参照先なし');
    expect(text.stdout).toContain('profile 未読');

    // Both spellings are parsed as parent options by Commander. If repeated,
    // the last CLI value wins, including across the subcommand boundary.
    for (const { args, cwd } of [
      { args: ['doctor', '--repo-root', repoRoot, 'check', '--json'], cwd: otherRoot },
      { args: ['doctor', '--repo-root', otherRoot, 'check', '--repo-root', repoRoot, '--json'], cwd: otherRoot },
      { args: ['doctor', 'check', '--json'], cwd: repoRoot },
    ]) {
      const selected = await runEnsembleCli(args, { env, cwd, timeoutMs: 30_000 });
      expect(selected.exitCode).toBe(1);
      const check = JSON.parse(selected.stdout).checks.find((item: { id: string }) => item.id === 'worker.models');
      expect(check.details.mappings[0].model).toBe('project-model');
    }
  });

  it('reports a missing Pi conductor model and invalid judge separately in text and JSON', async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'ensemble-doctor-pi-e2e-'));
    const repoRoot = join(fixtureRoot, 'repo');
    const userRoot = join(fixtureRoot, 'ensemble-user');
    const piRoot = join(fixtureRoot, 'pi-user');
    const home = join(fixtureRoot, 'home');
    const marker = join(fixtureRoot, 'command-executed');
    await Promise.all([
      mkdir(repoRoot, { recursive: true }), mkdir(userRoot, { recursive: true }), mkdir(home, { recursive: true }),
      mkdir(join(piRoot, 'extensions', 'ensemble-model-judge'), { recursive: true }),
    ]);
    await writeFile(join(userRoot, 'config.yaml'), [
      'conductor:', '  backend: pi', '  model: openai/nonexistent-doctor-fixture', '  pi:', `    agentDir: ${piRoot}`,
      'acp:', '  defaultPreset: pi', '  pi:', '    runtime: builtin', '',
    ].join('\n'));
    await writeFile(join(piRoot, 'models.json'), JSON.stringify({ providers: { openai: { apiKey: `!touch ${marker}` } } }));
    await writeFile(join(piRoot, 'extensions', 'ensemble-model-judge', 'config.json'), '{invalid PRIVATE_JUDGE_SENTINEL');
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, ENSEMBLE_USER_ROOT: userRoot,
      OPENAI_API_KEY: 'openai-secret-sentinel' };
    for (const key of ['CONDUCTOR_MODEL_ID', 'PI_CODING_AGENT_DIR', 'ENSEMBLE_DEFAULT_ACP_CLI']) delete env[key];
    const result = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    const report = JSON.parse(result.stdout);
    expect(result.exitCode).toBe(1);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'conductor.model', status: 'fail', summary: expect.stringContaining('モデルが見つかりません'), details: expect.objectContaining({ reason: 'not_found', requested: 'openai/nonexistent-doctor-fixture' }) }),
      expect.objectContaining({ id: 'worker.modelJudge', status: 'fail', details: expect.objectContaining({ reason: 'invalid_configuration' }) }),
    ]));
    expect(report.nextActions).toEqual(expect.arrayContaining([
      expect.stringContaining('conductor.model'), expect.stringContaining('ensemble-model-judge/config.json'),
    ]));
    expect(result.stdout).not.toContain('PRIVATE_JUDGE_SENTINEL');
    expect(result.stdout).not.toContain('openai-secret-sentinel');
    expect(result.stdout).not.toContain(marker);
    const text = await runEnsembleCli(['doctor', 'check', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('openai/nonexistent-doctor-fixture');
    expect(text.stdout).toContain('モデルが見つかりません');
    expect(text.stdout).toContain('ensemble-model-judge/config.json');
    expect(text.stdout).not.toContain('PRIVATE_JUDGE_SENTINEL');
    expect(text.stdout).not.toContain('openai-secret-sentinel');
    await writeFile(join(piRoot, 'extensions', 'ensemble-model-judge', 'config.json'), JSON.stringify({ provider: 'openai', model: 'gpt-4o' }));
    const validJudge = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    expect(validJudge.exitCode).toBe(1); // the conductor reference is still missing
    expect(JSON.parse(validJudge.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'worker.modelJudge', status: 'ok', details: expect.objectContaining({ provider: 'openai', model: 'gpt-4o', localCatalog: 'builtin', selection: 'profile_and_authorizer_not_checked' }) }),
      expect.objectContaining({ id: 'conductor.model', status: 'fail', details: expect.objectContaining({ reason: 'not_found' }) }),
    ]));
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('shows inherited extraction and dedicated compaction outcomes in text and JSON', async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'ensemble-doctor-aux-e2e-'));
    const repoRoot = join(fixtureRoot, 'repo'); const userRoot = join(fixtureRoot, 'ensemble-user');
    const piRoot = join(fixtureRoot, 'pi-user'); const project = join(fixtureRoot, 'pi-project'); const home = join(fixtureRoot, 'home');
    await Promise.all([repoRoot, userRoot, piRoot, project, home].map((path) => mkdir(path, { recursive: true })));
    setProjectTrust(repoRoot, true, { userEnsembleRoot: userRoot });
    const config = (body: string) => ['conductor:', '  backend: pi', '  model: anthropic/claude-sonnet-4-6', '  pi:', `    agentDir: ${piRoot}`, `    projectDir: ${project}`, body, 'acp:', '  defaultPreset: claude', ''].join('\n');
    await writeFile(join(userRoot, 'config.yaml'), config('    compaction:\n      model: openai/does-not-exist'));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, ENSEMBLE_USER_ROOT: userRoot, CONDUCTOR_MODEL_ID: 'openai/gpt-4o', OPENAI_API_KEY: 'e2e-key-secret' };
    for (const key of ['PI_CODING_AGENT_DIR', 'ENSEMBLE_DEFAULT_ACP_CLI']) delete env[key];
    const json = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    const report = JSON.parse(json.stdout);
    expect(json.exitCode).toBe(1);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'conductor.extractionModel', status: 'ok', details: expect.objectContaining({ selection: 'inherited_conductor', provider: 'openai', model: 'gpt-4o' }) }),
      expect.objectContaining({ id: 'conductor.compactionModel', status: 'fail', details: expect.objectContaining({ reason: 'not_found', model: 'does-not-exist' }) }),
    ]));
    expect(report.nextActions).toEqual(expect.arrayContaining([expect.stringContaining('conductor.pi.compaction.model')]));
    const text = await runEnsembleCli(['doctor', 'check', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('openai/gpt-4o');
    expect(text.stdout).toContain('起動時の実効 conductor から継承');
    expect(text.stdout).toContain('openai/does-not-exist');
    expect(text.stdout).toContain('ローカルで見つかりません');
    expect(text.stdout).not.toContain('e2e-key-secret');
    await writeFile(join(project, 'models.json'), JSON.stringify({ providers: { local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'aux', contextWindow: 8000 }], modelOverrides: { aux: { maxTokens: 500 } } } } }));
    await writeFile(join(userRoot, 'config.yaml'), config('    extraction:\n      model: local/aux\n    compaction:\n      model: local/aux'));
    const dedicated = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    const checks = JSON.parse(dedicated.stdout).checks;
    expect(checks).toEqual(expect.arrayContaining(['conductor.extractionModel', 'conductor.compactionModel'].map((id) => expect.objectContaining({ id, status: 'ok', details: expect.objectContaining({ selection: 'dedicated', provider: 'local', model: 'aux' }) }))));
    await writeFile(join(project, 'models.json'), JSON.stringify({ providers: { local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'aux', contextWindow: 8000 }] } } }));
    const missingLimit = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    const missingReport = JSON.parse(missingLimit.stdout);
    expect(missingLimit.exitCode).toBe(1);
    expect(missingReport.checks).toEqual(expect.arrayContaining(['conductor.extractionModel', 'conductor.compactionModel'].map((id) => expect.objectContaining({ id, status: 'fail', details: expect.objectContaining({ reason: 'missing_limits' }), summary: expect.stringContaining('maxTokens') }))));
    expect(missingReport.nextActions).toEqual(expect.arrayContaining([expect.stringContaining('conductor.pi.extraction.model')]));
    const missingText = await runEnsembleCli(['doctor', 'check', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    expect(missingText.exitCode).toBe(1);
    expect(missingText.stdout).toContain('local/aux');
    expect(missingText.stdout).toContain('contextWindow / maxTokens 明示値が不足');
    await writeFile(join(project, 'models.json'), JSON.stringify({ providers: { local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'aux', contextWindow: 8000, maxTokens: 500 }], modelOverrides: { aux: { maxTokens: 8000 } } } } }));
    const zeroBudget = await runEnsembleCli(['doctor', 'check', '--json', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    const zeroReport = JSON.parse(zeroBudget.stdout);
    expect(zeroBudget.exitCode).toBe(1);
    expect(zeroReport.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'conductor.extractionModel', status: 'fail', details: expect.objectContaining({ reason: 'insufficient_input_budget', provider: 'local', model: 'aux' }), summary: expect.stringContaining('入力予算がありません') }),
      expect.objectContaining({ id: 'conductor.compactionModel', status: 'ok' }),
    ]));
    expect(zeroReport.nextActions).toEqual(expect.arrayContaining([expect.stringContaining('contextWindow を maxTokens より大きく')]));
    const zeroText = await runEnsembleCli(['doctor', 'check', '--repo-root', repoRoot], { env, timeoutMs: 30_000 });
    expect(zeroText.exitCode).toBe(1);
    expect(zeroText.stdout).toContain('local/aux');
    expect(zeroText.stdout).toContain('contextWindow が maxTokens 以下のため入力予算がありません');
    expect(zeroText.stdout).toContain('contextWindow を maxTokens より大きく');
  });

  it('runs non-TTY basic checks without starting a model or the fake worker CLI', async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'ensemble-doctor-check-e2e-'));
    const repoRoot = join(fixtureRoot, 'repo');
    const userRoot = join(fixtureRoot, 'ensemble-user');
    const home = join(fixtureRoot, 'home');
    const binDir = join(fixtureRoot, 'bin');
    const markerPath = join(fixtureRoot, 'fake-acp-started');
    await Promise.all([
      mkdir(join(repoRoot, '.ensemble'), { recursive: true }),
      mkdir(userRoot, { recursive: true }),
      mkdir(home, { recursive: true }),
      mkdir(binDir, { recursive: true }),
    ]);
    await writeFile(
      join(userRoot, 'config.yaml'),
      [
        'config:',
        '  loadProjectConfig: true',
        'profile:',
        '  default: missing-team-profile',
        'conductor:',
        '  backend: cursor',
        'acp:',
        '  defaultPreset: cursor',
        '  env:',
        '    PRIVATE_CONFIG_SENTINEL: do-not-print-this-value',
        'github:',
        '  auth:',
        '    allowGhAuthTokenFallback: true',
        '',
      ].join('\n'),
    );
    await writeFile(
      join(binDir, 'agent'),
      `#!/bin/sh\nprintf started > '${markerPath}'\n`,
    );
    await chmod(join(binDir, 'agent'), 0o755);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      ENSEMBLE_USER_ROOT: userRoot,
      PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
      CURSOR_API_KEY: 'cursor-secret-sentinel',
      FAKE_ACP_MARKER: markerPath,
    };
    for (const key of [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'ENSEMBLE_DEFAULT_PROFILE',
      'PI_CODING_AGENT_DIR',
      'CONDUCTOR_MODEL_ID',
    ]) {
      delete env[key];
    }

    const result = await runEnsembleCli(
      ['doctor', 'check', '--json', '--repo-root', repoRoot],
      { env, timeoutMs: 30_000 },
    );
    const report = JSON.parse(result.stdout) as {
      mode: string;
      checks: Array<{ id: string; status: string }>;
      agent: {
        started: boolean;
        turns: number;
        answer: null;
        answerStatus: string;
      };
      exitCode: number;
    };

    expect(result.exitCode).toBe(0);
    expect(report).toMatchObject({
      mode: 'basic',
      agent: {
        started: false,
        turns: 0,
        answer: null,
        answerStatus: 'not_requested',
      },
      exitCode: 0,
    });
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'conductor.auth',
          status: 'ok',
          summary: expect.any(String),
        }),
        expect.objectContaining({
          id: 'worker.spawn',
          status: 'ok',
          summary: expect.any(String),
        }),
        expect.objectContaining({
          id: 'config.read',
          status: 'ok',
          summary: expect.any(String),
          details: expect.any(Object),
        }),
      ]),
    );
    expect(result.stdout).not.toContain('cursor-secret-sentinel');
    expect(result.stdout).not.toContain('do-not-print-this-value');
    expect(result.stdout).not.toContain('PRIVATE_CONFIG_SENTINEL');
    await expect(readFile(markerPath, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const textResult = await runEnsembleCli(
      ['doctor', 'check', '--repo-root', repoRoot],
      { env, timeoutMs: 30_000 },
    );
    expect(textResult.exitCode).toBe(0);
    expect(textResult.stdout).toContain('Doctor check (basic)');
    expect(textResult.stdout).toContain('Agent: not started');
    expect(textResult.stdout).not.toContain('cursor-secret-sentinel');
    expect(textResult.stdout).not.toContain('do-not-print-this-value');

    const cursorRequestResult = await runEnsembleCli(
      [
        'doctor',
        'check',
        '--json',
        'diagnose',
        'the',
        'worker',
        'configuration',
      ],
      { env, timeoutMs: 30_000 },
    );
    const cursorRequestReport = JSON.parse(cursorRequestResult.stdout) as {
      mode: string;
      agent: {
        started: boolean;
        turns: number;
        answer: null;
        answerStatus: string;
      };
      error?: { code: string };
      exitCode: number;
    };
    expect(cursorRequestResult.exitCode).toBe(2);
    expect(cursorRequestReport).toMatchObject({
      mode: 'agent',
      agent: {
        started: false,
        turns: 0,
        answer: null,
        answerStatus: 'unavailable',
      },
      error: { code: 'backend_unsupported' },
      exitCode: 2,
    });
    expect(cursorRequestResult.stdout).not.toContain('cursor-secret-sentinel');
    expect(cursorRequestResult.stdout).not.toContain('do-not-print-this-value');
    await expect(readFile(markerPath, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const unauthenticatedEnv = { ...env };
    delete unauthenticatedEnv.CURSOR_API_KEY;
    const requestResult = await runEnsembleCli(
      [
        'doctor',
        'check',
        '--json',
        'check',
        'the',
        'worker',
        'configuration',
      ],
      { env: unauthenticatedEnv, timeoutMs: 30_000 },
    );
    const requestReport = JSON.parse(requestResult.stdout) as {
      mode: string;
      agent: {
        started: boolean;
        turns: number;
        answer: null;
        answerCode: string | null;
        answerStatus: string;
      };
      nextActions: string[];
      checks: Array<{ id: string; status: string }>;
      error?: { code: string };
      exitCode: number;
    };
    expect(requestResult.exitCode).toBe(2);
    expect(requestReport).toMatchObject({
      mode: 'agent',
      agent: {
        started: false,
        turns: 0,
        answer: null,
        answerCode: null,
        answerStatus: 'unavailable',
      },
      checks: expect.arrayContaining([
        expect.objectContaining({ id: 'conductor.auth', status: 'fail' }),
      ]),
      error: { code: 'backend_unsupported' },
      exitCode: 2,
    });
    expect(requestReport.nextActions).toContain('ensemble auth status');
    expect(requestReport.nextActions).toContain('ensemble auth login');
    expect(requestReport.nextActions).toContain('ensemble setup');
    expect(requestReport.nextActions).toEqual(
      expect.arrayContaining([expect.stringContaining('Pi backend')]),
    );
    await expect(readFile(markerPath, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const unauthenticatedTextResult = await runEnsembleCli(
      [
        'doctor',
        'check',
        '--repo-root',
        repoRoot,
        'check',
        'the',
        'worker',
        'configuration',
      ],
      { env: unauthenticatedEnv, timeoutMs: 30_000 },
    );
    expect(unauthenticatedTextResult.exitCode).toBe(2);
    expect(unauthenticatedTextResult.stdout).toContain('[fail] conductor.auth');
    expect(unauthenticatedTextResult.stdout).toContain(
      'Cursor backend の自然言語診断は未対応です',
    );
    expect(unauthenticatedTextResult.stdout).toContain('ensemble auth login');
    expect(unauthenticatedTextResult.stdout).toContain('Pi backend');
    expect(unauthenticatedTextResult.stdout).not.toContain(
      'do-not-print-this-value',
    );
    await expect(readFile(markerPath, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const helpResult = await runEnsembleCli(
      ['doctor', 'check', '--help'],
      { env, timeoutMs: 30_000 },
    );
    expect(helpResult.exitCode).toBe(0);
    expect(helpResult.stdout).toContain('[request...]');
    expect(helpResult.stdout).toContain('Pi only');
    expect(helpResult.stdout).toContain('exit 2');

    const usageResult = await runEnsembleCli(
      ['doctor', 'check', '--unknown'],
      { env, timeoutMs: 30_000 },
    );
    expect(usageResult.exitCode).toBe(2);
    expect(usageResult.stderr).toContain("unknown option '--unknown'");
  });
});
