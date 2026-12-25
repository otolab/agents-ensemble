import { describe, expect, it, vi } from 'vitest';
import { piConfigContextEnv, piConfigEnvNames } from './pi-config-env.js';

describe('Pi config env references', () => {
  it('handles templates, escaping, malformed references, duplicates and opaque commands', () => {
    expect(piConfigEnvNames([
      'prefix-$FIRST-${SECOND}:$FIRST:$$IGNORED:$!IGNORED',
      '${BAD-NAME}:$THIRD.more:$4BAD:${MISSING',
      '!echo $NOT_INSPECTED',
      '${_OK}:$unclosed${GOOD}',
    ])).toEqual(['FIRST', 'SECOND', 'THIRD', '_OK', 'unclosed', 'GOOD']);
  });

  it('uses explicit values before the auth context and ignores unresolved variables', async () => {
    const env = vi.fn(async (name: string) => ({ FIRST: 'context', SECOND: 'found' } as Record<string, string>)[name]);
    expect(await piConfigContextEnv(['$FIRST:${SECOND}:$MISSING', '!echo $COMMAND'], { env }, { FIRST: 'explicit', EXTRA: 'extra' })).toEqual({
      FIRST: 'explicit', EXTRA: 'extra', SECOND: 'found',
    });
    expect(env.mock.calls).toEqual([['SECOND'], ['MISSING']]);
  });

  it('returns undefined for no present env', async () => {
    expect(await piConfigContextEnv(['$ABSENT'], { env: async () => undefined })).toBeUndefined();
  });
});
