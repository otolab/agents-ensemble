import { describe, expect, it } from 'vitest';
import { ENSEMBLE_DEFAULT_ACP_CLI_ENV } from '../acp/resolve-acp-spawn.js';
import { DEFAULT_ENSEMBLE_CONFIG } from './defaults.js';
import {
  CONDUCTOR_MODEL_ID_ENV,
  CONDUCTOR_REASONING_ENV,
  CONDUCTOR_VERBOSE_ENV,
  ENSEMBLE_DEFAULT_PROFILE_ENV,
  FORCE_HYPERLINK_ENV,
  resolveBooleanSetting,
  resolveConductorBackendSetting,
  resolveConductorPiResourcePaths,
  resolveConductorModelSetting,
  resolveConductorReasoningSetting,
  resolveConductorVerboseSetting,
  resolveDefaultAcpPresetSetting,
  resolveForceHyperlinkSetting,
  resolveGitHubMonitorDebounceMs,
  resolveGitHubMonitorEnabled,
  resolveNumberSetting,
  resolveProfileDefaultRef,
  resolveSessionMaxTurns,
  resolveSessionPostLoopWait,
  resolveSessionWorktreeMode,
  resolveStringSetting,
  TUI_LAYOUT_ENV,
  resolveTuiLayoutSetting,
} from './resolve-settings.js';
import type { EnsembleConfig } from './types.js';

const projectConfig: EnsembleConfig = {
  ...DEFAULT_ENSEMBLE_CONFIG,
  profile: { default: 'project-profile' },
  conductor: { model: 'project-model', verbose: true },
  acp: { defaultPreset: 'claude' },
  session: {
    worktree: 'in_repo',
    lazyWorkers: false,
    maxTurns: { tty: 3, nonTty: 7 },
    postLoop: { wait: false },
  },
  github: {
    ...DEFAULT_ENSEMBLE_CONFIG.github,
    monitor: {
      ...DEFAULT_ENSEMBLE_CONFIG.github.monitor,
      enabled: false,
      debounceMs: 12_000,
    },
  },
};

describe('resolveStringSetting', () => {
  it('follows CLI > env > config > default', () => {
    expect(
      resolveStringSetting({
        cli: 'cli',
        env: 'env',
        config: 'config',
        defaultValue: 'default',
      }),
    ).toBe('cli');
    expect(
      resolveStringSetting({
        env: 'env',
        config: 'config',
        defaultValue: 'default',
      }),
    ).toBe('env');
    expect(
      resolveStringSetting({
        config: 'config',
        defaultValue: 'default',
      }),
    ).toBe('config');
    expect(resolveStringSetting({ defaultValue: 'default' })).toBe('default');
  });

  it('treats empty strings as unset', () => {
    expect(
      resolveStringSetting({
        cli: '   ',
        env: 'env',
      }),
    ).toBe('env');
  });
});

describe('resolveBooleanSetting', () => {
  it('follows CLI > env > config > default', () => {
    expect(
      resolveBooleanSetting({
        cli: false,
        env: true,
        config: true,
        defaultValue: true,
      }),
    ).toBe(false);
    expect(
      resolveBooleanSetting({
        env: false,
        config: true,
        defaultValue: true,
      }),
    ).toBe(false);
    expect(
      resolveBooleanSetting({
        config: false,
        defaultValue: true,
      }),
    ).toBe(false);
    expect(resolveBooleanSetting({ defaultValue: true })).toBe(true);
  });
});

describe('resolveNumberSetting', () => {
  it('follows CLI > env > config > default', () => {
    expect(
      resolveNumberSetting({
        cli: 1,
        env: 2,
        config: 3,
        defaultValue: 4,
      }),
    ).toBe(1);
    expect(
      resolveNumberSetting({
        env: 2,
        config: 3,
        defaultValue: 4,
      }),
    ).toBe(2);
    expect(
      resolveNumberSetting({
        config: 3,
        defaultValue: 4,
      }),
    ).toBe(3);
    expect(resolveNumberSetting({ defaultValue: 4 })).toBe(4);
  });
});

