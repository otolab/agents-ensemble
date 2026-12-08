import { DEFAULT_ENSEMBLE_CONFIG } from '@agents-ensemble/core';
import { describe, expect, it } from 'vitest';
import { checkAcpModelMappings } from './model-mapping-check.js';

describe('ACP model mapping inspection', () => {
  it('distinguishes absent mappings from a verified reference graph and unknown worker selection', () => {
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    expect(checkAcpModelMappings(config)).toMatchObject({
      status: 'skipped',
      details: { selection: 'profile_not_loaded', fallback: 'preset_default', skippedReason: 'not_configured' },
    });
    config.acp.tags = { default: 'standard', high: 'fast' };
    config.acp.models = { standard: 'auto', fast: { model: 'vendor/id', reasoning: 'high' }, spare: 'spare-model' };
    expect(checkAcpModelMappings(config)).toMatchObject({
      status: 'ok',
      details: {
        source: 'merged_config',
        selection: 'profile_not_loaded',
        fallback: 'default_mapping',
        mappings: [
          { tag: 'default', key: 'standard', model: 'auto' },
          { tag: 'high', key: 'fast', model: 'vendor/id' },
        ],
        unreferencedModels: [{ key: 'spare', model: 'spare-model' }],
      },
    });
    expect(checkAcpModelMappings(config).summary).toContain('profile 未読');
  });

  it('checks own catalog entries, not inherited properties, and preserves valid rows on failure', () => {
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.acp.tags = { high: 'toString', low: 'present' };
    config.acp.models = { present: 'worker-model' };
    expect(checkAcpModelMappings(config)).toMatchObject({
      status: 'fail',
      details: {
        fallback: 'preset_default',
        mappings: [
          { tag: 'high', key: 'toString', model: null },
          { tag: 'low', key: 'present', model: 'worker-model' },
        ],
      },
    });
  });

  it('redacts credential-shaped strings and escapes control characters in JSON details as well as summary', () => {
    const config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
    config.acp.tags = { '\u001b[31mhigh': 'secret=hidden' };
    config.acp.models = { 'secret=hidden': 'sk-abcdefghijklmnop123456' };
    const output = JSON.stringify(checkAcpModelMappings(config));
    expect(output).not.toContain('secret=hidden');
    expect(output).not.toContain('sk-abcdefghijklmnop123456');
    expect(checkAcpModelMappings(config).details.mappings[0]?.tag).not.toContain('\u001b');
    expect(output).toContain('[redacted]');
  });
});
