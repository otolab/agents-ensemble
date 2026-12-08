/** A value represented losslessly by the JSON text accepted by this decoder. */
export type PermissionJsonValue = null | boolean | number | string | readonly PermissionJsonValue[] | PermissionJsonObject;
export interface PermissionJsonObject {
  readonly [key: string]: PermissionJsonValue;
}

/**
 * Information carried by the same select request, not an authenticated claim.
 * An available input is the canonical JSON object received in the frame. This
 * cannot prove that a sender serialized its original input without omissions or
 * other loss. No completeness claim is made for non-JSON source values.
 */
export type PermissionParent =
  | { readonly status: 'root' | 'unavailable' }
  | { readonly status: 'known'; readonly executionId: string };

export type PermissionInputFrame =
  | { readonly status: 'unavailable' }
  | { readonly status: 'unavailable'; readonly reason: 'sender_input_unavailable';
      readonly inputReason: 'input_not_lossless_json'; readonly gateRequestId: string;
      readonly executionId: string; readonly toolName: string; readonly parent: PermissionParent }
  | { readonly status: 'available'; readonly gateRequestId: string; readonly executionId: string;
      readonly input: PermissionJsonObject; readonly toolName?: string; readonly parent?: PermissionParent };

const unavailable: PermissionInputFrame = Object.freeze({ status: 'unavailable' });
const dataMarker = '\n@@ENS-DATA@@\n';
const reserved = '@@ENS-';
export const permissionInputNamespace = 'org.agents-ensemble.permission-input';

/** Structural detection for display safety and ambiguous title/metadata collisions. */
export function hasPermissionInputFrameMarker(value: unknown): boolean {
  return typeof value === 'string' &&
    (/(?:^|\n)@@ENS-DATA@@[ \t\r]*(?:\n|$)/u.test(value) ||
      /(?:^|\n)@@ENS-END(?:[ \t]|$)/u.test(value) ||
      /(?:^|\n)@@ENS-[^\n]{0,120}\n[A-Za-z0-9+/]{32,}={0,2}(?:\n|$)/u.test(value));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function escapeDisplay(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll(reserved, `\\${reserved}`);
}

/**
 * Decode only the two equal title fields on this exact ACP select request.
 * There is no fallback to other fields, metadata, snapshots, or earlier frames.
 * The framing describes a JSON representation, not the sender's identity.
 */
function parsePermissionInputFrame(raw: unknown): { frame: PermissionInputFrame; display: string } | undefined {
  try {
    const toolCall = record(record(raw)?.toolCall);
    const rawInput = record(toolCall?.rawInput);
    const title = toolCall?.title;
    if (rawInput?.method !== 'select' || typeof title !== 'string' || title !== rawInput.title) return undefined;
    const footerStart = title.lastIndexOf('\n');
    if (footerStart < 0) return undefined;
    const footer = /^@@ENS-END v=([12]) bytes=(0|[1-9]\d*)@@$/u.exec(title.slice(footerStart + 1));
    if (!footer) return undefined;
    const version = Number(footer[1]);
    const byteLength = Number(footer[2]);
    if (!Number.isSafeInteger(byteLength) || byteLength > title.length) return undefined;
    const encodedStart = footerStart - Math.ceil(byteLength / 3) * 4;
    const markerStart = encodedStart - dataMarker.length;
    if (markerStart < 0 || title.slice(markerStart, encodedStart) !== dataMarker) return undefined;

    const escapedDisplay = title.slice(0, markerStart);
    const display = escapedDisplay.replace(/\\\\|\\@@ENS-/gu, (match) => match === '\\\\' ? '\\' : reserved);
    if (escapeDisplay(display) !== escapedDisplay) return undefined;
    const encoded = title.slice(encodedStart, footerStart);
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length !== byteLength || bytes.toString('base64') !== encoded) return undefined;
    const json = bytes.toString('utf8');
    if (!Buffer.from(json, 'utf8').equals(bytes)) return undefined;
    const parsed: unknown = JSON.parse(json);
    const body = record(parsed);
    if (!body || JSON.stringify(body) !== json || body.version !== version ||
        typeof body.requestId !== 'string' || !body.requestId.trim() ||
        typeof body.executionId !== 'string' || !body.executionId.trim()) return undefined;
    if (version === 1) {
      if (Object.keys(body).sort().join(',') !== 'executionId,payload,requestId,version' || typeof body.payload !== 'string') return undefined;
      const input = record(JSON.parse(body.payload));
      if (!input || JSON.stringify(input) !== body.payload) return undefined;
      return { display, frame: { status: 'available', gateRequestId: body.requestId, executionId: body.executionId,
        input: input as PermissionJsonObject } };
    }
    const frame = parseV2Body(body);
    return frame ? { display, frame } : undefined;
  } catch {
    return undefined;
  }
}

