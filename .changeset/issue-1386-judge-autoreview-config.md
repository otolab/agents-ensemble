---
'@agents-ensemble/core': minor
'@agents-ensemble/cli': minor
---

judgeの独自configを `acp.pi.autoReview`（user層固定）へ統一し、builtin worker起動時にenv注入してextension用 `config.json` より優先する。未設定時は従来の `config.json` フォールバックを維持し、不正な `acp.pi.autoReview` は警告＋defer（本体起動は止めない）。
