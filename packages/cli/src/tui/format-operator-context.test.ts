import { describe, expect, it } from 'vitest';
import type { OpenQuestion } from '@agents-ensemble/core';
import {
  formatIssueLabel,
  formatIssueReference,
  formatOperatorContextHint,
  formatOsc8Hyperlink,
  formatOsc8Link,
  resolveOperatorInputDisplayMode,
  resolveTuiIssueLinkMode,
  supportsOsc8Hyperlinks,
} from './format-operator-context.js';
import {
  OPERATOR_INPUT_PROMPT,
  OPERATOR_INPUT_SHUTTING_DOWN_HINT,
} from './tui-layout-constants.js';

const ISSUE_URL = 'https://github.com/otolab/agents-ensemble/issues/249';
const NON_CANONICAL_ISSUE_URL = 'http://github.com/otolab/agents-ensemble/issues/249/';
const OPEN_QUESTION: OpenQuestion = {
  id: 'inq-1',
  question: 'Continue?',
  responseType: 'text',
  source: 'conductor',
  status: 'open',
  askedAt: 1,
};

describe('formatOperatorContextHint', () => {
  it('returns default prompt when context is undefined', () => {
    expect(OPERATOR_INPUT_PROMPT).toBe('> ');
    expect(formatOperatorContextHint(undefined)).toBe(OPERATOR_INPUT_PROMPT);
  });

  it('highlights open questions with selection context', () => {
    const hint = formatOperatorContextHint(
      {
        conductorTurn: 2,
        autonomousTurns: 1,
        maxTurns: 5,
        openQuestions: [
          {
            id: 'inq-1',
            question: 'Continue?',
            responseType: 'text',
            source: 'conductor',
            status: 'open',
            askedAt: 1,
          },
        ],
      },
      { id: 'inq-1', index: 0, total: 1 },
    );

    expect(hint).toContain('inq-1 (1/1)');
    expect(hint).toContain('Shift+↑↓で選択');
  });

  it('uses only the input prompt when no question is open', () => {
    expect(
      formatOperatorContextHint({
        conductorTurn: 1,
        autonomousTurns: 2,
        maxTurns: null,
        openQuestions: [],
      }),
    ).toBe(OPERATOR_INPUT_PROMPT);
  });

  it('does not add an issue reference to the empty no-question prompt', () => {
    const hint = formatOperatorContextHint(
      {
        conductorTurn: 1,
        autonomousTurns: 2,
        maxTurns: null,
        openQuestions: [],
      },
      undefined,
    );

    expect(hint).toBe(OPERATOR_INPUT_PROMPT);
  });

  it('does not add the issue reference when an open question is selected', () => {
    const hint = formatOperatorContextHint(
      {
        conductorTurn: 2,
        autonomousTurns: 1,
        maxTurns: 5,
        openQuestions: [
          {
            id: 'inq-1',
            question: 'Continue?',
            responseType: 'text',
            source: 'conductor',
            status: 'open',
            askedAt: 1,
          },
        ],
      },
      { id: 'inq-1', index: 0, total: 1 },
    );

    expect(hint).toBe('inq-1 (1/1) への回答 — Shift+↑↓で選択 · Enter で送信');
  });
});

describe('resolveOperatorInputDisplayMode', () => {
  it('resolves the two display modes from open-question presence', () => {
    const withQuestions = resolveOperatorInputDisplayMode({
      openQuestions: [OPEN_QUESTION],
    });
    const noQuestions = resolveOperatorInputDisplayMode({ openQuestions: [] });

    expect(withQuestions).toEqual({
      mode: 'withQuestions',
      hintLines: ['open question あり — Shift+↑↓で選択して回答'],
    });
    expect(noQuestions).toEqual({
      mode: 'noQuestions',
      hintLines: [],
    });
  });

  it('keeps the shutdown prompt when shutting down', () => {
    expect(
      resolveOperatorInputDisplayMode({
        openQuestions: [],
        shuttingDown: true,
      }),
    ).toEqual({
      mode: 'noQuestions',
      hintLines: [OPERATOR_INPUT_SHUTTING_DOWN_HINT],
    });
  });

  it('shows the free-input hint while an explicit general selection is active', () => {
    const resolution = resolveOperatorInputDisplayMode({
      openQuestions: [OPEN_QUESTION],
      selection: { id: OPEN_QUESTION.id, index: 0, total: 1 },
      generalSelected: true,
    });

    expect(resolution.mode).toBe('withQuestions');
    expect(resolution.hintLines).toHaveLength(1);
    expect(resolution.hintLines[0]).toContain('通常メッセージ');
    expect(resolution.hintLines[0]).not.toContain('への回答');
  });
});

