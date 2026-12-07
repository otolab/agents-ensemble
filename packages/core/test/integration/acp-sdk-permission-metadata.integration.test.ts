import { createRequire } from 'node:module';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { AcpClient } from '../../src/acp/acp-client.js';
import { createInProcessStreamPair } from '../../src/acp/testing/stream-pair.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { admitConductorPermission } from '../../src/conductor/session/admit-permission.js';
import type { WorkerAcpSession } from '../../src/dispatch/worker-acp-session.js';
import { decodePermissionInputFrame } from '../../src/permission/permission-input-frame.js';
import { ConductorInbox } from '../../src/runtime/conductor-inbox.js';
import { startInboxProcessor } from '../../src/runtime/inbox-processor.js';
import { encode, gateDisplay, gateFrameBody, gateInput, selectOptions } from '../fixtures/permission-title-frame.js';

// Resolve the SDK from the same package that the builtin Pi ACP agent imports,
// rather than relying on a different (possibly transitive) SDK version.
const require = createRequire(import.meta.url);
const piAcpRequire = createRequire(require.resolve('pi-acp-builtin/package.json'));
const sdkUrl = pathToFileURL(piAcpRequire.resolve('@agentclientprotocol/sdk')).href;

describe('ACP SDK permission metadata', () => {
  it('delivers request metadata from the SDK agent to the AcpClient permission handler', async () => {
    const sdk = await import(/* @vite-ignore */ sdkUrl) as {
      AgentSideConnection: new (
        createAgent: () => object,
        stream: unknown,
      ) => { requestPermission: (params: object) => Promise<unknown> };
      ndJsonStream: (output: unknown, input: unknown) => unknown;
    };
    const streams = createInProcessStreamPair();
    const decision = { outcome: { outcome: 'selected', optionId: 'allow' } };
    const permissionHandler = vi.fn().mockResolvedValue(decision);
    const client = AcpClient.create(
      { readable: streams.clientReadable, writable: streams.clientWritable },
      { permissionHandler },
    );
    const agent = new sdk.AgentSideConnection(
      () => ({}),
      sdk.ndJsonStream(
        Writable.toWeb(streams.serverWritable),
        Readable.toWeb(streams.serverReadable),
      ),
    );
    const request = {
      sessionId: 'fixture-session',
      toolCall: { toolCallId: 'fixture-ui-id', title: 'Fixture permission' },
      options: [{ kind: 'allow_once', name: 'Allow', optionId: 'allow' }],
      _meta: {
        'ensemble.fixture': {
          version: 1,
          requestId: 'fixture-request-id',
          executionId: 'fixture-execution-id',
          payload: `${'x'.repeat(1200)}-fixture-end`,
        },
      },
    };

    try {
      const response = await agent.requestPermission(request);
      expect(permissionHandler).toHaveBeenCalledOnce();
      expect(permissionHandler).toHaveBeenCalledWith(request);
      expect(response).toEqual(decision);
    } finally {
      await client.close();
      streams.serverReadable.destroy();
      streams.serverWritable.destroy();
    }
  });

  it('retains the same title frame in ACP receipt and pending; mismatches are unavailable', async () => {
    const sdk = await import(/* @vite-ignore */ sdkUrl) as {
      AgentSideConnection: new (createAgent: () => object, stream: unknown) => {
        requestPermission: (params: object) => Promise<unknown>;
      };
      ndJsonStream: (output: unknown, input: unknown) => unknown;
    };
    const streams = createInProcessStreamPair();
    const inbox = new ConductorInbox();
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    let inboxRequestId: string | undefined;
    const processor = startInboxProcessor({
      inbox,
      decidePermission: (request, workerId, requestId) => {
        inboxRequestId = requestId;
        return admitConductorPermission({ pipeline, requestId, workerId, request, onDeferred: () => {} });
      },
    });
    const session = { sessionId: 'fixture-session', bridge: {} } as WorkerAcpSession;
    const target = { workerId: 'fixture-worker', session };
    const client = AcpClient.create(
      { readable: streams.clientReadable, writable: streams.clientWritable },
      { permissionHandler: inbox.createPermissionHandler('fixture-worker', session) },
    );
    const agent = new sdk.AgentSideConnection(
      () => ({}), sdk.ndJsonStream(Writable.toWeb(streams.serverWritable), Readable.toWeb(streams.serverReadable)),
    );
    const title = encode(gateDisplay, gateFrameBody);
    const other = encode(gateDisplay, { ...gateFrameBody, requestId: 'perm-other', payload: JSON.stringify({ code: 'decoy' }) });
    const corrupt = title.slice(0, -1);
    const unknownVersion = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u, '@@ENS-END v=2 bytes=$1@@');
    const wrongLength = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u,
      (_match, length: string) => `@@ENS-END v=1 bytes=${Number(length) + 1}@@`);
    const invalidInput = encode(gateDisplay, { ...gateFrameBody, payload: '{invalid' });
    expect(unknownVersion).not.toBe(title);
    expect(wrongLength).not.toBe(title);
    expect(decodePermissionInputFrame({ toolCall: { title, rawInput: { method: 'select' } },
      _meta: { 'ensemble.fixture': gateFrameBody } })).toEqual({ status: 'unavailable' });
    expect(decodePermissionInputFrame({ toolCall: { rawInput: { method: 'select', title } },
      _meta: { 'ensemble.fixture': gateFrameBody } })).toEqual({ status: 'unavailable' });
    const options = selectOptions.map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' }));
    const cases = [
      { outer: title, inner: title, expected: { status: 'available', gateRequestId: gateFrameBody.requestId,
        executionId: gateFrameBody.executionId, input: gateInput } },
      { outer: title, inner: other, expected: { status: 'unavailable' } },
      { outer: other, inner: title, expected: { status: 'unavailable' } },
      { outer: corrupt, inner: corrupt, expected: { status: 'unavailable' } },
      { outer: unknownVersion, inner: unknownVersion, expected: { status: 'unavailable' } },
      { outer: wrongLength, inner: wrongLength, expected: { status: 'unavailable' } },
      { outer: invalidInput, inner: invalidInput, expected: { status: 'unavailable' } },
    ];
    const requests: Promise<unknown>[] = [];
    try {
      for (const item of cases) {
        inboxRequestId = undefined;
        const raw = { sessionId: 'fixture-session', toolCall: { toolCallId: 'pi-ui-fixture',
          title: item.outer, kind: 'other', status: 'pending',
          rawInput: { method: 'select', title: item.inner, options: selectOptions } }, options,
          // An alternate candidate must never rescue a bad or mismatched title.
          ...(item.expected.status === 'unavailable' ? { _meta: { 'ensemble.fixture': gateFrameBody } } : {}) };
        const decision = agent.requestPermission(raw);
        requests.push(decision);
        await vi.waitFor(() => expect(pipeline.pending.size).toBe(1), { timeout: 5000, interval: 10 });
        const pending = pipeline.pending.list()[0]!;
        expect(pending.workerId).toBe('fixture-worker');
        expect(pending.request.sessionId).toBe('fixture-session');
        expect(pending.id).toBe(inboxRequestId);
        expect(pipeline.pending.get(pending.id)).toBe(pending);
        expect(pending.request.raw).toEqual(raw);
        expect(pending.request.toolName).toBe('unknown');
        expect(pipeline.pending.getInput(pending.id, target)).toEqual(item.expected);
        if (item.expected.status === 'available') {
          expect(pending.id).not.toBe(gateFrameBody.requestId);
          expect(pending.id).not.toBe(gateFrameBody.executionId);
          expect(pending.id).not.toBe(raw.toolCall.toolCallId);
        }
        // Leave the existing conductor resolution policy unchanged.
        pipeline.resolveAndFulfill(inbox, pending.id, 'cancelled');
        expect(pipeline.pending.getInput(pending.id)).toBeUndefined();
        await expect(decision).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      }
    } finally {
      for (const pending of pipeline.pending.list()) pipeline.resolveAndFulfill(inbox, pending.id, 'cancelled');
      await Promise.allSettled(requests);
      await processor.stop();
      await client.close();
      streams.serverReadable.destroy();
      streams.serverWritable.destroy();
    }
  }, 15_000);
});
