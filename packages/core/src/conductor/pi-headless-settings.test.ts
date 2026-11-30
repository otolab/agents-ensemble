import { describe, expect, it } from 'vitest';
import {
  getPiHeadlessSettingsManagerOverrides,
  getPiSkillsDiscoverySettingsOverrides,
  getUnknownPiCompactionModelOverrideKeys,
  PI_HEADLESS_SETTING_DEFINITIONS,
} from './pi-headless-settings.js';

describe('Pi headless settings contract', () => {
  it('keeps the settings-manager channel limited to compaction and branch summary', () => {
    expect(
      PI_HEADLESS_SETTING_DEFINITIONS.filter(
        (definition) => definition.channel === 'settings-manager-override',
      ).map((definition) => definition.key),
    ).toEqual(['compaction', 'branchSummary']);
  });

  it('filters unsupported keys before crossing the Pi SDK settings boundary', () => {
    expect(
      getPiHeadlessSettingsManagerOverrides({
        compaction: {
          enabled: false,
          reserveTokens: 1_000,
          unsupportedNestedKey: 'ignored',
          modelOverrides: {
            'provider/model': {
              keepRecentTokens: 2_000,
              unsupportedNestedKey: 'ignored',
            },
          },
        },
        branchSummary: {
          reserveTokens: 3_000,
          skipPrompt: true,
          unsupportedNestedKey: 'ignored',
        },
        retry: { enabled: true },
        sessionDir: '/tmp/ignored',
        unknownFutureSetting: true,
      }),
    ).toEqual({
      compaction: {
        enabled: false,
        reserveTokens: 1_000,
        modelOverrides: {
          'provider/model': { keepRecentTokens: 2_000 },
        },
      },
      branchSummary: { reserveTokens: 3_000, skipPrompt: true },
    });
  });

  it('matches compaction overrides against exact known provider/id model keys', () => {
    expect(
      getUnknownPiCompactionModelOverrideKeys(
        {
          compaction: {
            modelOverrides: {
              'anthropic/claude-sonnet': { reserveTokens: 10_000 },
              'local/review-model': { keepRecentTokens: 5_000 },
              'claude-sonnet': { reserveTokens: 20_000 },
              'local/missing-model': { reserveTokens: 30_000 },
            },
          },
        },
        [
          { provider: 'anthropic', id: 'claude-sonnet' },
          { provider: 'local', id: 'review-model' },
        ],
      ),
    ).toEqual(['claude-sonnet', 'local/missing-model']);
  });

  it('maps settings.skills into SettingsManager overrides for Pi discovery', () => {
    expect(
      getPiSkillsDiscoverySettingsOverrides({
        skills: ['.claude/skills', '../.cursor/skills'],
      }),
    ).toEqual({
      skills: ['.claude/skills', '../.cursor/skills'],
    });
    expect(getPiSkillsDiscoverySettingsOverrides({ skills: [1, 'ok'] })).toEqual({
      skills: ['ok'],
    });
  });
});
