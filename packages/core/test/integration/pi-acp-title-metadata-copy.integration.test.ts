import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { terminateChildProcess } from '../../src/acp/acp-client.js';
import { resolveBuiltinPiAcpEntrypointPath } from '../../src/acp/pi-runtime.js';
import { classifyExtensionSelect, visiblePermissionOptions } from '../../src/permission/extension-permission.js';
import { parsePermissionRequest } from '../../src/permission/permission-request.js';
import { decodePermissionInputMetadata } from '../../src/permission/permission-input-frame.js';
import { convertSelectPermission, permissionInputNamespace as namespace } from '../fixtures/pi-acp-title-metadata.js';
import { encode, encodeVersion, fakeFrame, gateDisplay, gateFrameBody } from '../fixtures/permission-title-frame.js';

const decoy = encodeVersion('decoy', { version: 2, requestId: 'fake-gate', executionId: 'fake-execution',
  toolName: 'read', parent: { status: 'root' }, input: { status: 'available', payload: '{"decoy":true}' } }, 2);
const display = `Permission Required\nexample \\ and escaped fake:\n${fakeFrame}\n${decoy}`;
const visibleDisplay = display.replaceAll('@@ENS-', '\\@@ENS-');
const input = { code: `日本語\n${fakeFrame}\n${decoy}\n${'full-original-'.repeat(160)}\nTHE-END`, nested: [{ x: true }, null] };
const body = { version: 2, requestId: 'gate-1', executionId: 'child-1', toolName: 'bash',
  parent: { status: 'known', executionId: 'parent-1' }, input: { status: 'available', payload: JSON.stringify(input) } };
const unavailable = { ...body, requestId: 'gate-2', input: { status: 'unavailable', reason: 'input_not_lossless_json' } };
const frame = encodeVersion(display, body, 2);
const pending = (title: unknown, rawTitle: unknown = title, method = 'select') => ({
  toolCallId: 'pi-ui-id', kind: 'other', status: 'pending', title, rawInput: { method, title: rawTitle, options: ['No', 'Yes'] },
});
const native = { [namespace]: body };