/** Validate a v2 body received from JSON; never infer missing identity fields. */
function parseV2Body(value: unknown): PermissionInputFrame | undefined {
  try {
    const body = record(value);
    if (!body || body.version !== 2 ||
        Object.keys(body).sort().join(',') !== 'executionId,input,parent,requestId,toolName,version' ||
        typeof body.requestId !== 'string' || !body.requestId.trim() ||
        typeof body.executionId !== 'string' || !body.executionId.trim() ||
        typeof body.toolName !== 'string' || !body.toolName.trim()) return undefined;
    const parent = record(body.parent);
    if (!parent || !(
      (Object.keys(parent).sort().join(',') === 'status' && (parent.status === 'root' || parent.status === 'unavailable')) ||
      (Object.keys(parent).sort().join(',') === 'executionId,status' && parent.status === 'known' &&
        typeof parent.executionId === 'string' && !!parent.executionId.trim())
    )) return undefined;
    const inputState = record(body.input);
    if (!inputState) return undefined;
    const common = { gateRequestId: body.requestId, executionId: body.executionId, toolName: body.toolName,
      parent: parent as PermissionParent };
    if (Object.keys(inputState).sort().join(',') === 'reason,status' && inputState.status === 'unavailable' &&
        inputState.reason === 'input_not_lossless_json') {
      return { status: 'unavailable', reason: 'sender_input_unavailable', inputReason: 'input_not_lossless_json', ...common };
    }
    if (Object.keys(inputState).sort().join(',') !== 'payload,status' || inputState.status !== 'available' ||
        typeof inputState.payload !== 'string') return undefined;
    const input = record(JSON.parse(inputState.payload));
    if (!input || JSON.stringify(input) !== inputState.payload) return undefined;
    return { status: 'available', ...common, input: input as PermissionJsonObject };
  } catch { return undefined; }
}

/** Only metadata on this select is an input source. Never recover from titles. */
export function decodePermissionInputMetadata(raw: unknown): PermissionInputFrame {
  try {
    const request = record(raw);
    const toolCall = record(request?.toolCall);
    const input = record(toolCall?.rawInput);
    const meta = record(request?._meta);
    if (input?.method !== 'select' || typeof toolCall?.title !== 'string' ||
        toolCall.title !== input.title || hasPermissionInputFrameMarker(toolCall.title) ||
        !meta || !Object.hasOwn(meta, permissionInputNamespace)) return unavailable;
    return parseV2Body(meta[permissionInputNamespace]) ?? unavailable;
  } catch { return unavailable; }
}

/** Legacy title decoder is for display and isolated boundary tests, not retrieval. */
export function decodePermissionInputFrame(raw: unknown): PermissionInputFrame {
  return parsePermissionInputFrame(raw)?.frame ?? unavailable;
}

/** Restore the display only after the exact same strict validation as the decoder. */
export function permissionInputFrameDisplay(raw: unknown): string | undefined {
  return parsePermissionInputFrame(raw)?.display;
}
