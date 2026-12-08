// Experimental pi-acp boundary adapter, not production fork code. The metadata
// value is the validated v2 frame body, independent of the Pi RPC transport.
import { decodePermissionInputFrame, permissionInputFrameDisplay } from '../../src/permission/permission-input-frame.js';

export const permissionInputNamespace = 'org.agents-ensemble.permission-input';

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
}
function candidate(value: unknown): boolean {
  return typeof value === 'string' &&
    (/(?:^|\n)@@ENS-DATA@@[ \t\r]*(?:\n|$)/u.test(value) ||
      /(?:^|\n)@@ENS-END(?:[ \t]|$)/u.test(value) ||
      /(?:^|\n)@@ENS-[^\n]{0,120}\n[A-Za-z0-9+/]{32,}={0,2}(?:\n|$)/u.test(value));
}
function validV2(body: unknown): body is RecordValue {
  try {
    const json = JSON.stringify(body);
    if (typeof json !== 'string' || record(body)?.version !== 2) return false;
    const bytes = Buffer.from(json, 'utf8');
    const title = `\n@@ENS-DATA@@\n${bytes.toString('base64')}\n@@ENS-END v=2 bytes=${bytes.length}@@`;
    const raw = { toolCall: { title, rawInput: { method: 'select', title } } };
    // A valid sender-reported unavailable input also has a valid display.
    return permissionInputFrameDisplay(raw) !== undefined &&
      (decodePermissionInputFrame(raw).status === 'available' || 'reason' in decodePermissionInputFrame(raw));
  } catch { return false; }
}

/** Transform one constructed ACP toolCall and its own Pi RPC event metadata. */
export function convertSelectPermission(toolCall: RecordValue, rpcMeta?: unknown): {
  toolCall: RecordValue; _meta?: RecordValue;
} {
  const raw = record(toolCall.rawInput);
  if (raw?.method !== 'select') return { toolCall };
  const title = toolCall.title;
  const innerTitle = raw.title;
  const equal = typeof title === 'string' && title === innerTitle;
  const hasCandidate = candidate(title) || candidate(innerTitle);
  const display = equal ? permissionInputFrameDisplay({ toolCall }) : undefined;
  // Preserve the existing rawInput title prefix used to classify known selects,
  // without recovering any input from an unvalidated or alternate title.
  const prefix = typeof innerTitle === 'string' && innerTitle.startsWith('Permission Required (Subagent)\n')
    ? 'Permission Required (Subagent)\n'
    : typeof innerTitle === 'string' && innerTitle.startsWith('Permission Required\n') ? 'Permission Required\n' : '';
  // Keep embedded marker-like display text escaped so the receiver cannot
  // mistake a restored fake frame for a second input source.
  const visible = display !== undefined ? display.replaceAll('@@ENS-', '\\@@ENS-')
    : `${prefix}[Permission input frame unavailable]`;
  const safeToolCall = display !== undefined || hasCandidate
    ? { ...toolCall, title: visible, rawInput: { ...raw, title: visible } }
    : toolCall;
  // Never use native metadata to repair an invalid or inconsistent title pair.
  if (!equal) return { toolCall: safeToolCall };
  const nativeContainer = record(rpcMeta);
  const hasNative = !!nativeContainer && Object.hasOwn(nativeContainer, permissionInputNamespace);
  // Collision (including malformed frame or malformed native) is unavailable;
  // do not prefer one source, even when the two claims happen to be equal.
  if (hasNative && (display !== undefined || hasCandidate)) return { toolCall: safeToolCall };
  if (hasNative) {
    const body = nativeContainer![permissionInputNamespace];
    return validV2(body) ? { toolCall: safeToolCall, _meta: { [permissionInputNamespace]: body } } : { toolCall: safeToolCall };
  }
  if (display === undefined) return { toolCall: safeToolCall };
  // The existing strict decoder has already checked the footer, byte length,
  // UTF-8, canonical base64/JSON, exact keys and the two identical titles.
  const footerStart = (title as string).lastIndexOf('\n');
  const match = /^@@ENS-END v=2 bytes=(0|[1-9]\d*)@@$/u.exec((title as string).slice(footerStart + 1));
  if (!match) return { toolCall: safeToolCall }; // v1 is display-only here
  const encodedStart = footerStart - Math.ceil(Number(match[1]) / 3) * 4;
  const body: unknown = JSON.parse(Buffer.from((title as string).slice(encodedStart, footerStart), 'base64').toString('utf8'));
  return validV2(body) ? { toolCall: safeToolCall, _meta: { [permissionInputNamespace]: body } } : { toolCall: safeToolCall };
}
