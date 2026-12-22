import { describe, expect, it, vi } from 'vitest';
import type { SessionLogEvent } from '../conductor/session/events/session-log-event.js';
import { formatPermissionSummaryForOperator } from '../permission/format-permission-summary-for-operator.js';

type Warning = Extract<SessionLogEvent, { type: 'harness.warning' }>;
type Permission = Extract<SessionLogEvent, { type: 'permission.pending' }>;

describe('representation lower-model trial', () => {
  it('observes registration and resolution through the module exports', async () => {
    // A separate module instance prevents the default registry from leaking to other tests.
    vi.resetModules();
    const {
      createSessionLogRepresentation,
      registerSessionLogRenderer,
      renderSessionLogEvent,
      sessionLogRepresentation,
    } = await import('./index.js');

    const warningA: Warning = { type: 'harness.warning', message: 'disk-A' };
    const warningB: Warning = { type: 'harness.warning', message: 'disk-B' };
    const permissionA: Permission = {
      type: 'permission.pending', workerLabel: 'implementer',
      permission: {
        id: 'perm-3', workerId: 'worker-uuid', createdAt: 0,
        request: { toolName: 'Shell', raw: { input: { command: 'pnpm test' } } },
      },
    };
    const permissionB: Permission = {
      type: 'permission.pending', workerLabel: 'reviewer',
      permission: {
        id: 'perm-4', workerId: 'worker-2', createdAt: 0,
        request: { toolName: 'Shell', raw: { input: { command: 'git status' } } },
      },
    };

    let currentEvent: SessionLogEvent | undefined;
    let calls: Array<{ renderer: string; event: Warning; sameObject: boolean }> = [];
    const callback = (renderer: 'A' | 'B' | 'none' | 'empty') => (event: Warning) => {
      calls.push({ renderer, event, sameObject: event === currentEvent });
      if (renderer === 'none') return undefined;
      if (renderer === 'empty') return '';
      return `${renderer}:${event.message}`;
    };
    const observations: Array<{
      id: string; output: string | null;
      calls: Array<{ renderer: string; event: Warning; sameObject: boolean }>;
    }> = [];
    const probe = (id: string, event: SessionLogEvent, render: () => string | undefined) => {
      currentEvent = event;
      calls = [];
      const output = render();
      observations.push({ id, output: output === undefined ? null : output, calls });
    };

    const a = createSessionLogRepresentation();
    const b = createSessionLogRepresentation();
    probe('a-absent-warning', warningA, () => a.render(warningA));
    probe('a-absent-permission', permissionA, () => a.render(permissionA));
    probe('default-absent-warning', warningA, () => renderSessionLogEvent(warningA));
    probe('default-permission-p1', permissionA, () => renderSessionLogEvent(permissionA));
    probe('default-permission-p2', permissionB, () => renderSessionLogEvent(permissionB));
    const directFormatter = [permissionA, permissionB].map((event) =>
      formatPermissionSummaryForOperator(event.permission, { workerLabel: event.workerLabel }),
    );

    a.register('harness.warning', callback('A'));
    probe('a-alpha-a', warningA, () => a.render(warningA));
    probe('a-alpha-b', warningB, () => a.render(warningB));
    probe('a-alpha-other', permissionA, () => a.render(permissionA));
    probe('b-empty-after-a', warningA, () => b.render(warningA));
    a.register('harness.warning', callback('B'));
    probe('a-replaced-b', warningA, () => a.render(warningA));
    registerSessionLogRenderer('harness.warning', callback('A'));
    probe('default-wrapper-warning', warningA, () => renderSessionLogEvent(warningA));
    probe('default-instance-warning', warningB, () => sessionLogRepresentation.render(warningB));
    probe('b-empty-after-default', warningA, () => b.render(warningA));
    probe('a-unaffected-by-default', warningA, () => a.render(warningA));
    b.register('harness.warning', callback('A'));
    probe('b-registered-alpha', warningB, () => b.render(warningB));
    probe('a-unaffected-by-b', warningB, () => a.render(warningB));
    a.register('harness.warning', callback('none'));
    probe('a-callback-undefined', warningA, () => a.render(warningA));
    a.register('harness.warning', callback('empty'));
    probe('a-callback-empty', warningA, () => a.render(warningA));

    // The two formatter results are external responses, not Lean-generated strings.
    console.info('REPRESENTATION_TRIAL=' + JSON.stringify({ observations, directFormatter }));
    expect(observations.map(({ id, output }) => [id, output])).toEqual([
      ['a-absent-warning', null], ['a-absent-permission', null],
      ['default-absent-warning', null],
      ['default-permission-p1', directFormatter[0]], ['default-permission-p2', directFormatter[1]],
      ['a-alpha-a', 'A:disk-A'], ['a-alpha-b', 'A:disk-B'], ['a-alpha-other', null],
      ['b-empty-after-a', null], ['a-replaced-b', 'B:disk-A'],
      ['default-wrapper-warning', 'A:disk-A'], ['default-instance-warning', 'A:disk-B'],
      ['b-empty-after-default', null], ['a-unaffected-by-default', 'B:disk-A'],
      ['b-registered-alpha', 'A:disk-B'], ['a-unaffected-by-b', 'B:disk-B'],
      ['a-callback-undefined', null], ['a-callback-empty', ''],
    ]);
    // The built-in callback is not instrumented: [] here does not mean it was not called.
    expect(observations.map(({ id, calls: actual }) => [id, actual.map((call) => call.renderer)])).toEqual([
      ['a-absent-warning', []], ['a-absent-permission', []], ['default-absent-warning', []],
      ['default-permission-p1', []], ['default-permission-p2', []],
      ['a-alpha-a', ['A']], ['a-alpha-b', ['A']], ['a-alpha-other', []],
      ['b-empty-after-a', []], ['a-replaced-b', ['B']],
      ['default-wrapper-warning', ['A']], ['default-instance-warning', ['A']],
      ['b-empty-after-default', []], ['a-unaffected-by-default', ['B']],
      ['b-registered-alpha', ['A']], ['a-unaffected-by-b', ['B']],
      ['a-callback-undefined', ['none']], ['a-callback-empty', ['empty']],
    ]);
    expect(observations.flatMap(({ calls: actual }) => actual).every((call) => call.sameObject)).toBe(true);
    vi.resetModules();
  });
});
