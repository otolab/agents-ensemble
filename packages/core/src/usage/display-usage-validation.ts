/** Display-only validity, kept out of usage records and serialized summaries. */
export interface DisplayUsageValidity {
  input: boolean;
  output: boolean;
}

const validity = new WeakMap<object, DisplayUsageValidity>();

function validRequired(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Undefined optional cache counters are unreported; null and other values are invalid. */
export function validateDisplayUsage(input: {
  input: unknown;
  output: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
}): DisplayUsageValidity {
  return {
    input: validRequired(input.input)
      && (input.cacheRead === undefined || validRequired(input.cacheRead))
      && (input.cacheWrite === undefined || validRequired(input.cacheWrite)),
    output: validRequired(input.output),
  };
}

export function setDisplayUsageValidity(usage: object, value: DisplayUsageValidity): void {
  validity.set(usage, value);
}

export function getDisplayUsageValidity(usage: object): DisplayUsageValidity | undefined {
  return validity.get(usage);
}
