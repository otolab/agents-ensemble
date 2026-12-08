import type { PendingPermission } from './pending-permission.js';
import { classifyExtensionSelect } from './extension-permission.js';
import { hasPermissionInputFrameMarker, permissionInputFrameDisplay, permissionInputNamespace } from './permission-input-frame.js';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** Make a presentation-only copy; never mutate the registry's pending/raw. */
export function presentPendingPermission(pending: PendingPermission): {
  permission: PendingPermission;
  rawIsFrameRedacted: boolean;
  rawIsInputRedacted: boolean;
} {
  const raw = record(pending.request.raw);
  const toolCall = record(raw?.toolCall);
  const input = record(toolCall?.rawInput);
  const meta = record(raw?._meta);
  const rawIsInputRedacted = !!meta && Object.hasOwn(meta, permissionInputNamespace);
  const rawIsFrameRedacted = !!toolCall && !!input && input.method === 'select' &&
    (hasPermissionInputFrameMarker(toolCall.title) || hasPermissionInputFrameMarker(input.title));
  if (!raw || (!rawIsFrameRedacted && !rawIsInputRedacted)) {
    return { permission: pending, rawIsFrameRedacted: false, rawIsInputRedacted: false };
  }
  const shownRaw = { ...raw };
  if (rawIsInputRedacted && meta) {
    const { [permissionInputNamespace]: _hidden, ...otherMeta } = meta;
    shownRaw._meta = otherMeta;
  }
  if (rawIsFrameRedacted && toolCall && input) {
    const display = permissionInputFrameDisplay(raw);
    const classified = classifyExtensionSelect(pending.request);
    const prefix = classified?.source === 'pi-permission-system'
      ? (typeof input.title === 'string' && input.title.startsWith('Permission Required (Subagent)\n')
        ? 'Permission Required (Subagent)\n' : 'Permission Required\n')
      : '';
    const visibleTitle = display !== undefined
      ? `${display}\n[Permission input frame hidden; not an input source]`
      : `${prefix}[Permission input frame unavailable; not an input source]`;
    shownRaw.toolCall = { ...toolCall, title: visibleTitle, rawInput: { ...input, title: visibleTitle } };
  }
  return { rawIsFrameRedacted, rawIsInputRedacted,
    permission: { ...pending, request: { ...pending.request, raw: shownRaw } } };
}