describe('Issue reference formatting', () => {
  it('formats a compact issue label', () => {
    expect(formatIssueLabel(ISSUE_URL)).toBe('otolab/agents-ensemble#249');
  });

  it('wraps the issue label in an OSC 8 hyperlink', () => {
    expect(formatOsc8Link('otolab/agents-ensemble#249', ISSUE_URL)).toBe(
      `\u001b]8;;${ISSUE_URL}\u0007otolab/agents-ensemble#249\u001b]8;;\u0007`,
    );
    expect(formatIssueReference(ISSUE_URL, 'label')).toBe('otolab/agents-ensemble#249');
    expect(formatIssueReference(ISSUE_URL, 'url')).toBe(ISSUE_URL);
  });

  it('wraps arbitrary URLs in an OSC 8 hyperlink without rewriting the visible URL', () => {
    const authUrl = 'https://auth.example.test/authorize?code=copy-me';

    expect(formatOsc8Hyperlink(authUrl, authUrl)).toBe(
      `\u001b]8;;${authUrl}\u0007${authUrl}\u001b]8;;\u0007`,
    );
  });

  it('normalizes OSC 8 and URL targets to the canonical GitHub Issue URL', () => {
    const canonicalOsc8Open = `\u001b]8;;${ISSUE_URL}\u0007`;

    expect(formatOsc8Link('otolab/agents-ensemble#249', NON_CANONICAL_ISSUE_URL)).toContain(
      canonicalOsc8Open,
    );
    expect(formatOsc8Link('otolab/agents-ensemble#249', NON_CANONICAL_ISSUE_URL)).not.toContain(
      `\u001b]8;;${NON_CANONICAL_ISSUE_URL}\u0007`,
    );
    expect(formatIssueReference(NON_CANONICAL_ISSUE_URL, 'osc8')).toContain(canonicalOsc8Open);
    expect(formatIssueReference(NON_CANONICAL_ISSUE_URL, 'url')).toBe(ISSUE_URL);
  });

  it('escapes OSC 8 control characters in the target URL', () => {
    expect(formatOsc8Link('issue', `${ISSUE_URL}\u0007\n`)).toContain(
      `${ISSUE_URL}%07%0A`,
    );
  });

  it('recognizes known OSC 8 terminals and rejects unsafe environments', () => {
    expect(supportsOsc8Hyperlinks({ TERM_PROGRAM: 'iTerm.app' })).toBe(true);
    expect(supportsOsc8Hyperlinks({ WT_SESSION: '1' })).toBe(true);
    expect(supportsOsc8Hyperlinks({ TERM_PROGRAM: 'vscode' })).toBe(false);
    expect(supportsOsc8Hyperlinks({ TERM_PROGRAM: 'vscode', FORCE_HYPERLINK: '1' })).toBe(true);
    expect(supportsOsc8Hyperlinks({ TERM: 'dumb' })).toBe(false);
    expect(supportsOsc8Hyperlinks({ TERM_PROGRAM: 'unknown' })).toBe(false);
  });
});

describe('resolveTuiIssueLinkMode', () => {
  it('forces osc8 from config when terminal detection would fail', () => {
    expect(
      resolveTuiIssueLinkMode({
        env: { TERM_PROGRAM: 'tmux' } as NodeJS.ProcessEnv,
        config: {
          profile: {},
          conductor: { model: 'default' },
          acp: { defaultPreset: 'cursor' },
          session: {
            worktree: 'isolated',
            maxTurns: { tty: 0, nonTty: 5 },
            postLoop: { wait: true },
          },
          github: {
            auth: { allowGhAuthTokenFallback: true },
            monitor: {
              enabled: true,
              debounceMs: 60_000,
              pollIntervalMs: 120_000,
              activePollIntervalMs: 60_000,
              stopPollWaitMs: 5_000,
            },
          },
          tui: { layout: 'pane', forceHyperlink: 'on' },
        },
      }),
    ).toBe('osc8');
  });

  it('prefers env FORCE_HYPERLINK over config', () => {
    expect(
      resolveTuiIssueLinkMode({
        env: { FORCE_HYPERLINK: '0', TERM_PROGRAM: 'iTerm.app' } as NodeJS.ProcessEnv,
        config: {
          profile: {},
          conductor: { model: 'default' },
          acp: { defaultPreset: 'cursor' },
          session: {
            worktree: 'isolated',
            maxTurns: { tty: 0, nonTty: 5 },
            postLoop: { wait: true },
          },
          github: {
            auth: { allowGhAuthTokenFallback: true },
            monitor: {
              enabled: true,
              debounceMs: 60_000,
              pollIntervalMs: 120_000,
              activePollIntervalMs: 60_000,
              stopPollWaitMs: 5_000,
            },
          },
          tui: { layout: 'pane', forceHyperlink: 'on' },
        },
      }),
    ).toBe('url');
  });
});
