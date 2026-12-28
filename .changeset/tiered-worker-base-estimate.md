---
"@agents-ensemble/cli": patch
"@agents-ensemble/core": patch
---

tier付きモデルの worker コストをベース単価で推定し、TUI に `*` を付けて表示する。tier 単価は適用せず、cache write があるラウンドは引き続き推定しない。
