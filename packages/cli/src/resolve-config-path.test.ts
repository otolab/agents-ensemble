import { describe, expect, it } from 'vitest';
import {
  resolveEffectiveConfigPath,
  withEffectiveConfigPath,
} from './resolve-config-path.js';

describe('resolveEffectiveConfigPath', () => {
  it('top-level --config だけを指定した場合はその値を使う', () => {
    expect(resolveEffectiveConfigPath(undefined, 'top.yaml')).toBe('top.yaml');
  });

  it('サブコマンド位置の --config だけを指定した場合はその値を使う（従来形の維持）', () => {
    expect(resolveEffectiveConfigPath('sub.yaml', undefined)).toBe('sub.yaml');
  });

  it('両方に指定がある場合はサブコマンド位置を優先する', () => {
    expect(resolveEffectiveConfigPath('sub.yaml', 'top.yaml')).toBe('sub.yaml');
  });

  it('どちらも無い場合は undefined のまま（標準 user config）', () => {
    expect(resolveEffectiveConfigPath(undefined, undefined)).toBeUndefined();
  });
});

describe('withEffectiveConfigPath', () => {
  it('解決値を configPath として寄せ、元の --config は残す', () => {
    expect(withEffectiveConfigPath({ config: 'sub.yaml' }, 'top.yaml')).toEqual({
      config: 'sub.yaml',
      configPath: 'sub.yaml',
    });
  });

  it('明示済みの configPath は CLI オプションで上書きしない', () => {
    expect(
      withEffectiveConfigPath({ configPath: 'explicit.yaml' }, 'top.yaml'),
    ).toEqual({ configPath: 'explicit.yaml' });
  });

  it('どちらも無ければ configPath を付けない', () => {
    expect(withEffectiveConfigPath({}, undefined)).toEqual({});
  });
});
