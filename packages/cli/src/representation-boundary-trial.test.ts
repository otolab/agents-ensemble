import { describe, expect, it, vi } from 'vitest';
import type { SessionLogEvent } from '@agents-ensemble/core';

describe('representation and CLI boundary trial', () => {
  it('observes the existing CLI paths separately from the registry model', async () => {
    // Only this isolated module instance is mutated; no renderer registration leaks to other files.
    vi.resetModules();
    const { registerSessionLogRenderer, renderSessionLogEvent } = await import('@agents-ensemble/core');
    const { formatHarnessLogBody } = await import('./session-log-lines.js');
    const { createHarnessSink } = await import('./session-sinks.js');
    const warning = { type: 'harness.warning', message: 'disk-A' } satisfies SessionLogEvent;
    const permission = {
      type: 'permission.pending', workerLabel: 'implementer',
      permission: {
        id: 'perm-3', workerId: 'worker-uuid', createdAt: 0,
        request: { toolName: 'Shell', raw: { input: { command: 'pnpm test' } } },
      },
    } satisfies SessionLogEvent;
    let warningCalls = 0;
    registerSessionLogRenderer('harness.warning', (event) => {
      warningCalls += 1;
      return `registered:${event.message}`;
    });
    const registryWarning = renderSessionLogEvent(warning);
    const registryWarningCalls = warningCalls;
    warningCalls = 0;
    const warningBody = formatHarnessLogBody(warning);
    const warningLines: string[] = [];
    createHarnessSink({ writeStderr: (line) => warningLines.push(line) })(warning);
    const cliWarningCalls = warningCalls;

    let permissionCalls = 0;
    let permissionSameObject = true;
    registerSessionLogRenderer('permission.pending', (event) => {
      permissionCalls += 1;
      permissionSameObject &&= event === permission;
      return undefined;
    });
    const undefinedBody = formatHarnessLogBody(permission);
    const undefinedLines: string[] = [];
    createHarnessSink({ writeStderr: (line) => undefinedLines.push(line) })(permission);
    const undefinedCalls = permissionCalls;
    permissionCalls = 0;
    registerSessionLogRenderer('permission.pending', (event) => {
      permissionCalls += 1;
      permissionSameObject &&= event === permission;
      return '';
    });
    const emptyBody = formatHarnessLogBody(permission);
    const emptyLines: string[] = [];
    createHarnessSink({ writeStderr: (line) => emptyLines.push(line) })(permission);
    const result = {
      warning: { registryWarning, registryWarningCalls, warningBody, warningLines, cliWarningCalls },
      permissionUndefined: {
        body: undefinedBody === undefined ? null : undefinedBody,
        lines: undefinedLines, calls: undefinedCalls,
      },
      permissionEmpty: { body: emptyBody, lines: emptyLines, calls: permissionCalls },
      permissionSameObject,
    };
    console.info('REPRESENTATION_CLI_BOUNDARY=' + JSON.stringify(result));
    expect(result).toEqual({
      warning: {
        registryWarning: 'registered:disk-A', registryWarningCalls: 1,
        warningBody: 'warning: disk-A', warningLines: ['[harness] warning: disk-A'], cliWarningCalls: 0,
      },
      permissionUndefined: { body: null, lines: [], calls: 2 },
      permissionEmpty: { body: '', lines: [], calls: 2 },
      permissionSameObject: true,
    });
    vi.resetModules();
  });
});
