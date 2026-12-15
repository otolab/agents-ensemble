import { describe, expect, it } from 'vitest';
import { extractJudgeVerdict, extractJudgeVerdictDetailed } from './verdict.js';

const valid = { risk_level: 'low', user_authorization: 'unknown', rationale: 'Routine read.', outcome: 'allow' };
describe('extractJudgeVerdict', () => {
  it.each([
    ['x'.repeat(65537), 'too_large'],
    ['', 'extraction'],
    ['{', 'extraction'],
    [`${JSON.stringify(valid)} ${JSON.stringify(valid)}`, 'extraction'],
    ['{bad}', 'json_or_duplicate'],
    ['{"outcome":1,"outcome":2}', 'json_or_duplicate'],
    ['{}', 'schema'],
    [JSON.stringify({ ...valid, rationale: null }), 'schema'],
    [JSON.stringify({ ...valid, extra: 1 }), 'schema'],
    [`{bad} ${JSON.stringify(valid)}`, 'json_or_duplicate'],
    [`{bad}${'x'.repeat(65537)}`, 'too_large'],
  ] as const)('classifies the first failure as %s / %s', (text, failure) => {
    expect(extractJudgeVerdictDetailed(text)).toEqual({ failure });
    expect(extractJudgeVerdict(text)).toBeUndefined();
  });
  it('returns the same verdict from both APIs and accepts a fence', () => {
    expect(extractJudgeVerdictDetailed(JSON.stringify(valid))).toEqual({ verdict: valid });
    expect(extractJudgeVerdict(JSON.stringify(valid))).toEqual(valid);
    expect(extractJudgeVerdict(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``)).toEqual(valid);
  });
  it.each(['low', 'medium', 'high', 'critical', 'unknown'])('accepts every model outcome for risk %s', (risk_level) => {
    for (const user_authorization of ['high', 'medium', 'low', 'unknown']) {
      for (const outcome of ['allow', 'defer', 'deny']) {
        const verdict = { ...valid, risk_level, user_authorization, outcome };
        expect(extractJudgeVerdict(JSON.stringify(verdict))).toEqual(verdict);
      }
    }
  });
  it('counts Unicode code points and preserves the rationale without truncation', () => {
    const rationale = '😀'.repeat(512);
    expect(extractJudgeVerdict(JSON.stringify({ ...valid, rationale }))?.rationale).toBe(rationale);
    expect(extractJudgeVerdictDetailed(JSON.stringify({ ...valid, rationale: rationale + 'x' }))).toEqual({ failure: 'schema' });
  });
  it.each([
    '', '{bad}', '{}', `${JSON.stringify(valid)} ${JSON.stringify(valid)}`,
    JSON.stringify({ ...valid, risk_level: ['low'] }),
    JSON.stringify({ ...valid, user_authorization: 'invalid' }),
    JSON.stringify({ ...valid, outcome: 'invalid' }),
    JSON.stringify({ ...valid, extra: true }),
    JSON.stringify({ ...valid, rationale: '' }),
    JSON.stringify({ ...valid, rationale: ' \n\t ' }),
    JSON.stringify({ ...valid, rationale: 1 }),
    JSON.stringify({ risk_level: 'low', user_authorization: 'high', outcome: 'deny' }),
    '{"risk_level":"low","user_authorization":"unknown","rationale":"Reason","outcome":"deny","outcome":"allow"}',
    '{"risk_level":"low","user_authorization":"unknown","rationale":"Reason","outcome":"deny","\\u006futcome":"allow"}',
  ])('rejects invalid or ambiguous output', (output) => {
    expect(extractJudgeVerdict(output)).toBeUndefined();
  });
});
