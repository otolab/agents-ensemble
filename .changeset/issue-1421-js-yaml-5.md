---
"@agents-ensemble/core": patch
"@agents-ensemble/cli": patch
---

js-yaml を 4.1.0 から 5.6.1 に更新しました。config・profile の YAML では merge key（`<<`）が展開されなくなるため、使っている場合は必要な値を明示的に書いてください。タグなしのタイムスタンプ形式の値は文字列として読み込まれ、複雑な mapping key や `!!set` などの明示タグは拒否される場合があります。詳しくは [設定の YAML 互換性](https://github.com/otolab/agents-ensemble/blob/main/docs/config.md#yaml-の互換性) を参照してください。
