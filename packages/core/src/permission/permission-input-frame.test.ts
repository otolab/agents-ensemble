import { describe, expect, it } from 'vitest';
import { decodePermissionInputFrame } from './permission-input-frame.js';
import { PermissionPipeline } from './permission-pipeline.js';
import { parsePermissionRequest, type PermissionRequest } from './permission-request.js';
import { bindPermissionInputScope, capturePermissionInputScope, type PermissionInputTarget } from './permission-input-scope.js';
import type { WorkerAcpSession } from '../dispatch/worker-acp-session.js';
import { ConductorInbox } from '../runtime/conductor-inbox.js';
import { formatSessionEventForConductor } from '../conductor/session/format-session-event.js';
import { SessionLogger } from '../conductor/session/session-logger.js';
import { encode, encodeVersion, gateDisplay, gateFrameBody, gateInput, selectOptions, gateMetadataBody, metadataNamespace } from '../../test/fixtures/permission-title-frame.js';

const title = encode(gateDisplay, gateFrameBody);
const options = selectOptions.map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' }));
const request = (outer: unknown = title, inner: unknown = title) => ({
  sessionId: 'session-from-acp', toolCall: { toolCallId: 'pi-ui-fixture', title: outer,
    rawInput: { method: 'select', title: inner, options: selectOptions } }, options,
});
const result = { status: 'available', gateRequestId: gateFrameBody.requestId,
  executionId: gateFrameBody.executionId, input: gateInput };
const metadataRequest = () => ({ ...request('Permission Required\nshort', 'Permission Required\nshort'), _meta: { [metadataNamespace]: gateMetadataBody } });
const metadataResult = { ...result, toolName: 'codemode', parent: { status: 'root' } };
const unavailable = { status: 'unavailable' };
const session = { sessionId: 'session-from-acp', bridge: {} } as WorkerAcpSession;
const target = (workerId: string): PermissionInputTarget => ({ workerId, session });
function evaluateScoped(pipeline: PermissionPipeline, id: string, workerId: string, request: PermissionRequest) {
  bindPermissionInputScope(request, capturePermissionInputScope(target(workerId)));
  return pipeline.evaluate(id, workerId, request);
}

function frameJson(json: string): string {
  const bytes = Buffer.from(json, 'utf8');
  return `${gateDisplay.replaceAll('\\', '\\\\').replaceAll('@@ENS-', '\\@@ENS-')}\n@@ENS-DATA@@\n${bytes.toString('base64')}\n@@ENS-END v=1 bytes=${bytes.length}@@`;
}

