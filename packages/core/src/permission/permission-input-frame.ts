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
export type PermissionInputFrame =
  | { readonly status: 'unavailable' }
  | { readonly status: 'available'; readonly gateRequestId: string; readonly executionId: string;
      readonly input: PermissionJsonObject };

const unavailable: PermissionInputFrame = Object.freeze({ status: 'unavailable' });
const dataMarker = '\n@@ENS-DATA@@\n';
const reserved = '@@ENS-';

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
function parsePermissionInputFrame(raw: unknown): { frame: Extract<PermissionInputFrame, { status: 'available' }>; display: string } | undefined {
  try {
    const toolCall = record(record(raw)?.toolCall);
    const rawInput = record(toolCall?.rawInput);
    const title = toolCall?.title;
    if (rawInput?.method !== 'select' || typeof title !== 'string' || title !== rawInput.title) return undefined;
    const footerStart = title.lastIndexOf('\n');
    if (footerStart < 0) return undefined;
    const footer = /^@@ENS-END v=1 bytes=(0|[1-9]\d*)@@$/u.exec(title.slice(footerStart + 1));
    if (!footer) return undefined;
    const byteLength = Number(footer[1]);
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
    if (!body || JSON.stringify(body) !== json ||
        Object.keys(body).sort().join(',') !== 'executionId,payload,requestId,version' ||
        body.version !== 1 || typeof body.requestId !== 'string' || !body.requestId.trim() ||
        typeof body.executionId !== 'string' || !body.executionId.trim() || typeof body.payload !== 'string') return undefined;
    const parsedInput: unknown = JSON.parse(body.payload);
    const input = record(parsedInput);
    if (!input || JSON.stringify(input) !== body.payload) return undefined;
    return { display, frame: { status: 'available', gateRequestId: body.requestId, executionId: body.executionId,
      input: input as PermissionJsonObject } };
  } catch {
    return undefined;
  }
}

export function decodePermissionInputFrame(raw: unknown): PermissionInputFrame {
  return parsePermissionInputFrame(raw)?.frame ?? unavailable;
}

/** Restore the display only after the exact same strict validation as the decoder. */
export function permissionInputFrameDisplay(raw: unknown): string | undefined {
  return parsePermissionInputFrame(raw)?.display;
}
