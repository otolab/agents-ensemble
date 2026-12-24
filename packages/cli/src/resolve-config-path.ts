/**
 * 共通オプション `--config` の解決規則。
 *
 * トップレベル (`ensemble --config X <command>`) とサブコマンド位置
 * (`ensemble <command> --config X`) の両方に指定がある場合は、
 * サブコマンド位置を優先する。トップレベルは省略時の既定として扱う。
 */
export function resolveEffectiveConfigPath(
  subcommandConfig: string | undefined,
  topLevelConfig: string | undefined,
): string | undefined {
  return subcommandConfig ?? topLevelConfig;
}

export interface ConfigPathCommandOptions {
  config?: string;
  configPath?: string;
}

/**
 * Commander の options（`--config` を保持）に、解決済みの `configPath` を
 * 付けた新しい options を返す。既に `configPath` が明示されている場合は
 * そちらを優先し、CLI オプションでは上書きしない。
 */
export function withEffectiveConfigPath<T extends ConfigPathCommandOptions>(
  options: T,
  topLevelConfig: string | undefined,
): T & { configPath?: string } {
  const configPath =
    options.configPath ??
    resolveEffectiveConfigPath(options.config, topLevelConfig);
  return {
    ...options,
    ...(configPath !== undefined ? { configPath } : {}),
  };
}
