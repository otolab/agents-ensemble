import { describe, expect, it } from 'vitest';
import { extractJudgeVerdict } from './verdict.js';

const valid = { risk_level: 'low', user_authorization: 'unknown', outcome: 'allow', rationale: 'Low risk' };
describe('extractJudgeVerdict', () => {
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
