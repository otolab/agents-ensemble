---
'@agents-ensemble/core': minor
'@agents-ensemble/cli': minor
---

`--config` を ensemble 本体のトップレベルオプションとして新設し、従来のサブコマンド位置とも両対応にした。`doctor` / `doctor check` / `auth` 系 / `models` 系 / `setup` でも代替 config を読取解決できるよう配線を統一し、両位置に指定がある場合はサブコマンド位置を優先する。`doctor` と `setup` の書込先は標準 user config のままで、`operator-agent` 系の `--config` の意味は変えていない。