describe('experimental pi-acp same-request title to metadata conversion', () => {
  it('requires strict same-title v2; never falls back from corruption or conflict', () => {
    const actual = convertSelectPermission(pending(frame));
    expect(actual).toEqual({ toolCall: { ...pending(visibleDisplay), rawInput: { method: 'select', title: visibleDisplay, options: ['No', 'Yes'] } }, _meta: native });
    expect(JSON.parse((actual._meta![namespace] as typeof body).input.payload)).toEqual(input);
    expect(decodePermissionInputMetadata(actual)).toEqual({ status: 'available', gateRequestId: 'gate-1',
      executionId: 'child-1', toolName: 'bash', parent: body.parent, input });
    expect(convertSelectPermission(pending('plain'), native)).toEqual({ toolCall: pending('plain'), _meta: native });
    const invalidNative = { [namespace]: { ...body, parent: { status: 'known', executionId: '' } } };
    expect(convertSelectPermission(pending('plain'), invalidNative)).toEqual({ toolCall: pending('plain') });
    const broken = frame.replace(/bytes=(\d+)@@$/u, (_m, n: string) => `bytes=${Number(n) + 1}@@`);
    const unknown = frame.replace(/@@ENS-END v=2 bytes=(\d+)@@$/u, '@@ENS-END v=3 bytes=$1@@');
    const malformed = [broken, unknown, frame.slice(0, -1), `${frame}\nextra`, encodeVersion(display, { ...body, extra: 'forged' }, 2)];
    for (const title of malformed) {
      for (const meta of [undefined, native]) {
        const result = convertSelectPermission(pending(title), meta);
        expect(result._meta).toBeUndefined();
        expect(result.toolCall.title).toBe('Permission Required\n[Permission input frame unavailable]');
        expect((result.toolCall.rawInput as { title: string }).title).toBe('Permission Required\n[Permission input frame unavailable]');
      }
    }
    const v1 = encode(gateDisplay, gateFrameBody);
    expect(convertSelectPermission(pending(v1))).toMatchObject({ toolCall: { title: gateDisplay.replaceAll('@@ENS-', '\\@@ENS-') } });
    expect(convertSelectPermission(pending(v1))._meta).toBeUndefined();
    // Identical native and framed claims still conflict, as do different or invalid claims.
    for (const meta of [native, { [namespace]: { ...body, requestId: 'other' } }, invalidNative]) {
      const result = convertSelectPermission(pending(frame), meta);
      expect(result._meta).toBeUndefined();
      expect(result.toolCall.title).toBe(visibleDisplay);
    }
    for (const pair of [[frame, 'plain'], ['plain', frame], [frame, encodeVersion(display, { ...body, requestId: 'other' }, 2)]]) {
      const visible = `${pair[1]!.startsWith('Permission Required\n') ? 'Permission Required\n' : ''}[Permission input frame unavailable]`;
      expect(convertSelectPermission(pending(pair[0], pair[1]), native)).toMatchObject({ toolCall: {
        title: visible, rawInput: { title: visible },
      } });
      expect(convertSelectPermission(pending(pair[0], pair[1]), native)._meta).toBeUndefined();
    }
    const plain = 'ordinary inline @@ENS-DATA@@ / no framed suffix';
    expect(convertSelectPermission(pending(plain))).toEqual({ toolCall: pending(plain) });
    expect(convertSelectPermission(pending(frame, frame, 'confirm'), native)).toEqual({ toolCall: pending(frame, frame, 'confirm') });
    // A fake frame inside escaped display and payload cannot replace the outer identity.
    expect((actual._meta![namespace] as typeof body).requestId).toBe('gate-1');
    expect(display).toContain(decoy);
    expect(input.code).toContain(decoy);

    const names = ['Yes', 'Yes, for this session', 'No', 'No, provide reason'];
    const knownCall = { ...pending(broken), rawInput: { method: 'select', title: broken, options: names } };
    const options = names.map((name, index) => ({ optionId: `choice-${index}`, name, kind: 'allow_once' }));
    const before = parsePermissionRequest({ toolCall: knownCall, options });
    const after = parsePermissionRequest({ ...convertSelectPermission(knownCall), options });
    expect(classifyExtensionSelect(before)).toEqual({ source: 'pi-permission-system' });
    expect(classifyExtensionSelect(after)).toEqual(classifyExtensionSelect(before));
    expect(visiblePermissionOptions(after)).toEqual(visiblePermissionOptions(before));
  });

  it.skipIf(process.platform === 'win32')('moves the same v2 ask through pi-acp and real ACP SDK', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-pi-acp-frame-v2-'));
    const fakePi = join(root, 'fake-pi.mjs');
    const responseFile = join(root, 'responses.jsonl');
    const pidFile = join(root, 'pi-pid');
    const exitFile = join(root, 'pi-exited');
    const unavailableTitle = encodeVersion('Permission Required\nunavailable', unavailable, 2);
    const broken = frame.replace(/@@ENS-END v=2 bytes=(\d+)@@$/u, '@@ENS-END v=9 bytes=$1@@');
    const events = [
      { id: 'ui-frame', title: frame, options: ['No', 'Yes'] },
      { id: 'ui-unavailable', title: unavailableTitle, options: ['No', 'Yes'] },
      { id: 'ui-plain', title: 'Plain select', options: ['No', 'Yes'] },
      // Native RPC metadata is synthetic: fixed Pi drops it. It tests migration behavior only.
      { id: 'ui-native', title: 'Native select', options: ['No', 'Yes'], _meta: native },
      { id: 'ui-collision', title: frame, options: ['No', 'Yes'], _meta: native },
      { id: 'ui-broken', title: broken, options: ['No', 'Yes'], _meta: native },
    ];
    const source = `#!${process.execPath}
import { createInterface } from 'node:readline';
import { appendFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on('exit', () => writeFileSync(${JSON.stringify(exitFile)}, 'exited'));
process.on('SIGTERM', () => process.exit(0));
process.stdin.on('end', () => process.exit(0));
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
let responses = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.type === 'extension_ui_response') {
    appendFileSync(${JSON.stringify(responseFile)}, JSON.stringify(request) + '\\n');
    if (++responses === ${events.length}) { emit({ type: 'agent_end' }); emit({ type: 'agent_settled' }); }
    return;
  }
  const data = request.type === 'get_state'
    ? { sessionId: 'fixture-session', model: { provider: 'fixture', id: 'model' }, thinkingLevel: 'medium' }
    : request.type === 'get_available_models' ? { models: [{ provider: 'fixture', id: 'model', name: 'Fixture' }] }
    : request.type === 'get_available_thinking_levels' ? { levels: ['medium'] }
    : request.type === 'get_commands' ? { commands: [] } : {};
  emit({ type: 'response', id: request.id, success: true, data });
  if (request.type === 'prompt') {
    emit({ type: 'agent_start' });
    for (const event of ${JSON.stringify(events)}) emit({ type: 'extension_ui_request', method: 'select', ...event });
  }
});
`;
    let child: ChildProcessWithoutNullStreams | undefined;
    try {
      // CI uses the pinned isolated-copy patch; an explicit path runs that
      // source-built or installed entrypoint directly, without copying or patching.
      const sourceBuild = process.env.ENSEMBLE_PI_ACP_SOURCE_BUILD;
      const original = sourceBuild ?? resolveBuiltinPiAcpEntrypointPath();
      const require = createRequire(await realpath(original));
      const sdkUrl = pathToFileURL(require.resolve('@agentclientprotocol/sdk')).href;
      const sdk = await import(/* @vite-ignore */ sdkUrl) as {
        ClientSideConnection: new (factory: () => object, stream: unknown) => {
          initialize: (params: object) => Promise<unknown>; newSession: (params: object) => Promise<{ sessionId: string }>;
          prompt: (params: object) => Promise<{ stopReason: string }>;
        }; ndJsonStream: (output: unknown, input: unknown) => unknown;
      };
      const bundle = await readFile(original, 'utf8');
      const before = '        toolCall: extensionUiToolCall(id, ev),\n        options\n      });';
      const after = '        ...convertSelectPermission(extensionUiToolCall(id, ev), ev._meta),\n        options\n      });';
      if (!sourceBuild && bundle.split(before).length !== 2) throw new Error('pinned pi-acp patch anchor changed');
      const entrypoint = sourceBuild ?? join(root, 'index.mjs');
      if (!sourceBuild) {
        await mkdir(join(root, 'node_modules', '@agentclientprotocol'), { recursive: true });
        await symlink(dirname(require.resolve('@agentclientprotocol/sdk/package.json')), join(root, 'node_modules', '@agentclientprotocol', 'sdk'), 'dir');
        await symlink(dirname(require.resolve('cross-spawn/package.json')), join(root, 'node_modules', 'cross-spawn'), 'dir');
        const shebang = '#!/usr/bin/env node';
        if (!bundle.startsWith(shebang)) throw new Error('pinned pi-acp shebang changed');
        await writeFile(entrypoint, bundle.replace(shebang, `${shebang}\nimport { convertSelectPermission } from './pi-acp-title-metadata.ts';`).replace(before, after));
        const converter = await readFile(new URL('../fixtures/pi-acp-title-metadata.ts', import.meta.url), 'utf8');
        await writeFile(join(root, 'pi-acp-title-metadata.ts'), converter.replace('../../src/permission/permission-input-frame.js', './permission-input-frame.ts'));
        await writeFile(join(root, 'permission-input-frame.ts'), await readFile(new URL('../../src/permission/permission-input-frame.ts', import.meta.url), 'utf8'));
      }
      await writeFile(fakePi, source, { mode: 0o755 });
      const received = new Map<string, any>();
      const resolvers = new Map<string, (result: object) => void>();
      const handler = vi.fn((params: { toolCall: { toolCallId: string } }) => {
        const id = params.toolCall.toolCallId;
        received.set(id, params);
        return new Promise<object>((resolve) => {
          resolvers.set(id, resolve);
          if (resolvers.size === events.length) {
            for (const event of [...events].reverse()) resolvers.get(`pi-ui-${event.id}`)!(
              event.id === 'ui-unavailable' ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId: 'choice-1' } });
          }
        });
      });
      console.log('pi-acp boundary entrypoint:', entrypoint, 'sha256:', createHash('sha256').update(await readFile(entrypoint)).digest('hex'));
      child = spawn(process.execPath, [entrypoint], { cwd: root,
        env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root,
          PI_CODING_AGENT_DIR: join(root, 'agent'), PI_ACP_PI_COMMAND: fakePi, NODE_DISABLE_COMPILE_CACHE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.resume();
      const client = new sdk.ClientSideConnection(() => ({ requestPermission: handler, sessionUpdate: async () => {} }),
        sdk.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
      const bounded = async <T>(promise: Promise<T>, label: string): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { return await Promise.race([promise, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), 8000);
        })]); } finally { if (timer) clearTimeout(timer); }
      };
      await bounded(client.initialize({ protocolVersion: 1, clientCapabilities: {} }), 'initialize');
      const { sessionId } = await bounded(client.newSession({ cwd: root, mcpServers: [] }), 'newSession');
      expect((await bounded(client.prompt({ sessionId, prompt: [{ type: 'text', text: 'fixture' }] }), 'prompt')).stopReason).toBe('end_turn');
      expect(handler).toHaveBeenCalledTimes(events.length);
      for (const event of events) {
        const actual = received.get(`pi-ui-${event.id}`);
        const visible = event.id === 'ui-frame' || event.id === 'ui-collision' ? visibleDisplay :
          event.id === 'ui-unavailable' ? 'Permission Required\nunavailable' :
          event.id === 'ui-broken' ? 'Permission Required\n[Permission input frame unavailable]' : event.title;
        expect(actual).toEqual({ sessionId: 'fixture-session',
          toolCall: { toolCallId: `pi-ui-${event.id}`, kind: 'other', status: 'pending', title: visible,
            rawInput: { method: 'select', title: visible, options: event.options } },
          options: [{ optionId: 'choice-0', name: 'No', kind: 'allow_once' }, { optionId: 'choice-1', name: 'Yes', kind: 'allow_once' }],
          ...(event.id === 'ui-frame' || event.id === 'ui-native' ? { _meta: native } :
            event.id === 'ui-unavailable' ? { _meta: { [namespace]: unavailable } } : {}) });
        expect(actual.toolCall.title).not.toContain(Buffer.from(JSON.stringify(body)).toString('base64'));
        expect(actual.toolCall.rawInput.title).not.toContain(Buffer.from(JSON.stringify(body)).toString('base64'));
      }
      expect(received.get('pi-ui-ui-frame')._meta[namespace]).toEqual(body);
      expect(JSON.parse(received.get('pi-ui-ui-frame')._meta[namespace].input.payload)).toEqual(input);
      expect(decodePermissionInputMetadata(received.get('pi-ui-ui-frame'))).toEqual({ status: 'available', gateRequestId: 'gate-1',
        executionId: 'child-1', toolName: 'bash', parent: body.parent, input });
      const responses = (await readFile(responseFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
      expect(responses).toHaveLength(events.length);
      expect(responses).toEqual(expect.arrayContaining(events.map(({ id }) => id === 'ui-unavailable'
        ? { type: 'extension_ui_response', id, cancelled: true }
        : { type: 'extension_ui_response', id, value: 'Yes' })));
      expect(await readFile(original, 'utf8')).toBe(bundle);
    } finally {
      try {
        if (child) await terminateChildProcess(child);
        const pid = await readFile(pidFile, 'utf8').catch(() => '');
        if (pid) {
          try { await vi.waitFor(async () => expect(await readFile(exitFile, 'utf8')).toBe('exited'), { timeout: 3000 }); }
          catch (error) {
            try { process.kill(Number(pid), 'SIGTERM'); } catch { /* already exited */ }
            await vi.waitFor(async () => expect(await readFile(exitFile, 'utf8')).toBe('exited'), { timeout: 3000 });
            throw error;
          }
        }
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  }, 25_000);
});
