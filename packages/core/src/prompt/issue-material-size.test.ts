import * as yaml from 'js-yaml';
import { expect, it } from 'vitest';
import type { IssueContext } from '../github/issue-context.js';
import { formatIssueContextForPrompt } from '../github/format-issue-context-prompt.js';
import { compileConductorSystemPrompt } from './compile-system-prompt.js';
import { TEST_ISSUE_URL, TEST_PROFILE } from './testing/test-profile.js';

// Same synthetic input and profile at each step. These are Unicode code points,
// not bytes, tokenizer estimates or provider payload measurements.
it('compares the four Issue material configurations', () => {
  const context: IssueContext = {
    issue: { owner: 'org', repo: 'repo', number: 42, url: TEST_ISSUE_URL },
    title: 'Synthetic fixture', state: 'OPEN', labels: ['test'],
    body: '本文😀'.repeat(6_000),
    comments: Array.from({ length: 84 }, (_, i) => ({ author: `agent${i}`, createdAt: '2026-01-01T00:00:00Z', body: `comment-${i}: ` + '記録😀'.repeat(1_000) })),
  };
  const header = 'Issue source of truth（title / body / comments）。objective の Issue 番号と対応する。';
  const markdown = [header, '## Description', '', context.body, '', '## Comments', ...context.comments.flatMap(comment => ['', `### @${comment.author} (${comment.createdAt})`, '', comment.body])].join('\n');
  const yamlBlock = (comments: boolean) => ['```yaml', '# issue.context', yaml.dump({ number: context.issue.number, title: context.title, state: context.state, labels: context.labels, ...(comments ? { comments: context.comments } : {}) }, { lineWidth: 120 }).trimEnd(), '```'].join('\n');
  const legacy = `${markdown}\n\n${yamlBlock(true)}`;
  const deduplicated = `${markdown}\n\n${yamlBlock(false)}`;
  const system = compileConductorSystemPrompt({ issueUrl: TEST_ISSUE_URL, profile: TEST_PROFILE });
  const legacySystem = compileConductorSystemPrompt({ issueUrl: TEST_ISSUE_URL, profile: { ...TEST_PROFILE, materials: [{ id: 'issue-context', title: 'Issue context (#42)', content: legacy }] } });
  const kickoff = `Start the conductor workflow for ${TEST_ISSUE_URL}. Review the Issue context in your system instructions and dispatch the first required worker with prompt_worker.`;
  const newKickoff = `Start the conductor workflow for ${TEST_ISSUE_URL}. Review the Issue material above and dispatch the first required worker with prompt_worker.`;
  const size = (text: string) => Array.from(text).length;
  const measure = (systemText: string, userText: string) => ({ system: size(systemText), user: size(userText), total: size(systemText) + size(userText) });
  const result = {
    before: measure(legacySystem, kickoff),
    movedOnly: measure(system, `${legacy}\n\n${newKickoff}`),
    deduplicated: measure(system, `${deduplicated}\n\n${newKickoff}`),
    bounded: measure(system, `${formatIssueContextForPrompt(context)}\n\n${newKickoff}`),
  };
  console.log('Issue material sizes (Unicode code points):', JSON.stringify(result));
  expect(result.before.system).toBeGreaterThan(result.bounded.system);
  expect(result.deduplicated.user).toBeLessThan(result.movedOnly.user);
  expect(result.bounded.user).toBeLessThan(result.deduplicated.user);
});