describe('resolveProfileDefaultRef', () => {
  it('prefers CLI over env and config', () => {
    expect(
      resolveProfileDefaultRef({
        cliProfile: 'cli-profile',
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-profile' },
        config: projectConfig,
      }),
    ).toBe('cli-profile');
  });

  it('prefers env over config when CLI is omitted', () => {
    expect(
      resolveProfileDefaultRef({
        env: { [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'env-profile' },
        config: projectConfig,
      }),
    ).toBe('env-profile');
  });

  it('uses config when env is unset', () => {
    expect(
      resolveProfileDefaultRef({
        config: projectConfig,
      }),
    ).toBe('project-profile');
  });
});

describe('resolveConductorModelSetting', () => {
  it('prefers CLI over env and config', () => {
    process.env[CONDUCTOR_MODEL_ID_ENV] = 'env-model';
    expect(
      resolveConductorModelSetting({
        cliModel: 'cli-model',
        env: process.env,
        config: projectConfig,
      }),
    ).toBe('cli-model');
    delete process.env[CONDUCTOR_MODEL_ID_ENV];
  });

  it('prefers env over config when CLI is omitted', () => {
    process.env[CONDUCTOR_MODEL_ID_ENV] = 'env-model';
    expect(
      resolveConductorModelSetting({
        env: process.env,
        config: projectConfig,
      }),
    ).toBe('env-model');
    delete process.env[CONDUCTOR_MODEL_ID_ENV];
  });

  it('normalizes auto from env', () => {
    process.env[CONDUCTOR_MODEL_ID_ENV] = 'auto';
    expect(resolveConductorModelSetting({ env: process.env })).toBe('default');
    delete process.env[CONDUCTOR_MODEL_ID_ENV];
  });
});

describe('resolveConductorReasoningSetting', () => {
  const config: EnsembleConfig = {
    ...projectConfig,
    conductor: { ...projectConfig.conductor, reasoning: 'config-level' },
  };

  it('follows CLI > env > config without adding a default', () => {
    expect(
      resolveConductorReasoningSetting({
        cliReasoning: 'cli-level',
        env: { [CONDUCTOR_REASONING_ENV]: 'env-level' },
        config,
      }),
    ).toBe('cli-level');
    expect(
      resolveConductorReasoningSetting({
        env: { [CONDUCTOR_REASONING_ENV]: 'env-level' },
        config,
      }),
    ).toBe('env-level');
    expect(resolveConductorReasoningSetting({ config })).toBe('config-level');
    expect(resolveConductorReasoningSetting({ config: projectConfig })).toBeUndefined();
  });

  it('treats blank CLI and environment values as unset, like conductor.model', () => {
    expect(
      resolveConductorReasoningSetting({
        cliReasoning: '  ',
        env: { [CONDUCTOR_REASONING_ENV]: ' env-level ' },
        config,
      }),
    ).toBe('env-level');
    expect(
      resolveConductorReasoningSetting({
        env: { [CONDUCTOR_REASONING_ENV]: '  ' },
        config,
      }),
    ).toBe('config-level');
  });
});

describe('resolveConductorVerboseSetting', () => {
  it('follows CLI > env > config > false', () => {
    expect(
      resolveConductorVerboseSetting({
        cliVerbose: false,
        env: { [CONDUCTOR_VERBOSE_ENV]: 'true' } as NodeJS.ProcessEnv,
        config: projectConfig,
      }),
    ).toBe(false);
    expect(
      resolveConductorVerboseSetting({
        env: { [CONDUCTOR_VERBOSE_ENV]: '0' } as NodeJS.ProcessEnv,
        config: projectConfig,
      }),
    ).toBe(false);
    expect(
      resolveConductorVerboseSetting({
        config: { ...projectConfig, conductor: { model: 'default' } },
      }),
    ).toBe(false);
  });

  it('accepts common boolean environment spellings', () => {
    expect(
      resolveConductorVerboseSetting({
        env: { [CONDUCTOR_VERBOSE_ENV]: 'on' } as NodeJS.ProcessEnv,
      }),
    ).toBe(true);
    expect(
      resolveConductorVerboseSetting({
        env: { [CONDUCTOR_VERBOSE_ENV]: 'off' } as NodeJS.ProcessEnv,
      }),
    ).toBe(false);
  });
});

describe('resolveConductorBackendSetting', () => {
  it('prefers profile over merged config', () => {
    expect(
      resolveConductorBackendSetting({
        profile: { conductor: { backend: 'pi' } },
        config: {
          ...projectConfig,
          conductor: { model: 'default', backend: 'cursor' },
        },
      }),
    ).toBe('pi');
  });

  it('uses config when profile backend is omitted', () => {
    expect(
      resolveConductorBackendSetting({
        profile: { conductor: {} },
        config: {
          ...projectConfig,
          conductor: { model: 'default', backend: 'pi' },
        },
      }),
    ).toBe('pi');
  });

  it('defaults to Pi when both profile and config omit backend', () => {
    expect(
      resolveConductorBackendSetting({
        profile: { conductor: {} },
        config: { ...projectConfig, conductor: { model: 'default' } },
      }),
    ).toBe('pi');
  });
});

describe('resolveConductorPiResourcePaths', () => {
  it('anchors relative overrides at repoRoot and preserves absolute paths', () => {
    expect(
      resolveConductorPiResourcePaths({
        repoRoot: '/repo',
        env: {},
        config: {
          ...projectConfig,
          conductor: {
            model: 'default',
            pi: { agentDir: '/user/pi', projectDir: '.custom/pi' },
          },
        },
      }),
    ).toEqual({
      agentDir: '/user/pi',
      projectDir: '/repo/.custom/pi',
    });
  });

  it('defaults the project root to repoRoot/.ensemble/pi', () => {
    expect(
      resolveConductorPiResourcePaths({
        repoRoot: '/repo',
        config: projectConfig,
        env: {},
      }),
    ).toEqual({ projectDir: '/repo/.ensemble/pi' });
  });

  it('uses PI_CODING_AGENT_DIR when no conductor.pi.agentDir is configured', () => {
    expect(
      resolveConductorPiResourcePaths({
        repoRoot: '/repo',
        config: projectConfig,
        env: { PI_CODING_AGENT_DIR: '/user/pi-agent' },
      }),
    ).toEqual({
      agentDir: '/user/pi-agent',
      projectDir: '/repo/.ensemble/pi',
    });
  });

  it('prefers conductor.pi.agentDir over PI_CODING_AGENT_DIR', () => {
    expect(
      resolveConductorPiResourcePaths({
        repoRoot: '/repo',
        config: {
          ...projectConfig,
          conductor: {
            ...projectConfig.conductor,
            pi: { agentDir: '/configured/pi-agent' },
          },
        },
        env: { PI_CODING_AGENT_DIR: '/environment/pi-agent' },
      }),
    ).toEqual({
      agentDir: '/configured/pi-agent',
      projectDir: '/repo/.ensemble/pi',
    });
  });

  it('expands tilde paths against HOME, matching the Pi SDK', () => {
    expect(
      resolveConductorPiResourcePaths({
        repoRoot: '/repo',
        config: {
          ...projectConfig,
          conductor: {
            ...projectConfig.conductor,
            pi: { agentDir: '~/pi-agent', projectDir: '~/project-pi' },
          },
        },
        env: { HOME: '/isolated-home' },
      }),
    ).toEqual({
      agentDir: '/isolated-home/pi-agent',
      projectDir: '/isolated-home/project-pi',
    });
  });
});

describe('resolveDefaultAcpPresetSetting', () => {
  it('prefers env over config when CLI is omitted', () => {
    expect(
      resolveDefaultAcpPresetSetting({
        env: { [ENSEMBLE_DEFAULT_ACP_CLI_ENV]: 'codex' },
        config: projectConfig,
      }),
    ).toBe('codex');
  });
});

describe('resolveSessionWorktreeMode', () => {
  it('uses config when CLI is omitted', () => {
    expect(
      resolveSessionWorktreeMode({
        config: projectConfig,
      }),
    ).toBe('in_repo');
  });
});

describe('resolveSessionMaxTurns', () => {
  it('prefers CLI flags over config defaults', () => {
    expect(
      resolveSessionMaxTurns({
        interactive: false,
        cliNoMaxTurns: true,
        config: projectConfig,
      }),
    ).toBe(0);
    expect(
      resolveSessionMaxTurns({
        interactive: false,
        cliMaxTurns: 10,
        config: projectConfig,
      }),
    ).toBe(10);
  });

  it('uses config tty/nonTty when CLI is omitted', () => {
    expect(
      resolveSessionMaxTurns({
        interactive: true,
        config: projectConfig,
      }),
    ).toBe(3);
    expect(
      resolveSessionMaxTurns({
        interactive: false,
        config: projectConfig,
      }),
    ).toBe(7);
  });

  it('falls back to code defaults when config is absent', () => {
    expect(resolveSessionMaxTurns({ interactive: true })).toBe(0);
    expect(resolveSessionMaxTurns({ interactive: false })).toBe(5);
  });
});

describe('resolveSessionPostLoopWait', () => {
  it('disables wait when --no-wait is set', () => {
    expect(
      resolveSessionPostLoopWait({
        cliNoWait: true,
        config: projectConfig,
      }),
    ).toBe(false);
  });

  it('uses config when CLI is omitted', () => {
    expect(resolveSessionPostLoopWait({ config: projectConfig })).toBe(false);
  });
});

describe('resolveGitHubMonitorEnabled', () => {
  it('disables when CLI --no-github-monitor is set', () => {
    expect(
      resolveGitHubMonitorEnabled({
        cliDisabled: true,
        config: {
          ...projectConfig,
          github: {
            ...projectConfig.github,
            monitor: { ...projectConfig.github.monitor, enabled: true },
          },
        },
      }),
    ).toBe(false);
  });

  it('uses config when CLI is omitted', () => {
    expect(resolveGitHubMonitorEnabled({ config: projectConfig })).toBe(false);
  });
});

describe('resolveGitHubMonitorDebounceMs', () => {
  it('prefers CLI over config', () => {
    expect(
      resolveGitHubMonitorDebounceMs({
        cliDebounceMs: 1_000,
        config: projectConfig,
      }),
    ).toBe(1_000);
    expect(resolveGitHubMonitorDebounceMs({ config: projectConfig })).toBe(12_000);
  });
});

describe('backward compatibility without config', () => {
  it('keeps env-only behavior for profile, model, and acp preset', () => {
    const env = {
      [ENSEMBLE_DEFAULT_PROFILE_ENV]: 'legacy-profile',
      [CONDUCTOR_MODEL_ID_ENV]: 'legacy-model',
      [ENSEMBLE_DEFAULT_ACP_CLI_ENV]: 'pi',
    } as NodeJS.ProcessEnv;

    expect(resolveProfileDefaultRef({ env })).toBe('legacy-profile');
    expect(resolveConductorModelSetting({ env })).toBe('legacy-model');
    expect(resolveDefaultAcpPresetSetting({ env })).toBe('pi');
  });
});

describe('resolveTuiLayoutSetting', () => {
  it('defaults to stream and honors an explicit pane config', () => {
    expect(resolveTuiLayoutSetting({ env: {} })).toBe('stream');
    expect(
      resolveTuiLayoutSetting({
        config: {
          ...projectConfig,
          tui: { layout: 'pane', forceHyperlink: 'auto' },
        },
      }),
    ).toBe('pane');
  });

  it('prefers env over config', () => {
    expect(
      resolveTuiLayoutSetting({
        env: { [TUI_LAYOUT_ENV]: 'pane' } as NodeJS.ProcessEnv,
        config: { ...projectConfig, tui: { layout: 'stream', forceHyperlink: 'auto' } },
      }),
    ).toBe('pane');
    expect(
      resolveTuiLayoutSetting({
        env: { [TUI_LAYOUT_ENV]: 'stream' } as NodeJS.ProcessEnv,
        config: projectConfig,
      }),
    ).toBe('stream');
  });

  it('uses config when env is omitted and treats unknown env values as pane', () => {
    expect(
      resolveTuiLayoutSetting({
        config: { ...projectConfig, tui: { layout: 'stream', forceHyperlink: 'auto' } },
      }),
    ).toBe('stream');
    expect(
      resolveTuiLayoutSetting({
        env: { [TUI_LAYOUT_ENV]: 'unknown' } as NodeJS.ProcessEnv,
      }),
    ).toBe('pane');
  });
});

describe('resolveForceHyperlinkSetting', () => {
  it('prefers env over config', () => {
    expect(
      resolveForceHyperlinkSetting({
        env: { [FORCE_HYPERLINK_ENV]: '0' } as NodeJS.ProcessEnv,
        config: { ...projectConfig, tui: { layout: 'pane', forceHyperlink: 'on' } },
      }),
    ).toBe('off');
    expect(
      resolveForceHyperlinkSetting({
        env: { [FORCE_HYPERLINK_ENV]: '1' } as NodeJS.ProcessEnv,
        config: projectConfig,
      }),
    ).toBe('on');
  });

  it('uses config when env is omitted and defaults to auto', () => {
    expect(
      resolveForceHyperlinkSetting({
        config: { ...projectConfig, tui: { layout: 'pane', forceHyperlink: 'on' } },
      }),
    ).toBe('on');
    expect(resolveForceHyperlinkSetting({})).toBe('auto');
  });
});
