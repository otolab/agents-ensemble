import { describe, expect, it } from 'vitest';
import { extractJudgeVerdict, extractJudgeVerdictDetailed } from './verdict.js';

const valid = { risk_level: 'low', user_authorization: 'unknown', outcome: 'allow', rationale: 'Low risk' };
describe('extractJudgeVerdict', () => {
  it.each([
    ['x'.repeat(65537), 'too_large'],
    ['', 'extraction'],
    ['{', 'extraction'],
    [`${JSON.stringify(valid)} ${JSON.stringify(valid)}`, 'extraction'],
    ['{bad}', 'json_or_duplicate'],
    ['{"outcome":1,"outcome":2}', 'json_or_duplicate'],
    ['{}', 'schema'],
    [JSON.stringify({ ...valid, risk_level: 'high' }), 'risk_conflict'],
    [JSON.stringify({ ...valid, risk_level: 'high', extra: 1 }), 'schema'],
    [`{bad} ${JSON.stringify(valid)}`, 'json_or_duplicate'],
    [`{bad}${'x'.repeat(65537)}`, 'too_large'],
  ] as const)('classifies the first existing failure as %s / %s', (text, failure) => {
    expect(extractJudgeVerdictDetailed(text)).toEqual({ failure });
    expect(extractJudgeVerdict(text)).toBeUndefined();
  });
  it('returns the same valid verdict from both APIs', () => {
    expect(extractJudgeVerdictDetailed(JSON.stringify(valid))).toEqual({ verdict: valid });
    expect(extractJudgeVerdict(JSON.stringify(valid))).toEqual(valid);
  });
  it('extracts a fenced object and preserves the structured decision', () => {
    expect(extractJudgeVerdict(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``)).toEqual(valid);
  });
  it.each(['high', 'critical'])('does not accept allow for %s', (risk_level) => {
    expect(extractJudgeVerdict(JSON.stringify({ ...valid, risk_level }))).toBeUndefined();
  });
  it('accepts model-classified exception outcomes without parsing rationale', () => {
    expect(extractJudgeVerdict(JSON.stringify({ ...valid, outcome: 'defer' }))?.outcome).toBe('defer');
    expect(extractJudgeVerdict(JSON.stringify({ ...valid, outcome: 'deny' }))?.outcome).toBe('deny');
  });
  it.each([
    '', '{bad}', '{}', `${JSON.stringify(valid)} ${JSON.stringify(valid)}`,
    JSON.stringify({ ...valid, risk_level: ['low'] }),
    JSON.stringify({ ...valid, extra: true }),
    JSON.stringify({ ...valid, rationale: '' }),
    '{"risk_level":"low","user_authorization":"unknown","outcome":"deny","outcome":"allow","rationale":"x"}',
    '{"risk_level":"low","user_authorization":"unknown","outcome":"deny","\\u006futcome":"allow","rationale":"x"}',
  ])('rejects invalid or ambiguous output', (output) => {
    expect(extractJudgeVerdict(output)).toBeUndefined();
  });
});
