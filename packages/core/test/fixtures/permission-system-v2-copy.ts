import { cp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';

// Test-only patch applied exclusively to a temporary permission-system copy.
// It is not a distributable sender or a change to the pinned dependency.
const snapshotSource = `
import { types as utilTypes } from "node:util";
export type FixtureSnapshot = {
  toolName: string; executionId: string;
  parent: { status: "root" | "unavailable" } | { status: "known"; executionId: string };
  input: { status: "available"; payload: string } | { status: "unavailable"; reason: "input_not_lossless_json" };
};

// Restrict the snapshot to the JSON data model. Reject omissions, coercions,
// accessors, holes, extra array properties, prototypes, cycles, and -0.
function jsonValue(value: unknown, ancestors: Set<object>): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object" || utilTypes.isProxy(value) || ancestors.has(value)) return false;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return false;
  if (Object.getOwnPropertySymbols(value).length) return false;
  // A prototype toJSON can transform data or invoke an accessor during
  // stringify; inspect descriptors without ever invoking such a getter.
  for (let p = proto; p !== null; p = Object.getPrototypeOf(p)) {
    if (Object.getOwnPropertyDescriptor(p, "toJSON")) return false;
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const names = Object.keys(descriptors);
  if (array) {
    const length = (value as unknown[]).length;
    if (names.length !== length + 1 || !names.includes("length")) return false;
    for (let i = 0; i < length; i++) {
      const d = descriptors[String(i)];
      if (!d || !d.enumerable || !("value" in d)) return false;
    }
  } else {
    for (const d of Object.values(descriptors)) if (!d.enumerable || !("value" in d)) return false;
  }
  ancestors.add(value);
  try {
    for (const [name, d] of Object.entries(descriptors)) {
      if (array && name === "length") continue;
      if (!("value" in d) || !jsonValue(d.value, ancestors)) return false;
    }
    return true;
  } finally { ancestors.delete(value); }
}

export function snapshotToolCall(event: unknown, toolName: string, executionId: string): FixtureSnapshot | undefined {
  if (!event || typeof event !== "object" || !toolName.trim() || !executionId.trim()) return undefined;
  if (utilTypes.isProxy(event)) return { toolName, executionId, parent: { status: "unavailable" },
    input: { status: "unavailable", reason: "input_not_lossless_json" } };
  const e = event as Record<string, unknown>;
  let parent: FixtureSnapshot["parent"] = { status: "unavailable" };
  try {
    // Pi 1.6.1's tool_call event omits parentToolCallId for a root call.
    // Never invoke a getter or let malformed metadata affect the gate.
    const d = Object.getOwnPropertyDescriptor(e, "parentToolCallId");
    if (!d || ("value" in d && d.value === undefined)) parent = { status: "root" };
    else if ("value" in d && typeof d.value === "string" && d.value.trim()) parent = { status: "known", executionId: d.value };
  } catch { /* Leave the parent unavailable. */ }
  let input: FixtureSnapshot["input"] = { status: "unavailable", reason: "input_not_lossless_json" };
  try {
    const d = Object.getOwnPropertyDescriptor(e, "input");
    const v = d && "value" in d ? d.value : undefined;
    if (v !== null && typeof v === "object" && !Array.isArray(v) && jsonValue(v, new Set())) {
      input = { status: "available", payload: JSON.stringify(v) };
    }
  } catch { /* Do not affect the permission decision. */ }
  return { toolName, executionId, parent, input };
}
`;

const patches = [
  { path: 'src/handlers/permission-gate-handler.ts', before: 'import type { GateRunner } from "#src/handlers/gates/runner";', after: 'import { snapshotToolCall } from "#src/handlers/gates/fixture-frame";\nimport type { GateRunner } from "#src/handlers/gates/runner";' },
  { path: 'src/handlers/permission-gate-handler.ts', before: '      toolCallId,\n      cwd: ctx.cwd,', after: '      toolCallId,\n      fixtureSnapshot: snapshotToolCall(event, toolName, toolCallId),\n      cwd: ctx.cwd,' },
  { path: 'src/handlers/gates/types.ts', before: '/** Outcome of a single permission gate evaluation. */', after: 'import type { FixtureSnapshot } from "./fixture-frame";\n\n/** Outcome of a single permission gate evaluation. */' },
  { path: 'src/handlers/gates/types.ts', before: '  toolCallId: string;\n  cwd: string;', after: '  toolCallId: string;\n  fixtureSnapshot?: FixtureSnapshot;\n  cwd: string;' },
  { path: 'src/handlers/gates/tool-call-gate-pipeline.ts', before: 'runner.run(gate, tcc.agentName)', after: 'runner.run(gate, tcc.agentName, tcc.fixtureSnapshot)' },
  { path: 'src/handlers/gates/runner.ts', before: 'import type { GateOutcome } from "./types";', after: 'import type { GateOutcome } from "./types";\nimport type { FixtureSnapshot } from "./fixture-frame";' },
  { path: 'src/handlers/gates/runner.ts', before: '  async run(gate: GateResult, agentName: string | null): Promise<GateOutcome> {', after: '  async run(gate: GateResult, agentName: string | null, fixtureSnapshot?: FixtureSnapshot): Promise<GateOutcome> {' },
  { path: 'src/handlers/gates/runner.ts', before: '    return this.runDescriptor(gate, agentName, requestId);', after: '    return this.runDescriptor(gate, agentName, requestId, fixtureSnapshot);' },
  { path: 'src/handlers/gates/runner.ts', before: '    requestId: string,\n  ): Promise<GateOutcome> {\n    // 1. Resolve permission state', after: '    requestId: string,\n    fixtureSnapshot?: FixtureSnapshot,\n  ): Promise<GateOutcome> {\n    // 1. Resolve permission state' },
  { path: 'src/handlers/gates/runner.ts', before: '          ...descriptor.promptDetails,\n          ...(descriptor.sessionApproval', after: '          ...descriptor.promptDetails,\n          ...(fixtureSnapshot ? { fixtureFrameJson: JSON.stringify({ version: 2, requestId, ...fixtureSnapshot }) } : {}),\n          ...(descriptor.sessionApproval' },
  { path: 'src/authority/permission-prompter.ts', before: 'export interface PromptPermissionDetails {\n', after: 'export interface PromptPermissionDetails {\n  fixtureFrameJson?: string;\n' },
  { path: 'src/authority/local-user-authorizer.ts', before: '  const options: RequestPermissionOptions = {\n', after: '  const options: RequestPermissionOptions = {\n    ...(details.fixtureFrameJson ? { fixtureFrameJson: details.fixtureFrameJson } : {}),\n' },
  { path: 'src/authority/permission-dialog.ts', before: 'export interface RequestPermissionOptions {\n', after: 'export interface RequestPermissionOptions {\n  fixtureFrameJson?: string;\n' },
  { path: 'src/authority/permission-dialog.ts', before: '  const selected = await ui.select(\n    `${title}\\n${message}`,', after: `  const display = \`\${title}\\n\${message}\`;
  const escaped = display.replaceAll("\\\\", "\\\\\\\\").replaceAll("@@ENS-", "\\\\@@ENS-");
  const bytes = options?.fixtureFrameJson ? Buffer.from(options.fixtureFrameJson, "utf8") : undefined;
  const framed = bytes ? \`\${escaped}\\n@@ENS-DATA@@\\n\${bytes.toString("base64")}\\n@@ENS-END v=2 bytes=\${bytes.length}@@\` : display;
  const selected = await ui.select(
    framed,` },
] as const;

export async function createPermissionSystemV2Copy(root: string): Promise<{ entry: string; verifyOriginal: () => Promise<void> }> {
  const require = createRequire(import.meta.url);
  const original = dirname(dirname(require.resolve('@gotgenes/pi-permission-system')));
  await cp(join(original, 'src'), join(root, 'src'), { recursive: true, dereference: true });
  await cp(join(original, 'package.json'), join(root, 'package.json'));
  await symlink(resolve(original, '../..'), join(root, 'node_modules'), 'dir');
  const originals = new Map<string, string>();
  for (const patch of patches) {
    const sourcePath = join(original, patch.path);
    const path = join(root, patch.path);
    if (!(await realpath(path)).startsWith(`${await realpath(root)}${sep}`)) throw new Error('copy escaped fixture root');
    if (!originals.has(patch.path)) originals.set(patch.path, await readFile(sourcePath, 'utf8'));
    const source = await readFile(path, 'utf8');
    if (source.split(patch.before).length !== 2) throw new Error(`patch anchor changed: ${patch.path}`);
    await writeFile(path, source.replace(patch.before, patch.after));
  }
  await writeFile(join(root, 'src/handlers/gates/fixture-frame.ts'), snapshotSource);
  // Check the entry declared by the actual pinned manifest rather than guessing.
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { pi: { extensions: string[] } };
  const declared = resolve(root, pkg.pi.extensions[0]!);
  if (!declared.startsWith(`${resolve(root)}${sep}`)) throw new Error('invalid copied extension entry');
  return { entry: declared, verifyOriginal: async () => {
    for (const [path, contents] of originals) {
      if (await readFile(join(original, path), 'utf8') !== contents) throw new Error(`original dependency changed: ${path}`);
    }
  } };
}
