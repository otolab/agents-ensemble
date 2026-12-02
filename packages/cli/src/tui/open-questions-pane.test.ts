import { describe, expect, it } from 'vitest';
import type { OpenQuestion } from '@agents-ensemble/core';
import {
  adjustOpenQuestionSelectionOnListChange,
  advanceOpenQuestionEntrySelection,
  advanceOpenQuestionSelection,
  advanceOpenQuestionsScrollOffset,
  areOpenQuestionIdListsEqual,
  buildOpenQuestionListItems,
  clampOpenQuestionSelectionIndex,
  computeMaxOpenQuestionsDisplayLines,
  formatOpenQuestionsPaneTitle,
  resolveOpenQuestionsPaneViewport,
  resolveOpenQuestionsPaneLayout,
} from './open-questions-pane.js';
import { OPEN_QUESTIONS_PANE_MIN_HEIGHT } from './tui-layout-constants.js';

const SAMPLE_QUESTION: OpenQuestion = {
  id: 'inq-1',
  question: 'Approve?',
  responseType: 'text',
  source: 'conductor',
  status: 'open',
  askedAt: 1,
};

function createQuestion(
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

describe('buildOpenQuestionListItems', () => {
  it('expands the selected question and compacts others', () => {
    const items = buildOpenQuestionListItems(
      [
        createQuestion({ id: 'inq-1', question: 'First' }),
        createQuestion({ id: 'inq-2', question: 'Second', context: 'more detail' }),
      ],
      1,
      80,
    );

    expect(items[0]?.compact).toBe(true);
    expect(items[1]?.isSelected).toBe(true);
    expect(
      items[1]?.lines.some((line) =>
        line.some((segment) => segment.text.includes('more detail')),
      ),
    ).toBe(true);
  });

  it('renders Markdown styles in the selected question and context', () => {
    const [item] = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-1',
          question: 'Run **this** with `command`?',
          context: 'Use **care**.',
        }),
      ],
      0,
      80,
    );

    expect(item?.lines).toEqual([
      [
        { text: '▸ inq-1 [text] Run ' },
        { text: 'this', bold: true },
        { text: ' with ' },
        { text: 'command', code: true },
        { text: '?' },
      ],
      [{ text: '    Use ' }, { text: 'care', bold: true }, { text: '.' }],
    ]);
  });

  it('shows the linked permission id and operation summary in question context', () => {
    const summary =
      'permission.pending worker=implementer tool=Edit path=src/example.ts id=perm-123...';
    const [item] = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-permission',
          question: 'Should I allow this edit?',
          context: summary,
          relatedPermissionId: 'permission-request-123456',
        }),
      ],
      0,
      120,
    );

    const rendered = item?.lines.flat().map((segment) => segment.text).join('');
    expect(rendered).toContain('inq-permission');
    expect(rendered).toContain(summary);
    expect(rendered).toContain('id=perm-123...');
  });

  it('does not show choice ids or labels for the selected question', () => {
    const [item] = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-choice',
          question: 'Which approach?',
          responseType: 'choice',
          choices: [
            { id: 'A', label: 'Ship now' },
            { id: 'B', label: 'Wait for review' },
          ],
        }),
      ],
      0,
      80,
    );

    const rendered = item?.lines.flat().map((segment) => segment.text).join('');
    expect(rendered).toContain('inq-choice [choice] Which approach?');
    expect(rendered).not.toContain('A: Ship now');
    expect(rendered).not.toContain('B: Wait for review');
  });

  it('preserves selected question and context line breaks without choice lines', () => {
    const [item] = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-multiline',
          question: 'Question line one\nQuestion line two',
          context: 'Context line one\nContext line two',
          responseType: 'choice',
          choices: [{ id: 'A', label: 'Choice line one\nChoice line two' }],
        }),
      ],
      0,
      80,
    );

    expect(item?.lines.map((line) => line.map((segment) => segment.text).join(''))).toEqual([
      '▸ inq-multiline [choice] Question line one',
      'Question line two',
      '    Context line one',
      'Context line two',
    ]);
  });

  it('shows up to two compact question or context lines without choice text', () => {
    const items = buildOpenQuestionListItems(
      [
        createQuestion({ id: 'inq-selected', question: 'Selected?' }),
        createQuestion({
          id: 'inq-question',
          question: 'Question line one\nQuestion line two\nQuestion line three',
        }),
        createQuestion({
          id: 'inq-choice',
          question: 'Choice?',
          responseType: 'choice',
          choices: [{ id: 'A', label: 'Choice line one\nChoice line two' }],
        }),
        createQuestion({
          id: 'inq-context',
          question: 'Context?',
          context: 'Context line one\nContext line two',
        }),
      ],
      0,
      80,
    );

    expect(items.slice(1).map((item) => item.lines.map((line) =>
      line.map((segment) => segment.text).join(''),
    ))).toEqual([
      [
        '  inq-question [text] Question line one',
        'Question line two…',
      ],
      [
        '  inq-choice [choice] Choice?',
      ],
      [
        '  inq-context [text] Context?',
        '    Context line one…',
      ],
    ]);
    expect(items.slice(1).every((item) => item.lines.length <= 2)).toBe(true);
  });

  it('renders nested list and table Markdown in question and context', () => {
    const [item] = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-nested-markdown',
          question:
            '- **choose** [this](https://example.com/question)\n' +
            '  - **`deep`**',
          context:
            '| **Field** | Value |\n| --- | --- |\n| `mode` | [safe](https://example.com/context) |',
        }),
      ],
      0,
      120,
    );
    const segments = item?.lines.flat() ?? [];

    expect(segments).toEqual(
      expect.arrayContaining([
        { text: 'choose', bold: true },
        { text: 'this', href: 'https://example.com/question' },
        { text: 'deep', bold: true, code: true },
        { text: 'Field', bold: true },
        { text: 'mode', code: true },
        { text: 'safe', href: 'https://example.com/context' },
      ]),
    );
  });

  it('appends a compact general entry after the questions when requested', () => {
    const items = buildOpenQuestionListItems(
      [
        createQuestion({ id: 'inq-1', question: 'First' }),
        createQuestion({ id: 'inq-2', question: 'Second' }),
      ],
      0,
      80,
      { includeGeneral: true },
    );

    expect(items).toHaveLength(3);
    const general = items[2]!;
    expect(general.general).toBe(true);
    expect(general.isSelected).toBe(false);
    expect(general.compact).toBe(true);
    expect(general.lines.flat().map((segment) => segment.text).join('')).toContain(
      '自由入力（回答しない）',
    );
  });

  it('expands the general entry when it is explicitly selected', () => {
    const items = buildOpenQuestionListItems(
      [createQuestion({ id: 'inq-1', question: 'First' })],
      0,
      80,
      { includeGeneral: true, generalSelected: true },
    );

    expect(items[0]?.isSelected).toBe(false);
    const general = items[1]!;
    expect(general.general).toBe(true);
    expect(general.isSelected).toBe(true);
    expect(general.lines.flat().map((segment) => segment.text).join('')).toContain(
      '通常メッセージ',
    );
  });
});

