import type { AuthContext } from '@earendil-works/pi-ai';

/** Names read by Pi 1.11's config-value templates; commands are opaque. */
export function piConfigEnvNames(values: readonly string[]): string[] {
  const names = new Set<string>();
  for (const value of values) {
    if (value.startsWith('!')) continue;
    let index = 0;
    while (index < value.length) {
      const dollar = value.indexOf('$', index);
      if (dollar < 0) break;
      const next = value[dollar + 1];
      if (next === '$' || next === '!') { index = dollar + 2; continue; }
      if (next === '{') {
        const end = value.indexOf('}', dollar + 2);
        if (end < 0) { index = dollar + 1; continue; }
        const name = value.slice(dollar + 2, end);
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) names.add(name);
        index = end + 1;
        continue;
      }
      const name = value.slice(dollar + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0];
      if (name) names.add(name);
      index = dollar + 1 + (name?.length ?? 0);
    }
  }
  return [...names];
}

/** Gather only referenced env values; never resolve or execute commands. */
export async function piConfigContextEnv(
  values: readonly string[],
  context: Pick<AuthContext, 'env'>,
  explicit?: Readonly<Record<string, string>>,
): Promise<Record<string, string> | undefined> {
  const result: Record<string, string> = { ...explicit };
  for (const name of piConfigEnvNames(values)) {
    if (result[name] !== undefined) continue;
    const value = await context.env(name);
    if (value !== undefined) result[name] = value;
  }
  return Object.keys(result).length ? result : undefined;
}
