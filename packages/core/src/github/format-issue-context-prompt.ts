import * as yaml from 'js-yaml';
import type { IssueContext } from './issue-context.js';

/** Limits are Unicode code points, not UTF-16 code units or model tokens. */
export const ISSUE_MATERIAL_LIMIT = 60_000;
export const ISSUE_BODY_LIMIT = 16_000;
export const ISSUE_COMMENTS_LIMIT = 36_000;

const METADATA_LIMIT = 6_000;
const COMMENT_OMISSION = '\n\n[このコメントの続きは省略しました。]';

function length(text: string): number {
  return Array.from(text).length;
}

function prefix(text: string, limit: number): string {
  return Array.from(text).slice(0, limit).join('');
}

/** Issue の起動時資料。履歴は先頭から連続して載せ、省略を明示する。 */
export function formatIssueContextForPrompt(context: IssueContext): string {
  const body = prefix(context.body, ISSUE_BODY_LIMIT);
  const bodyOmitted = length(context.body) > length(body);
  let comments = '';
  let complete = 0;
  let partial = 0;

  for (const comment of context.comments) {
    const author = prefix(comment.author, 256);
    const createdAt = prefix(comment.createdAt, 64);
    const header = `\n\n### @${author}${author !== comment.author ? '…' : ''} (${createdAt}${createdAt !== comment.createdAt ? '…' : ''})\n\n`;
    const available = ISSUE_COMMENTS_LIMIT - length(comments) - length(header);
    if (available < 0) break;
    if (length(comment.body) <= available) {
      comments += header + comment.body;
      complete++;
      continue;
    }
    const contentRoom = available - length(COMMENT_OMISSION);
    if (contentRoom > 0) {
      comments += header + prefix(comment.body, contentRoom) + COMMENT_OMISSION;
      partial = 1;
    }
    break;
  }

  const omitted = context.comments.length - complete - partial;
  const result = [
    '# Issue 資料（起動時）',
    '',
    `参照先: ${context.issue.url}`,
    'Issue / PR は source of truth です。省略部分は必要に応じて参照先で確認してください。',
    ...(context.operator ? ['Issue / PR の @me は issue.context の operator.githubLogin を指します。'] : []),
    '',
    formatIssueContextYaml(context),
    '',
    '## Description',
    '',
    body || '(empty)',
    ...(bodyOmitted ? ['', '[Issue 本文の続きは省略しました。]'] : []),
    '',
    '## Comments',
    '',
    `総コメント数: ${context.comments.length}、完全掲載: ${complete}、部分掲載: ${partial}、未掲載: ${omitted}。`,
    ...(partial || omitted ? ['コメントの一部を省略しています。'] : []),
    ...(comments ? [comments] : []),
  ].join('\n');
  // The URL is normally GitHub-generated and short, but do not silently exceed
  // the documented cap if a caller constructs a pathological IssueRef.
  if (length(result) > ISSUE_MATERIAL_LIMIT) {
    throw new Error('Issue reference or metadata exceeds the startup material limit.');
  }
  return result;
}

/** Metadata only: comment bodies live exclusively in the Markdown section. */
export function formatIssueContextYaml(context: IssueContext): string {
  let title = prefix(context.title, 1_000);
  let state = prefix(context.state, 100);
  let login = context.operator ? prefix(context.operator.githubLogin, 256) : undefined;
  const labels: string[] = [];
  let omitted = title !== context.title || state !== context.state ||
    (context.operator !== undefined && login !== context.operator.githubLogin);
  const data = () => ({
    number: context.issue.number,
    title,
    state,
    labels,
    ...(login !== undefined ? { operator: { githubLogin: login, meAlias: '@me' } } : {}),
    ...(omitted ? { metadataOmitted: true } : {}),
  });
  // YAML escaping may expand a code point into several characters. Bound the
  // rendered metadata, not just the input strings.
  while (length(yaml.dump(data(), { lineWidth: 120 })) > METADATA_LIMIT - 100) {
    omitted = true;
    if (title) title = prefix(title, Math.floor(length(title) / 2));
    else if (state) state = prefix(state, Math.floor(length(state) / 2));
    else if (login) login = prefix(login, Math.floor(length(login) / 2));
    else throw new Error('Issue metadata exceeds the startup material limit.');
  }
  for (const label of context.labels) {
    const value = prefix(label, 300);
    labels.push(value);
    if (value !== label) omitted = true;
    if (length(yaml.dump(data(), { lineWidth: 120 })) > METADATA_LIMIT - 100) {
      labels.pop();
      omitted = true;
      break;
    }
  }
  return ['```yaml', '# issue.context', yaml.dump(data(), { lineWidth: 120 }).trimEnd(), '```'].join('\n');
}