describe('advanceOpenQuestionEntrySelection', () => {
  it('moves through questions and the trailing general entry with wrap-around', () => {
    // Question axis: 0 -> 1 -> general -> 0.
    expect(
      advanceOpenQuestionEntrySelection({ kind: 'question', index: 0 }, 'down', 2),
    ).toEqual({ kind: 'question', index: 1 });
    expect(
      advanceOpenQuestionEntrySelection({ kind: 'question', index: 1 }, 'down', 2),
    ).toEqual({ kind: 'general' });
    expect(
      advanceOpenQuestionEntrySelection({ kind: 'general' }, 'down', 2),
    ).toEqual({ kind: 'question', index: 0 });
    // Up from the first question wraps to general.
    expect(
      advanceOpenQuestionEntrySelection({ kind: 'question', index: 0 }, 'up', 2),
    ).toEqual({ kind: 'general' });
  });

  it('returns the same selection when there are no questions', () => {
    expect(
      advanceOpenQuestionEntrySelection({ kind: 'general' }, 'down', 0),
    ).toEqual({ kind: 'general' });
  });
});

describe('formatOpenQuestionsPaneTitle', () => {
  it('shows the selected question index and selection hint', () => {
    const title = formatOpenQuestionsPaneTitle(0, 2);
    expect(title.titleText).toContain('1/2');
    expect(title.titleText).toContain('Shift+↑↓で選択');
  });

  it('shows only the unanswered count while the free-input entry is selected', () => {
    const title = formatOpenQuestionsPaneTitle(0, 2, true);
    expect(title.titleText).toContain('未回答 2 件');
    expect(title.titleText).not.toContain('/2');
  });

  it('keeps the bare title when there are no open questions', () => {
    const title = formatOpenQuestionsPaneTitle(0, 0, true);
    expect(title.titleText).toBe('Open questions');
  });
});

describe('advanceOpenQuestionSelection', () => {
  it('wraps at both ends', () => {
    expect(advanceOpenQuestionSelection(0, 'up', 3)).toBe(2);
    expect(advanceOpenQuestionSelection(2, 'down', 3)).toBe(0);
  });
});

