import { isDeepStrictEqual, types } from 'node:util';
import type { JsonObject } from '@earendil-works/pi-ai';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { JUDGE_INPUT_LIMITS, type ModelJudgeInput, type JudgeHistoryMessage } from './judge.js';
import { serializeLosslessJson } from './json-projection.js';

/** Read optional Pi message fields without invoking an extension-supplied getter. */
function ownData(value: object, key: string): { present: false } | { present: true; value: unknown } | undefined {
  if (types.isProxy(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return { present: false };
  return 'value' in descriptor ? { present: true, value: descriptor.value } : undefined;
}

/** Return no context instead of silently omitting content the API cannot represent. */
export function projectJudgeContext(
  branch: readonly SessionEntry[], cwd: string, toolCallId: string, name: string, rawInput: unknown,
): ModelJudgeInput | undefined {
  try {
    const serialized = serializeLosslessJson(rawInput, JUDGE_INPUT_LIMITS.operationBytes);
    if (serialized === undefined) return undefined;
    const input: JsonObject = JSON.parse(serialized);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
    let userIndex = -1;
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]!;
      if (entry.type === 'message' && entry.message.role === 'user') { userIndex = i; break; }
      if (entry.type === 'custom_message' || entry.type === 'branch_summary' || entry.type === 'compaction' || entry.type === 'context_edit') return undefined;
    }
    if (userIndex < 0) return undefined;
    const userEntry = branch[userIndex]!;
    if (userEntry.type !== 'message' || userEntry.message.role !== 'user') return undefined;
    const userField = ownData(userEntry.message, 'content');
    if (!userField?.present) return undefined;
    const userJson = serializeLosslessJson(userField.value, JUDGE_INPUT_LIMITS.dispatchBytes);
    if (userJson === undefined) return undefined;
    const userContent: unknown = JSON.parse(userJson);
    const content = typeof userContent === 'string' ? userContent
      : Array.isArray(userContent) && userContent.length === 1 && userContent.every((item) => item && item.type === 'text' && typeof item.text === 'string'
        && Object.keys(item).every((key) => key === 'type' || key === 'text'))
        ? userContent.map((item) => item.text as string).join('') : undefined;
    if (!content?.trim() || Buffer.byteLength(content) > JUDGE_INPUT_LIMITS.dispatchBytes) return undefined;
    const history: JudgeHistoryMessage[] = [];
    let matches = 0;
    for (const entry of branch.slice(userIndex + 1)) {
      if (entry.type === 'custom_message' || entry.type === 'branch_summary' || entry.type === 'compaction' || entry.type === 'context_edit') return undefined;
      if (entry.type !== 'message') continue;
      const message = entry.message;
      if (message.role === 'assistant') {
        if (!['toolUse', 'stop'].includes(message.stopReason)) return undefined;
        const contentField = ownData(message, 'content');
        if (!contentField?.present) return undefined;
        const contentJson = serializeLosslessJson(contentField.value, JUDGE_INPUT_LIMITS.historyBytes);
        if (contentJson === undefined) return undefined;
        const parts: unknown = JSON.parse(contentJson);
        if (!Array.isArray(parts)) return undefined;
        for (const part of parts) {
          if (!part || typeof part !== 'object') return undefined;
          if (part.type === 'thinking' && part.redacted) return undefined;
          if (part.type === 'toolCall') {
            if (part.argumentsError) return undefined;
            if (part.id === toolCallId) {
              if (part.name !== name || !isDeepStrictEqual(part.arguments, input)) return undefined;
              matches++;
            }
          } else if (part.type !== 'text' && part.type !== 'thinking') return undefined;
        }
        history.push({ role: 'assistant', content: contentJson });
      } else if (message.role === 'toolResult') {
        const contentField = ownData(message, 'content');
        const nestedField = ownData(message, 'nestedCalls');
        if (!contentField?.present || !nestedField || nestedField.present) return undefined;
        const contentJson = serializeLosslessJson(contentField.value, JUDGE_INPUT_LIMITS.historyBytes);
        if (contentJson === undefined) return undefined;
        const parts: unknown = JSON.parse(contentJson);
        if (!Array.isArray(parts) || parts.some((part) => !part || part.type !== 'text')) return undefined;
        const fields = [`"content":${contentJson}`];
        for (const key of ['isError', 'details']) {
          const field = ownData(message, key);
          if (!field) return undefined;
          if (field.present) {
            const value = serializeLosslessJson(field.value, JUDGE_INPUT_LIMITS.historyBytes);
            if (value === undefined) return undefined;
            fields.push(`${JSON.stringify(key)}:${value}`);
          }
        }
        history.push({ role: 'tool', name: message.toolName, toolCallId: message.toolCallId, content: `{${fields.join(',')}}` });
      } else return undefined;
    }
    if (matches !== 1 || serializeLosslessJson(history, JUDGE_INPUT_LIMITS.historyBytes) === undefined) return undefined;
    if (serializeLosslessJson({ name, input }, JUDGE_INPUT_LIMITS.operationBytes) === undefined) return undefined;
    return { complete: true, dispatch: { content }, cwd, operation: { name, input }, history };
  } catch { return undefined; }
}