describe('permission input frame', () => {
  it('decodes the same ACP select title and JSON input, without taking scope from the frame', () => {
    expect(decodePermissionInputFrame(request())).toEqual(result);
    const input = { nested: [null, true, 12.5, { text: '日本語\n"\\' }], empty: {}, zero: 0 };
    const framed = encode(gateDisplay, { ...gateFrameBody, payload: JSON.stringify(input) });
    expect(decodePermissionInputFrame(request(framed, framed))).toEqual({ ...result, input });
    const extraScope = encode(gateDisplay, { ...gateFrameBody, workerId: 'forged', sessionId: 'forged' });
    expect(decodePermissionInputFrame(request(extraScope, extraScope))).toEqual(unavailable);
  });

  it('decodes v2 identity, explicit parent and sender-reported unavailable without changing v1', () => {
    const body = { version: 2, requestId: 'gate', executionId: 'child', toolName: 'read',
      parent: { status: 'known', executionId: 'parent' }, input: { status: 'available', payload: JSON.stringify(gateInput) } };
    const framed = encodeVersion(gateDisplay, body, 2);
    expect(decodePermissionInputFrame(request(framed, framed))).toEqual({ status: 'available',
      gateRequestId: 'gate', executionId: 'child', toolName: 'read', parent: body.parent, input: gateInput });
    const unavailableFrame = encodeVersion(gateDisplay, { ...body,
      input: { status: 'unavailable', reason: 'input_not_lossless_json' } }, 2);
    expect(decodePermissionInputFrame(request(unavailableFrame, unavailableFrame))).toEqual({ status: 'unavailable',
      reason: 'sender_input_unavailable', inputReason: 'input_not_lossless_json', gateRequestId: 'gate',
      executionId: 'child', toolName: 'read', parent: body.parent });
    for (const parent of [{ status: 'root' }, { status: 'unavailable' }]) {
      const valid = encodeVersion(gateDisplay, { ...body, parent }, 2);
      expect(decodePermissionInputFrame(request(valid, valid))).toMatchObject({ status: 'available', parent });
    }
    const invalid = [
      { ...body, parent: { status: 'known', executionId: '' } },
      { ...body, parent: { status: 'root', executionId: 'guessed' } },
      { ...body, toolName: null }, { ...body, executionId: '' },
      { ...body, input: { status: 'unavailable', reason: 'unrecognized' } },
      { ...body, input: { status: 'available', payload: '{\"x\":-0}' } },
      { ...body, extra: 'scope' },
    ];
    for (const value of invalid) {
      const frame = encodeVersion(gateDisplay, value, 2);
      expect(decodePermissionInputFrame(request(frame, frame))).toEqual(unavailable);
    }
    expect(decodePermissionInputFrame(request())).toEqual(result);
  });

  it('does not substitute an alternate title, metadata or incomplete fields', () => {
    const other = encode(gateDisplay, { ...gateFrameBody, requestId: 'perm-other' });
    expect(decodePermissionInputFrame({ ...request(title, other), _meta: { 'ensemble.fixture': gateFrameBody } })).toEqual(unavailable);
    expect(decodePermissionInputFrame(request(other, title))).toEqual(unavailable);
    expect(decodePermissionInputFrame({ toolCall: { title, rawInput: { method: 'select' } } })).toEqual(unavailable);
    expect(decodePermissionInputFrame({ toolCall: { rawInput: { method: 'select', title } } })).toEqual(unavailable);
    expect(decodePermissionInputFrame({ toolCall: { title, rawInput: { method: 'input', title } } })).toEqual(unavailable);
    expect(decodePermissionInputFrame(request('Permission Required\nordinary', 'Permission Required\nordinary'))).toEqual(unavailable);
  });

  it('rejects noncanonical, broken and unsupported frames without trying the fake footer', () => {
    const wrongVersion = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u, '@@ENS-END v=2 bytes=$1@@');
    const wrongLength = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u,
      (_match, n: string) => `@@ENS-END v=1 bytes=${Number(n) + 1}@@`);
    const dataStart = title.lastIndexOf('\n@@ENS-DATA@@\n') + '\n@@ENS-DATA@@\n'.length;
    const badBase64 = `${title.slice(0, dataStart)}~${title.slice(dataStart + 1)}`;
    const malformedBody = frameJson('{"version":1,"version":1,"requestId":"r","executionId":"e","payload":"{}"}');
    const invalidUtf8 = `${gateDisplay.replaceAll('\\', '\\\\').replaceAll('@@ENS-', '\\@@ENS-')}\n@@ENS-DATA@@\n/w==\n@@ENS-END v=1 bytes=1@@`;
    const unescapedDisplay = title.replace('\\@@ENS-DATA@@', '@@ENS-DATA@@');
    expect(unescapedDisplay).not.toBe(title);
    const invalid = [title.slice(0, -1), wrongVersion, wrongLength, badBase64, `${title}\nextra`, malformedBody,
      invalidUtf8, unescapedDisplay,
      encode(gateDisplay, { ...gateFrameBody, version: 2 }),
      encode(gateDisplay, { ...gateFrameBody, requestId: '' }),
      encode(gateDisplay, { ...gateFrameBody, executionId: 42 }),
      encode(gateDisplay, { ...gateFrameBody, payload: '{"x":1,"x":1}' }),
      encode(gateDisplay, { ...gateFrameBody, payload: '{"x":9007199254740993}' }),
      encode(gateDisplay, { ...gateFrameBody, payload: '{"x":1e400}' }),
      encode(gateDisplay, { ...gateFrameBody, payload: '{"x":-0}' }),
      encode(gateDisplay, { ...gateFrameBody, payload: '[]' }),
    ];
    for (const frame of invalid) expect(decodePermissionInputFrame(request(frame, frame))).toEqual(unavailable);
  });
});