describe('Open questions pane viewport', () => {
  it('windows the selected full detail and clamps its offset at both ends', () => {
    const items = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-long',
          question: 'Question?',
          context: Array.from({ length: 8 }, (_, index) => `context-row-${index}`).join('\n'),
        }),
      ],
      0,
      80,
    );

    const top = resolveOpenQuestionsPaneViewport({
      items,
      selectedIndex: 0,
      visibleLineCount: 3,
      linesFromTop: 0,
    });
    expect(items[0]?.lines).toHaveLength(9);
    expect(top.visibleItems[0]?.lines.map((line) => line.map((segment) => segment.text).join('')))
      .toEqual([
        '▸ inq-long [text] Question?',
        '    context-row-0',
        'context-row-1',
      ]);
    expect(top.linesFromTop).toBe(0);
    expect(top.canScrollUp).toBe(false);
    expect(top.canScrollDown).toBe(true);

    const bottom = resolveOpenQuestionsPaneViewport({
      items,
      selectedIndex: 0,
      visibleLineCount: 3,
      linesFromTop: 100,
    });
    expect(bottom.visibleItems[0]?.lines.map((line) => line.map((segment) => segment.text).join('')))
      .toEqual([
        'context-row-5',
        'context-row-6',
        'context-row-7',
      ]);
    expect(bottom.linesFromTop).toBe(6);
    expect(bottom.canScrollUp).toBe(true);
    expect(bottom.canScrollDown).toBe(false);
    expect(advanceOpenQuestionsScrollOffset(0, 'up', 6)).toBe(0);
    expect(advanceOpenQuestionsScrollOffset(0, 'down', 6)).toBe(1);
    expect(advanceOpenQuestionsScrollOffset(100, 'down', 6)).toBe(6);
  });

  it('keeps the selected general entry visible even when it exceeds the budget', () => {
    const items = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-long',
          question: 'Question?',
          context: Array.from({ length: 8 }, (_, index) => `context-row-${index}`).join('\n'),
        }),
      ],
      0,
      80,
      { includeGeneral: true, generalSelected: true },
    );

    const viewport = resolveOpenQuestionsPaneViewport({
      items,
      selectedIndex: items.length - 1,
      visibleLineCount: 2,
      linesFromTop: 0,
    });

    const general = viewport.visibleItems.find((item) => item.general);
    expect(general?.isSelected).toBe(true);
    expect(general?.lines.length).toBeGreaterThan(0);
  });

  it('keeps the total displayed lines within the visible budget', () => {
    const items = buildOpenQuestionListItems(
      [
        createQuestion({
          id: 'inq-long',
          question: 'Question?',
          context: Array.from({ length: 8 }, (_, index) => `context-row-${index}`).join('\n'),
        }),
      ],
      0,
      80,
      { includeGeneral: true },
    );

    for (const visibleLineCount of [1, 2, 3, 5, 12]) {
      const viewport = resolveOpenQuestionsPaneViewport({
        items,
        selectedIndex: 0,
        visibleLineCount,
        linesFromTop: 0,
      });
      expect(viewport.contentLineCount).toBeLessThanOrEqual(visibleLineCount);
      expect(viewport.visibleItems.some((item) => item.isSelected)).toBe(true);
    }
  });

  it('keeps the selected entry visible with many compact questions and five rows', () => {
    // Reviewer reproduction: 8 one-line questions plus the general entry, general
    // selected, five-row budget. The selected general must stay on screen.
    const manyQuestions = Array.from({ length: 8 }, (_, index) =>
      createQuestion({ id: `inq-${index}`, question: `Question ${index}` }),
    );

    const generalItems = buildOpenQuestionListItems(manyQuestions, 0, 80, {
      includeGeneral: true,
      generalSelected: true,
    });
    const generalViewport = resolveOpenQuestionsPaneViewport({
      items: generalItems,
      selectedIndex: generalItems.length - 1,
      visibleLineCount: 5,
      linesFromTop: 0,
    });
    expect(generalViewport.contentLineCount).toBeLessThanOrEqual(5);
    const generalSelectedMinutes = generalViewport.visibleItems.find(
      (item) => item.general,
    );
    expect(generalSelectedMinutes?.isSelected).toBe(true);

    // A selected middle question also stays visible and within budget.
    const questionItems = buildOpenQuestionListItems(manyQuestions, 3, 80, {
      includeGeneral: true,
    });
    const questionViewport = resolveOpenQuestionsPaneViewport({
      items: questionItems,
      selectedIndex: 3,
      visibleLineCount: 5,
      linesFromTop: 0,
    });
    expect(questionViewport.contentLineCount).toBeLessThanOrEqual(5);
    expect(questionViewport.visibleItems.find((item) => item.isSelected)?.id).toBe('inq-3');
  });
});

