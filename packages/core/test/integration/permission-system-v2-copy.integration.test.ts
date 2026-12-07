import { realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveBundledPiCliPath } from '../../src/acp/pi-runtime.js';
import { decodePermissionInputFrame } from '../../src/permission/permission-input-frame.js';
import { createPermissionSystemV2Copy } from '../fixtures/permission-system-v2-copy.js';

describe('isolated permission-system v2 sender', () => {
  it('freezes only JSON tool_call input, and carries it with each actual ask', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-permission-v2-'));
    try {
      const copy = await createPermissionSystemV2Copy(root);
      const piRequire = createRequire(realpathSync(resolveBundledPiCliPath()));
      const jiti = piRequire('jiti').createJiti(join(root, 'src/service.ts'), { fsCache: false, moduleCache: false });
      const load = (path: string) => jiti.import(join(root, 'src', path));
      const [{ snapshotToolCall }, { describeToolGate }, { GateRunner },
        { ToolPreviewFormatter, resolveToolPreviewLimits }, { LocalUserAuthorizer }, { requestPermissionDecision }] = await Promise.all([
        load('handlers/gates/fixture-frame.ts'), load('handlers/gates/tool.ts'), load('handlers/gates/runner.ts'),
        load('tool-input/tool-preview-formatter.ts'), load('authority/local-user-authorizer.ts'),
        load('authority/permission-prompt-component.ts'),
      ]);
      const original = { command: `${'x'.repeat(1800)}終端`, nested: [null, 2, { text: '日本語' }] };
      const event = { toolName: 'bash', toolCallId: 'child', parentToolCallId: 'parent', input: original };
      const snapshot = snapshotToolCall(event, 'bash', 'child');
      original.command = 'changed after capture';
      expect(snapshot).toMatchObject({ toolName: 'bash', executionId: 'child', parent: { status: 'known', executionId: 'parent' },
        input: { status: 'available' } });
      expect(JSON.parse(snapshot.input.payload).command).toContain('終端');
      expect(snapshotToolCall({ ...event, parentToolCallId: undefined }, 'bash', 'root').parent).toEqual({ status: 'root' });
      expect(snapshotToolCall({ ...event, parentToolCallId: 9 }, 'bash', 'child').parent).toEqual({ status: 'unavailable' });
      const parentGetter = Object.defineProperty({ ...event }, 'parentToolCallId', { get() { throw new Error('parent getter'); } });
      expect(snapshotToolCall(parentGetter, 'bash', 'child').parent).toEqual({ status: 'unavailable' });
      expect(snapshotToolCall(new Proxy(event, {}), 'bash', 'child')).toMatchObject({ parent: { status: 'unavailable' }, input: { status: 'unavailable' } });
      const hole = new Array(1);
      const cycle: Record<string, unknown> = {}; cycle.self = cycle;
      const getter = vi.fn(() => { throw new Error('getter'); });
      for (const bad of [undefined, { x: undefined }, { x: -0 }, { x: NaN }, { x: 1n }, { x: hole },
        { x: new Date() }, { x: new Proxy({}, {}) }, cycle, Object.defineProperty({}, 'x', { enumerable: true, get: getter }),
        Object.defineProperty({}, 'toJSON', { enumerable: true, get: getter })]) {
        expect(snapshotToolCall({ ...event, input: bad }, 'bash', 'child').input).toEqual({ status: 'unavailable', reason: 'input_not_lossless_json' });
      }
      expect(getter).not.toHaveBeenCalled();
      const selects: string[] = [];
      const select = vi.fn(async (title: string) => { selects.push(title); return 'Yes'; });
      const local = new LocalUserAuthorizer({ ui: { select }, mode: 'rpc', events: { emit: vi.fn() },
        dialogs: { run: (present: () => Promise<unknown>) => present() },
        getPromptPreferences: () => ({ doublePressToConfirm: false, budget: { maxRows: 24, fieldMaxWidth: 400 }, dialogKeys: {}, promptNotifications: [] }),
        requestPermissionDecision, describeSession: () => ({ name: undefined, cwd: '/fixture' }) });
      const runner = new GateRunner({ resolve: vi.fn() }, { recordSessionApproval: vi.fn() },
        { escalate: (details: unknown) => local.authorize(details) }, { writeReviewLog: vi.fn(), emitDecision: vi.fn() });
      const tcc = { toolName: 'bash', toolCallId: 'child', agentName: null, input: original, cwd: '/fixture' };
      const check = { toolName: 'bash', state: 'ask', source: 'tool', origin: null, matchedPattern: '*' };
      const descriptor = describeToolGate(tcc, check, new ToolPreviewFormatter(resolveToolPreviewLimits()));
      // Simulate a gate whose policy input is a projection rather than the tool input.
      descriptor.input = { path: '/projection-only' };
      descriptor.preCheck = check;
      await runner.run(descriptor, null, snapshot);
      await runner.run(descriptor, null, snapshot);
      const decode = (title: string) => decodePermissionInputFrame({ toolCall: { title, rawInput: { method: 'select', title } } });
      const first = decode(selects[0]!); const second = decode(selects[1]!);
      expect(first).toMatchObject({ status: 'available', executionId: 'child', toolName: 'bash',
        parent: { status: 'known', executionId: 'parent' }, input: { command: `${'x'.repeat(1800)}終端` } });
      expect(second).toMatchObject({ status: 'available', executionId: 'child', input: { command: `${'x'.repeat(1800)}終端` } });
      expect(first.status === 'available' && second.status === 'available' && first.gateRequestId !== second.gateRequestId).toBe(true);
      const badSnapshot = snapshotToolCall({ ...event, input: { missing: undefined } }, 'bash', 'child');
      await runner.run(descriptor, null, badSnapshot);
      expect(decode(selects[2]!)).toMatchObject({ status: 'unavailable', reason: 'sender_input_unavailable',
        inputReason: 'input_not_lossless_json', executionId: 'child', toolName: 'bash' });
      await copy.verifyOriginal();
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 20_000);
});
