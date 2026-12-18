import type { ResumeNotice } from '../session/session-resume-store.js';

const MAX_NOTICES = 50;
const MAX_CHARS = 16_000;
// A single large record must not consume the entire input.
const MAX_LINE_CHARS = 1_200;

/** Format a bounded view without modifying or acknowledging the stored records. */
export function formatResumeNoticeInput(input: {
  notices: readonly ResumeNotice[];
  currentNotices?: ReadonlySet<ResumeNotice>;
  importantNotices?: ReadonlySet<ResumeNotice>;
  storePath?: string;
}): string {
  const ordered = input.notices.map((notice, index) => ({ notice, index })).sort((a, b) => {
    const priority = (notice: ResumeNotice) => input.importantNotices?.has(notice) ? 2 : input.currentNotices?.has(notice) ? 1 : 0;
    return priority(b.notice) - priority(a.notice) ||
      b.notice.observedAt - a.notice.observedAt || b.index - a.index;
  });
  const header = '\n\n## 再開時の観測（harness）\n\n';
  const location = input.storePath ?? 'SessionResumeStore（path 未指定）';
  const footer = (omitted: number) => `\n省略: ${omitted} 件。完全な記録: ${location}（保存失敗時は最新の記録が未反映の場合があります）`;
  // Reserve the largest possible footer before composing any lines.
  let remaining = MAX_CHARS - header.length - footer(input.notices.length).length;
  const lines: string[] = [];
  for (const { notice } of ordered) {
    if (lines.length >= MAX_NOTICES) break;
    const prefix = `- 観測時刻 Unix ms ${notice.observedAt}: `;
    const maxLine = Math.min(MAX_LINE_CHARS, remaining - (lines.length ? 1 : 0));
    if (maxLine < prefix.length + 30) break;
    let value = JSON.stringify(notice.message);
    let suffix = '';
    if (prefix.length + value.length > maxLine) {
      let low = 0;
      let high = notice.message.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const partial = JSON.stringify(notice.message.slice(0, middle));
        const note = `（${notice.message.length - middle} 文字省略）`;
        if (prefix.length + partial.length + note.length <= maxLine) low = middle;
        else high = middle - 1;
      }
      value = JSON.stringify(notice.message.slice(0, low));
      suffix = `（${notice.message.length - low} 文字省略）`;
    }
    const line = prefix + value + suffix;
    remaining -= line.length + (lines.length ? 1 : 0);
    lines.push(line);
  }
  return header + lines.join('\n') + footer(input.notices.length - lines.length);
}
