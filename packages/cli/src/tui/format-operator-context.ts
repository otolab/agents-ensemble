import type { EnsembleConfig, OpenQuestion, OperatorInputContext } from '@agents-ensemble/core';
import { buildIssueUrl, parseIssueUrl, resolveForceHyperlinkSetting } from '@agents-ensemble/core';
import {
  OPERATOR_INPUT_GENERAL_HINT,
  OPERATOR_INPUT_PROMPT,
  OPERATOR_INPUT_SHUTTING_DOWN_HINT,
} from './tui-layout-constants.js';

export type IssueLinkMode = 'osc8' | 'label' | 'url';

export interface OperatorContextHintOptions {
  issueUrl?: string;
  issueLinkMode?: IssueLinkMode;
}

/** OSC 8 のリンク先に使う GitHub Issue URL を正規化する。 */
function resolveIssueLinkTarget(issueUrl: string): string {
  const normalizedUrl = issueUrl.trim();
  try {
    const { owner, repo, number } = parseIssueUrl(normalizedUrl);
    return buildIssueUrl({ owner, repo, number });
  } catch {
    // Keep the existing display fallback for malformed input. Valid Issue
    // references always use the canonical target built above.
    return issueUrl;
  }
}

/** Issue URL をコンテキスト行で使う短い識別子へ変換する。 */
export function formatIssueLabel(issueUrl: string): string {
  const normalizedUrl = issueUrl.trim();
  try {
    const { owner, repo, number } = parseIssueUrl(normalizedUrl);
    return `${owner}/${repo}#${number}`;
  } catch {
    return normalizedUrl;
  }
}

function escapeOsc8Url(issueUrl: string): string {
  return issueUrl.replace(/[\u0000-\u001f\u007f]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/** OSC 8 の hyperlink シーケンスでラベルを包む。 */
export function formatOsc8Hyperlink(label: string, targetUrl: string): string {
  const osc8 = '\u001b]8;;';
  const bell = '\u0007';
  return `${osc8}${escapeOsc8Url(targetUrl)}${bell}${label}${osc8}${bell}`;
}

/** Issue URL を正規化してから OSC 8 リンクにする。 */
export function formatOsc8Link(label: string, issueUrl: string): string {
  return formatOsc8Hyperlink(label, resolveIssueLinkTarget(issueUrl));
}

/** Issue の表示を端末互換性に応じて選ぶ。 */
export function formatIssueReference(
  issueUrl: string,
  mode: IssueLinkMode = 'osc8',
): string {
  const normalizedUrl = resolveIssueLinkTarget(issueUrl.trim());
  if (mode === 'url') {
    return normalizedUrl;
  }

  const label = formatIssueLabel(normalizedUrl);
  return mode === 'osc8' ? formatOsc8Link(label, normalizedUrl) : label;
}

/** 任意のコンテキスト文言の先頭へ Issue 参照を追加する。 */
export function prependIssueReference(
  issueUrl: string | undefined,
  hint: string,
  mode: IssueLinkMode = 'osc8',
): string {
  if (!issueUrl?.trim()) {
    return hint;
  }

  return `${formatIssueReference(issueUrl, mode)} — ${hint}`;
}

interface TerminalEnvironment {
  [key: string]: string | undefined;
  CI?: string;
  FORCE_HYPERLINK?: string;
  KITTY_WINDOW_ID?: string;
  KONSOLE_VERSION?: string;
  TERM?: string;
  TERM_PROGRAM?: string;
  VTE_VERSION?: string;
  WT_SESSION?: string;
}

/** 既知の OSC 8 対応端末を判定する（未知の端末は URL 表示へフォールバックする）。 */
export function supportsOsc8Hyperlinks(
  environment: TerminalEnvironment = process.env,
): boolean {
  if (environment.FORCE_HYPERLINK === '0' || environment.TERM === 'dumb') {
    return false;
  }
  if (environment.FORCE_HYPERLINK === '1') {
    return true;
  }
  if (environment.CI) {
    return false;
  }

  if (
    environment.WT_SESSION ||
    environment.KITTY_WINDOW_ID ||
    environment.KONSOLE_VERSION ||
    environment.TERM === 'xterm-kitty'
  ) {
    return true;
  }

  if (
    environment.TERM_PROGRAM === 'Apple_Terminal' ||
    environment.TERM_PROGRAM === 'Hyper' ||
    environment.TERM_PROGRAM === 'WezTerm' ||
    environment.TERM_PROGRAM === 'iTerm.app'
  ) {
    return true;
  }

  const vteVersion = Number.parseInt(environment.VTE_VERSION ?? '', 10);
  return Number.isFinite(vteVersion) && vteVersion >= 5000;
}

/** config / env 解決結果から TUI Issue リンクの表示モードを決める。 */
export function resolveTuiIssueLinkMode(options: {
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
} = {}): IssueLinkMode {
  const environment = options.env ?? process.env;
  const forceHyperlink = resolveForceHyperlinkSetting({
    env: environment,
    config: options.config,
  });
  if (forceHyperlink === 'on') {
    return 'osc8';
  }
  if (forceHyperlink === 'off') {
    return 'url';
  }
  return supportsOsc8Hyperlinks(environment) ? 'osc8' : 'url';
}

export interface OpenQuestionSelectionContext {
  id: string;
  index: number;
  total: number;
}

export type OperatorInputDisplayMode = 'withQuestions' | 'noQuestions';

export interface OperatorInputDisplayResolution {
  mode: OperatorInputDisplayMode;
  hintLines: string[];
}

/**
 * Operator input の表示モードと prompt 行を解決する。
 *
 * 表示モード自体は open question の有無による2値だけとする。
 * question がない通常時は入力欄を空け、question があるときだけ選択・回答の案内を載せる。
 */
export function resolveOperatorInputDisplayMode(params: {
  openQuestions: readonly OpenQuestion[];
  selection?: OpenQuestionSelectionContext;
  shuttingDown?: boolean;
  /** 明示的に「自由入力」を選択しているか。 */
  generalSelected?: boolean;
}): OperatorInputDisplayResolution {
  const mode: OperatorInputDisplayMode =
    params.openQuestions.length > 0 ? 'withQuestions' : 'noQuestions';

  if (params.shuttingDown) {
    return {
      mode,
      hintLines: [OPERATOR_INPUT_SHUTTING_DOWN_HINT],
    };
  }

  if (mode === 'withQuestions') {
    if (params.generalSelected === true) {
      return { mode, hintLines: [OPERATOR_INPUT_GENERAL_HINT] };
    }
    const questionHint = params.selection
      ? `${params.selection.id} (${params.selection.index + 1}/${params.selection.total}) への回答 — Shift+↑↓で選択 · Enter で送信`
      : 'open question あり — Shift+↑↓で選択して回答';
    return { mode, hintLines: [questionHint] };
  }

  return {
    mode,
    hintLines: [],
  };
}

/** 入力欄直上に表示するオペレータ向け prompt 行。 */
export function formatOperatorContextHint(
  context: OperatorInputContext | undefined,
  selection?: OpenQuestionSelectionContext,
): string {
  if (!context) {
    return OPERATOR_INPUT_PROMPT;
  }

  const resolution = resolveOperatorInputDisplayMode({
    openQuestions: context.openQuestions,
    selection,
  });
  return resolution.hintLines[0] ?? OPERATOR_INPUT_PROMPT;
}
