export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type Authorization = 'high' | 'medium' | 'low' | 'unknown';
export type Outcome = 'allow' | 'deny' | 'defer';

export interface JudgeVerdict {
  risk_level: RiskLevel;
  user_authorization: Authorization;
  outcome: Outcome;
  rationale: string;
}

// JSON.parse accepts duplicate keys and silently keeps the last value. Do not
// turn a contradictory model response into an authorization decision.
function hasDuplicateTopLevelKeys(json: string): boolean {
  const keys = new Set<string>();
  let depth = 0;
  for (let i = 0; i < json.length; i++) {
    const char = json[i];
    if (char === '{' || char === '[') { depth++; continue; }
    if (char === '}' || char === ']') { depth--; continue; }
    if (char !== '"') continue;
    const start = i;
    for (i++; i < json.length; i++) {
      if (json[i] === '\\') { i++; continue; }
      if (json[i] === '"') break;
    }
    if (depth !== 1) continue;
    let next = i + 1;
    while (/\s/.test(json[next] ?? '') && next < json.length) next++;
    if (json[next] !== ':') continue;
    const key: string = JSON.parse(json.slice(start, i + 1));
    if (keys.has(key)) return true;
    keys.add(key);
  }
  return false;
}

export type VerdictFailure = 'too_large' | 'extraction' | 'json_or_duplicate' | 'schema' | 'risk_conflict';
export type VerdictExtraction = { verdict: JudgeVerdict } | { failure: VerdictFailure };

/** Extract and validate once, reporting only the first existing failure branch. */
export function extractJudgeVerdictDetailed(text: string): VerdictExtraction {
  if (text.length > 64 * 1024) return { failure: 'too_large' };
  const objects: unknown[] = [];
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (depth === 0) {
      if (char === '{') { start = i; depth = 1; quoted = false; escaped = false; }
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      try {
        const json = text.slice(start, i + 1);
        if (hasDuplicateTopLevelKeys(json)) return { failure: 'json_or_duplicate' };
        objects.push(JSON.parse(json));
      } catch { return { failure: 'json_or_duplicate' }; }
    }
  }
  if (depth !== 0 || objects.length !== 1) return { failure: 'extraction' };
  const value = objects[0];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { failure: 'schema' };
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(',');
  if (keys !== 'outcome,rationale,risk_level,user_authorization') return { failure: 'schema' };
  if (typeof record.risk_level !== 'string' || !['low', 'medium', 'high', 'critical'].includes(record.risk_level)) return { failure: 'schema' };
  if (typeof record.user_authorization !== 'string' || !['high', 'medium', 'low', 'unknown'].includes(record.user_authorization)) return { failure: 'schema' };
  if (typeof record.outcome !== 'string' || !['allow', 'deny', 'defer'].includes(record.outcome)) return { failure: 'schema' };
  if (typeof record.rationale !== 'string' || !record.rationale.trim() || record.rationale.length > 4096) return { failure: 'schema' };
  const verdict = record as unknown as JudgeVerdict;
  if ((verdict.risk_level === 'high' || verdict.risk_level === 'critical') && verdict.outcome === 'allow') return { failure: 'risk_conflict' };
  return { verdict };
}

/** Extract exactly one JSON object, tolerating a surrounding Markdown fence. */
export function extractJudgeVerdict(text: string): JudgeVerdict | undefined {
  const result = extractJudgeVerdictDetailed(text);
  return 'verdict' in result ? result.verdict : undefined;
}
