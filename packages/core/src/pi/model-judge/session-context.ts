import { isDeepStrictEqual, types } from 'node:util';
import type { JsonObject } from '@earendil-works/pi-ai';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { JUDGE_INPUT_LIMITS } from './judge.js';
import { serializeLosslessJson } from './json-projection.js';

/** Internal context, deliberately distinct from the public complete/history assertion. */
export interface BuiltinJudgeInput {
  dispatch: { content: string };
  cwd: string;
  operation: { name: string; input: JsonObject };
  nested?: boolean;
}

function freezeJson(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}

function ownData(value: object, key: string): { present: false } | { present: true; value: unknown } | undefined {
  if (types.isProxy(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return { present: false };
  return 'value' in descriptor ? { present: true, value: descriptor.value } : undefined;
}

/** Select the dispatch and current operation without reading historical result payloads. */
export function projectJudgeContext(
  branch: readonly SessionEntry[], cwd: string, toolCallId: string, name: string, rawInput: unknown,
  nested = false,
): BuiltinJudgeInput | undefined {
  try {
    if (!toolCallId || !name.trim() || !cwd.trim() || Buffer.byteLength(cwd) > JUDGE_INPUT_LIMITS.operationBytes) return undefined;
    const serialized = serializeLosslessJson(rawInput, JUDGE_INPUT_LIMITS.operationBytes);
    if (serialized === undefined) return undefined;
    const input: JsonObject = JSON.parse(serialized);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length === 0
      || serializeLosslessJson({ name, input }, JUDGE_INPUT_LIMITS.operationBytes) === undefined) return undefined;
    // Child calls have no transcript entry. Direct calls must be uniquely
    // correlated across the whole branch before selecting their dispatch.
    let callIndex = branch.length;
    if (!nested) {
      let matches = 0;
      for (let i = 0; i < branch.length; i++) {
        const entry = branch[i]!;
        if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
        const field = ownData(entry.message, 'content');
        if (!field?.present || !Array.isArray(field.value) || types.isProxy(field.value)) return undefined;
        for (let j = 0; j < field.value.length; j++) {
          const descriptor = Object.getOwnPropertyDescriptor(field.value, String(j));
          if (!descriptor || !('value' in descriptor)) return undefined;
          const part: unknown = descriptor.value;
          if (!part || typeof part !== 'object') continue;
          const type = ownData(part, 'type'); const id = ownData(part, 'id');
          if (!type || !id) return undefined;
          if (!type.present || type.value !== 'toolCall' || !id.present || id.value !== toolCallId) continue;
          const partName = ownData(part, 'name'); const args = ownData(part, 'arguments'); const error = ownData(part, 'argumentsError');
          if (!partName?.present || partName.value !== name || !args?.present || !error || (error.present && error.value)
            || !['toolUse', 'stop'].includes(entry.message.stopReason)) return undefined;
          const original = serializeLosslessJson(args.value, JUDGE_INPUT_LIMITS.operationBytes);
          if (original === undefined || !isDeepStrictEqual(JSON.parse(original), input)) return undefined;
          matches++;
          callIndex = i;
        }
      }
      if (matches !== 1) return undefined;
    }
    let userIndex = -1;
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]!;
      if (i < callIndex && entry.type === 'message' && entry.message.role === 'user') { userIndex = i; break; }
      if (entry.type === 'custom_message' || entry.type === 'branch_summary' || entry.type === 'context_edit') return undefined;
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
    freezeJson(input);
    return Object.freeze({ dispatch: Object.freeze({ content }), cwd, operation: Object.freeze({ name, input }), nested });
  } catch { return undefined; }
}
