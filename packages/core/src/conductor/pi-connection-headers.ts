/** Merge configured headers into Pi's request headers, ignoring name case. */
export function mergePiConnectionHeaders(
  headers: Record<string, string | null>,
  configured: Record<string, string>,
): Record<string, string | null> {
  for (const [name, value] of Object.entries(configured)) {
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
    }
    Object.defineProperty(headers, name, { value, enumerable: true, configurable: true, writable: true });
  }
  return headers;
}
