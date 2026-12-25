import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ビルド済み CLI を実際に起動し、パース層での `--config` の位置解釈を固定する。
vi.setConfig({ testTimeout: 30_000 });

const cliEntry = fileURLToPath(new URL('../dist/index.js', import.meta.url));

describe('ensemble --config の位置解釈（CLI パース層）', () => {
  let root: string;
  let userRoot: string;
  let altConfig: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ensemble-top-config-cli-'));
    userRoot = join(root, 'user');
    await mkdir(userRoot, { recursive: true });
    altConfig = join(root, 'config.personal.yaml');
    await writeFile(
      altConfig,
      'config:\n  loadProjectConfig: false\nconductor:\n  backend: pi\n',
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    return spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ENSEMBLE_USER_ROOT: userRoot,
        HOME: userRoot,
      },
    });
  }

  it('session scheduling-stats のサブコマンド位置 --config は operator-agent 用として解決される', () => {
    const missing = join(root, 'missing-operator-config.yaml');
    const result = run('session', 'scheduling-stats', '--config', missing);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Operator-agent config not found');
    expect(result.stderr).toContain(missing);
  });

  it('session scheduling-stats ではトップレベル --config は無視される', () => {
    const result = run(
      '--config',
      join(root, 'missing-top-level.yaml'),
      'session',
      'scheduling-stats',
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('profiles: []');
  });

  // クリーン環境では代替 config に認証・モデル情報が無いため doctor check 自体は
  // exitCode 1（fail チェックあり）になりうる。ここで固定するのは終了コードではなく
  // 「代替 config が解決されたこと」なので、出力内容で判定し、終了コードは 0/1 の範囲で受ける。
  // doctor check が設定された !command を実際に実行するため（#1390）、
  // 実 agentDir の command 解決時間分を含めて余裕を持たせる。
  it('ensemble 側ではトップレベル形と従来形の両方で代替 config が解決される', { timeout: 180_000 }, () => {
    for (const args of [
      ['--config', altConfig, 'doctor', 'check', '--json'],
      ['doctor', 'check', '--config', altConfig, '--json'],
      ['doctor', '--config', altConfig, 'check', '--json'],
    ]) {
      const result = run(...args);
      expect(result.stderr).not.toContain("unknown option '--config'");
      expect([0, 1]).toContain(result.status);
      expect(result.stdout).toContain('"projectConfigEnabled": false');
    }
  });

  it('doctor check では両位置の --config のうちサブコマンド位置が優先される', () => {
    const otherAlt = join(root, 'config.other.yaml');
    // 事前に書く必要があるため、このテストでは同期的にファイルを作り直す。
    return writeFile(
      otherAlt,
      'config:\n  loadProjectConfig: true\nconductor:\n  backend: pi\n',
    ).then(() => {
      const result = run(
        '--config',
        altConfig,
        'doctor',
        'check',
        '--config',
        otherAlt,
        '--json',
      );
      expect(result.stderr).not.toContain("unknown option '--config'");
      expect([0, 1]).toContain(result.status);
      expect(result.stdout).toContain('"projectConfigEnabled": true');
    });
  });
});
