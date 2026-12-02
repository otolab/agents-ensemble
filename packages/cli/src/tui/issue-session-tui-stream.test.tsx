import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./operator-text-area.js', () => import('./operator-text-area.test-double.js'));

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import React from 'react';
import { render as renderInk } from 'ink';
import { cleanup, render } from 'ink-testing-library';
import type { OpenQuestion, OperatorInputSubmitOptions } from '@agents-ensemble/core';
import { IssueSessionTuiStream } from './issue-session-tui-stream.js';
import { createTuiViewModel } from './tui-view-model.js';
import { createTuiTelemetrySink } from './create-tui-telemetry-sink.js';
import { SessionLogger } from '@agents-ensemble/core';
import { extractTuiPaneFrameStats } from './orchestration-pane-frame.js';
import { flushInkStdin, INK_TEST_KEYS } from './ink-test-keys.js';
import { OPERATOR_INPUT_PROMPT } from './tui-layout-constants.js';
import {
  createTuiResizeController,
  createTuiTerminalSizeStore,
  TUI_RESIZE_SETTLE_MS,
  TUI_RESIZE_SHRINK_COALESCE_MS,
} from './tui-terminal-size.js';
import {
  createTuiResizeRecovery,
  TUI_FULL_REDRAW_SEQUENCE,
} from './tui-resize-recovery.js';

class ResizeSource extends EventEmitter {
  columns = 80;
  rows = 24;
}

class FakeTtyStdout extends PassThrough {
  isTTY = true;
  columns = 120;
  rows = 32;
}

class FakeTtyStdin extends PassThrough {
  isTTY = true;
  isRaw = false;

  setRawMode(value: boolean) {
    this.isRaw = value;
    return this;
  }

  ref() {
    return this;
  }

  unref() {
    return this;
  }
}