describe('clampOpenQuestionSelectionIndex', () => {
  it('clamps to available questions', () => {
    expect(clampOpenQuestionSelectionIndex(5, 2)).toBe(1);
    expect(clampOpenQuestionSelectionIndex(0, 0)).toBe(0);
  });
});

describe('resolveOpenQuestionsPaneLayout', () => {
  it('raises the normal-terminal content cap for expanded question details', () => {
    expect(computeMaxOpenQuestionsDisplayLines(23)).toBe(13);
    expect(computeMaxOpenQuestionsDisplayLines(24)).toBe(14);
  });

  it('uses zero height when there are no open questions', () => {
    const layout = resolveOpenQuestionsPaneLayout({
      openQuestions: [],
      selectedIndex: 0,
      contentWidth: 80,
      terminalRows: 24,
    });

    expect(layout.paneHeight).toBe(0);
    expect(layout.titleText).toBe('Open questions');
  });

  it('grows with selected question detail and shows selection hint', () => {
    const layout = resolveOpenQuestionsPaneLayout({
      openQuestions: [
        {
          ...SAMPLE_QUESTION,
          question: 'word '.repeat(30),
          context: 'context '.repeat(10),
        },
      ],
      selectedIndex: 0,
      contentWidth: 40,
      terminalRows: 24,
    });

    expect(layout.paneHeight).toBeGreaterThan(OPEN_QUESTIONS_PANE_MIN_HEIGHT);
    expect(layout.titleText).toContain('1/1');
    expect(layout.titleText).toContain('Shift+↑↓で選択');
  });

  it('keeps compact entries when selected detail reaches the content cap', () => {
    const layout = resolveOpenQuestionsPaneLayout({
      openQuestions: [
        {
          ...SAMPLE_QUESTION,
          question: 'selected '.repeat(80),
          context: 'context '.repeat(60),
        },
        createQuestion({ id: 'inq-2', question: 'Second question' }),
      ],
      selectedIndex: 0,
      contentWidth: 40,
      terminalRows: 23,
    });

    expect(layout.items).toHaveLength(3);
    expect(layout.items[0]?.isSelected).toBe(true);
    expect(layout.items[1]?.compact).toBe(true);
    expect(layout.items[2]?.general).toBe(true);
    expect(layout.titleText).toContain('1/2');
    expect(layout.contentLineCount).toBe(13);
    expect(layout.contentLineCount).toBeLessThan(
      layout.items.reduce((sum, item) => sum + item.lines.length, 0),
    );
    const questionItems = layout.items.filter((item) => !item.general);
    expect(questionItems[0]?.lines.length).toBeGreaterThan(12);
    expect(
      questionItems[0]?.lines.at(-1)?.map((segment) => segment.text).join(''),
    ).toContain('context');
  });

  it('reserves each non-selected question compact line in the requested height', () => {
    const layout = resolveOpenQuestionsPaneLayout({
      openQuestions: [
        {
          ...SAMPLE_QUESTION,
          question: 'selected '.repeat(20),
          context: 'context '.repeat(10),
        },
        createQuestion({ id: 'inq-2', question: 'Second question' }),
        createQuestion({ id: 'inq-3', question: 'Third question\nMore detail' }),
      ],
      selectedIndex: 0,
      contentWidth: 40,
      terminalRows: 23,
    });

    expect(layout.items).toHaveLength(4);
    expect(layout.items[0]?.isSelected).toBe(true);
    expect(layout.items.slice(1, 3).every((item) => item.compact)).toBe(true);
    expect(layout.items[3]?.general).toBe(true);
    expect(layout.items[2]?.lines).toHaveLength(2);
    const viewport = resolveOpenQuestionsPaneViewport({
      items: layout.items,
      selectedIndex: layout.selectedIndex,
      visibleLineCount: layout.contentLineCount,
      linesFromTop: 0,
    });
    expect(viewport.contentLineCount).toBe(layout.contentLineCount);
    expect(viewport.visibleItems.slice(1, 3).every((item) => item.compact)).toBe(true);
  });

  it('does not append the discretionary input hint to the title', () => {
    const layout = resolveOpenQuestionsPaneLayout({
      openQuestions: [SAMPLE_QUESTION],
      selectedIndex: 0,
      contentWidth: 80,
      terminalRows: 24,
    });

    expect(layout.titleSuffix).toBeUndefined();
  });

  it('marks only the general entry selected and drops the n/N title when general is selected', () => {
    const layout = resolveOpenQuestionsPaneLayout({
      openQuestions: [SAMPLE_QUESTION, createQuestion({ id: 'inq-2', question: 'Second' })],
      selectedIndex: 0,
      contentWidth: 80,
      terminalRows: 24,
      generalSelected: true,
    });

    expect(layout.items.filter((item) => item.isSelected)).toHaveLength(1);
    expect(layout.items.at(-1)?.general).toBe(true);
    expect(layout.items.at(-1)?.isSelected).toBe(true);
    expect(layout.titleText).toContain('未回答 2 件');
    expect(layout.titleText).not.toContain('/2');
  });
});

