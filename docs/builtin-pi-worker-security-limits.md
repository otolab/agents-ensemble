# builtin Pi worker の sandbox の限界

builtin Pi worker は、通常の bash などを既定で OS sandbox 内で実行することを目的とします。これは秘密の完全な保護やネットワーク隔離を保証する仕組みではありません。必要に応じて外側の実行環境でも制限してください。

- 既定の `workspace-write` は workspace、Git metadata、共有 temporary directory などの書き込みを許します。既存の設定ファイルは書き換えません。**この builtin 最小版では、operator による明示設定でも `danger-full-access` と custom runner は採用しません。** 設定時には警告し、`/permission` でも `danger-full-access` を拒否します。これは、明示 override を受け入れるとした以前の方針からの変更です。operator が設定する writable root や `read-only` は既定とは別に適用されます。
- builtin worker の Pi `agentDir` は、workspace、書込みを許可する Git root / metadata、共有 temporary directory（POSIX の `/tmp` と `os.tmpdir()` 等）、追加 writable roots の外に配置してください。symlink 解決後の実パスで agentDir が writable root と一致するかその配下にある場合、または実パスを解決できず安全性を判定できない場合、通常の bash・write・edit・PowerShell も拒否します。エラー時は agentDir と各 writable root の配置・存在を確認し、重ならないよう見直してください。既存ファイルの自動移動・書換えはしません。
- 子プロセス環境から既知の credential 名を除外しますが、未知の変数、読み取れるファイル、credential store や helper を通じた秘密の取得は防げません。one-time secret helper 用の制御変数は例外です。
- 今回の builtin sandbox は隔離外 retry や directory grant を登録せず、旧 `sandbox_permissions` 引数を拒否します。permission-system の既存ポリシーは別に適用されます。
- MCP server、利用者が追加した extension、Pi の `!command`、conductor、BYO Pi や他 backend は、この sandbox の対象として保証されません。
- Linux、macOS、Windows では runner と強制範囲が異なります。Windows は部分的な制限です。使用する OS での実測がない限り動作を保証できません。

**確認状況:** 限定単体テストでは必須 extension の例外時に Pi RPC CLI が起動失敗すること、および runner unavailable を注入した tool 呼出しが spawn しないことを確認しました。macOS の直接 tool 試験では、試験親の明示的な外側 wrapper 下で seatbelt 適用が `EPERM` で失敗しました。その wrapper のみを外した再試験では製品の seatbelt を維持し、workspace 内 write 成功・許可外 write 拒否、および runner 不可を注入した場合の非 spawn の2ケースが成功しました（2 passed / exit 0）。これは実 ACP worker 経路ではありません。stage した pack の assets・依存宣言・wrapper 読込先は検査しましたが、通常の公開 build や consumer install ではありません。

**未検証:** 実 ACP worker 経路での sandbox 実行・extension ロード失敗・runner 不可、Linux / Windows の動作、既存設定・他 extension との共存。Pi RPC CLI や tool の直接試験だけから、全 ACP 経路で標準 tool へ退避しないとは断定できません。
