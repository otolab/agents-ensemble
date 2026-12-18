import { isDeepStrictEqual, types } from 'node:util';
import type { JsonObject } from '@earendil-works/pi-ai';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { JUDGE_INPUT_LIMITS } from './judge.js';
import { serializeLosslessJson } from './json-projection.js';

/** Internal context, deliberately distinct from the public complete/history assertion. */
export interface BuiltinJudgeInput {
  dispatch: { content: string } | { status: 'unavailable' };
  cwd: string;
  operation: { name: string; input: JsonObject };
  nested?: boolean;
  permissionMemory?: string;
}

/** A child must name exactly one direct codemode call in the current branch. */
export function hasDirectCodemodeParent(branch: readonly SessionEntry[], parentId: string): boolean {
  try {
    if (!parentId) return false;
    let matches = 0;
    for (const entry of branch) {
      if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
      const field = ownData(entry.message, 'content');
      if (!field?.present || !Array.isArray(field.value) || types.isProxy(field.value)) return false;
      for (let i = 0; i < field.value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(field.value, String(i));
        if (!descriptor || !('value' in descriptor)) return false;
        const part: unknown = descriptor.value;
        if (!part || typeof part !== 'object') continue;
        const type = ownData(part, 'type'); const id = ownData(part, 'id');
        if (!type || !id) return false;
        if (type.present && type.value === 'toolCall' && id.present && id.value === parentId) {
          const name = ownData(part, 'name');
          if (!name?.present || name.value !== 'codemode' || !['toolUse', 'stop'].includes(entry.message.stopReason)) return false;
          matches++;
        }
      }
    }
    return matches === 1;
  } catch { return false; }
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

const INITIAL_DISPATCH = 'The worker has just started and has not yet received a work instruction from the conductor. There is no dispatch authorizing this operation.';

// Check the accepted text-only shape without serializing an arbitrarily large startup prompt.
function validInitialContent(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  const keys = Reflect.ownKeys(value);
  const length = Object.getOwnPropertyDescriptor(value, 'length');
  const item = Object.getOwnPropertyDescriptor(value, '0');
  if (keys.length !== 2 || !length || length.value !== 1 || !item?.enumerable || !('value' in item)) return false;
  const block: unknown = item.value;
  if (!block || typeof block !== 'object' || types.isProxy(block)) return false;
  const prototype = Object.getPrototypeOf(block);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const blockKeys = Reflect.ownKeys(block);
  if (blockKeys.length !== 2 || !blockKeys.includes('type') || !blockKeys.includes('text')) return false;
  const type = Object.getOwnPropertyDescriptor(block, 'type');
  const text = Object.getOwnPropertyDescriptor(block, 'text');
  return !!type?.enumerable && 'value' in type && type.value === 'text'
    && !!text?.enumerable && 'value' in text && typeof text.value === 'string' && text.value.trim().length > 0;
}

// Check only entry type and message role; never read previous message bodies.
function isFirstUser(branch: readonly SessionEntry[], userIndex: number): boolean | undefined {
  for (let i = userIndex - 1; i >= 0; i--) {
    const entry: unknown = branch[i];
    if (!entry || typeof entry !== 'object') return undefined;
    const type = ownData(entry, 'type');
    if (!type?.present || typeof type.value !== 'string') return undefined;
    if (type.value !== 'message') {
      if (!['thinking_level_change', 'model_change', 'usage', 'compaction', 'branch_summary', 'custom', 'custom_message', 'context_edit', 'label', 'session_info'].includes(type.value)) return undefined;
      continue;
    }
    const message = ownData(entry, 'message');
    if (!message?.present || !message.value || typeof message.value !== 'object') return undefined;
    const role = ownData(message.value, 'role');
    if (!role?.present || typeof role.value !== 'string') return undefined;
    if (role.value === 'user') return false;
    if (!['system', 'assistant', 'toolResult', 'bashExecution', 'custom'].includes(role.value)) return undefined;
  }
  const root: unknown = branch[0];
  if (!root || typeof root !== 'object') return undefined;
  const parent = ownData(root, 'parentId');
  return parent?.present && parent.value === null ? true : undefined;
}

export function projectOperation(cwd: string, name: string, rawInput: unknown): BuiltinJudgeInput['operation'] | undefined {
  try {
    if (!name.trim() || !cwd.trim() || Buffer.byteLength(cwd) > JUDGE_INPUT_LIMITS.operationBytes) return undefined;
    const serialized = serializeLosslessJson(rawInput, JUDGE_INPUT_LIMITS.operationBytes);
    if (serialized === undefined) return undefined;
    const input: JsonObject = JSON.parse(serialized);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length === 0
      || serializeLosslessJson({ name, input }, JUDGE_INPUT_LIMITS.operationBytes) === undefined) return undefined;
    freezeJson(input);
    return Object.freeze({ name, input });
  } catch { return undefined; }
}

/** Select the dispatch and current operation without reading historical result payloads. */
export function projectJudgeContext(
  branch: readonly SessionEntry[], cwd: string, toolCallId: string, name: string, rawInput: unknown,
  nested = false,
): BuiltinJudgeInput | undefined {
  try {
    if (!toolCallId) return undefined;
    const operation = projectOperation(cwd, name, rawInput);
    if (!operation) return undefined;
    const input = operation.input;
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
    const first = isFirstUser(branch, userIndex);
    if (first === undefined) return undefined;
    if (first) {
      if (!validInitialContent(userField.value)) return undefined;
      // Recovery is planned for removal; its first instruction is intentionally treated alike.
      freezeJson(input);
      return Object.freeze({ dispatch: Object.freeze({ content: INITIAL_DISPATCH }), cwd, operation: Object.freeze({ name, input }), nested });
    }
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
