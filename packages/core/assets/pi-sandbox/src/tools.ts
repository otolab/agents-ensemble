import {
	constants,
	access as fsAccess,
	mkdir as fsMkdir,
	readFile as fsReadFile,
	writeFile as fsWriteFile,
} from "node:fs/promises";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
// Namespace import used only for the version-gate probe (createPowerShellToolDefinition is an export that exists only on pi ≥1.0.0):
// pi is ESM, so a static named import of an export an old host does not have fails hard at **link time**; a property read is at worst undefined.
import * as piHost from "@earendil-works/pi-coding-agent";
import {
	type AgentToolResult,
	type BashOperations,
	createBashToolDefinition,
	createEditToolDefinition,
	createWriteToolDefinition,
	type EditOperations,
	type ExtensionContext,
	type ToolDefinition,
	type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { createSandboxBashOps, type SpawnFn } from "./bash-ops";
import {
	getSandboxConfig,
	readProjectTrusted,
	type SandboxConfig,
} from "./config";
import { configuredWritableRoots } from "./configured-roots";
import {
	type DenialRecord,
	getDenialLedger,
	operationFingerprint,
} from "./denial-ledger";
import { escalationAppliedMarker, escalationIgnoredMarker } from "./escalation";
import {
	assertWriteAllowed,
	canonicalizeTarget,
	FenceDenialError,
	type FencePolicy,
} from "./fence";
import { gitWritableRoots } from "./git-root";
import { prepareWithoutLegacy, rejectLegacySandboxPermissions, withoutLegacySandboxPermissions } from "./legacy-arguments";
import { resolveGrantRequest } from "./grant-path";
import type { PermissionState } from "./permission";
import {
	canonicalPath,
	defaultTmpRoots,
	resolveEffectiveMode,
	type SandboxMode,
	writableRoots,
} from "./policy";
import { createSandboxPowerShellOps } from "./powershell-ops";
import { type RunnerHooks, selectRunner } from "./runners";
import { getWritableGrants } from "./writable-grants";

/**
 * Structural type of the host pwsh tool factory (pi ≥1.0.0 exports `createPowerShellToolDefinition(cwd, options)`).
 * This repo's pinned devDependency (0.80.2) does not have that export, so this file neither references its type nor statically name-imports it;
 * `ToolDefinition` itself exists on 0.80.2 and is safe to use as the return surface.
 */
type HostPowerShellToolDefinition = ToolDefinition<ToolDefinition["parameters"], unknown, unknown>;
type HostCreatePowerShellToolDefinition = (
	cwd: string,
	options?: { operations?: BashOperations },
) => HostPowerShellToolDefinition;

/**
 * Host probe (lazy + namespace + `typeof === "function"`): read the property once, and only when assembling on win32.
 * On an old host (<1.0.0, including this repo's devDependency 0.80.2) it is undefined—pi has no powershell
 * tool then, and the default is "do not register, do not error, do not block".
 */
function hostCreatePowerShellToolDefinition():
	| HostCreatePowerShellToolDefinition
	| undefined {
	const candidate = (piHost as unknown as Record<string, unknown>)
		.createPowerShellToolDefinition;
	return typeof candidate === "function"
		? (candidate as HostCreatePowerShellToolDefinition)
		: undefined;
}

/**
 * I2 fail-safe: if the host builder throws during **construction**, degrade to "no pwsh override" (undefined, the same path as an old host).
 * `createSandboxTools` must not throw because of this—pi would null out the whole extension, and bash/write/edit would then run unsandboxed
 * (fail-open, see I2 in index.ts). A builder throw during execute is a different matter: it affects only that one pwsh call,
 * and does not involve extension assembly.
 */
function buildHostPowerShellBase(
	builder: HostCreatePowerShellToolDefinition | undefined,
	cwd: string,
): HostPowerShellToolDefinition | undefined {
	if (builder === undefined) return undefined;
	try {
		return builder(cwd);
	} catch {
		return undefined;
	}
}

export interface SandboxToolDeps {
	cwd: string;
	/** For test injection; production defaults to getSandboxConfig(ctx.cwd) per call (C2). */
	getConfig?(): SandboxConfig;
	permission: PermissionState;
	hooks?: RunnerHooks;
	spawnFn?: SpawnFn;
	/** Pre-resolved runner injected by tests; production defaults to the selectRunner cache. */
	selected?: ReturnType<typeof selectRunner>;
	/** Host platform (default process.platform): decides whether the pwsh tool is registered and whether bash is marked inactive by default (win32),
	 *  and is passed through to shell ops—bash denial on win32 is implemented by the bash-ops guard (assertShellAllowed);
	 *  this file only delivers platform. */
	platform?: string;
	/** Test injection (testing.md "parameter injection"): replace the default createSandboxBashOps; production omits it. */
	_buildBashOps?: typeof createSandboxBashOps;
	/** Test injection (testing.md "parameter injection"): replace the host namespace probe result; production omits it.
	 *  It is needed because the host in this repo's devDependency (0.80.2) has no createPowerShellToolDefinition,
	 *  so the positive win32-registration path cannot be reached naturally in unit tests. The injected value uses the same `typeof === "function"` criterion as the probe;
	 *  a non-function (such as false) simulates "an old host with no such export"; undefined falls back to the real probe. */
	_hostCreatePowerShellToolDefinition?: unknown;
	/** Test injection (testing.md "parameter injection"): replace the default "/tmp" + os.tmpdir() tmp roots; production omits it. */
	_tmpRoots?: readonly string[];
}

const workspaceRootCache = new Map<string, string>();

/** C2 (spec §9): pi never chdirs, so the session cwd is reachable only via execute's ctx.cwd—
 *  the fence root is derived from it per call (module-level cache, shared in-process), and is no longer frozen to process.cwd() at activate time. */
function workspaceRootFor(rawCwd: string): string {
	let root = workspaceRootCache.get(rawCwd);
	if (root === undefined) {
		root = canonicalPath(rawCwd);
		workspaceRootCache.set(rawCwd, root);
	}
	return root;
}

/** Per-call config (C2): test injection wins; otherwise load lazily from the session cwd (getSandboxConfig caches on its own). */
function configForCall(
	deps: SandboxToolDeps,
	sessionCwd: string,
): SandboxConfig {
	return deps.getConfig?.() ?? getSandboxConfig(sessionCwd);
}

interface EscalationParams {
	/** JSON null = "do not escalate" (declared explicitly by the schema; a strict provider delivers it as-is). */
	sandbox_permissions?: string | null;
	justification?: string | null;
}

interface ToolCtxLike {
	cwd?: string;
	sessionManager?: { getSessionId(): string };
}

/** Defensive session-id read: missing, non-string, or a throw all count as "cannot route" (fail-closed). Shared by the parent and child sides. */
function readSessionId(ctx: ToolCtxLike): string | null {
	try {
		const sessionId = ctx.sessionManager?.getSessionId();
		return typeof sessionId === "string" && sessionId.trim().length > 0
			? sessionId.trim()
			: null;
	} catch {
		return null;
	}
}

/** Resolve the effective mode without supporting per-call escalation. */
export interface ResolvedCall {
	mode: SandboxMode;
	escalated: boolean;
	/** The denial-first gate ignored this call's escalation arguments: run at the effective mode; this is not an escalation. */
	ignoredEscalation: boolean;
}

export async function resolveCall(
	params: EscalationParams,
	ctx: ToolCtxLike,
	deps: SandboxToolDeps,
	_subject: "command" | "operation",
	_summary: () => string,
	_signal?: AbortSignal,
	_tool?: string,
): Promise<ResolvedCall> {
	rejectLegacySandboxPermissions(params);
	const config = configForCall(deps, ctx.cwd ?? deps.cwd);
	return { mode: resolveEffectiveMode(deps.permission.override, config.mode), escalated: false, ignoredEscalation: false };
}

/** Return the effective mode for callers that only need the mode. */
export async function resolveCallMode(
	params: EscalationParams,
	ctx: ToolCtxLike,
	deps: SandboxToolDeps,
	subject: "command" | "operation",
	summary: () => string,
	signal?: AbortSignal,
	tool?: string,
): Promise<SandboxMode> {
	return (await resolveCall(params, ctx, deps, subject, summary, signal, tool))
		.mode;
}

/**
 * Prompt budget (β′, cost per request is bounded):
 * - `tool.description` and the parameter schema enter the request **per tool** → the same sentence written into bash/write/edit is paid for 3 times;
 * - `promptGuidelines` enter the system prompt's rules, and pi dedupes by string (`buildRules`'s seen set) → paid for once.
 * So: a cross-tool rule stays as one sentence (ESCALATION_GUIDELINE plus this one SANDBOX_NOTE), and protocol detail always lives on the on-demand surface
 * (denial hint / validation error / post-approval marker).
 */
const SANDBOX_NOTE =
	"Sandbox: confined to the current mode; workspace-write allows the workspace and temporary directories. The legacy sandbox_permissions field is not supported.";

function escalationDescription(base: string): string {
	return [base, "", SANDBOX_NOTE].join("\n");
}

/** Append one on-demand line of feedback after approval (every other field is kept as-is). */
function withEscalationNote<T>(
	result: AgentToolResult<T>,
	mode: SandboxMode,
): AgentToolResult<T> {
	return {
		...result,
		content: [
			...result.content,
			{ type: "text", text: escalationAppliedMarker(mode) },
		],
	};
}

/** On-demand feedback appended when the denial-first gate ignores an escalation (every other field is kept as-is).
 *  Known boundary: it is delivered only with a successful result—a non-zero bash exit throws (pi's error path does not go through execute's return value),
 *  and in that case the model can still retry correctly from the escalation hint delivered with the error (the real denial was recorded, so the retry opens a dialog). */
function withIgnoredEscalationNote<T>(
	result: AgentToolResult<T>,
	mode: SandboxMode,
): AgentToolResult<T> {
	return {
		...result,
		content: [
			...result.content,
			{ type: "text", text: escalationIgnoredMarker(mode) },
		],
	};
}

const DIRECTORY_GRANT_GUIDELINE =
	"Sandbox-denied writes remain denied. Ask the operator about an appropriate configured writable root; do not work around the sandbox.";

const ESCALATION_GUIDELINE =
	"Unconfined retry and directory grants are unavailable in builtin workers. If the sandbox blocks necessary work, stop and explain rather than bypassing it.";

function sandboxGuidelines(base: readonly string[] | undefined): string[] {
	return [...(base ?? []), DIRECTORY_GRANT_GUIDELINE, ESCALATION_GUIDELINE];
}

function stripEscalation(params: Record<string, unknown>) {
	const { sandbox_permissions: _sp, justification: _just, ...rest } = params;
	return rest;
}

/** The fence moved to the ops layer (Ruling 14): pi's execute resolves with resolveToCwd and passes absolutePath to ops,
 *  and the fence checks that same string that will be written—constructively the same as the write, so a ~/ , @/ , or file:// parse disagreement cannot bypass it.
 *  readFile/access are reads and have no fence (every mode allows all reads). */
function createFencedWriteOps(
	policy: FencePolicy,
	onDenial?: (details: { path: string; message: string }) => void,
	filePath?: () => string | null,
): WriteOperations {
	const guard = (path: string, asDirectory = false): void => {
		try {
			assertWriteAllowed(path, policy, asDirectory);
		} catch (error) {
			if (error instanceof FenceDenialError)
				onDenial?.({ path, message: error.message });
			throw error;
		}
	};
	return {
		writeFile: async (path, content) => {
			guard(path);
			await fsWriteFile(path, content, "utf-8");
		},
		// pi's write mkdir's dirname(file) first. When that step is denied, the model and the reviewer must still see the file,
		// or "create the parent directory for the file" is treated as "change the directory itself" and denied.
		mkdir: async (dir) => {
			try {
				assertWriteAllowed(dir, policy, true);
			} catch (error) {
				if (!(error instanceof FenceDenialError)) throw error;
				const reported = filePath?.() ?? dir;
				const fileError =
					reported === dir
						? error
						: new FenceDenialError(
								reported,
								policy.mode,
								policy.customRunner === true,
								false,
							);
				onDenial?.({ path: reported, message: fileError.message });
				throw fileError;
			}
			await fsMkdir(dir, { recursive: true });
		},
	};
}

function createFencedEditOps(
	policy: FencePolicy,
	onDenial?: (details: { path: string; message: string }) => void,
): EditOperations {
	const guard = (path: string): void => {
		try {
			assertWriteAllowed(path, policy);
		} catch (error) {
			if (error instanceof FenceDenialError)
				onDenial?.({ path, message: error.message });
			throw error;
		}
	};
	return {
		readFile: (path) => fsReadFile(path),
		access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
		writeFile: async (path, content) => {
			guard(path);
			await fsWriteFile(path, content, "utf-8");
		},
	};
}

export function createSandboxTools(deps: SandboxToolDeps) {
	// Resolve the host platform once: the pwsh registration gate and the platform injected into shell ops share this value.
	const platform = deps.platform ?? process.platform;
	// Test injection wins; production defaults to the real createSandboxBashOps.
	const buildBashOps = deps._buildBashOps ?? createSandboxBashOps;
	// pwsh override (spec §4.8): assemble only on win32 and only when the host actually exports the factory; otherwise undefined.
	let createHostPowerShell: HostCreatePowerShellToolDefinition | undefined;
	if (platform === "win32") {
		const candidate =
			deps._hostCreatePowerShellToolDefinition ??
			hostCreatePowerShellToolDefinition();
		if (typeof candidate === "function")
			createHostPowerShell = candidate as HostCreatePowerShellToolDefinition;
	}
	// Ruling 15: the definition factory is the base—it brings promptSnippet/promptGuidelines,
	// execute's 5th argument ctx is correctly typed (ExtensionContext), and registration after the spread does not drop system-prompt metadata.
	const baseBash = createBashToolDefinition(deps.cwd);
	const baseWrite = createWriteToolDefinition(deps.cwd);
	const baseEdit = createEditToolDefinition(deps.cwd);
	// pwsh's base is used only for metadata (label/description/schema/prepareArguments); execute is replaced by the wrapper below;
	// as with bash, the builder reassembles confined ops for the current mode at execute time.
	// I2 fail-safe: a throw during construction degrades to "no pwsh override" and must never bubble out of createSandboxTools (the fail-open guard).
	const basePowerShell = buildHostPowerShellBase(
		createHostPowerShell,
		deps.cwd,
	);

	/** Configured and git roots apply only to workspace-write; turn grants also apply to read-only. */
	const extraRootsFor = (
		sessionId: string | null,
		mode: SandboxMode,
		sessionCwd: string,
		projectTrusted: boolean | null,
	): readonly string[] => {
		const config = configForCall(deps, sessionCwd);
		const gitRoots = mode === "workspace-write" && config.includeGitRoot
			? gitWritableRoots(sessionCwd) : [];
		const grants = sessionId === null ? [] : getWritableGrants().list(sessionId);
		return [
			...gitRoots,
			...configuredWritableRoots(config, mode, projectTrusted, platform),
			...grants,
		];
	};
	const rootContains = (root: string, path: string): boolean => {
		const rel = relative(platform === "win32" ? root.toLowerCase() : root, platform === "win32" ? path.toLowerCase() : path);
		return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
	};
	const resolveAgentDir = (): string => {
		const raw = process.env.PI_CODING_AGENT_DIR;
		if (!raw) throw new Error("agentDir is not configured");
		return realpathSync.native(raw);
	};
	const assertAgentDirOutsideRoots = (sessionCwd: string, sessionId: string | null, ctx: ExtensionContext): void => {
		try {
			const config = configForCall(deps, sessionCwd);
			const mode = resolveEffectiveMode(deps.permission.override, config.mode);
			const roots = writableRoots(mode, sessionCwd, deps._tmpRoots ?? defaultTmpRoots(), extraRootsFor(sessionId, mode, sessionCwd, readProjectTrusted(ctx)));
			const agentDir = resolveAgentDir();
			for (const root of roots) {
				if (rootContains(realpathSync.native(root), agentDir)) throw new Error("agentDir is inside a writable root");
			}
		} catch (error) {
			throw new Error(`sandbox: cannot protect Pi agentDir from writable roots (${error instanceof Error ? error.message : "unknown path"}); move agentDir outside workspace, Git metadata and temporary directories`);
		}
	};
	const recordDenial = (
		entry: Omit<DenialRecord, "recordedAt" | "writablePaths">,
		extraRoots: readonly string[],
	): void => {
		const paths = writableRoots(
			entry.sandboxMode,
			entry.workspace,
			deps._tmpRoots ?? defaultTmpRoots(),
			extraRoots,
		);
		getDenialLedger().record({
			...entry,
			writablePaths: paths,
			recordedAt: Date.now(),
		});
	};
	const backendName = (mode: SandboxMode, config: SandboxConfig): string => {
		if (mode === "danger-full-access") return "bypassed";
		if ((config.runnerCommand?.length ?? 0) > 0) return "custom";
		return (deps.selected ?? selectRunner(config.probeTimeoutMs, deps.hooks))
			.runner;
	};
	// Windows tool assembly (spec D3 third revision, confirmed against pi 1.0.0 source): on win32 bash must be "registered but unreachable by the model".
	// Two generations of lessons about the mechanism:
	//   (1) `defaultActive: false` is **ineffective** (falsified on a real machine): pi 1.0.0's _buildRuntime hardcodes the default active names as
	//      ["read","bash","edit","write"] (agent-session.js:2889-2893), and _refreshToolRegistry activates the same-named tool from the registry **by name**;
	//      the meaning of `defaultActive:false` is exactly "activate when named"
	//      (_isActivatedOnRegistration, types.d.ts:471-475)—the same-named bash this package registers still enters the active set.
	//   (2) The correct fix is `exposure: "hidden"`: _applyToolLoadout **drops** hidden when building the declared set
	//      (agent-session.js:1124), and _isDeclarable returns false for hidden → neither automatic activation nor activation by name
	//      (defaultTools / --tools / setActiveTools) takes effect; pi's docs: hidden = registered but unreachable.
	// It is also **never** acceptable to "not register bash on win32": an extension tool overrides the built-in definition by name (registry.set), and not registering would expose
	// pi's built-in unrestricted bash, so an explicit enable is fail-open. Registering plus hidden hides the name and keeps it unreachable by the model, with no fail-open path.
	// Off win32 the key is not set: bash must stay active by default (existing behavior unchanged).
	const bash = {
		...baseBash,
		...(platform === "win32" ? { exposure: "hidden" as const } : {}),
		label: `${baseBash.label} (sandboxed)`,
		description: escalationDescription(baseBash.description),
		promptGuidelines: sandboxGuidelines(baseBash.promptGuidelines),
		parameters: withoutLegacySandboxPermissions(baseBash.parameters as unknown as Record<string, unknown>) as ToolDefinition["parameters"],
		prepareArguments: prepareWithoutLegacy(baseBash.prepareArguments),
		async execute(
			toolCallId: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: unknown,
			ctx: ExtensionContext,
		) {
			const sessionCwd = (ctx as { cwd?: string }).cwd ?? deps.cwd;
			const workspaceRoot = workspaceRootFor(sessionCwd);
			const config = configForCall(deps, sessionCwd);
			const sessionId = readSessionId(ctx);
			assertAgentDirOutsideRoots(sessionCwd, sessionId, ctx);
			const { mode, escalated, ignoredEscalation } = await resolveCall(
				params as EscalationParams,
				ctx,
				deps,
				"command",
				() => String(params.command ?? ""),
				signal,
				"bash",
			);
			const extraRoots = extraRootsFor(sessionId, mode, sessionCwd, readProjectTrusted(ctx));
			// M3: when a custom runnerCommand is configured, skip chain probing (confine uses runnerCommand directly).
			const selected =
				mode === "danger-full-access" || (config.runnerCommand?.length ?? 0) > 0
					? undefined
					: (deps.selected ?? selectRunner(config.probeTimeoutMs, deps.hooks));
			// Keep the recorded operation independent from the mutable tool-call object.
			const operationParams = structuredClone(stripEscalation(params));
			const tool = createBashToolDefinition(sessionCwd, {
				operations: buildBashOps({
					mode,
					workspaceRoot,
					selected,
					platform,
					runnerCommand: config.runnerCommand,
					runnerFailureSignatures: config.runnerFailureSignatures,
					probeTimeoutMs: config.probeTimeoutMs,
					hooks: deps.hooks,
					spawnFn: deps.spawnFn,
					extraRoots,
					onDenial:
						sessionId === null
							? undefined
							: (details) =>
									recordDenial({
										sessionId,
										toolCallId,
										tool: "bash",
										fingerprint: operationFingerprint(operationParams),
										cwd: sessionCwd,
										workspace: workspaceRoot,
										sandboxMode: mode,
										backend: backendName(mode, config),
										target: String(operationParams.command ?? ""),
										exitCode: details.exitCode,
										stdout: details.stdout,
										stderr: details.stderr,
									}, extraRoots),
				}),
			});
			const result = await tool.execute(
				toolCallId,
				structuredClone(operationParams) as never,
				signal,
				onUpdate as never,
				ctx as never,
			);
			if (ignoredEscalation) return withIgnoredEscalationNote(result, mode);
			return escalated ? withEscalationNote(result, mode) : result;
		},
	};

	const write = {
		...baseWrite,
		label: `${baseWrite.label} (sandboxed)`,
		description: escalationDescription(baseWrite.description),
		promptGuidelines: sandboxGuidelines(baseWrite.promptGuidelines),
		parameters: withoutLegacySandboxPermissions(baseWrite.parameters as unknown as Record<string, unknown>) as ToolDefinition["parameters"],
		prepareArguments: prepareWithoutLegacy(baseWrite.prepareArguments),
		async execute(
			toolCallId: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: unknown,
			ctx: ExtensionContext,
		) {
			const sessionCwd = (ctx as { cwd?: string }).cwd ?? deps.cwd;
			const workspaceRoot = workspaceRootFor(sessionCwd);
			const sessionId = readSessionId(ctx);
			assertAgentDirOutsideRoots(sessionCwd, sessionId, ctx);
			const { mode, escalated, ignoredEscalation } = await resolveCall(
				params as EscalationParams,
				ctx,
				deps,
				"operation",
				() => String(params.path ?? ""),
				signal,
				"write",
			);
			const extraRoots = extraRootsFor(sessionId, mode, sessionCwd, readProjectTrusted(ctx));
			// Do not catch a fence denial: FenceDenialError is thrown from ops and rethrown as-is through pi's execute
			// (withFileMutationQueue does not swallow errors)—pi's agent loop turns it into an error result.
			const config = configForCall(deps, sessionCwd);
			const tool = createWriteToolDefinition(sessionCwd, {
				operations: createFencedWriteOps(
					{
						mode,
						workspaceRoot,
						_tmpRoots: deps._tmpRoots,
						extraRoots,
						customRunner: (config.runnerCommand?.length ?? 0) > 0,
					},
					sessionId === null
						? undefined
						: (details) =>
								recordDenial({
									sessionId,
									tool: "write",
									fingerprint: operationFingerprint(params),
									cwd: sessionCwd,
									workspace: workspaceRoot,
									sandboxMode: mode,
									backend: backendName(mode, config),
									target: details.path,
									error: details.message,
								}, extraRoots),
					() => {
						const raw = typeof params.path === "string" ? params.path : "";
						if (raw.trim().length === 0) return null;
						return resolveGrantRequest(raw, sessionCwd);
					},
				),
			});
			const result = await tool.execute(
				toolCallId,
				stripEscalation(params) as never,
				signal,
				onUpdate as never,
				ctx as never,
			);
			if (ignoredEscalation) return withIgnoredEscalationNote(result, mode);
			return escalated ? withEscalationNote(result, mode) : result;
		},
	};

	const edit = {
		...baseEdit,
		label: `${baseEdit.label} (sandboxed)`,
		description: escalationDescription(baseEdit.description),
		promptGuidelines: sandboxGuidelines(baseEdit.promptGuidelines),
		parameters: withoutLegacySandboxPermissions(baseEdit.parameters as unknown as Record<string, unknown>) as ToolDefinition["parameters"],
		prepareArguments: prepareWithoutLegacy(baseEdit.prepareArguments),
		async execute(
			toolCallId: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: unknown,
			ctx: ExtensionContext,
		) {
			const sessionCwd = (ctx as { cwd?: string }).cwd ?? deps.cwd;
			const workspaceRoot = workspaceRootFor(sessionCwd);
			const sessionId = readSessionId(ctx);
			assertAgentDirOutsideRoots(sessionCwd, sessionId, ctx);
			const { mode, escalated, ignoredEscalation } = await resolveCall(
				params as EscalationParams,
				ctx,
				deps,
				"operation",
				() => String(params.path ?? ""),
				signal,
				"edit",
			);
			const extraRoots = extraRootsFor(sessionId, mode, sessionCwd, readProjectTrusted(ctx));
			const config = configForCall(deps, sessionCwd);
			const tool = createEditToolDefinition(sessionCwd, {
				operations: createFencedEditOps(
					{
						mode,
						workspaceRoot,
						_tmpRoots: deps._tmpRoots,
						extraRoots,
						customRunner: (config.runnerCommand?.length ?? 0) > 0,
					},
					sessionId === null
						? undefined
						: (details) =>
								recordDenial({
									sessionId,
									tool: "edit",
									fingerprint: operationFingerprint(params),
									cwd: sessionCwd,
									workspace: workspaceRoot,
									sandboxMode: mode,
									backend: backendName(mode, config),
									target: details.path,
									error: details.message,
								}, extraRoots),
				),
			});
			const result = await tool.execute(
				toolCallId,
				stripEscalation(params) as never,
				signal,
				onUpdate as never,
				ctx as never,
			);
			if (ignoredEscalation) return withIgnoredEscalationNote(result, mode);
			return escalated ? withEscalationNote(result, mode) : result;
		},
	};

	const powershellBuilder = createHostPowerShell;
	const powershell =
		basePowerShell === undefined || powershellBuilder === undefined
			? undefined
			: {
					...basePowerShell,
					label: `${basePowerShell.label} (sandboxed)`,
					description: escalationDescription(basePowerShell.description),
					promptGuidelines: sandboxGuidelines(basePowerShell.promptGuidelines),
					parameters: withoutLegacySandboxPermissions(basePowerShell.parameters as unknown as Record<string, unknown>) as ToolDefinition["parameters"],
					prepareArguments: prepareWithoutLegacy(basePowerShell.prepareArguments),
					async execute(
						toolCallId: string,
						params: Record<string, unknown>,
						signal: AbortSignal | undefined,
						onUpdate: unknown,
						ctx: ExtensionContext,
					) {
						// The same path as bash: the same sessionCwd resolution, the same resolveCall (subject is command), the same ledger recording,
						// and the same prepareArguments / argument stripping and same-mode escalation marker.
						const sessionCwd = (ctx as { cwd?: string }).cwd ?? deps.cwd;
						const workspaceRoot = workspaceRootFor(sessionCwd);
						const config = configForCall(deps, sessionCwd);
						const sessionId = readSessionId(ctx);
						assertAgentDirOutsideRoots(sessionCwd, sessionId, ctx);
						const { mode, escalated, ignoredEscalation } = await resolveCall(
							params as EscalationParams,
							ctx,
							deps,
							"command",
							() => String(params.command ?? ""),
							signal,
							"powershell",
						);
						const extraRoots = extraRootsFor(sessionId, mode, sessionCwd, readProjectTrusted(ctx));
						const selected =
							mode === "danger-full-access" ||
							(config.runnerCommand?.length ?? 0) > 0
								? undefined
								: (deps.selected ??
									selectRunner(config.probeTimeoutMs, deps.hooks));
						const tool = powershellBuilder(sessionCwd, {
							operations: createSandboxPowerShellOps({
								mode,
								workspaceRoot,
								selected,
								platform,
								runnerCommand: config.runnerCommand,
								runnerFailureSignatures: config.runnerFailureSignatures,
								probeTimeoutMs: config.probeTimeoutMs,
								hooks: deps.hooks,
								spawnFn: deps.spawnFn,
								extraRoots,
								onDenial:
									sessionId === null
										? undefined
										: (details) =>
												recordDenial({
													sessionId,
													tool: "powershell",
													fingerprint: operationFingerprint(params),
													cwd: sessionCwd,
													workspace: workspaceRoot,
													sandboxMode: mode,
													backend: backendName(mode, config),
													target: String(params.command ?? ""),
													exitCode: details.exitCode,
													stdout: details.stdout,
													stderr: details.stderr,
												}, extraRoots),
							}),
						});
						const result = await tool.execute(
							toolCallId,
							stripEscalation(params) as never,
							signal,
							onUpdate as never,
							ctx as never,
						);
						if (ignoredEscalation)
							return withIgnoredEscalationNote(result, mode);
						return escalated ? withEscalationNote(result, mode) : result;
					},
				};

	return { bash, write, edit, powershell };
}
