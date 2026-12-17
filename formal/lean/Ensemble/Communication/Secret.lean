/-! # secret の受け渡し口の外形の置き場

secret の受け渡し口は、サブコマンドと並ぶ Ensemble の通信入口である。現在の実装では
`ensemble secret exec` が一時 Unix socket で待ち受け、`ensemble secret push` が
値を渡す。これは実装の参照例であり、詳細を契約として定めるものではない。
通信口の仮定・保証の文面と具体的な型は未記述。 -/