describe('pending permission input lifetime', () => {
  it.each([true, false, 'cancelled'] as const)('keeps input private to the pending registry until resolution %s', (resolution) => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const raw = metadataRequest();
    const parsed = parsePermissionRequest(raw);
    expect(evaluateScoped(pipeline, 'pending-id', 'worker-from-connection', parsed)).toEqual({ status: 'deferred' });
    const pending = pipeline.pending.get('pending-id')!;
    expect(pending.workerId).toBe('worker-from-connection');
    expect(pending.request.sessionId).toBe('session-from-acp');
    expect(pending.request.raw).toBe(raw);
    expect(pipeline.pending.getInput('pending-id', target('worker-from-connection'))).toEqual(metadataResult);
    expect(pipeline.pending.getInput('pending-id')).toEqual(unavailable);
    expect(pipeline.pending.getInput(gateFrameBody.requestId, target('worker-from-connection'))).toBeUndefined();

    // Directly emitting the internal pending is not the presentation boundary.
    expect(Object.keys(pending).sort()).toEqual(['createdAt', 'id', 'request', 'workerId']);
    const event = { type: 'permission.pending' as const, permission: pending, workerLabel: 'fixture' };
    const logger = new SessionLogger({ issueUrl: 'fixture', repoRoot: '/fixture' });
    let logged = '';
    logger.subscribe((value) => { logged = JSON.stringify(value); });
    logger.emit(event);
    expect(logged).toContain(metadataNamespace);
    expect(formatSessionEventForConductor(event)).toContain(metadataNamespace);

    pipeline.resolveAndFulfill(new ConductorInbox(), pending.id, resolution);
    expect(pipeline.pending.get(pending.id)).toBeUndefined();
    expect(pipeline.pending.getInput(pending.id)).toBeUndefined();
  });

  it('removes only the failed worker input and handles ID replacement', () => {
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const parsed = parsePermissionRequest(metadataRequest());
    evaluateScoped(pipeline, 'one', 'worker-a', parsed);
    evaluateScoped(pipeline, 'two', 'worker-b', parsed);
    expect(pipeline.pending.getInput('one', target('worker-a'))).toEqual(metadataResult);
    expect(pipeline.pending.getInput('two', target('worker-b'))).toEqual(metadataResult);
    expect(pipeline.denyPendingForWorker(new ConductorInbox(), 'worker-a').map((p) => p.id)).toEqual(['one']);
    expect(pipeline.pending.getInput('one')).toBeUndefined();
    expect(pipeline.pending.getInput('two', target('worker-b'))).toEqual(metadataResult);
    evaluateScoped(pipeline, 'two', 'worker-b', parsePermissionRequest(request('ordinary', 'ordinary')));
    expect(pipeline.pending.getInput('two', target('worker-b'))).toEqual(unavailable);
    pipeline.denyPendingForWorker(new ConductorInbox(), 'worker-b');
    expect(pipeline.pending.getInput('two')).toBeUndefined();
  });

  it('does not change existing allow policy or unknown-select behavior', () => {
    const pipeline = new PermissionPipeline({ policy: { allowTools: ['unknown'] } });
    expect(pipeline.evaluate('valid', 'worker', parsePermissionRequest(request()))).toEqual({
      status: 'resolved', decision: { outcome: { outcome: 'selected', optionId: 'choice-0' } },
    });
    expect(pipeline.evaluate('mismatch', 'worker', parsePermissionRequest(request('mismatch', title)))).toEqual({
      status: 'resolved', decision: { outcome: { outcome: 'selected', optionId: 'choice-0' } },
    });
    const unknown = { toolCall: { rawInput: { method: 'select', title: 'Unknown' } },
      options: [{ name: 'No', optionId: 'only', kind: 'allow_once' }] };
    expect(pipeline.evaluate('unknown', 'worker', parsePermissionRequest(unknown))).toEqual({ status: 'deferred' });
    expect(pipeline.pending.getInput('unknown')).toEqual(unavailable);
  });
});
