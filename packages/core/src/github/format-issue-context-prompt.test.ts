import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  formatIssueContextForPrompt,
  formatIssueContextYaml,
  ISSUE_BODY_LIMIT,
  ISSUE_COMMENTS_LIMIT,
  ISSUE_MATERIAL_LIMIT,
} from './format-issue-context-prompt.js';
import type { IssueContext } from './issue-context.js';

const SAMPLE_CONTEXT: IssueContext = {
  issue: { owner: 'org', repo: 'repo', number: 37, url: 'https://github.com/org/repo/issues/37' },
  title: 'Phase 4: Issue injection',
  body: 'Inject title and body into conductor send.',
  state: 'OPEN',
  labels: ['enhancement'],
  operator: { githubLogin: 'otolab' },
  comments: [{ author: 'otolab', body: 'unique comment body', createdAt: '2026-08-07T00:00:00Z' }],
};
const points = (value: string) => Array.from(value).length;
const comment = (body: string) => ({ author: 'a', createdAt: 'date', body });

describe('formatIssueContextForPrompt', () => {
  it('renders metadata once and comment text only as Markdown', () => {
    const prompt = formatIssueContextForPrompt(SAMPLE_CONTEXT);
    expect(prompt).toContain(SAMPLE_CONTEXT.issue.url);
    expect(prompt).toContain('@me');
    expect(prompt).toContain('## Description\n\nInject title and body into conductor send.');
    expect(prompt).toContain('### @otolab (2026-08-07T00:00:00Z)');
    expect(prompt.match(/unique comment body/g)).toHaveLength(1);
    expect(prompt).toContain('総コメント数: 1、完全掲載: 1、部分掲載: 0、未掲載: 0。');
    const metadata = formatIssueContextYaml(SAMPLE_CONTEXT);
    const parsed = yaml.load(metadata.replace(/^```yaml\n# issue.context\n/, '').replace(/\n```$/, '')) as Record<string, unknown>;
    expect(parsed).toMatchObject({ number: 37, title: SAMPLE_CONTEXT.title, state: 'OPEN', labels: ['enhancement'], operator: { githubLogin: 'otolab', meAlias: '@me' } });
    expect(parsed).not.toHaveProperty('comments');
    expect(metadata).not.toContain('unique comment body');
  });

  it('distinguishes an empty description, no comments and an empty comment', () => {
    const empty = formatIssueContextForPrompt({ ...SAMPLE_CONTEXT, body: '', comments: [] });
    expect(empty).toContain('## Description\n\n(empty)');
    expect(empty).toContain('総コメント数: 0、完全掲載: 0、部分掲載: 0、未掲載: 0。');
    expect(empty).not.toContain('コメントの一部を省略');
    const withEmptyComment = formatIssueContextForPrompt({ ...SAMPLE_CONTEXT, comments: [comment('')] });
    expect(withEmptyComment).toContain('### @a (date)');
    expect(withEmptyComment).toContain('総コメント数: 1、完全掲載: 1、部分掲載: 0、未掲載: 0。');
  });

  it.each([ISSUE_BODY_LIMIT - 1, ISSUE_BODY_LIMIT, ISSUE_BODY_LIMIT + 1])('bounds a Unicode description at %i code points', count => {
    const prompt = formatIssueContextForPrompt({ ...SAMPLE_CONTEXT, body: '😀'.repeat(count), comments: [] });
    const displayed = prompt.split('## Description\n\n')[1]!.split('\n\n## Comments')[0]!;
    expect(displayed.startsWith('😀'.repeat(Math.min(count, ISSUE_BODY_LIMIT)))).toBe(true);
    expect(displayed.includes('Issue 本文の続きは省略')).toBe(count > ISSUE_BODY_LIMIT);
    expect(points(prompt)).toBeLessThanOrEqual(ISSUE_MATERIAL_LIMIT);
    expect(prompt).not.toContain('\ufffd');
  });

  it.each([-1, 0, 1])('handles the comment boundary (%i)', delta => {
    const header = '\n\n### @a (date)\n\n';
    const count = ISSUE_COMMENTS_LIMIT - points(header) + delta;
    const prompt = formatIssueContextForPrompt({ ...SAMPLE_CONTEXT, comments: [comment('😀'.repeat(count))] });
    expect(prompt.includes('部分掲載: 1')).toBe(delta > 0);
    expect(prompt.includes('完全掲載: 1')).toBe(delta <= 0);
    expect(prompt.includes('コメントの続きは省略')).toBe(delta > 0);
    expect(points(prompt)).toBeLessThanOrEqual(ISSUE_MATERIAL_LIMIT);
  });

  it('takes a contiguous prefix, reporting partial and missing comments separately', () => {
    const prompt = formatIssueContextForPrompt({ ...SAMPLE_CONTEXT, body: '文'.repeat(ISSUE_BODY_LIMIT + 1), comments: [comment('first'), comment('😀'.repeat(ISSUE_COMMENTS_LIMIT)), comment('MUST_NOT_APPEAR')] });
    expect(prompt).toContain('総コメント数: 3、完全掲載: 1、部分掲載: 1、未掲載: 1。');
    expect(prompt).toContain('first');
    expect(prompt).toContain('[このコメントの続きは省略しました。]');
    expect(prompt).not.toContain('MUST_NOT_APPEAR');
    expect(points(prompt)).toBeLessThanOrEqual(ISSUE_MATERIAL_LIMIT);
  });

  it('marks truncated metadata and stays within the total budget', () => {
    const prompt = formatIssueContextForPrompt({ ...SAMPLE_CONTEXT, title: '\u0000'.repeat(10_000), labels: Array(200).fill('長'.repeat(400)), body: '文'.repeat(20_000), comments: [comment('語'.repeat(40_000))] });
    expect(prompt).toContain('metadataOmitted: true');
    expect(points(prompt)).toBeLessThanOrEqual(ISSUE_MATERIAL_LIMIT);
  });
});