function waitFor(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createOpenQuestion(
  overrides: Partial<OpenQuestion> & Pick<OpenQuestion, 'id' | 'question'>,
): OpenQuestion {
  return {
    responseType: 'text',
    source: 'conductor',
    status: 'open',
    askedAt: 1,
    ...overrides,
  };
}

const ISSUE_URL = 'https://github.com/otolab/agents-ensemble/issues/261';
const NON_CANONICAL_ISSUE_URL = 'http://github.com/otolab/agents-ensemble/issues/261/';
const LONG_QUESTION_CONTEXT = Array.from(
  { length: 40 },
  (_, index) =>
    `context-line-${String(index).padStart(2, '0')} ${'wrapped segment '.repeat(6)}`,
).join('\n');

describe('IssueSessionTuiStream', () => {
  it('shows factory notifications and their elapsed time before the first send', () => {
    const clock = vi.spyOn(Date, 'now');
    try {
      const model = createTuiViewModel();
      const logger = new SessionLogger({ issueUrl: 'https://github.com/o/r/issues/1', repoRoot: '/tmp' });
      logger.subscribe(createTuiTelemetrySink(model));
      clock.mockReturnValue(1000);
      logger.emit({ type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } });
      clock.mockReturnValue(2000);
      logger.emit({ type: 'conductor.retry', event: { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: 'e' } });
      clock.mockReturnValue(6000);
      logger.emit({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: true, attempt: 1 } });
      const { lastFrame, unmount } = render(<IssueSessionTuiStream viewModel={model} onSubmit={() => {}} />);
      expect(lastFrame()).toContain('conductor: compacting (overflow) (5s)');
      unmount();
    } finally { clock.mockRestore(); }
  });
  beforeEach(() => {
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      value: 24,
    });
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 80,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('moves relative to the visible queue position after messages are dispatched', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    const messages = Array.from({ length: 12 }, (_, index) => ({
      text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
    }));
    const context = { conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'text' })],
      queuedMessages: messages };
    viewModel.setOperatorContext(context);
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    for (let index = 0; index < 8; index++) {
      stdin.write('\x07');
      await flushInkStdin();
    }
    viewModel.setOperatorContext({ ...context, queuedMessages: messages.slice(0, 4) });
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-3');
    stdin.write('\x14');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-2');
  });

  it('shows answer and queue controls at 40x12, including the alternative queue key', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-2', question: '次の質問', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => index === 0 ? {
        text: '【open question 回答】inq-1: 長い質問 → いいえ (by operator)',
        delivery: 'next' as const, openQuestionAnswer: true, answerPreview: 'inq-1: いいえ',
      } : { text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false }),
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('inq-1: いいえ');
    expect(lastFrame()).toContain('Q:^T< ^O>');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    stdin.write('\x14');
    await flushInkStdin();
    expect(lastFrame()).toContain('inq-1: いいえ');
    stdin.write('\x0f');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([0, 6])('submits /q+ and /q- as messages or text answers with %i queued', async (queueSize) => {
    for (const question of [false, true]) {
      const viewModel = createTuiViewModel();
      viewModel.setOperatorContext({
        conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
        openQuestions: question ? [createOpenQuestion({ id: 'inq-1', question: 'Path?', responseType: 'text' })] : [],
        queuedMessages: Array.from({ length: queueSize }, (_, index) => ({
          text: `pending-${index}`, delivery: 'next' as const, openQuestionAnswer: false,
        })),
      });
      const onSubmit = vi.fn();
      const { stdin } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />);
      await flushInkStdin();
      for (const text of ['/q+', '/q-']) {
        stdin.write(text);
        await flushInkStdin();
        stdin.write('\r');
        await flushInkStdin();
        expect(onSubmit).toHaveBeenLastCalledWith(text, question ? { targetOpenQuestionId: 'inq-1' } : undefined);
      }
      cleanup();
    }
  });

  it.each([false, true])('Ctrl+R leaves a draft intact without submitting, question=%s', async (question) => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: question ? [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })] : [],
      queuedMessages: [],
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />);
    stdin.write(question ? 'y' : 'draft');
    await flushInkStdin();
    if (question) expect(lastFrame()).toContain('yes');
    stdin.write('\x12');
    await flushInkStdin();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastFrame()).toContain(question ? 'y' : 'draft');
    if (question) expect(lastFrame()).toContain('yes');
    stdin.write('\r');
    await flushInkStdin();
    if (question) {
      expect(onSubmit).not.toHaveBeenCalled();
      expect(lastFrame()).toContain('yes');
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('yes', { targetOpenQuestionId: 'inq-1' });
    } else {
      expect(onSubmit).toHaveBeenCalledWith('draft', undefined);
    }
  });

  it('does not submit Ctrl+R on a 32x12 screen with a question and queue', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 32 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />);
    stdin.write(INK_TEST_KEYS.pageUp);
    await flushInkStdin();
    viewModel.appendActivityLog('conductor', 'pending');
    await flushInkStdin();
    expect(lastFrame()).toContain('新着1 ^L');
    stdin.write('y');
    await flushInkStdin();
    stdin.write('\x12');
    await flushInkStdin();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastFrame()).toContain('> y');
    expect(lastFrame()).not.toContain('^R');
    const suggestionVisible = (lastFrame() ?? '').includes('› yes');
    stdin.write('\r');
    await flushInkStdin();
    if (suggestionVisible) {
      expect(onSubmit).not.toHaveBeenCalled();
      stdin.write('\r');
      await flushInkStdin();
    }
    expect(onSubmit).toHaveBeenCalledWith(suggestionVisible ? 'yes' : 'y', { targetOpenQuestionId: 'inq-1' });
  });

  it('keeps the selected answer suggestion visible alongside the queue on 80x15', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 15 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-0');
    expect(lastFrame()).toContain('› yes');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    expect(lastFrame()).toContain('› yes');
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame()).toContain('› no');
    expect(lastFrame()).toContain('pending-1');
  });

  it('fits a question, long queue, suggestions and multiline input into 80x12', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    let frame = lastFrame() ?? '';
    expect(frame).toContain('Proceed?');
    expect(frame).toContain('pending-0');
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('> ssage');
    expect(frame.split('\n').find((line) => line.includes('pending-0'))).not.toContain('> ');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    stdin.write('y');
    await flushInkStdin();
    frame = lastFrame() ?? '';
    expect(frame).toContain('pending-1');
    expect(frame).toContain('> y');
    stdin.write(INK_TEST_KEYS.shiftEnter);
    await flushInkStdin();
    stdin.write('second');
    await flushInkStdin();
    frame = lastFrame() ?? '';
    expect(frame).toContain('pending-1');
    expect(frame).toContain('second');
    expect(frame.split('\n').find((line) => line.includes('pending-1'))).not.toContain('second');
  });

  it('keeps the input visible with a queued message on a short terminal', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: [{ text: 'pending', delivery: 'next', openQuestionAnswer: false }],
    });
    const { lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('pending');
    expect(lastFrame()).toContain(OPERATOR_INPUT_PROMPT);
  });

  it('scrolls a longer message queue without losing its count', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: Array.from({ length: 6 }, (_, index) => ({
        text: `item-${index}`, delivery: 'next' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('Message queue (1-4/6)');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('Message queue (2-5/6)');
    expect(lastFrame()).toContain('item-4');
  });

  it('shows a short answer with its question ID instead of the long dispatch report', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: [{
        text: '【open question 回答】inq-1: ' + '長い日本語の質問'.repeat(12) + ' → いいえ (by operator)',
        delivery: 'next', openQuestionAnswer: true, answerPreview: 'inq-1: いいえ',
      }],
    });
    const { lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('answer next │ inq-1: いいえ');
  });

  it('shows and clears the pending message queue above the input', async () => {
    const viewModel = createTuiViewModel();
    const context = { conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: [
        { text: 'waiting for idle', delivery: 'idle' as const, openQuestionAnswer: false },
        { text: 'answer text', delivery: 'next' as const, openQuestionAnswer: true },
      ],
    };
    viewModel.setOperatorContext(context);
    const { lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Message queue (2)');
    expect(frame).toContain('message idle │ waiting for idle');
    expect(frame).toContain('answer next │ answer text');
    expect(frame.indexOf('answer next')).toBeLessThan(frame.lastIndexOf(OPERATOR_INPUT_PROMPT));
    viewModel.setOperatorContext({ ...context, queuedMessages: [] });
    await flushInkStdin();
    expect(lastFrame()).not.toContain('Message queue');
  });

  it('shows filtered slash command suggestions in stream input and submits on Enter', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('/ex');
    await flushInkStdin();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('/exit — セッションを終了');
    expect(frame).not.toContain('/reconnect — conductor を再接続');

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('/ex', undefined);
  });

  it.each([
    ['Alt', INK_TEST_KEYS.altPageUp],
    ['Shift', INK_TEST_KEYS.shiftPageUp],
  ])('scrolls recovery before the hidden question with %s+PgUp', async (_modifier, pageUp) => {
    const source = new ResizeSource();
    const terminalSizeStore = createTuiTerminalSizeStore(
      source as unknown as Pick<NodeJS.WriteStream, 'columns' | 'rows' | 'on' | 'off'>,
    );
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {}, conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-recovery', question: 'Question?', context: LONG_QUESTION_CONTEXT })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} terminalSizeStore={terminalSizeStore} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(10));
    await flushInkStdin();
    const questionPane = (frame: string) => frame.slice(frame.indexOf('╭─ Open questions')).split('╰')[0];
    const questionBefore = questionPane(lastFrame() ?? '');
    expect(questionBefore).toContain('context-line-05');
    expect(questionBefore).not.toContain('context-line-00');
    viewModel.setRecoveryInspection({
      title: 'Recovery',
      text: Array.from({ length: 40 }, (_, index) => `recovery-line-${String(index).padStart(2, '0')}`).join('\n'),
      recoveryId: 'recovery-test', expiresAt: Date.now() + 60_000, sensitive: true,
    });
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('recovery-line-39');
    expect(lastFrame() ?? '').not.toContain('recovery-line-00');
    stdin.write(pageUp);
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('recovery-line-39');
    stdin.write('\u001b');
    await flushInkStdin();
    expect(questionPane(lastFrame() ?? '')).toBe(questionBefore);
    terminalSizeStore.dispose();
  });

  it('shows recovery content outside the stream activity log and hides it with Escape', async () => {
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.setRecoveryInspection({
      title: 'Sensitive recovery content · pi-auth-recovery-12',
      text: 'private worker result',
      recoveryId: 'pi-auth-recovery-12',
      expiresAt: Date.now() + 60_000,
      sensitive: true,
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();

    expect(lastFrame() ?? '').toContain('private worker result');
    expect(lastFrame() ?? '').toContain('Esc で閉じる');
    expect(viewModel.getSnapshot().activityLog).toEqual([]);

    stdin.write('\u001b');
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('private worker result');
    expect(viewModel.getSnapshot().recoveryInspection).toBeUndefined();
    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('fits the recovery pane into a short stream terminal', async () => {
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      value: 6,
    });
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 40,
    });
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.setRecoveryInspection({
      title: 'Sensitive recovery content',
      text: 'private task '.repeat(40),
      sensitive: true,
    });
    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();

    expect(lastFrame() ?? '').toContain('Sensitive recovery content');
    expect(lastFrame() ?? '').toContain('private task');
    expect((lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(6);
    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('navigates submitted history at visual boundaries and restores an edited draft', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('A');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('A', undefined);

    stdin.write('\u001B[200~line1\nline2\u001B[201~');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write('X');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.home);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}A`);

    stdin.write("'");
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith("A'", undefined);

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}line1X`);
    expect(lastFrame() ?? '').toContain('line2');

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.home);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}A'`);
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}A`);
  });

  it('keeps an Open Question answer completion after a historical submit', async () => {
    const viewModel = createTuiViewModel();
    const question = createOpenQuestion({
      id: 'inq-yes-no',
      question: 'Proceed?',
      responseType: 'yes_no',
    });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('previous input');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    stdin.write('unsent draft');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}previous input`);

    stdin.write(' edited');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith('previous input edited', {
      targetOpenQuestionId: question.id,
    });

    stdin.write('\r');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}yes`);

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}yes`);
    expect(lastFrame() ?? '').not.toContain(`${OPERATOR_INPUT_PROMPT}unsent draft`);

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith('yes', {
      targetOpenQuestionId: question.id,
    });
  });

  it('moves within a soft-wrapped input and enters history only at its visual boundaries', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 44,
    });
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    const olderEntry = 'b'.repeat(90);
    stdin.write(olderEntry);
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    const wrappedDraft = 'a'.repeat(90);
    stdin.write(wrappedDraft);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write('X');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    stdin.write('Y');
    await flushInkStdin();

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(
      `${OPERATOR_INPUT_PROMPT}${olderEntry.slice(0, 10)}`,
    );

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();

    stdin.write('\r');
    await flushInkStdin();
    const editedWrappedDraft = onSubmit.mock.calls.at(-1)?.[0] as string;
    expect(editedWrappedDraft).toHaveLength(wrappedDraft.length + 2);
    expect(
      editedWrappedDraft.indexOf('Y') - editedWrappedDraft.indexOf('X'),
    ).toBeGreaterThan(1);
    expect(editedWrappedDraft.replace(/[XY]/g, '')).toBe(wrappedDraft);

    stdin.write('pending draft');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}pending draft`);

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(
      `${OPERATOR_INPUT_PROMPT}${olderEntry.slice(0, 10)}`,
    );
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith(olderEntry, undefined);
  });

  it('selects a slash suggestion and Tab completes it without submitting', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('/cl');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /close');

    stdin.write(INK_TEST_KEYS.tab);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}/close`);
    expect(lastFrame() ?? '').not.toContain('operator> ');
    expect(onSubmit).not.toHaveBeenCalled();

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('/close', undefined);
  });

  it.each([
    {
      name: 'choice',
      question: createOpenQuestion({
        id: 'inq-choice',
        question: 'Choose a mode',
        responseType: 'choice',
        choices: [
          { id: 'safe', label: 'Safe mode' },
          { id: 'secure', label: 'Secure mode' },
          { id: 'fast', label: 'Fast mode' },
        ],
      }),
      prefix: 's',
      completedValue: 'secure',
      expectedSuggestion: 'safe: Safe mode',
      expectedCandidates: [
        'safe: Safe mode',
        'secure: Secure mode',
        'fast: Fast mode',
      ],
      hasMultipleSuggestions: true,
    },
    {
      name: 'yes_no',
      question: createOpenQuestion({
        id: 'inq-yes-no',
        question: 'Proceed?',
        responseType: 'yes_no',
      }),
      prefix: 'n',
      completedValue: 'no',
      expectedSuggestion: 'no — いいえ',
      expectedCandidates: ['yes — はい', 'no — いいえ'],
      hasMultipleSuggestions: false,
    },
  ])(
    'completes and submits the selected $name answer in stream mode',
    async ({
      question,
      prefix,
      completedValue,
      expectedSuggestion,
      expectedCandidates,
      hasMultipleSuggestions,
    }) => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          question,
          createOpenQuestion({
            id: 'inq-text',
            question: 'Anything else?',
          }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      const initialFrame = lastFrame() ?? '';
      const operatorInputStart = initialFrame.indexOf('Operator input');
      expect(operatorInputStart).toBeGreaterThanOrEqual(0);
      const openQuestionsText = initialFrame.slice(0, operatorInputStart);
      const operatorInputText = initialFrame.slice(operatorInputStart);
      for (const candidate of expectedCandidates) {
        expect(openQuestionsText).not.toContain(candidate);
        expect(operatorInputText).toContain(candidate);
      }

      stdin.write(prefix);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain(expectedSuggestion);

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('2/2');
      expect(lastFrame() ?? '').not.toContain(`› ${expectedSuggestion}`);

      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('1/2');
      expect(lastFrame() ?? '').toContain(expectedSuggestion);

      if (hasMultipleSuggestions) {
        stdin.write(INK_TEST_KEYS.downArrow);
        await flushInkStdin();
        expect(lastFrame() ?? '').toContain('› secure: Secure mode');
      }

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).not.toHaveBeenCalled();
      expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}${completedValue}`);
      expect(lastFrame() ?? '').not.toContain(`› ${completedValue}:`);

      stdin.write(' because it is safer');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith(
        `${completedValue} because it is safer`,
        { targetOpenQuestionId: question.id },
      );
    },
  );

  it('completes a choice with Tab and submits it with Enter in stream mode', async () => {
    const viewModel = createTuiViewModel();
    const question = createOpenQuestion({
      id: 'inq-choice',
      question: 'Choose a mode',
      responseType: 'choice',
      choices: [
        { id: 'safe', label: 'Safe mode' },
        { id: 'secure', label: 'Secure mode' },
      ],
    });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('s');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› secure: Secure mode');

    stdin.write(INK_TEST_KEYS.tab);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}secure`);
    expect(onSubmit).not.toHaveBeenCalled();

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('secure', {
      targetOpenQuestionId: question.id,
    });
  });

  it('selects the trailing free-input entry and submits a general message in stream mode', async () => {
    const viewModel = createTuiViewModel();
    const question = createOpenQuestion({
      id: 'inq-choice',
      question: 'Choose a mode',
      responseType: 'choice',
      choices: [
        { id: 'safe', label: 'Safe mode' },
        { id: 'secure', label: 'Secure mode' },
      ],
    });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    // Shift+Up from the only question wraps to the trailing free-input entry.
    stdin.write(INK_TEST_KEYS.shiftUpArrow);
    await flushInkStdin();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('自由入力（回答しない）');
    expect(frame).not.toContain('safe: Safe mode');
    expect(frame).not.toContain('への回答');
    expect(frame).toContain('通常メッセージ');
    // The title shows only the unanswered count while the free-input entry is selected.
    expect(frame).toContain('未回答 1 件');
    expect(frame).not.toContain('/1');

    stdin.write('free follow-up');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    expect(onSubmit).toHaveBeenCalledWith('free follow-up', { general: true });
    expect(viewModel.getSnapshot().displayState.openQuestions).toHaveLength(1);
  });

  it('keeps the selected free input visible in the stream frame with many questions at a short height', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 80 });
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: Array.from({ length: 8 }, (_, index) =>
        createOpenQuestion({ id: `inq-${index}`, question: `Question ${index}` }),
      ),
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write(INK_TEST_KEYS.shiftUpArrow);
    await flushInkStdin();

    const frame = lastFrame() ?? '';
    const openQuestionsPane = frame
      .slice(frame.indexOf('Open questions'))
      .split('Operator input')[0] ?? '';
    expect(openQuestionsPane).toContain('▸ 自由入力（回答しない）');
    expect(frame).toContain('未回答 8 件');
  });

  it('keeps the selected question visible in the stream frame with many questions at a short height', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 80 });
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: Array.from({ length: 8 }, (_, index) =>
        createOpenQuestion({ id: `inq-${index}`, question: `Question ${index}` }),
      ),
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    for (let index = 0; index < 3; index++) {
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
    }

    const frame = lastFrame() ?? '';
    const openQuestionsPane = frame
      .slice(frame.indexOf('Open questions'))
      .split('Operator input')[0] ?? '';
    expect(openQuestionsPane).toContain('▸ inq-3');
    expect(frame).toContain('4/8');
  });

  it('keeps the explicit free-input selection across question removal and re-arrival in stream mode', async () => {
    const viewModel = createTuiViewModel();
    const setQuestions = (openQuestions: OpenQuestion[]) => {
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions,
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
    };
    setQuestions([createOpenQuestion({ id: 'inq-1', question: 'First' })]);

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write(INK_TEST_KEYS.shiftUpArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

    setQuestions([]);
    await flushInkStdin();
    setQuestions([createOpenQuestion({ id: 'inq-2', question: 'Late question' })]);
    await flushInkStdin();

    const frame = lastFrame() ?? '';
    expect(frame).toContain('▸ 自由入力');
    expect(frame).not.toContain('▸ inq-2');
  });

  it('prioritizes slash suggestions over answer suggestions in stream mode', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-choice',
          question: 'Choose a mode',
          responseType: 'choice',
          choices: [{ id: 'exit', label: 'Exit mode' }],
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write('/');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /reconnect');
    expect(lastFrame() ?? '').not.toContain('› exit: Exit mode');
  });

  it('renders activity as unframed static output and keeps the lower panes framed', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        implementer: {
          kind: 'implementer',
          status: 'running',
          activity: 'calling: Shell',
        },
      },
      conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Approve?' })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.appendActivityLog('operator', 'operator ping');
    viewModel.appendActivityLog('conductor', 'conductor says hi');

    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('[operator] operator ping');
    expect(frame).toContain('[conductor] conductor says hi');
    expect(frame).toContain('Workers');
    expect(frame).toContain('implementer: running (calling: Shell)');
    expect(frame).not.toContain('implementer (implementer)');
    expect(frame).toContain('Open questions');
    expect(frame).toContain('Operator input');
    expect(frame).not.toContain('Orchestration');
    expect(frame.indexOf('Open questions')).toBeLessThan(frame.indexOf('Operator input'));
    expect(frame.indexOf('Operator input')).toBeLessThan(frame.indexOf('Workers'));
    expect(frame).toContain('inq-1 (1/1) への回答');
    expect(frame).not.toContain('任意入力');
  });

  it('sizes the stream Workers pane for conductor and each worker row', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        conductor: { kind: 'conductor', status: 'idle' },
        implementer: { kind: 'implementer', status: 'running' },
        reviewer: { kind: 'reviewer', status: 'idle' },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    const stats = extractTuiPaneFrameStats(frame, 'Workers');
    expect(stats.contentRows).toHaveLength(3);
    expect(stats.blankRows).toHaveLength(0);
    expect(frame).toContain('conductor: idle');
    expect(frame).toContain('implementer: running');
    expect(frame).toContain('reviewer: idle');
  });

  it('keeps operator line and paragraph breaks in stream activity output', () => {
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.appendActivityLog('operator', 'first line\n\nsecond line');

    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frameLines = (lastFrame() ?? '').split('\n');
    const labelIndex = frameLines.findIndex((line) => line.includes('[operator]'));
    const firstIndex = frameLines.findIndex((line) => line.includes('first line'));
    const secondIndex = frameLines.findIndex((line) => line.includes('second line'));
    expect(labelIndex).toBeGreaterThanOrEqual(0);
    expect(firstIndex).toBeGreaterThan(labelIndex);
    expect(secondIndex).toBeGreaterThan(firstIndex + 1);
  });

  it('keeps compact rows visible when long selected detail reaches the cap', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-long',
          question: `question-start ${'word '.repeat(100)}`,
          context: `first-detail-start ${'context '.repeat(80)}context-tail`,
        }),
        createOpenQuestion({
          id: 'inq-compact-1',
          question: 'Second question',
          context: 'second-detail',
        }),
        createOpenQuestion({
          id: 'inq-compact-2',
          question: 'Third question',
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    const initialFrame = lastFrame() ?? '';
    expect(initialFrame).toContain('first-detail-start');
    expect(initialFrame).toContain('inq-compact-1');
    expect(initialFrame).toContain('inq-compact-2');

    stdin.write(INK_TEST_KEYS.shiftDownArrow);
    await flushInkStdin();

    const switchedFrame = lastFrame() ?? '';
    expect(switchedFrame).toContain('▸ inq-compact-1');
    expect(switchedFrame).toContain('second-detail');
    expect(switchedFrame).toContain('inq-long');
    expect(switchedFrame).toContain('inq-compact-2');
    expect(switchedFrame).not.toContain('first-detail-start');
  });

  it('renders inline Markdown in static activity output', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('conductor', 'Use **bold** and `code`.');

    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('[conductor] Use bold and code.');
    expect(frame).not.toContain('**');
    expect(frame).not.toContain('`');
  });

  it('renders nested Markdown links in stream activity and open questions', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-stream-link',
          question: '- **choose** [this](https://example.com/question)',
          context: 'Use `safe` [docs](https://example.com/context).',
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.appendActivityLog(
      'conductor',
      '- **bold** [activity](https://example.com/activity)\n  - `nested`',
    );

    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueLinkMode="osc8"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    const visibleFrame = frame.replace(/\u001b\]8;;[^\u0007]*\u0007/g, '');
    expect(visibleFrame).toContain('[conductor]');
    expect(visibleFrame).toContain('- bold activity');
    expect(visibleFrame).toContain('▸ inq-stream-link [text] - choose this');
    expect(visibleFrame).toContain('    Use safe docs.');
    expect(frame).toContain('\u001b]8;;https://example.com/activity\u0007');
    expect(frame).toContain('\u001b]8;;https://example.com/question\u0007');
    expect(frame).toContain('\u001b]8;;https://example.com/context\u0007');
    expect(frame).not.toContain('**');
    expect(frame).not.toContain('`');
  });

  it('shows dispatch hold count in the Workers pane title', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: true, heldEventCount: 4 },
    });

    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    expect(lastFrame() ?? '').toContain('conductor dispatch 保留中（4 件）');
  });

  it('keeps the post-loop input area free of a fixed prompt', () => {
    const viewModel = createTuiViewModel();
    viewModel.setPostLoopWaiting(true);

    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl="https://github.com/otolab/agents-ensemble/issues/261"
        issueLinkMode="label"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    const operatorInputIndex = frame.indexOf('Operator input');
    const workersIndex = frame.indexOf('Workers');

    expect(operatorInputIndex).toBeGreaterThanOrEqual(0);
    expect(frame).not.toContain('Open questions');
    expect(frame).not.toContain('(未回答なし)');
    expect(workersIndex).toBeGreaterThan(operatorInputIndex);
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('追加指示');
    expect(frame).not.toContain('/reconnect');
    expect(frame).toContain('otolab/agents-ensemble#261');
    expect(frame).not.toContain('post-loop 待機中');
    expect(Math.max(...frame.split('\n').map((line) => line.trimEnd().length))).toBeLessThanOrEqual(80);
  });

  it('uses the canonical Issue URL for the Workers header OSC 8 target', () => {
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('otolab/agents-ensemble#261');
    expect(frame).toContain(`\u001b]8;;${ISSUE_URL}\u0007`);
    expect(frame).not.toContain(`\u001b]8;;${NON_CANONICAL_ISSUE_URL}\u0007`);
  });

  it('renders the canonical Issue URL in the Workers header with URL fallback', () => {
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain(`${ISSUE_URL} ─╮`);
    expect(frame).not.toContain('otolab/agents-ensemble#261');
    expect(frame).not.toContain('\u001b]8;;');
  });

  it('keeps the canonical Issue URL in URL fallback at a narrow width', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const workersBorderLine =
      (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
    expect(workersBorderLine).toContain(ISSUE_URL);
    expect(workersBorderLine).toContain(`${ISSUE_URL} ─╮`);
    expect(workersBorderLine).not.toContain('https:/…');
    expect(workersBorderLine).not.toContain('\u001b]8;;');
  });

  it('keeps the canonical Issue URL in URL fallback across context lifecycle states', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const expectCanonicalIssueUrl = () => {
      const workersBorderLine =
        (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
      expect(workersBorderLine).toContain(ISSUE_URL);
      expect(workersBorderLine).toContain(`${ISSUE_URL} ─╮`);
      expect(workersBorderLine).not.toContain('https:/…');
      expect(workersBorderLine).not.toContain('\u001b]8;;');
    };

    expectCanonicalIssueUrl();

    const question = createOpenQuestion({ id: 'inq-1', question: 'Continue?' });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [question],
    });
    await flushInkStdin();
    expectCanonicalIssueUrl();
    expect(lastFrame() ?? '').toContain('inq-1 (1/1)');
    expect(lastFrame() ?? '').toContain('への回答');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });
    viewModel.setPostLoopWaiting(true);
    await flushInkStdin();
    expectCanonicalIssueUrl();
    const postLoopFrame = (lastFrame() ?? '').replace(/\s+/g, ' ');
    expect(postLoopFrame).toContain(OPERATOR_INPUT_PROMPT);
    expect(postLoopFrame).not.toContain('追加指示');
    expect(postLoopFrame).not.toContain('/reconnect');

    viewModel.setShuttingDown(true);
    await flushInkStdin();
    expectCanonicalIssueUrl();
    expect(lastFrame() ?? '').toContain('終了しています…');
  });

  it('preserves the canonical Issue URL when dispatch hold adds a title suffix', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: true, heldEventCount: 4 },
    });

    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const workersBorderLine =
      (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
    expect(workersBorderLine).toContain(ISSUE_URL);
    expect(workersBorderLine).toContain(`${ISSUE_URL} ─╮`);
    expect(workersBorderLine).not.toContain('https://github.com/otolab/a…');
    expect(workersBorderLine).not.toContain('\u001b]8;;');
  });

  it('closes the narrow Workers header Issue hyperlink before the border', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        onSubmit={() => {}}
      />,
    );

    const workersBorderLine =
      (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
    const canonicalOsc8Open = `\u001b]8;;${ISSUE_URL}\u0007`;
    const osc8Close = '\u001b]8;;\u0007';
    const linkOpenIndex = workersBorderLine.indexOf(canonicalOsc8Open);
    const linkCloseIndex = workersBorderLine.indexOf(
      osc8Close,
      linkOpenIndex + canonicalOsc8Open.length,
    );
    const closingBorderIndex = workersBorderLine.lastIndexOf('─╮');

    expect(workersBorderLine).toContain(
      `${canonicalOsc8Open}otolab/a…${osc8Close}`,
    );
    expect(workersBorderLine).not.toContain(
      `\u001b]8;;${NON_CANONICAL_ISSUE_URL}\u0007`,
    );
    expect(linkCloseIndex).toBeGreaterThan(linkOpenIndex);
    expect(linkCloseIndex).toBeLessThan(closingBorderIndex);
    expect(workersBorderLine.slice(closingBorderIndex)).not.toContain(osc8Close);
    expect(workersBorderLine.match(/\u001b\]8;;/g)).toHaveLength(2);
  });

  it('keeps the canonical Issue URL across stream context lifecycle states', async () => {
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        onSubmit={() => {}}
      />,
    );
    const canonicalOsc8Open = `\u001b]8;;${ISSUE_URL}\u0007`;
    const nonCanonicalOsc8Open = `\u001b]8;;${NON_CANONICAL_ISSUE_URL}\u0007`;

    const expectCanonicalIssueLink = () => {
      const frame = lastFrame() ?? '';
      expect(frame).toContain(canonicalOsc8Open);
      expect(frame).not.toContain(nonCanonicalOsc8Open);
    };

    expectCanonicalIssueLink();

    const question = createOpenQuestion({ id: 'inq-1', question: 'Continue?' });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [question],
    });
    await flushInkStdin();
    expectCanonicalIssueLink();
    expect(lastFrame() ?? '').toContain('inq-1 (1/1) への回答');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });
    viewModel.setPostLoopWaiting(true);
    await flushInkStdin();
    expectCanonicalIssueLink();
    expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
    expect(lastFrame() ?? '').not.toContain('追加指示');
    expect(lastFrame() ?? '').not.toContain('/reconnect');

    viewModel.setShuttingDown(true);
    await flushInkStdin();
    expectCanonicalIssueLink();
    expect(lastFrame() ?? '').toContain('終了しています…');
  });

  it('keeps the no-question input area blank before operator context binds', () => {
    const viewModel = createTuiViewModel();

    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl="https://github.com/otolab/agents-ensemble/issues/261"
        issueLinkMode="label"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('任意入力');
    expect(frame).not.toContain('/reconnect');
    expect(frame).not.toContain('自律ターン');
  });

  it('omits the open-question pane and keeps ordinary input available', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        issueUrl="https://github.com/otolab/agents-ensemble/issues/263"
        issueLinkMode="label"
        onSubmit={onSubmit}
      />,
    );

    expect(lastFrame() ?? '').not.toContain('Open questions');
    expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
    expect(lastFrame() ?? '').not.toContain('任意入力');
    expect(lastFrame() ?? '').not.toContain('/reconnect');
    expect(lastFrame() ?? '').toContain('otolab/agents-ensemble#263');
    expect(lastFrame() ?? '').not.toContain('otolab/agents-ensemble#263 —');

    stdin.write('follow-up');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    expect(onSubmit).toHaveBeenCalledWith('follow-up', undefined);
  });

  it('separates changing activity labels in static output and groups same-label entries', async () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('harness', 'first');

    const { lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );
    expect(lastFrame() ?? '').toContain('[harness] first');

    viewModel.appendActivityLog('harness', 'second');
    viewModel.appendActivityLog('observation', 'third');
    viewModel.appendActivityLog('operator', 'fourth');
    viewModel.appendActivityLog('conductor', 'fifth');
    await flushInkStdin();

    const frame = lastFrame() ?? '';
    const lines = frame.split('\n');
    const harnessFirst = lines.findIndex((line) => line.includes('[harness] first'));
    const harnessSecond = lines.findIndex((line) => line.includes('[harness] second'));
    const observation = lines.findIndex((line) => line.includes('[observation] third'));
    const operator = lines.findIndex((line) => line.includes('[operator] fourth'));
    const conductor = lines.findIndex((line) => line.includes('[conductor] fifth'));

    expect(harnessFirst).toBeGreaterThanOrEqual(0);
    expect(harnessSecond).toBe(harnessFirst + 1);
    expect(observation).toBe(harnessSecond + 2);
    expect(operator).toBe(observation + 2);
    expect(conductor).toBe(operator + 2);
    expect(frame).toContain('[harness] first');
    expect(frame).toContain('[harness] second');
    expect(frame).toContain('[observation] third');
    expect(frame).toContain('[operator] fourth');
    expect(frame).toContain('[conductor] fifth');
  });

  it.each([80, 40])('keeps the unread indicator visible with a question and queue at %ix12', async (columns) => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.pageUp);
    await flushInkStdin();
    viewModel.appendActivityLog('conductor', 'new conductor message');
    await flushInkStdin();
    expect(lastFrame()).toContain('新着1 ^L');
    expect(lastFrame()).toContain('Q:^T< ^O>');
    expect(lastFrame()).not.toContain('new conductor message');
    viewModel.appendActivityLog('conductor', 'second message');
    await flushInkStdin();
    expect(lastFrame()).toContain('新着2 ^L');
    stdin.write(INK_TEST_KEYS.end);
    await flushInkStdin();
    expect(lastFrame()).toContain('new conductor message');
    expect(lastFrame()).toContain('second message');
    expect(lastFrame()).not.toContain('新着2 ^L');
  });

  it('returns to new activity with Ctrl+End while preserving the draft', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    stdin.write(INK_TEST_KEYS.ctrlPageUp);
    await flushInkStdin();
    stdin.write('draft');
    await flushInkStdin();
    viewModel.appendActivityLog('conductor', 'new activity');
    await flushInkStdin();
    expect(lastFrame()).toContain('新着1 ^L');
    stdin.write('\u001b[1;5F');
    await flushInkStdin();
    expect(lastFrame()).toContain('new activity');
    expect(lastFrame()).toContain('draft');
    expect(lastFrame()).not.toContain('新着1 ^L');
  });

  it('uses Ctrl+L to follow while retaining the draft and selected answer candidate', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 24 });
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Choose?', responseType: 'choice', choices: [
        { id: 'safe', label: 'Safe mode' }, { id: 'secure', label: 'Secure mode' },
      ] })],
      queuedMessages: Array.from({ length: 6 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />);
    stdin.write(INK_TEST_KEYS.ctrlPageUp);
    await flushInkStdin();
    stdin.write('s');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame()).toContain('› secure: Secure mode');
    viewModel.appendActivityLog('conductor', 'new activity via ctrl-l');
    await flushInkStdin();
    expect(lastFrame()).toContain('新着1 ^L');
    expect(lastFrame()).toContain('› secure: Secure mode');
    stdin.write('\x0f');
    await flushInkStdin();
    stdin.write('\x0c');
    await flushInkStdin();
    expect(lastFrame()).toContain('new activity via ctrl-l');
    expect(lastFrame()).toContain('› secure: Secure mode');
    expect(lastFrame()).toContain('s');
    expect(onSubmit).not.toHaveBeenCalled();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastFrame()).toContain('secure');
  });

  it('keeps the unread recovery and queue controls visible for a large pending count', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    stdin.write(INK_TEST_KEYS.pageUp);
    await flushInkStdin();
    for (let index = 0; index < 1000; index++) {
      viewModel.appendActivityLog('conductor', `pending ${index}`);
    }
    await flushInkStdin();
    expect(lastFrame()).toContain('新着999+ ^L');
    expect(lastFrame()).toContain('Q:^T< ^O>');
  });

  it.each([INK_TEST_KEYS.pageUp, INK_TEST_KEYS.altPageUp])('holds new activity after page input %j when no question is open', async (pageUp) => {
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.appendActivityLog('harness', 'committed');

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write(pageUp);
    await flushInkStdin();

    viewModel.appendActivityLog('harness', 'pending-one');
    viewModel.appendActivityLog('harness', 'pending-two');
    await flushInkStdin();

    const detachedFrame = lastFrame() ?? '';
    expect(detachedFrame).not.toContain('[harness] pending-one');
    expect(detachedFrame).not.toContain('[harness] pending-two');
    expect(detachedFrame).toContain('2 件の新着 · Ctrl+L で最新へ');

    stdin.write(INK_TEST_KEYS.end);
    await flushInkStdin();

    const followedFrame = lastFrame() ?? '';
    expect(followedFrame).toContain('[harness] pending-one');
    expect(followedFrame).toContain('[harness] pending-two');
    expect((followedFrame.match(/\[harness\] pending-one/g) ?? []).length).toBe(1);
    expect((followedFrame.match(/\[harness\] pending-two/g) ?? []).length).toBe(1);
    expect(followedFrame).not.toContain('2 件の新着 · Ctrl+L で最新へ');
  });

  it('requires Ctrl+PgUp while input has text, matching the pane key contract', async () => {
    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.appendActivityLog('harness', 'committed');

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write('typed');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.pageUp);
    await flushInkStdin();

    viewModel.appendActivityLog('harness', 'plain-page-up-followed');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('[harness] plain-page-up-followed');
    expect(lastFrame() ?? '').not.toContain('新着 · End で最新へ');

    stdin.write(INK_TEST_KEYS.ctrlPageUp);
    await flushInkStdin();
    viewModel.appendActivityLog('harness', 'ctrl-page-up-pending');
    await flushInkStdin();

    const detachedFrame = lastFrame() ?? '';
    expect(detachedFrame).toContain('typed');
    expect(detachedFrame).not.toContain('[harness] ctrl-page-up-pending');
    expect(detachedFrame).toContain('1 件の新着 · Ctrl+L で最新へ');
  });

  it('settles the live frame without replaying stream Static history', async () => {
    vi.useFakeTimers();
    const source = new ResizeSource();
    const terminalSizeStore = createTuiTerminalSizeStore(
      source as unknown as Pick<NodeJS.WriteStream, 'columns' | 'rows' | 'on' | 'off'>,
    );
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('harness', 'before resize');

    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        terminalSizeStore={terminalSizeStore}
        onSubmit={() => {}}
      />,
    );

    const countHistory = (frame: string) =>
      (frame.match(/\[harness\] before resize/g) ?? []).length;
    expect(countHistory(lastFrame() ?? '')).toBe(1);

    source.columns = 40;
    source.rows = 12;
    source.emit('resize');
    await vi.advanceTimersByTimeAsync(TUI_RESIZE_SHRINK_COALESCE_MS);

    const frame = lastFrame() ?? '';
    expect(countHistory(frame)).toBe(1);
    expect(Math.max(...frame.split('\n').map((line) => line.trimEnd().length))).toBeLessThanOrEqual(40);
    terminalSizeStore.dispose();
  });

  it('coalesces staged same-row shrink before redrawing the stream frame', async () => {
    vi.useFakeTimers();
    const source = new ResizeSource();
    source.columns = 120;
    source.rows = 32;
    const resizeController = createTuiResizeController(
      source as unknown as NodeJS.WriteStream,
    );
    const terminalSizeStore = resizeController.terminalSize;
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('harness', 'before staged resize');
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        terminalSizeStore={terminalSizeStore}
        onSubmit={() => {}}
      />,
    );
    const initialFrame = lastFrame() ?? '';
    const countHistory = (frame: string) =>
      (frame.match(/\[harness\] before staged resize/g) ?? []).length;
    const inkResizeNotifications: Array<{
      terminalColumns: number;
      proxyColumns: number;
    }> = [];
    const inkResizeListener = () => {
      inkResizeNotifications.push({
        terminalColumns: terminalSizeStore.getSnapshot().columns,
        proxyColumns: resizeController.stdout.columns,
      });
    };
    resizeController.stdout.on('resize', inkResizeListener);
    const unsubscribe = terminalSizeStore.subscribe(() => {
      expect(resizeController.stdout.columns).toBeGreaterThanOrEqual(
        terminalSizeStore.getSnapshot().columns,
      );
    });

    try {
      expect(countHistory(initialFrame)).toBe(1);

      for (const columns of [110, 100, 90, 80, 70]) {
        source.columns = columns;
        source.rows = 32;
        source.emit('resize');
        await vi.advanceTimersByTimeAsync(TUI_RESIZE_SETTLE_MS);

        expect(inkResizeNotifications).toEqual([]);
        expect(lastFrame()).toBe(initialFrame);
        expect(countHistory(lastFrame() ?? '')).toBe(1);
      }

      source.columns = 60;
      source.rows = 32;
      source.emit('resize');
      await vi.advanceTimersByTimeAsync(TUI_RESIZE_SHRINK_COALESCE_MS);

      const finalFrame = lastFrame() ?? '';
      expect(inkResizeNotifications).toEqual([
        { terminalColumns: 60, proxyColumns: 120 },
      ]);
      expect(finalFrame).not.toBe(initialFrame);
      expect(countHistory(finalFrame)).toBe(1);
      expect(Math.max(...finalFrame.split('\n').map((line) => line.trimEnd().length))).toBeLessThanOrEqual(60);
      expect(finalFrame).toContain('Workers');
      expect(finalFrame).toContain(OPERATOR_INPUT_PROMPT);
    } finally {
      unsubscribe();
      resizeController.dispose();
    }
  });

  it('clears and replays retained stream history once per settled shrink', async () => {
    const source = new FakeTtyStdout();
    const stdin = new FakeTtyStdin();
    const stderr = new PassThrough();
    const output: string[] = [];
    source.on('data', (chunk: Buffer | string) => {
      output.push(chunk.toString());
    });

    const viewModel = createTuiViewModel({ activityLogWindowSize: null });
    viewModel.appendActivityLog('observation', 'before-resize');

    let ink: ReturnType<typeof renderInk> | undefined;
    let recovery: ReturnType<typeof createTuiResizeRecovery> | undefined;
    const resizeController = createTuiResizeController(
      source as unknown as NodeJS.WriteStream,
      TUI_RESIZE_SETTLE_MS,
      (event) => {
        recovery?.recover(event);
      },
    );
    recovery = createTuiResizeRecovery({
      clearInk: () => {
        ink?.clear();
      },
      write: (data) => {
        resizeController.stdout.write(data);
      },
      requestActivityLogReplay: () => {
        viewModel.requestActivityLogReplay();
      },
    });

    ink = renderInk(
      React.createElement(IssueSessionTuiStream, {
        viewModel,
        terminalSizeStore: resizeController.terminalSize,
        onSubmit: () => {},
      }),
      {
        stdout: resizeController.stdout,
        stdin: stdin as unknown as NodeJS.ReadStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
        alternateScreen: false,
        interactive: true,
        patchConsole: false,
        maxFps: 60,
      },
    );

    try {
      await ink.waitUntilRenderFlush();
      const firstOutputLength = output.join('').length;

      source.columns = 60;
      source.emit('resize');
      await waitFor(TUI_RESIZE_SHRINK_COALESCE_MS + 80);
      await ink.waitUntilRenderFlush();

      const firstRecoveryOutput = output.join('').slice(firstOutputLength);
      const firstResetIndex = firstRecoveryOutput.indexOf(TUI_FULL_REDRAW_SEQUENCE);
      const firstMarkerIndex = firstRecoveryOutput.indexOf('[observation] before-resize');
      expect(firstRecoveryOutput.split(TUI_FULL_REDRAW_SEQUENCE)).toHaveLength(2);
      expect(firstResetIndex).toBeGreaterThanOrEqual(0);
      expect(firstResetIndex).toBeLessThan(firstMarkerIndex);
      expect(firstRecoveryOutput.match(/\[observation\] before-resize/g)).toHaveLength(1);
      expect(viewModel.getSnapshot().activityLogGeneration).toBe(1);

      viewModel.appendActivityLog('observation', 'after-resize');
      await ink.waitUntilRenderFlush();
      const secondOutputLength = output.join('').length;

      source.columns = 40;
      source.emit('resize');
      await waitFor(TUI_RESIZE_SHRINK_COALESCE_MS + 80);
      await ink.waitUntilRenderFlush();

      const secondRecoveryOutput = output.join('').slice(secondOutputLength);
      const secondResetIndex = secondRecoveryOutput.indexOf(TUI_FULL_REDRAW_SEQUENCE);
      const secondMarkerIndex = secondRecoveryOutput.indexOf('[observation] before-resize');
      expect(secondRecoveryOutput.split(TUI_FULL_REDRAW_SEQUENCE)).toHaveLength(2);
      expect(secondResetIndex).toBeGreaterThanOrEqual(0);
      expect(secondResetIndex).toBeLessThan(secondMarkerIndex);
      expect(secondRecoveryOutput.match(/\[observation\] before-resize/g)).toHaveLength(1);
      expect(secondRecoveryOutput.match(/\[observation\] after-resize/g)).toHaveLength(1);
      expect(viewModel.getSnapshot().activityLogGeneration).toBe(2);
    } finally {
      recovery.dispose();
      ink.unmount();
      await ink.waitUntilExit();
      resizeController.dispose();
      stdin.destroy();
      stderr.destroy();
      source.destroy();
    }
  });

  it('applies a stream width increase after a pending shrink through the normal path', async () => {
    vi.useFakeTimers();
    const source = new ResizeSource();
    source.columns = 120;
    source.rows = 32;
    const resizeController = createTuiResizeController(
      source as unknown as NodeJS.WriteStream,
    );
    const terminalSizeStore = resizeController.terminalSize;
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        terminalSizeStore={terminalSizeStore}
        onSubmit={() => {}}
      />,
    );
    const resizeNotifications: Array<{
      terminalColumns: number;
      proxyColumns: number;
    }> = [];
    resizeController.stdout.on('resize', () => {
      resizeNotifications.push({
        terminalColumns: terminalSizeStore.getSnapshot().columns,
        proxyColumns: resizeController.stdout.columns,
      });
    });

    try {
      source.columns = 60;
      source.rows = 32;
      source.emit('resize');
      await vi.advanceTimersByTimeAsync(TUI_RESIZE_SHRINK_COALESCE_MS);
      const shrunkFrame = lastFrame() ?? '';
      const shrunkWidth = Math.max(
        ...shrunkFrame.split('\n').map((line) => line.trimEnd().length),
      );

      source.columns = 120;
      source.rows = 32;
      source.emit('resize');
      await vi.advanceTimersByTimeAsync(TUI_RESIZE_SETTLE_MS);
      const grownFrame = lastFrame() ?? '';
      const grownWidth = Math.max(
        ...grownFrame.split('\n').map((line) => line.trimEnd().length),
      );

      expect(terminalSizeStore.getSnapshot().columns).toBe(120);
      expect(resizeNotifications).toEqual([
        { terminalColumns: 60, proxyColumns: 120 },
        { terminalColumns: 120, proxyColumns: 120 },
      ]);
      expect(grownFrame).not.toBe(shrunkFrame);
      expect(grownWidth).toBeGreaterThan(shrunkWidth);
    } finally {
      resizeController.dispose();
    }
  });

  it('submits input for the selected open question', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Need input' })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const onSubmit = vi.fn();

    const { stdin } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('approved');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    expect(onSubmit).toHaveBeenCalledWith('approved', {
      targetOpenQuestionId: 'inq-1',
    });
  });

  it.each([
    [
      'one restored question',
      [createOpenQuestion({ id: 'inq-resumed-1', question: 'Resume one?' })],
    ],
    [
      'multiple restored questions',
      [
        createOpenQuestion({ id: 'inq-resumed-1', question: 'Resume first?' }),
        createOpenQuestion({ id: 'inq-resumed-2', question: 'Resume second?' }),
      ],
    ],
  ])('renders %s from the resumed operator context', async (_name, restoredQuestions) => {
    const viewModel = createTuiViewModel();
    const setOperatorQuestions = (openQuestions: OpenQuestion[]) => {
      viewModel.setOperatorContext({
        conductorTurn: 2,
        autonomousTurns: 1,
        maxTurns: null,
        openQuestions,
      });
    };
    setOperatorQuestions(restoredQuestions);
    const selectedIndex = restoredQuestions.length > 1 ? 1 : 0;
    let submittedOptions: OperatorInputSubmitOptions | undefined;

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream
        viewModel={viewModel}
        onSubmit={(_text, options) => {
          setOperatorQuestions(
            restoredQuestions.filter((_question, index) => index !== selectedIndex),
          );
          submittedOptions = options;
        }}
      />,
    );

    const initialFrame = lastFrame() ?? '';
    expect(initialFrame).toContain('Open questions');
    expect(initialFrame).toContain('inq-resumed-1');
    expect(initialFrame).not.toContain('任意入力');

    if (selectedIndex === 1) {
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
    }
    stdin.write('answer');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    expect(submittedOptions).toEqual({
      targetOpenQuestionId: restoredQuestions[selectedIndex]?.id,
    });
    if (restoredQuestions.length === 1) {
      expect(lastFrame() ?? '').not.toContain('Open questions');
      expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
      expect(lastFrame() ?? '').not.toContain('任意入力');
    } else {
      expect(lastFrame() ?? '').toContain('Open questions');
      expect(lastFrame() ?? '').toContain('inq-resumed-1');
      expect(lastFrame() ?? '').not.toContain('任意入力');

      setOperatorQuestions([]);
      await flushInkStdin();
      expect(lastFrame() ?? '').not.toContain('Open questions');
      expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
      expect(lastFrame() ?? '').not.toContain('任意入力');
    }
  });

  it('keeps Shift+arrow open-question selection in stream mode', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write('/');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.shiftDownArrow);
    await flushInkStdin();

    expect(lastFrame() ?? '').toContain('› /reconnect');
    expect(lastFrame() ?? '').toContain('2/2');
    expect(lastFrame() ?? '').toContain('▸ inq-2');
  });

  it('scrolls the selected full context from top to bottom without taking suggestion arrows', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-long',
          question: 'Choose a mode',
          responseType: 'choice',
          context: LONG_QUESTION_CONTEXT,
          choices: [
            { id: 'safe', label: 'Safe mode' },
            { id: 'secure', label: 'Secure mode' },
          ],
        }),
        createOpenQuestion({
          id: 'inq-next',
          question: 'Anything else?',
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { stdin, lastFrame } = render(
      <IssueSessionTuiStream viewModel={viewModel} onSubmit={() => {}} />,
    );

    const initialFrame = lastFrame() ?? '';
    expect(initialFrame).toContain('context-line-00');
    expect(initialFrame).not.toContain('context-line-39');
    expect(initialFrame).toContain('Shift/Alt+PgUp/PgDnでスクロール');
    expect(initialFrame).toContain('で選択) · Shift/Alt+PgUp/PgDn');
    expect(initialFrame).toContain('› safe: Safe mode');

    stdin.write(INK_TEST_KEYS.altPageDown.repeat(2));
    await flushInkStdin();
    const scrolledFrame = lastFrame() ?? '';
    expect(scrolledFrame).not.toContain('context-line-00');
    expect(scrolledFrame).toContain('context-line-01');
    expect(scrolledFrame).toContain('› safe: Safe mode');

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› secure: Secure mode');
    expect(lastFrame() ?? '').toContain('context-line-01');

    stdin.write('/');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /reconnect');
    stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(200));
    await flushInkStdin();
    const bottomFrame = lastFrame() ?? '';
    expect(bottomFrame).toContain('context-line-39');
    expect(bottomFrame).not.toContain('context-line-00');
    expect(bottomFrame).toContain('› /reconnect');

    stdin.write(INK_TEST_KEYS.shiftDownArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('2/2');
    stdin.write(INK_TEST_KEYS.shiftUpArrow);
    await flushInkStdin();
    const resetFrame = lastFrame() ?? '';
    expect(resetFrame).toContain('1/2');
    expect(resetFrame).toContain('context-line-00');
    expect(resetFrame).not.toContain('context-line-39');

    stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(200));
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('context-line-39');
    stdin.write(INK_TEST_KEYS.altPageUp.repeat(200));
    await flushInkStdin();
    const topFrame = lastFrame() ?? '';
    expect(topFrame).toContain('context-line-00');
    expect(topFrame).not.toContain('context-line-39');

    stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(200));
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.shiftPageUp.repeat(200));
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('context-line-00');
    expect(lastFrame() ?? '').not.toContain('context-line-39');
  });
  describe('free input retention on new question arrival (#962)', () => {
    const setQuestions = (
      viewModel: ReturnType<typeof createTuiViewModel>,
      openQuestions: OpenQuestion[],
    ) => {
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions,
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
    };

    it('keeps a draft when the first question arrives and submits it as general', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('unrelated instruction');
      await flushInkStdin();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' }),
      ]);
      await flushInkStdin();

      const frame = lastFrame() ?? '';
      expect(frame).toContain('inq-1');
      expect(frame).toContain('自由入力（回答しない）');
      expect(frame).not.toContain('› yes');

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('unrelated instruction', { general: true });
    });

    it('keeps the automatic selection when the first question arrives with an empty input', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Proceed?' })]);
      await flushInkStdin();
      stdin.write('answer');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('answer', { targetOpenQuestionId: 'inq-1' });
    });

    it('keeps an existing answer target when another question is appended', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('answer');
      await flushInkStdin();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
      ]);
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('answer', { targetOpenQuestionId: 'inq-1' });
    });

    it('holds the committed general selection across clear and submit', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Q' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

      for (let index = 0; index < 5; index += 1) {
        stdin.write('\x7f');
        await flushInkStdin();
      }
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('second message', { general: true });

      stdin.write('third message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenLastCalledWith('third message', { general: true });
    });

    it('keeps the same answer target when an earlier question is removed', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
        createOpenQuestion({ id: 'inq-3', question: 'Third' }),
      ]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('3/3');
      stdin.write('third answer');
      await flushInkStdin();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
        createOpenQuestion({ id: 'inq-3', question: 'Third' }),
      ]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('2/2');
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('third answer', { targetOpenQuestionId: 'inq-3' });
    });

    it('falls back to general when the selected question disappears with a draft', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
      ]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('draft', { general: true });
    });

    it('retains general when all questions disappear, the draft is cleared, then a new question arrives', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('answer draft');
      await flushInkStdin();
      setQuestions(viewModel, []);
      await flushInkStdin();
      for (let index = 0; index < 'answer draft'.length; index += 1) {
        stdin.write('\x7f');
        await flushInkStdin();
      }
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('a later message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('a later message', { general: true });
    });

    it('treats whitespace and newline-only multi-line drafts as content', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('   ');
      await flushInkStdin();
      stdin.write(INK_TEST_KEYS.shiftEnter);
      await flushInkStdin();
      stdin.write('   ');
      await flushInkStdin();

      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Q' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit.mock.calls.at(-1)?.[1]).toEqual({ general: true });
    });

    it('keeps general for a second message when Enter follows a first-arrival update without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      stdin.write('first message');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(1, 'first message', { general: true });

      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'second message', { general: true });
    });

    it('keeps general for a second message when Enter follows a question-set replacement without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      stdin.write('first message');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(1, 'first message', { general: true });

      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'second message', { general: true });
    });

    it('keeps general for a second message when Enter follows a question-set replacement without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      stdin.write('first message');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(1, 'first message', { general: true });

      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'second message', { general: true });
    });

    it('does not complete a stale answer candidate when the selected question is replaced without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' }),
      ]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      stdin.write('y');
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('yes');

      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-2', question: 'Other?', responseType: 'yes_no' }),
      ]);
      stdin.write('\r');
      await flushInkStdin();

      expect(onSubmit).toHaveBeenCalledWith('y', { general: true });

      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenLastCalledWith('second message', { general: true });
    });

    it('keeps the explicit question target when switching away from general', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' }),
      ]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      for (let index = 0; index < 'draft'.length; index += 1) {
        stdin.write('\x7f');
        await flushInkStdin();
      }
      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      stdin.write('yes');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenLastCalledWith('yes', { targetOpenQuestionId: 'inq-1' });
    });

    it('holds general through arrival and re-arrival under StrictMode', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <React.StrictMode>
          <IssueSessionTuiStream viewModel={viewModel} onSubmit={onSubmit} />
        </React.StrictMode>,
      );

      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      setQuestions(viewModel, []);
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('draft', { general: true });
    });
  });

});