describe('areOpenQuestionIdListsEqual', () => {
  it('compares by content including order', () => {
    expect(areOpenQuestionIdListsEqual([], [])).toBe(true);
    expect(areOpenQuestionIdListsEqual(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(areOpenQuestionIdListsEqual(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(areOpenQuestionIdListsEqual(['a'], ['a', 'b'])).toBe(false);
    expect(areOpenQuestionIdListsEqual(['a', 'b'], ['a'])).toBe(false);
  });
});

describe('adjustOpenQuestionSelectionOnListChange', () => {
  it('commits general when the first question arrives while a draft exists', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: [],
        nextIds: ['inq-1'],
        hasDraft: true,
      }),
    ).toEqual({ kind: 'general' });
  });

  it('keeps the automatic question selection when the first question arrives with no draft', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: [],
        nextIds: ['inq-1'],
        hasDraft: false,
      }),
    ).toEqual({ kind: 'question', index: 0 });
  });

  it('keeps an existing answer target when another question is appended', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: ['inq-1'],
        nextIds: ['inq-1', 'inq-2'],
        hasDraft: true,
      }),
    ).toEqual({ kind: 'question', index: 0 });
  });

  it('holds general across question additions and removals', () => {
    const base = {
      current: { kind: 'general' } as const,
      hasDraft: false,
    };
    expect(
      adjustOpenQuestionSelectionOnListChange({
        ...base,
        previousIds: ['inq-1'],
        nextIds: ['inq-1', 'inq-2'],
      }),
    ).toEqual({ kind: 'general' });
    expect(
      adjustOpenQuestionSelectionOnListChange({
        ...base,
        previousIds: ['inq-1', 'inq-2'],
        nextIds: [],
      }),
    ).toEqual({ kind: 'general' });
    expect(
      adjustOpenQuestionSelectionOnListChange({
        ...base,
        previousIds: [],
        nextIds: ['inq-3'],
      }),
    ).toEqual({ kind: 'general' });
  });

  it('keeps the same question id when an earlier question is removed', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 2 },
        previousIds: ['inq-1', 'inq-2', 'inq-3'],
        nextIds: ['inq-1', 'inq-3'],
        hasDraft: true,
      }),
    ).toEqual({ kind: 'question', index: 1 });
  });

  it('falls back to general when the selected question disappears with a draft', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 1 },
        previousIds: ['inq-1', 'inq-2', 'inq-3'],
        nextIds: ['inq-1', 'inq-3'],
        hasDraft: true,
      }),
    ).toEqual({ kind: 'general' });
  });

  it('falls back to general when the last question disappears with a draft', () => {
    // A draft typed for a now-removed question must not be retargeted when the list empties.
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: ['inq-1'],
        nextIds: [],
        hasDraft: true,
      }),
    ).toEqual({ kind: 'general' });
  });

  it('clamps to the first question when the last question disappears without a draft', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: ['inq-1'],
        nextIds: [],
        hasDraft: false,
      }),
    ).toEqual({ kind: 'question', index: 0 });
  });

  it('clamps to the first question when the selected question disappears without a draft', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 1 },
        previousIds: ['inq-1', 'inq-2', 'inq-3'],
        nextIds: ['inq-1', 'inq-3'],
        hasDraft: false,
      }),
    ).toEqual({ kind: 'question', index: 0 });
  });

  it('holds the current question selection across a full disappearance and re-arrival', () => {
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: ['inq-1'],
        nextIds: [],
        hasDraft: false,
      }),
    ).toEqual({ kind: 'question', index: 0 });
    expect(
      adjustOpenQuestionSelectionOnListChange({
        current: { kind: 'question', index: 0 },
        previousIds: [],
        nextIds: ['inq-2'],
        hasDraft: false,
      }),
    ).toEqual({ kind: 'question', index: 0 });
  });
});
