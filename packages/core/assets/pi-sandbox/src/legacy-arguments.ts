/** Reject the legacy per-call sandbox bypass, including direct execute calls. */
export function rejectLegacySandboxPermissions(input: unknown): void {
	if (input !== null && typeof input === "object" && "sandbox_permissions" in input)
		throw new Error("sandbox_permissions is not supported by builtin Pi workers; ask the operator to configure an appropriate sandbox scope");
}

/** Preserve the host's schema while explicitly forbidding the legacy property. */
export function withoutLegacySandboxPermissions<T extends Record<string, unknown>>(schema: T): T {
	const existing = Array.isArray(schema.allOf) ? schema.allOf : [];
	return { ...schema, allOf: [...existing, { not: { required: ["sandbox_permissions"] } }] };
}

/** Check raw input before the host's normalizer and again after it. */
export function prepareWithoutLegacy<T>(base?: (input: unknown) => T): (input: unknown) => T {
	return (input) => {
		rejectLegacySandboxPermissions(input);
		const prepared = base === undefined ? input as T : base(input);
		rejectLegacySandboxPermissions(prepared);
		return prepared;
	};
}
