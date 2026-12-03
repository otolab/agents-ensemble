import { describe, expect, it } from 'vitest';
import { compile, obj, str } from '@earendil-works/pi-schema';
import { createBashToolDefinition, createEditToolDefinition, createWriteToolDefinition, createPowerShellToolDefinition } from '@earendil-works/pi-coding-agent';
import { prepareWithoutLegacy, rejectLegacySandboxPermissions, withoutLegacySandboxPermissions } from '../../assets/pi-sandbox/src/legacy-arguments';
import { createSandboxTools, resolveCall } from '../../assets/pi-sandbox/src/tools';
import { createPermissionState } from '../../assets/pi-sandbox/src/permission';

describe('prepared legacy sandbox argument rejection', () => {
  it.each([
    ['bash', createBashToolDefinition('/fixture').parameters, { command: 'true' }],
    ['write', createWriteToolDefinition('/fixture').parameters, { path: 'x', content: 'x' }],
    ['edit', createEditToolDefinition('/fixture').parameters, { path: 'x', edits: [{ oldText: 'a', newText: 'b' }] }],
    ['powershell', createPowerShellToolDefinition('/fixture').parameters, { command: 'true' }],
  ])('%s schema forbids the legacy field even when null', (_name, base, input) => {
    const schema = withoutLegacySandboxPermissions(base as Record<string, unknown>);
    const validator = compile(schema);
    expect(validator.check({ ...input, sandbox_permissions: 'danger-full-access' })).toBe(false);
    expect(validator.check({ ...input, sandbox_permissions: null })).toBe(false);
  });
  it('preserves base schema constraints and existing allOf clauses', () => {
    const base = { ...obj({ value: str() }, { open: false }), allOf: [{ required: ['value'] }] };
    const validator = compile(withoutLegacySandboxPermissions(base));
    expect(validator.check({ value: 'ok' })).toBe(true);
    expect(validator.check({ value: 'ok', other: 'unexpected' })).toBe(false);
    expect(validator.check({})).toBe(false);
  });
  it.each([null, undefined, 'danger-full-access', 'workspace-write'])('rejects the runtime field value %s before any normalization', (value) => {
    expect(() => rejectLegacySandboxPermissions({ command: 'true', sandbox_permissions: value })).toThrow();
    expect(() => prepareWithoutLegacy((input: unknown) => input)({ sandbox_permissions: value })).toThrow();
  });
  it('installs the guard on the actual sandbox tools and exposes no retry or grant', () => {
    const tools = createSandboxTools({ cwd: '/fixture', permission: createPermissionState() });
    expect(tools).not.toHaveProperty('retryBash');
    expect(tools).not.toHaveProperty('grantWrite');
    for (const tool of [tools.bash, tools.write, tools.edit]) {
      expect(() => tool.prepareArguments({ sandbox_permissions: null })).toThrow();
      expect(compile(tool.parameters).check({ sandbox_permissions: null })).toBe(false);
    }
  });
  it('rejects legacy fields even when execute is called without schema preparation', async () => {
    const deps = { cwd: '/fixture', permission: createPermissionState() };
    await expect(resolveCall({ sandbox_permissions: 'danger-full-access' }, { cwd: '/fixture' } as never,
      deps, 'command', () => 'true')).rejects.toThrow('sandbox_permissions');
  });
  it('keeps a host prepareArguments normalization and checks its output', () => {
    const prepare = prepareWithoutLegacy((input: unknown) => ({ ...(input as object), normalized: true }));
    expect(prepare({ path: 'x' })).toEqual({ path: 'x', normalized: true });
    expect(() => prepareWithoutLegacy(() => ({ sandbox_permissions: null }))({})).toThrow();
  });
});
