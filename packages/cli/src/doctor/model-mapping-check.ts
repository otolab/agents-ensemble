import { escapeTerminalControlCharacters, type EnsembleConfig } from '@agents-ensemble/core';

export interface AcpModelMappingDetails {
  source: 'merged_config';
  selection: 'profile_not_loaded';
  fallback: 'default_mapping' | 'preset_default';
  skippedReason?: 'not_configured';
  mappings: Array<{ tag: string; key: string; model: string | null }>;
  unreferencedModels: Array<{ key: string; model: string }>;
}

/** Config model names are user-controlled; never echo common credential forms. */
export function displayModelReference(value: string): string {
  const redacted = value
    .replace(/\b(?:github_pat_[A-Za-z0-9_]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[A-Z0-9]{16})\b/giu, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=?/giu, 'Bearer [redacted]')
    .replace(/\b(api[\s_-]*key|access[\s_-]*token|refresh[\s_-]*token|auth[\s_-]*token|token|credential|password|secret)\s*(?::|=|\bis\b)\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu, '$1: [redacted]');
  return escapeTerminalControlCharacters(redacted);
}

/** Inspect config references, not a worker's profile selection or provider catalog. */
export function checkAcpModelMappings(config: EnsembleConfig): {
  status: 'ok' | 'fail' | 'skipped';
  summary: string;
  action?: string;
  details: AcpModelMappingDetails;
} {
  const tags = config.acp.tags ?? {};
  const models = config.acp.models ?? {};
  const used = new Set<string>();
  const mappings = Object.entries(tags).map(([tag, key]) => {
    used.add(key);
    const entry = Object.hasOwn(models, key) ? models[key] : undefined;
    return {
      tag: displayModelReference(tag),
      key: displayModelReference(key),
      model: entry === undefined ? null : displayModelReference(typeof entry === 'string' ? entry : entry.model),
    };
  });
  const unreferencedModels = Object.entries(models)
    .filter(([key]) => !used.has(key))
    .map(([key, entry]) => ({ key: displayModelReference(key), model: displayModelReference(typeof entry === 'string' ? entry : entry.model) }));
  const fallback = Object.hasOwn(tags, 'default') ? 'default_mapping' : 'preset_default';
  const missing = mappings.some(({ model }) => model === null);
  const rows = [
    ...mappings.map(({ tag, key, model }) => `${tag} → ${key} → ${model ?? '(参照先なし)'}`),
    ...unreferencedModels.map(({ key, model }) => `(未参照) ${key} → ${model}`),
  ];
  const details: AcpModelMappingDetails = {
    source: 'merged_config',
    selection: 'profile_not_loaded',
    fallback,
    ...(rows.length ? {} : { skippedReason: 'not_configured' as const }),
    mappings,
    unreferencedModels,
  };
  return {
    status: missing ? 'fail' : rows.length ? 'ok' : 'skipped',
    summary: `ACP model mapping（merged config）: ${rows.length ? rows.join('、') : '設定なし'}。profile 未読のため worker の選択は未確認。未対応 tag は ${fallback === 'default_mapping' ? 'default mapping' : 'preset native default'} に委譲。外部 runtime のモデル存在・認証は未確認。`,
    ...(missing ? { action: 'acp.tags の参照先が acp.models に存在するよう設定してください。' } : {}),
    details,
  };
}
