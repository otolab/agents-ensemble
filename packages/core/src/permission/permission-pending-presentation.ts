import type { PendingPermission } from './pending-permission.js';
import { classifyExtensionSelect } from './extension-permission.js';
import { permissionInputFrameDisplay } from './permission-input-frame.js';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

// Only unescaped line-delimited framing markers, or a reserved-family line
// immediately followed by a base64-shaped body, are candidates on ACP select.
// A bare/inline marker or an escaped fake marker is ordinary text.
function hasFrameMarker(value: unknown): boolean {
  return typeof value === 'string' &&
    (/(?:^|\n)@@ENS-DATA@@[ \t\r]*(?:\n|$)/u.test(value) ||
      /(?:^|\n)@@ENS-END(?:[ \t]|$)/u.test(value) ||
      /(?:^|\n)@@ENS-[^\n]{0,120}\n[A-Za-z0-9+/]{32,}={0,2}(?:\n|$)/u.test(value));
}

/** Make a presentation-only copy; never mutate the registry's pending/raw. */
export function presentPendingPermission(pending: PendingPermission): {
  permission: PendingPermission;
  rawIsFrameRedacted: boolean;
} {
  const raw = record(pending.request.raw);
  const toolCall = record(raw?.toolCall);
  const input = record(toolCall?.rawInput);
  if (!raw || !toolCall || !input || input.method !== 'select' ||
      (!hasFrameMarker(toolCall.title) && !hasFrameMarker(input.title))) {
    return { permission: pending, rawIsFrameRedacted: false };
  }

  const display = permissionInputFrameDisplay(raw);
  const classified = classifyExtensionSelect(pending.request);
  // Keep the existing extension option filtering for an unparseable frame.
  const prefix = classified?.source === 'pi-permission-system'
    ? (typeof input.title === 'string' && input.title.startsWith('Permission Required (Subagent)\n')
      ? 'Permission Required (Subagent)\n' : 'Permission Required\n')
    : '';
  const visibleTitle = display !== undefined
    ? `${display}\n[Permission input frame hidden; use get_permission_input]`
    : `${prefix}[Permission input frame unavailable; use get_permission_input]`;
  return {
    rawIsFrameRedacted: true,
    permission: { ...pending, request: { ...pending.request,
      raw: { ...raw, toolCall: { ...toolCall, title: visibleTitle,
        rawInput: { ...input, title: visibleTitle } } } } },
  };
}
