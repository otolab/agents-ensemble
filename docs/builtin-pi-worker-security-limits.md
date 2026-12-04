# builtin Pi worker の sandbox の限界

builtin Pi worker は未改変の `@yuru7/pi-sandbox` 0.5.0 を必須 extension として読み込む。目的は意図しない逸脱の防止であり、攻撃への防御ではない。原版の既定は `workspace-write` で、制限モードでは runner が利用できなければ shell を無隔離で自動実行せず拒否する。これは常時 sandbox から出られないことや、秘密・ネットワークの隔離を保証するものではない。

- 原版は `<agentDir>/sandbox.json`、`<agentDir>/pi-sandbox.json`、`<project>/.pi/sandbox.json`、`<project>/.pi/pi-sandbox.json` の順に設定を読み、後の設定を優先する。ensemble は `<agentDir>/pi-sandbox.json` がなければ `{"approvalMode":"human"}` だけを配置し、既存ファイルは上書きしない。新しいファイルの approvalMode は先に読まれる既存 `<agentDir>/sandbox.json` の値より優先される。既存 `pi-sandbox.json` または信頼された project の approval 設定が異なれば `human` は保証されない。
- 設定で `danger-full-access` や custom runner を指定でき、`/permission` でもモードを変更できる。project の `mode` と `runnerCommand` は project trust に関係なく user 設定に優先し、worker が書いた設定も次の起動から効く。project の approval と `extraWritableRoots` には trust が必要。
- 既定の書込み可能範囲は workspace、共有 temporary directory、検出された Git root / metadata など。`.git` 全体を保護せず、linked worktree ではメイン repository の `.git`（`commondir`）全体の `hooks/` や `config` も含む。agentDir が書込み範囲に重なっても原版は拒否せず、その内部の設定・認証情報も変更可能になる。追加 writable root の設定もある。`/tmp` と `os.tmpdir()` は host と共有で、host の一時ファイルを変更・削除できる。
- shell の環境変数は親から継承され、credential 名の絞込みは行わない。読み取り可能なファイルは読め、ネットワーク通信も制限されない。Pi が異常終了した場合、background の孫 process が残ることがある。
- 原版は sandbox に拒否された同一操作を `sandbox_permissions` と理由を付けて昇格再試行でき、承認された `sandbox_grant_write` は依頼中の書込み範囲を広げる。ensemble が配置する `human` では確認を ACP の permission 経由で扱う。利用者が `auto-review`（原版の既定）に変更すると、worker 内の独立モデルが審査し、conductor を通らず、人間の確認なしに `danger-full-access` で再実行され得る。自動審査にはコマンド・出力・直近の会話等が送られる。`allow-all` も選択できる。
- 対象の shell は OS runner で制限され、`write` / `edit` はインプロセスのパス検査を使う。Linux は bwrap / Landlock、macOS は Seatbelt、Windows は部分適用の Windows ACL（制限 shell は PowerShell のみ）。古い Landlock ABI も部分適用の場合がある。Windows は workspace と共有一時領域の ACL 等を持続的に変更する。
- MCP server、利用者が追加した extension、Pi の `!command` や RPC `bash`、conductor、BYO Pi や他 backend は、この sandbox の対象として保証されない。
