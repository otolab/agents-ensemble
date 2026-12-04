import type { PermissionOption, PermissionRequest } from './permission-request.js';

export type KnownExtensionSelect =
  | { source: 'pi-permission-system' }
  | { source: 'pi-sandbox' }
  | { source: 'pi-permission-system-scope'; optionId: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function selectInput(request: PermissionRequest): Record<string, unknown> | undefined {
  const raw = record(request.raw);
  const toolCall = record(raw?.toolCall);
  const input = record(toolCall?.rawInput);
  return input?.method === 'select' ? input : undefined;
}

function uniqueOption(
  options: PermissionOption[],
  matches: (option: PermissionOption) => boolean,
): PermissionOption | undefined {
  const found = options.filter(matches);
  if (found.length !== 1) return undefined;
  return options.filter((option) => option.optionId === found[0]!.optionId).length === 1
    ? found[0]
    : undefined;
}

/**
 * These signatures describe the pinned extensions, not general ACP semantics.
 * Unrecognized selects must be left to the conductor.
 */
export function classifyExtensionSelect(
  request: PermissionRequest,
): KnownExtensionSelect | undefined {
  const input = selectInput(request);
  const title = typeof input?.title === 'string' ? input.title : '';
  const options = request.options ?? [];
  const rawOptions = record(request.raw)?.options;
  const inputOptions = input?.options;
  if (!Array.isArray(rawOptions) || !Array.isArray(inputOptions) ||
      options.length === 0 || options.length !== rawOptions.length || options.length !== inputOptions.length ||
      options.some((option, index) => option.kind !== 'allow_once' || option.name !== inputOptions[index]) ||
      new Set(options.map((option) => option.optionId)).size !== options.length) return undefined;

  if (
    title === 'Permission Required (Subagent)\nApply this session grant to:' &&
    options.length === 2
  ) {
    const narrow = uniqueOption(options, (option) =>
      option.name === 'This subagent only' ||
      /^This subagent \('.+'\) only$/u.test(option.name ?? ''),
    );
    const wide = uniqueOption(options, (option) =>
      /^The whole session — allow .+ for parent and all subagents$/u.test(option.name ?? ''),
    );
    if (narrow && wide && narrow.optionId !== wide.optionId) {
      return { source: 'pi-permission-system-scope', optionId: narrow.optionId };
    }
    return undefined;
  }

  const permissionTitle =
    title.startsWith('Permission Required\n') ||
    title.startsWith('Permission Required (Subagent)\n');
  const sessionLabel = (name: string | undefined) =>
    name === 'Yes, for this session' || /^Yes, allow .+ for this session$/u.test(name ?? '');
  if (
    permissionTitle &&
    options.some((option) => sessionLabel(option.name)) &&
    options.every((option) => ['Yes', 'No', 'No, provide reason'].includes(option.name ?? '') || sessionLabel(option.name)) &&
    uniqueOption(options, (option) => option.name === 'Yes') &&
    uniqueOption(options, (option) => option.name === 'No') &&
    uniqueOption(options, (option) => option.name === 'No, provide reason')
  ) {
    return { source: 'pi-permission-system' };
  }

  const sandboxTitle =
    /^Sandbox escalation: allow this (command|operation) under ".+"\?\n/u.test(title) ||
    title.startsWith(
      'Sandbox directory grant: allow writes under this directory until this request ends?\n',
    );
  if (
    sandboxTitle &&
    options.length === 2 &&
    uniqueOption(options, (option) => option.name === 'Allow once') &&
    uniqueOption(options, (option) => option.name === 'Deny')
  ) {
    return { source: 'pi-sandbox' };
  }

  return undefined;
}

export function visiblePermissionOptions(request: PermissionRequest): PermissionOption[] {
  const options = request.options ?? [];
  return classifyExtensionSelect(request)?.source === 'pi-permission-system'
    ? options.filter((option) => option.name !== 'No, provide reason')
    : options;
}

export function knownExtensionOption(
  request: PermissionRequest,
  intent: 'allow' | 'deny',
): PermissionOption | undefined {
  const known = classifyExtensionSelect(request);
  const name = known?.source === 'pi-permission-system'
    ? intent === 'allow' ? 'Yes' : 'No'
    : known?.source === 'pi-sandbox'
      ? intent === 'allow' ? 'Allow once' : 'Deny'
      : undefined;
  return name
    ? uniqueOption(visiblePermissionOptions(request), (option) => option.name === name)
    : undefined;
}

/**
 * Preserve the original raw request internally, but do not expose the
 * unsupported reason-input choice through the conductor's raw YAML.
 */
export function visiblePermissionRaw(request: PermissionRequest): unknown {
  if (classifyExtensionSelect(request)?.source !== 'pi-permission-system') {
    return request.raw;
  }
  const raw = record(request.raw);
  const toolCall = record(raw?.toolCall);
  const input = record(toolCall?.rawInput);
  if (!raw || !toolCall || !input) return request.raw;
  const { options: _rawOptions, ...rest } = raw;
  const { options: _inputOptions, ...inputWithoutOptions } = input;
  return {
    ...rest,
    options: visiblePermissionOptions(request),
    toolCall: { ...toolCall, rawInput: inputWithoutOptions },
  };
}
