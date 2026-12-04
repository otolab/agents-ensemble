import { compile } from '@modular-prompt/core';
import { describe, expect, it } from 'vitest';
import { ensembleContext } from '../../contexts/kind.js';
import { renderCompiledPrompt } from '../../render-compiled-prompt.js';
import {
  TEST_ISSUE_URL,
  TEST_SESSION_STATE,
} from '../../testing/test-profile.js';
import {
  baseModule,
  conductorBaseModule,
  conductorEnsembleModule,
  mergeConductorSystemPrompt,
  mergeWorkerSystemPrompt,
  workerBaseModule,
  workerEnsembleModule,
} from './index.js';

describe('ensemble prompt modules', () => {
  it('captures issue conductor and worker prompts after module separation', () => {
    for (const [kind, module] of [['conductor', conductorEnsembleModule], ['implementer', workerEnsembleModule]] as const) {
      expect(renderCompiledPrompt(compile(module, ensembleContext(kind, TEST_ISSUE_URL, TEST_SESSION_STATE)))).toMatchSnapshot(kind);
    }
  });

  it('exports Base, ConductorBase, WorkerBase as the three foundations', () => {
    expect(baseModule.persona).toBeDefined();
    expect(baseModule.methodology).toBeDefined();
    expect(baseModule.state).toBeDefined();
    expect(conductorBaseModule.objective).toBeDefined();
    expect(workerBaseModule.objective).toBeDefined();
  });

  it('merges Base + ConductorBase for conductor', () => {
    const prompt = renderCompiledPrompt(
      compile(
        conductorEnsembleModule,
        ensembleContext('conductor', TEST_ISSUE_URL, TEST_SESSION_STATE),
      ),
    );

    expect(prompt).toContain('**conductor**');
    expect(prompt).toContain('Issue #42');
    expect(prompt).toContain('Current State');
    expect(prompt).toContain('**implementer**: `implementer`');
    expect(prompt).toContain('`reviewer`');
    expect(prompt).toContain('**harness**');
    expect(prompt).toContain('常駐する');
    expect(prompt).toContain('### worktree');
    expect(prompt).toContain('harness がセッション開始時に用意する');
    expect(prompt).toContain('isolated');
    expect(prompt).toContain('prompt_worker');
    expect(prompt).toContain('resolve_permission');
    expect(prompt).toContain('set_dispatch_hold');
    expect(prompt).toContain('compaction は通常の会話とは独立した処理です。compaction の際は、その処理に対する最新の指示を優先してください。元の文章はセッションログで参照できるため、要約に細部をすべて書き残す必要はありません。');
    expect(prompt).toContain('report_session_state');
    expect(prompt).toContain('report_session_state({ statusLine: "レビューと修正を開始", workUnitStart: true })');
    expect(prompt).toContain('他のツールと同じ応答で呼び');
    expect(prompt).toContain('review → fix は一単位');
    expect(prompt).toContain('再提出要求など予定外の進行では statusLine を更新するが、フラグは立てない');
    expect(prompt).toContain('operator.message');
    expect(prompt).toContain('permission.stall');
    expect(prompt).toContain('hold 中も届く');
    expect(prompt).toContain('hold を解除して pending を受け取り');
    expect(prompt).toContain('低優先度');
    expect(prompt).toContain('単独の `harness.connectivity.recovered` は stall より後');
    expect(prompt).toContain('`github.update` の優先度に従う');
    expect(prompt).toContain('max-turns');
    expect(prompt).toContain('conductor が決められないことはオペレータが最終判断する');
    expect(prompt).not.toContain('permission を要求する');
  });

  it('merges Base + WorkerBase with kind context', () => {
    const prompt = renderCompiledPrompt(
      compile(
        workerEnsembleModule,
        ensembleContext('implementer', TEST_ISSUE_URL, TEST_SESSION_STATE),
      ),
    );

    expect(prompt).toContain('**implementer**');
    expect(prompt).toContain('Issue #42');
    expect(prompt).toContain('**reviewer**: `reviewer`');
    expect(prompt).toContain('作業の実行は worker');
    expect(prompt).toContain('permission を要求する');
    expect(prompt).not.toContain('compaction は通常の会話とは独立した処理です');
    expect(prompt).toContain('手順の細部は Skill（指示があれば）と Issue / PR を source of truth とする');
    expect(prompt).toContain('気づき・違和感・未解決は解決できなくても Issue に残す');
    expect(prompt).toContain('1 Issue に対応する作業ディレクトリ');
    expect(prompt).toContain('使用する言語はリポジトリやIssueに合わせます。');
  });

  it('appends profile objective after ensemble objectives', () => {
    const profileModule = {
      objective: ['起動文書固有の objective'],
      terms: ['- **implementer**: 実装を担う worker'],
    };

    const prompt = renderCompiledPrompt(
      compile(
        mergeConductorSystemPrompt(profileModule),
        ensembleContext('conductor', TEST_ISSUE_URL, TEST_SESSION_STATE),
      ),
    );

    const objectiveIndex = prompt.indexOf('Objective and Role');
    const teamObjective = prompt.indexOf('チームで Issue #42', objectiveIndex);
    const ensembleObjective = prompt.indexOf(
      'チーム全体を統合',
      objectiveIndex,
    );
    const profileObjective = prompt.indexOf('起動文書固有の objective');

    expect(teamObjective).toBeGreaterThan(-1);
    expect(ensembleObjective).toBeGreaterThan(teamObjective);
    expect(profileObjective).toBeGreaterThan(ensembleObjective);
  });

  it('appends profile instructions to worker ensemble instructions', () => {
    const profileModule = {
      instructions: ['- implementer 固有: worktree を作成して PR まで持っていく'],
    };

    const prompt = renderCompiledPrompt(
      compile(
        mergeWorkerSystemPrompt(profileModule),
        ensembleContext('implementer', TEST_ISSUE_URL, TEST_SESSION_STATE),
      ),
    );

    expect(prompt).toContain('**implementer**');
    expect(prompt).toContain('worktree を作成して PR まで持っていく');
  });

  it('keeps base-only content when profile module is omitted', () => {
    const prompt = renderCompiledPrompt(
      compile(
        baseModule,
        ensembleContext('implementer', TEST_ISSUE_URL, TEST_SESSION_STATE),
      ),
    );

    expect(prompt).not.toContain('Issue / PR');
    expect(prompt).not.toContain('Issue #42');
    expect(prompt).not.toContain('ask_human');
  });
});
