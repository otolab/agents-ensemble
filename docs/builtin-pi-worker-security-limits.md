# builtin Pi worker の sandbox の限界

builtin Pi worker は未改変の `@yuru7/pi-sandbox` 0.5.0 を必須 extension として読み込む。原版の設定がない場合の既定は `workspace-write` で、制限モードでは runner が利用できなければ shell を無隔離で自動実行せず拒否する。これは常時 sandbox から出られないことや、秘密・ネットワークの隔離を保証するものではない。

- 原版は `<agentDir>/sandbox.json`、`<agentDir>/pi-sandbox.json`、`<project>/.pi/sandbox.json`、`<project>/.pi/pi-sandbox.json` の順に設定を読み、後の設定を優先する。ensemble は sandbox 設定を新規作成・上書きしない。設定で `danger-full-access` や custom runner を指定でき、`/permission` でもモードを変更できる。project の mode と runner は project trust によって制限されない。
- 既定の書込み可能範囲は workspace、共有 temporary directory、検出された Git root / metadata など。agentDir がそこに重なっても原版は拒否しないため、その内部の設定・認証情報も変更可能になる。追加 writable root の設定もある。
- shell の環境変数は親から継承され、credential 名の絞込みは行わない。読み取り可能なファイルは読め、ネットワーク通信も制限されない。
- 原版は sandbox に拒否された同一操作を `sandbox_permissions` と理由を付けて昇格再試行できる。既定の `auto-review` は独立モデルが判定し、許可時は人間への確認なしに `danger-full-access` で再実行され得る。`human`、`allow-all` も選択でき、承認された `sandbox_grant_write` は依頼中の書込み範囲を広げる。原版の審査・昇格を conductor に転送する保証はない。自動審査にコマンド・出力・直近の会話等が送られることにも注意する。
- 対象の shell は OS runner で制限され、`write` / `edit` はインプロセスのパス検査を使う。Linux は bwrap / Landlock、macOS は Seatbelt、Windows は部分適用の Windows ACL（制限 shell は PowerShell のみ）。古い Landlock ABI も部分適用の場合がある。Windows は workspace と共有一時領域の ACL 等を持続的に変更する。
- MCP server、利用者が追加した extension、Pi の `!command` や RPC `bash`、conductor、BYO Pi や他 backend は、この sandbox の対象として保証されない。

**確認状況:** Pi 1.6.1 RPC CLI で原版 extension のロードを確認した。macOS の原版直接 tool 試験では、試験親の外側 wrapper を付けずに製品 Seatbelt を適用し、workspace 内 write 成功と許可外 write 拒否、runner 不可の注入時の非 spawn を確認した。この試験は `includeGitRoot: false` を設定しており、通常 worker の完全な既定許可範囲や実 ACP 経路を検証したものではない。原版構成の staged pack では runtime dependency 宣言・wrapper と、既存 node_modules をリンクした展開物の path 解決を確認した。通常 release build や consumer install ではない。以前の改変版による試験・staged pack は原版の証拠ではない。実 ACP 経路、Linux / Windows、他 extension・既存設定との共存は未検証。詳細は PR の検証記録を参照する。
