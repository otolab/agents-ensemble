import { describe, expect, it } from 'vitest';
import { decodePermissionInputMetadata, permissionInputNamespace } from './permission-input-frame.js';
import { presentPendingPermission } from './permission-pending-presentation.js';
import { parsePermissionRequest } from './permission-request.js';
import { encodeVersion, gateMetadataBody, gateInput, selectOptions } from '../../test/fixtures/permission-title-frame.js';

const title = 'Permission Required\nshort';
const raw = (body: unknown = gateMetadataBody, outer = title, inner = outer) => ({
  sessionId: 'session', toolCall: { toolCallId: 'ui', title: outer, rawInput: { method: 'select', title: inner, options: selectOptions } },
  options: selectOptions.map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' })),
  _meta: { [permissionInputNamespace]: body, 'other.namespace': { intact: 'yes' } },
});
const unavailable = { status: 'unavailable' };

describe('permission request metadata', () => {
  it('accepts only the strict v2 body or an explicit sender failure', () => {
    expect(decodePermissionInputMetadata(raw())).toEqual({ status: 'available', gateRequestId: gateMetadataBody.requestId,
      executionId: gateMetadataBody.executionId, toolName: 'codemode', parent: { status: 'root' }, input: gateInput });
    const failed = { ...gateMetadataBody, input: { status: 'unavailable', reason: 'input_not_lossless_json' } };
    expect(decodePermissionInputMetadata(raw(failed))).toEqual({ status: 'unavailable', reason: 'sender_input_unavailable',
      inputReason: 'input_not_lossless_json', gateRequestId: gateMetadataBody.requestId, executionId: gateMetadataBody.executionId,
      toolName: 'codemode', parent: { status: 'root' } });
    for (const bad of [null, {}, { ...gateMetadataBody, version: 1 }, { ...gateMetadataBody, version: 3 },
      { ...gateMetadataBody, extra: true }, { ...gateMetadataBody, requestId: '' }, { ...gateMetadataBody, toolName: null },
      { ...gateMetadataBody, parent: { status: 'root', executionId: 'bad' } },
      { ...gateMetadataBody, input: { status: 'available', payload: '{"x":-0}' } },
      { ...gateMetadataBody, input: { status: 'available', payload: '{"x":1,"x":1}' } },
      { ...gateMetadataBody, input: { status: 'unavailable', reason: 'other' } }]) {
      expect(decodePermissionInputMetadata(raw(bad))).toEqual(unavailable);
    }
  });

  it('does not retrieve from title or use metadata to repair a conflicting title', () => {
    const frame = encodeVersion(title, gateMetadataBody, 2);
    expect(decodePermissionInputMetadata({ ...raw(), _meta: {} })).toEqual(unavailable);
    expect(decodePermissionInputMetadata({ ...raw(), _meta: { 'other.namespace': gateMetadataBody } })).toEqual(unavailable);
    expect(decodePermissionInputMetadata({ ...raw(), _meta: undefined })).toEqual(unavailable);
    expect(decodePermissionInputMetadata(raw(gateMetadataBody, frame))).toEqual(unavailable);
    expect(decodePermissionInputMetadata(raw(gateMetadataBody, frame, title))).toEqual(unavailable);
    expect(decodePermissionInputMetadata(raw(gateMetadataBody, title, frame))).toEqual(unavailable);
    expect(decodePermissionInputMetadata(raw(gateMetadataBody, frame.replace('v=2 bytes=', 'v=9 bytes=')))).toEqual(unavailable);
    expect(decodePermissionInputMetadata(raw(gateMetadataBody, title, 'other'))).toEqual(unavailable);
    expect(decodePermissionInputMetadata({ ...raw(), toolCall: { title, rawInput: { method: 'confirm', title } } })).toEqual(unavailable);
    expect(decodePermissionInputMetadata({ ...raw(), toolCall: { title: frame, rawInput: { method: 'select', title: frame } }, _meta: {} })).toEqual(unavailable);
  });

  it('removes only the namespace from the displayed copy, including malformed metadata', () => {
    for (const body of [gateMetadataBody, { malformed: 'SECRET-FIXTURE' }, null]) {
      const request = raw(body);
      const pending = { id: 'p', workerId: 'w', createdAt: 1, request: parsePermissionRequest(request) };
      const shown = presentPendingPermission(pending);
      expect(shown.rawIsInputRedacted).toBe(true);
      expect(shown.rawIsFrameRedacted).toBe(false);
      expect(shown.permission.request.raw).toEqual({ ...request, _meta: { 'other.namespace': { intact: 'yes' } } });
      expect(pending.request.raw).toBe(request);
      expect(request._meta[permissionInputNamespace]).toEqual(body);
    }
    const ordinary = { ...raw(), _meta: { 'other.namespace': { intact: 'yes' } } };
    const pending = { id: 'p', workerId: 'w', createdAt: 1, request: parsePermissionRequest(ordinary) };
    const shown = presentPendingPermission(pending);
    expect(shown.rawIsInputRedacted).toBe(false);
    expect(shown.permission).toBe(pending);
  });
});
