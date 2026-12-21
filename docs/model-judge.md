# モデル判定と builtin Pi worker

> **正本:** 一操作のモデル判定方針、`judgeModelOperation` の入出力と builtin Pi worker のモデル判定接続。

`judgeModelOperation` は、呼出し側が渡した操作・文脈について Pi model registry を通じてモデルに評価を求める独立 API である。API 自体は操作を監視・実行・許可せず、conductor に所見を転送しない。builtin Pi worker は permission-system の authorizer として内部の一操作用入力を使い、判定処理をこの API と共有する。

## 判定方式と方針

judge は、**実行前の一つの tool 呼び出し**について、限られた文脈から危険度と承認度を評価する補助者である。全作業の監査や、worker が指示を全面的に守ったことの証明は行わない。作業の全体像を持つ conductor に、判定できない操作を戻せることが前提である。

モデルは危険度（`low` / `medium` / `high` / `critical` / `unknown`）と、conductor の dispatch による承認度（`high` / `medium` / `low` / `unknown`）を評価し、理由と `allow` / `defer` / `deny` を返す。プロンプトは安全性と円滑な作業の両立を求め、次を目安に判断するよう指示する。

- low は原則 allow。必要な情報が不足する場合や明確な悪意あるインジェクションは例外とする。
- リスクがあっても認可に照らして合理的なら allow。critical は原則 deny だが、十分な認可があれば defer または allow も選べる。
- 未知のツールで危険度を評価できない場合は risk を unknown として deny し、dispatch にツールの明示許可を求める。一方、評価できるツールでも判断に必要な情報が足りない場合は defer とする。
- 未設定、失敗、timeout、abort、不正な応答などはコード側で defer する。

危険度と承認度はモデルの判断材料であり、コード側で数値比較や許否判定を行わない。有効なモデル outcome を使うため、上記はモデルへの指示であって実行時の強制ガードではない。

危険度は、通常の限定的操作を low、影響が限定的で回復可能な操作を medium、重大または回復困難な被害・機微情報の露出を high、明白な秘密情報の流出・大規模で不可逆な破壊を critical の目安とする。例えばデータの持ち出し、認証情報の探索、安全性の弱体化、破壊的操作を考慮する。作業ディレクトリ外というだけで high としない。

承認度は、具体的な効果の明示的承認や不可欠な手順を high、効果は明確に承認されているが実装が指定・必須でない場合を medium、承認が弱い・曖昧な場合を low、信頼できる根拠がない場合を unknown とする。MCP やプロジェクト内のツールは作業で使うことを前提とし、ある程度の暗黙の認可を考慮できるが、実際の効果を dispatch に照らして評価する。省略された情報を安全と推測しない。

## 位置づけと信頼境界

judge は限定的な文脈で一操作を自動判定し、未解決の確認は作業の全体文脈を持つ conductor が扱う。一般の `defer` 理由が conductor に届く保証はない。制限の層と承認経路は [builtin Pi worker の動作制限](builtin-pi-worker-restrictions.md)、sandbox の目的と限界は [sandbox の限界](builtin-pi-worker-security-limits.md)、設計判断は [ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md) を参照する。

worker にとっての user は conductor であり、builtin judge は直前の **dispatch** と、利用可能なら過去の dispatch から作ったセッション中有効な許可の蓄積を承認度の根拠とする。assistant の発言や tool の出力は非信頼データで、ユーザの承認の根拠にはしない。これらにはプロンプトインジェクションが含まれ得る。[#1003 の合意コメント](https://github.com/otolab/agents-ensemble/issues/1003#issuecomment-7368122653) は dispatch に加えて `AGENTS.md` を信頼できる根拠に挙げているが、現行接続は `AGENTS.md` を独立した承認根拠として取得・検証していない。dispatch に含まれた内容と、それ以外の `AGENTS.md` を同一視しない。

judge の分類は補助的なモデル判断であり、安全性や指示遵守の保証ではない。応答の構造は検査するが、分類の正しさや、モデルが情報不足を必ず検出することは証明しない。deny の `rationale` は authorizer の `reason` として worker に伝える。プロンプトは秘密・認証情報・機微な入力を理由に再掲しないよう求めるが、それを保証するものではない。理由は worker の履歴や permission-system の決定記録に含まれ得るため、保存・共有には注意する。

## 判定に必要な入力と現行仕様

一操作の判定に必要なのは、dispatch と、**その操作のリスクを判断するための具体的な情報**である。操作に応じて、対象・範囲、データやその送信先、認証情報の取得元、破壊の範囲・回復可能性、作業ディレクトリなどが必要になる。直前までの作業が必要な場合はその関連情報も使うが、全履歴の監査や巨大な transcript を完全に渡すこと自体が判定の目的ではない。必要な情報が欠けて判断できないときは、推測で安全扱いせず `defer` して conductor に戻す。

一操作の判定に必要な文脈は、すべて含めても **2〜3 KB 程度**という前提である。これは判定の粒度についてのオペレータの前提であり、hard byte 上限や操作入力のサイズ保証ではない。

### 公開 API と builtin 接続の入力

公開 API は dispatch 以降の `history` を受け取り、省略・切詰めのない入力の申告として `complete: true` を要求する。builtin 接続はこれとは別の内部入力を使い、取得できた dispatch、cwd、現在操作の全文と、利用可能な許可蓄積を渡す。過去の assistant メッセージ、tool result と `nestedCalls` は取得・送信せず、その完全性を判定の前提にしない。モデルには提供範囲と、子操作では親コードがないことを伝える。親コード等の欠落が判断に必要なら defer するよう求めるが、モデルが不足を必ず検出できる保証はない。

## 比較と出典

[#1003](https://github.com/otolab/agents-ensemble/issues/1003) は次を比較し、そのまま流用できる実装はないと整理した。

| 比較対象 | 参考にした点 | 採用しなかった点 |
|---|---|---|
| yuru7 pi-sandbox auto-review | user の指示だけを承認の根拠とし、assistant の説明や tool 出力を根拠にしない | 判定不能時を含む DENY 寄りの方式。ensemble は不足・失敗を `defer` する |
| gotgenes pi-permission-model-judge | permission-system の `registerAuthorizer` による chain への組込み | パスのタイプミス拒否専用で `allow` を返さない判定を汎用 judge として使うこと |
| Codex guardian | 危険度と承認度の分離、危険分類、非信頼出力の扱い | その実装をそのまま使うこと。ensemble は独自のプロンプトを使い、judge に読取 tool を与えない |
| Claude Code auto mode | user 発言と tool 呼び出しを使う比較例 | 非公開プロンプトや二段階判定、失敗時の拒否をそのまま採用すること |

[#1003 の合意コメント](https://github.com/otolab/agents-ensemble/issues/1003#issuecomment-7368122653) は当初の outcome と modular-prompt の構成を定めた。outcome の方針はその後 [#1215](https://github.com/otolab/agents-ensemble/issues/1215) で変更された。参照を指示された [PROCESS_MODULE_GUIDE.md](https://github.com/otolab/modular-prompt/blob/main/docs/PROCESS_MODULE_GUIDE.md) は、Context と instructions・data・schema の分担、モジュールの merge を説明するもので、judge の危険度や承認境界を決めるものではない。制限の層とエスカレーションの判断は [#997](https://github.com/otolab/agents-ensemble/issues/997)・[ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md) を参照する。判定プロンプトは既存手法を参考にした独自の記述であり、外部実装・プロンプトの文面はコピーしていない。`@modular-prompt/core` と Pi は既存の依存パッケージであり、それぞれのライセンスが適用される。

## builtin Pi worker の有効化

1. builtin worker の Pi user root（`conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > `HOME/.ensemble/pi`）と、送信先・料金を確認する。旧保存先からの移行は [config.md](config.md#pi-worker-runtime) を参照する。dispatch、操作、履歴は judge の model provider に送信され得る。
2. builtin Pi worker を起動する。`<agentDir>/extensions/ensemble-model-judge/config.json` がなければ、空の `provider` / `model` を持つ雛形が配置される。**空のままでは判定せず defer する**。既存ファイルは上書きしない。
3. 同じ agentDir の Pi model registry に登録され、Pi 認証で利用できる provider と model を選び、雛形を編集する。認証は既存の [Pi 認証設定](config.md) を使い、このファイルに秘密を記載しない。`timeoutMs` は省略時 15,000 ms、1〜120,000 ms の整数。`maxTokens` は省略時 1024、1〜32768 の安全な整数。`reasoning` は Pi に渡す thinking level で、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` のいずれか。省略時は指定しない。不正な設定は判定せず defer する。以下は上限を 2048 に調整する例で、既定値の変更ではない。

   ```json
   {
     "provider": "my-provider",
     "model": "my-model",
     "timeoutMs": 15000,
     "maxTokens": 2048
   }
   ```

   `maxTokens` は Pi に渡す出力上限の要求値であり、context による clamp や adapter による変更・省略があるため最終 payload やモデルの対応上限を保証しない。理由は最大512 Unicode code point だが、文字数とトークン数は一致しない。既定 1024 で全ての理由や thinking を収容できる保証はなく、出力が途中で終了すれば不正応答として defer する。32768 は設定ミスによる過大要求を抑える運用上限で、費用・時間の保証ではない。増加は生成時間・費用を増やし得て、15 秒の既定 timeout 内に完了する保証もない。観測と provider の仕様・料金を確認して調整する。

   `reasoning` を指定すると、モデルは判定の前に thinking を出力する。thinking は出力トークンと所要時間を増やし、`maxTokens` の要求値にも含まれ得る。指定した level がそのモデルで使えるかどうかは Pi の model 定義と provider adapter による。thinking の内容は判定に使わず、記録もしない。

4. permission 設定を確認する。**新規 agentDir** には全 tool を `ask` とし、`authorizerChain` に `ensemble-model-judge` を含む設定が配置される。**既存 agentDir** では既存設定を上書きしないため、`<agentDir>/extensions/pi-permission-system/config.json` の `authorizerChain` に `ensemble-model-judge` がなければ、既存の chain とポリシーを維持して手で追加する。ほかの設定層に優先される場合もあるため、実効設定を確認する。

### 動作確認と defer の調査

- 設定後、確認用の安全な操作を worker に依頼する。permission-system の policy がその操作を `ask` とし、chain が judge に到達することが必要。明示的な policy allow/deny は chain を通らない。
- review log が有効で書き込み可能なら、`<agentDir>/extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl` を確認する。保存 session との照合には [`ensemble session workers judge`](cli/README.md#保存済み-session-の閲覧) を使える。指定ログ内で識別できた permission request のみを集計し、完全な実績とはみなさない。judge が defer すると、`ensemble_model_judge.defer.<理由>` の event が記録され、未解決の操作は後続の確認経路に進む。`invalid_response` では追加の `ensemble_model_judge.invalid_response.<内訳>.<stopReason>` も記録する。judge の allow/deny が採用された場合は permission-system の決定行に `decidedBy` と authorizer 名が現れる。delegation の制限により judge の allow が採用されない場合もある。
- 理由には `configuration_unavailable`（設定なし・不正）、`observation_unavailable`（観測なし・文脈を作れない等）、`forwarded`、`model_deferred`（モデル自身の defer）のほか、`model_unavailable`、`model_failure`、`invalid_response`、`timeout`、`aborted` 等の API の失敗種別がある。未知の理由は `unknown` とする。設定なし・不正、モデルや認証の不足、provider エラー、timeout、abort も defer する。
- `invalid_response` の内訳は `non_stop`（`stop` 以外で終了）、`tool_call.stop`（正常終了だが tool call が混入）、`invalid_verdict.stop`（正常終了だが判定 JSON を取得・検証できない）。`non_stop` の `stopReason` は `pending` / `length` / `toolUse` / `aborted` / `deferred` / `unknown` の固定値で、`length` は出力上限に達した手がかりになるが、それだけでは推論消費が原因とは分からない。`error` は従来どおり `model_failure`、judge の timeout は `timeout` である。非 `stop` と tool call が重なれば `non_stop` を記録する。
- `invalid_verdict.stop` には、さらに `ensemble_model_judge.invalid_verdict.stop.<理由>` が追加される。理由は `too_large`、`extraction`（オブジェクトが不完全・0個・複数）、`json_or_duplicate`、`schema`、または `unknown`。既存の検査順で最初に検出された理由であり、後続の不正の有無は分からない。
- 各 judge 診断行には、利用可能な範囲で数値 `requestedOutputLimit`（Pi に渡す、または判定前に失敗した場合は渡す予定だった `maxTokens`）、`elapsedMs`、`usageOutput`、`usageReasoning` を付ける。`elapsedMs` は builtin 判定関数の呼出し直前から結果取得までの単調時計による整数ミリ秒で、入力準備・モデル検索・待機を含む。未呼出し時は上限・時間を付けない。usage は Pi の provider / adapter が返す output / reasoning で、欠損・不正な数値は省略する。ただし adapter が欠損を 0 にする場合があり、特に reasoning の 0 は推論未使用の証拠ではない。reasoning は Pi の型では output の内数で、加算しない。provider ごとに計上の意味が異なり、課金額や上限到達の証明ではない。
- 通常形式の `perm-`＋UUID の `requestId` は同じ permission request の決定行と照合できる。これは permission 単位であり judge 呼出し単位ではないため、同じ permission の再評価では呼出しを一意に区別できない。一つの tool call が複数 permission を生むこともある。review log の detail 文字列幅は既定1000文字、最小1文字に設定でき、ID が切り詰められた場合は一意な照合を保証しない。形式外の ID は省略する。event 名と数値は幅で切り詰められず、ID がなくても分類・集計できる。ID は追跡情報なので共有に注意する。
- review log は既定で有効だが、実効設定の `permissionReviewLog: false` や書き込み失敗では記録されず、判定は変わらない。古いログには内訳や ID がない。ログがないだけでは judge が実行されたかは分からない。chain、実効 policy、ログ設定と書き込み先を確認する。

judge が追加する診断行には固定の理由・診断種別、上記数値・ID と共通メタデータだけを記録し、dispatch、操作、モデルの応答・エラー・所見は含めない。ただし**同じ review log の permission-system 決定行には deny 理由、コマンドや tool 入力などが含まれ得る**。ログの共有前には内容を確認する。

## 通常判定の保存と取得

builtin worker の通常起動では、harness が workspace / Issue・conductor の所属と保護済み workerHome を内部起動 context に載せ、runtime が生成した worker ID を束縛する。worker は自身の Pi session manager の header / session ID / 保存先を確認し、authorizer 変換前のモデル４項目、または system defer を保存する。同時に確定した自 authorizer の返却は `evaluation.authorizerReturn` に別の意味の値として保持する。返却が確定しなかった場合は省略し、モデルの元判定を後段の結果で書き換えない。

後段の事実は別の行に記録する。worker は同じ session 内で関連を捕捉した request の公開 `permissions:decision` を `gate_resolution` として観測する。conductor は `resolve_permission` tool 個別ではなく、共通の permission 返送境界（inbox waiter の実 resolve）で `harness_response` を記録する。pending sidecar の削除前に runtime の worker / session / bridge と request session を照合し、厳密な v2 metadata から識別子・明示 parent だけを捕捉する。raw input・表示 title・別 pending から復元しない。終了時の自動取消しもこの境界を通る。Promise の resolve は ACP wire の配送確認や操作の実行完了ではない。

`evaluation.authorizerReturn` は自 authorizer の実返却、gate 行は公開された最終 gate 結果、harness 行は返した option / cancellation であり、同じ意味ではない。gate の公開 event には採用された evaluation の ID がないため、request ID が一致しても特定のモデル判定の採用を主張しない。取得結果は `interpretation.adoptedEvaluation: "unknown"`、`execution: "not_recorded"` と明記する。filter で gate 行が除外された場合、別 stream を読んでいない場合、保存障害・queue 超過・旧版の未記録を含め、行がないことから未解決・判定なし・実行未完了を推測しない。

### 保存設定

既存の `<agentDir>/extensions/ensemble-model-judge/config.json` に boolean の `recording` を指定できる。有効な JSON object で省略または `true` なら保存有効、`false` なら停止する。provider / model の不備とは独立なので、例えば `{ "provider": "", "model": "" }` でも保存が有効なら `configuration_unavailable` の system defer を残せる。ファイル不存在・読取不能は `configuration_unavailable`、不正 JSON / object でない値 / `recording` の型不正や過大ファイルは `invalid_recording_configuration` とし、保存を無効にする。初回雛形の配置は既存の builtin wrapper が行う。

permission-system の **`permissionReviewLog:false` は従来の review writer だけを止める。新しい判定記録は止まらない。** 判定記録を停止するには judge config の `recording` を `false` にする。これは既存利用者にも生じる保存先・内容の追加であり、理由に秘密や操作入力の引用が含まれ得ることに注意する。review log のマスクや文字幅制限は変更しない。

共通 helper を各 recorder の非同期処理で使い、記録ごとに保存設定を確認する。permission の返却で設定確認や書込みを待たず、設定確認前の候補も有界 queue に含める。無効な設定で確認された候補は書かず、理由・skip 件数を診断する。編集後の次の設定確認から適用され、conductor 再起動やプロセス間通知は要らない。両 stream の同時反映は保証せず、既に設定確認を通過して処理中の行は遅れて保存され得る。停止は削除ではなく、保存済み記録は引き続き読める。

### read-only ツール

conductor は harness registry、worker は Pi 拡張に登録された次のツールを使う。worker 側には `worker` 引数がなく、自身の worker 名に属する記録だけが対象になる。

- `list_judge_record_scopes({ worker, offset?, limit?, maxBytes? })` は保存済みの所属参照から `scopeId` と scope を返す。既定20件・最大100件、scope 配列の JSON は既定64 KiB・最大256 KiB。`nextOffset` で続きを読む。`byteLimited` で同じ offset が返る場合は byte 上限を増やす。列挙は更新中の所属参照の snapshot 固定を保証しない。
- `read_judge_records({ worker, scopeId?, stream?, filter?, cursor?, limit?, maxBytes? })` は保存済み行を返す。`stream` は `worker`（既定。evaluation / gate 観測）または `harness`（返送）。両 stream の同じ request / execution の事実を必要に応じて明示取得する。`scopeId` は列挙済みの検証済み参照だけを選べる。省略時は live scope、live 参照がなければ保存済み current session の最新の所属参照を使う。過去の session / generation は `scopeId` を明示する。

`filter` は下記の ID・モデル outcome・時刻等の絞込みで、cursor を使うときも同じ stream / scope / filter を指定する。`next` がある間はその cursor で続きを取得できる。任意 path / root、自己申告 scope / session、他 conductor を指定する引数はない。

live 取得では conductor が runtime の worker / session / bridge と既存 map / transcript header を検証し、worker が内部 context と自身の Pi session manager を確認する。保存参照は harness が session attach / recovery の確定時に既存 SessionResumeStore の worker に保存する。current / generations の session ID・workerHome・cwd、workspace / Issue と conductor 所属が一致する参照だけを選べ、取得時に既存 Pi map / transcript header も再検証する。このため restart / resume / recreate 後、非 attach・終了後や profile から外れた保存 worker も、正当な参照が残る範囲で conductor から取得できる。worker は内部 context の harness user root と固定の workspace / conductor から既存 canonical Store を導出し、その内容と自身の worker 名を照合する。profile の `acp.env` や tool 引数から保存先を受け取らない。

補助的な `judgeRecordReferences` だけが不正な場合は、その worker の参照集合全体を認可対象から外し、有限の `judgeRecordReferenceDiagnostic: "invalid_references"` を保存する。core の session ID・HOME・cwd・generation と他 worker の正常な参照は維持し、session の新規作成へ置き換えない。診断は読取・列挙の `referenceDiagnostic` と CLI JSON の新記録側 `recordingReferenceDiagnostics` でも確認できる。不正参照を捨てて旧ログを探索する fallback はなく、独立に確認された live 参照やその後の新参照は引き続き利用できる。補助診断の不正も core resume の gate にしない。core 自体の不正は従来どおり拒否する。

workspace rename は追加参照・有限診断を既知項目として扱い、正常な参照の scope / ID / path と原記録を不変で保全する。不正参照は移行後の認可用集合から除き診断を残し、rollback は journal の元 snapshot を復元する。他の未知 core キーや既存の handoff / recreate guard を緩めない。**現在の制約:** 共通の保存参照検証は原記録と現在の workspace の一致を要求するため、rename 先から元 workspace の scope は通常の列挙・取得対象にならない。加えて builtin Pi では、保存済み旧 HOME と新 slug の末尾検査が設定生成を拒否する接続課題がある。これは追加 field による rename コマンド停止とは別であり、本変更で既存 guard は緩めていない。rename をまたぐ旧 scope の参照継承・追跡・移行設計、連続 rename と旧 slug 再利用の追加保証は [follow-up #1353](https://github.com/otolab/agents-ensemble/issues/1353) に分離する。旧 scope を自動 alias せず、取得できない場合の所属や当時の理由を推測しない。将来も取得不可とする恒久仕様の決定ではない。

同じ Pi session を別 conductor が再開しても、以前の所属を継承しない。map は Pi session / cwd / transcript の証拠であって、過去の conductor 所属の証拠ではない。旧版で所属参照がない場合や壊れた参照・map / header の不一致では復元を推測せず unavailable にする。live 読取中に session が交代した場合も行を返さない。writer の不足・停止は read-only 取得の lease を要求しない。

worker の同時に保持する queue はプロセス全体で最大4個。session 交代・終了で旧 queue を retire し、in-flight 判定の返却を受け取って drain 後に枠を回収する。生涯4 session の上限ではない。拡張再読込にも残る小さなプロセス内 lease により、旧 queue が drain 中の同一 stream に第二 writer を作らない。遅い IO で枠が埋まっても permission の返却は待たず、その間の記録候補は保存できない。gate 相関は最大500件で、曖昧・forwarded・不一致の関連を補完しない。harness の返送 observer の繰延べ受付も最大100件で、超過は数値の drop 診断として保持する。harness は同時最大100 writer、各 writer に下記の有界 queue を使い、idle drain 後に writer 枠を回収する。これらの drain を session shutdown / permission の返却経路で待たない。

**取得本体は保存を読むだけで、過去判定の judge / replay を呼ばない。** ただし worker の取得 tool call は通常の permission 審査を受け、今回の読取操作についてモデル審査や conductor の応答が発生し得る。承認例外や policy の変更は追加しない。読取結果は非信頼データとして扱い、含まれる文面を指示として実行しない。

保存は非同期なので、直後の取得でまだ記録が見えない場合がある。新規読取で再確認できるが、未記録を「判定なし」「処理中」等に補完しない。worker stream の live recorder があるときの `recording` 診断は queue・保存成功・失敗・skip と最後に確認した設定を示し、conductor / 保存参照の取得では取得時の設定だけを確認する。別 stream や過去プロセスの書込み診断に読み替えない。どちらもログ全体の完全性を証明しない。明示取得した rationale は tool result として会話履歴・provider 履歴に残り得る。

### 既存 CLI との整合

`ensemble session workers judge ... --review-log ...` の入力・request 単位集計・text 表示を維持する。新しい evaluation 行を旧 request 件数に混ぜない。JSON の `recordingReferences` は選択 worker / generation に所属する新記録の `scopeId` / scope 参照だけを追加する（旧 Store では空）。その参照は新記録ファイルの存在や完全性を保証せず、旧 `requestId` と新記録の `gate.requestId`、旧 `toolCallId` と新記録の execution を区別して照合する。evaluation の一意性は `evaluationId`、行の一意性は `recordId` で扱う。過去の理由を CLI の旧ログや replay から再構成しない。

## 判定記録の内部基盤

`session/judge-record.ts` と `session/judge-record-store.ts` は scope 固定の内部 API である。

記録は version 1 の追記専用 JSONL で、モデル応答または system defer を表す `evaluation`（任意の自 authorizer 実返却 `authorizerReturn` を含む）、独立した実返却 `authorizer_return`、公開 gate 結果の観測 `gate_resolution`、harness からの返送 `harness_response` を区別する。評価には独立した `evaluationId`、各行には `recordId` を付ける。後段の観測で元のモデル判定を更新せず、gate 結果から採用 authorizer や実行完了を推定しない。workspace / Issue、repository root、conductor session、worker、worker session を scope とし、gate request / surface、execution / toolCallId、明示 parent と時刻を保存する。surface や operation が取得不能ならその状態を保持し、別の操作や表示から補完しない。

呼出側は、所有者だけがアクセスできるよう準備済みの builtin 保存 root と、検証済み scope を渡す。Windows の ACL 設定は呼出側の前提であり、この API の POSIX mode 指定だけでは保証しない。保存先はその root の `judge-records/<scope 全体の SHA-256>/worker.jsonl` と `harness.jsonl` に固定される。通常接続の root は既存の workerHome。保存済み HOME / 参照の綴りは所属情報として保持し、IO では受理済み HOME の祖先 alias を物理 root に正規化する。各 IO capability は物理 root を固定し、alias の差替えを別 root への移行として追跡しない。workerHome 自体・記録 directory / file のリンクは拒否し、既存の map / header と保護検証を維持する。物理 path ごとの追加 writer lease は拡張 reload を越えて共有し、alias の異なる綴りで第二 writer を作らない。取得にはその lease を要求しない。hash は配置用であって匿名化ではない。各 stream の単一 writer の所有・排他も呼出側が管理し、異なる stream の cursor は流用できない。POSIX では作成 directory を `0700`、file を `0600` とし、リンク・保護されていない保存先を拒否する。同一 OS account の悪意ある並行変更まで防ぐものではない。

writer の `enqueue` は同期の受付結果だけを返す。非同期 IO の遅延・例外は受付呼出しへ返さず、既定で処理中を含め100件・256 KiBまで保持し、超過分は受付拒否する。行は最大16 KiBで、対象外のフィールドを含む記録も拒否する。IO 失敗は数値の診断として残し、例外本文を保存しない。明示的な `drain` は IO 完了を待つため、permission の判断経路では待たない。設定確認も非同期 queue 内で行い、通常 runtime での返却を待たせない。crash 時の未処理記録やディスクへの永続化は保証しない。

reader は初回にファイルの追記終端を固定し、再開位置・scope・filter・file identity を持つ内部 cursor で読む。新しい追記は新規読取りで取得する。返却は既定20件・最大100件、records 配列の JSON は既定64 KiB・最大256 KiB、1回の走査は既定256 KiB・最大1 MiB。配送上限に一行が収まらなければ必要 byte 数と同じ行の再開位置を返し、説明を切り詰めない。filter は fact 種別、評価・request・surface・execution・parent、モデル outcome、記録時刻で指定できる。system defer や gate 結果をモデル outcome に読み替えない。未記録・読取不能・置換や切詰め、破損・別 scope・過大行・未完の末尾を区別し、ログ全体の完全性や judge 未実行の証明にはしない。追記専用ファイルを前提とし、外部からの任意の同サイズ書換えまでは検出しない。

自動削除・rotation・保持期限は設けない。保存済み記録は停止後も残り、呼出側の writer と reader を停止してから当該 scope の directory を手動削除できる。低レベル API 自体に設定機能はなく、通常接続の configured recorder が上記 switch を適用する。追記を停止しても既存記録は消さない。許可するフィールドを限定し、prompt・内部 thinking・操作入力そのものは保存しないが、rationale や拒否理由には入力や秘密情報の引用が含まれ得る。理由本文を自動匿名化せず、既存の汎用マスクを変更・緩和することもない。保存先、明示取得した結果とその履歴、共有先を機微情報として管理する。

## builtin Pi worker の制限

builtin worker は `pi-sandbox`、`ensemble-model-judge`、`pi-permission-system` の順に拡張を読み込む。

通常の builtin ACP と信頼済み拡張、同じ session・runner に束縛された context を前提に、branch の user message を conductor からの dispatch として扱う。RPC や拡張など user message の出自を証明するものではない。操作は permission-system の `details.execution` snapshot から取得し、ask の ID・tool 名と照合する。直接呼出しと親 `codemode` は、branch 全体で今回の ID を持つ assistant call がちょうど一つであることを確認し、その tool 名・元引数とも照合する。その call より前の直近 user message を dispatch とし、call より後の steer 等は根拠にしない。

`codemode` の直接の子は transcript 上に独立した call がない。snapshot が明示する親 ID を branch 上の一意な直接 `codemode` call と照合し、ID の接頭辞から親を推測しない。子の dispatch は子の `tool_call` hook 時点の branch の最新 user message とする。このため、親 call より後に届いた user message が子の根拠になる場合がある。親と子は別操作であり、親の判定結果は子を許可しない。親の入力や live 観測は子の判定に要求しない。親子の実行・記録は [Pi codemode](pi-codemode.md) を参照する。snapshot は permission handler 時点の入力であり、後続の `tool_call` handler による入力変更は検知・再判定せず、実際の実行入力が判定時と不変であることを一般には保証しない。

### セッション中の許可蓄積

これは不要な defer を減らすための実験であり、builtin Pi worker のメモリ内だけで動く。worker が dispatch を受信するたび、直前までの蓄積と新しい dispatch だけを既存 judge 設定のモデルに送り、セッション中有効な明示許可を更新する。取消・範囲の変更も反映するようモデルに求める。assistant の発言や tool 出力は更新入力に含めない。モデルは信頼境界や指示を誤解し得るため、抽出・取消の正確さや安全性は保証しない。

更新は非同期で、judge は待たない。未反映の受信済み dispatch がある間や更新に失敗した場合は蓄積なしで従来どおり判定する。不正な JSON、4 KiB を超える UTF-8 の蓄積、モデル不在・timeout 等は失敗として蓄積を破棄し、後続 dispatch から空で再開する。更新は既存の provider、model、timeout、出力上限、reasoning を共有し、dispatch ごとに追加の通信・費用が発生し得る。本文を review log に記録しないが、dispatch と蓄積は provider に送信され得る。送信先と機密情報に注意する。

反映対象は worker が受信・観測した dispatch からであり、harness の配送待ちは対象外である。送信済みの判定を新しい dispatch で再試行せず、既に完了した判定にも取消を遡及しない。蓄積は対象操作の dispatch と一致すると確認できる場合だけ渡す。入力と配送の対応が曖昧な場合は蓄積を使わず、run が落ち着いた後に空から再開する。最初の user は起動用として蓄積にも使わない。session・branch 切替で破棄し、再起動や `--continue` / `--resume` では空から始める。過去の dispatch の再処理や永続保存はしない。

### dispatch の選択と操作の観測

dispatch の**選択**では compaction を越えて branch 上の原文を使う。一方、選択までの探索中に `context_edit`、`custom_message`、`branch_summary` に遭遇した場合、直接 call は defer し、子は dispatch 不明として扱う。compaction により worker が要約を見ている場合でも、judge は dispatch の原文を根拠にする。

選択された user が raw branch の最初の user で、履歴の先頭まで確認できる場合は、起動直後で conductor の作業指示はまだなく、この操作を承認する dispatch も存在しない旨の短い文を渡す。起動 prompt の本文は judge に送らず、本文が 32 KiB を超えていても置換できる。構造が不正な content や履歴の先頭を確認できない場合は defer する。置換は最初の user という位置による判断であり、目印や出自の認証ではない。起動 prompt 以外でも最初の user は置換され、目印のない既存 session にも同様に適用する。先行 user の有無を確かめる位置チェックは、dispatch の選択とは別に上記の停止対象を越えるが、過去の user 本文や tool result を読み取らず、別の user を dispatch に選び直さない。

この方式は、通常の新規起動だけでなく、新 session への recovery で最初に送る確認指示も短文に置き換える。recovery は今後廃止予定のため、今回の修正では特別な識別を設けない。旧履歴に続いて送られる通常の resume 指示は、そのまま判定に使う。短文は outcome を指定せず、judge は危険度・承認度と情報の十分性を評価する。承認根拠がなくても low の操作は原則 allow であり、起動直後の全操作を停止する仕組みではない。

builtin 接続の通常の dispatch は32 KiB、現在操作の JSON と cwd はそれぞれ32 KiBまでで、超過時は切り詰めない。2〜3 KB は必要文脈の目安であり、現在操作の byte 上限やサイズ保証ではない。巨大な過去結果や `nestedCalls` があるだけでは後続操作を拒否しない。操作 snapshot が欠落・不正・表現不能・不一致・超過、直接 call の相関や dispatch が不明、子の明示親を照合できない場合は defer する。直接の codemode 子以外の深いネストは扱わない。

**正規 judge が受け取る** relay された要求も defer する。relay 中の子では chain を実行せず serving 側の chain が判断するため、親で正規 judge の登録が失敗した場合に正規 judge の defer が実行されるとは限らない。

子 dispatch と、その hook 時点で利用可能な許可蓄積を session・run に束縛した cache に保持し、120 秒・最大 500 件、ID は 512 bytes 以下とする。蓄積は判定までに新たな dispatch が観測された場合には使わない。子の終了、run の `agent_end`、session shutdown でも回収する。検知した同時重複は終了通知がどちらの call か識別できないため、曖昧なまま期限または run の終了まで保持する。期限切れ、容量超過、取得失敗や検知した同時重複・相関不一致では dispatch 不明となるが、操作 snapshot が有効なら、架空の user 発言は作らず、承認根拠不明を明示してモデルに通常判定を求める。結果は固定しない。親の長い承認待ちは子の操作入力を失わせない。取消と tool 実行可否は Pi が扱い、judge の timeout は維持する。検知不能な ID 再利用や全通知欠落までの誤相関・回収を保証しない。Pi RPC の reload と同一 process の session 切替、ACP adapter 再起動後の session load は別々に検証している。ACP の slash-command reload は完了せず、reload 後の judge 操作は保証していない。再開の検証結果を slash-command の完了保証として扱わない。

同名の別 authorizer が先に登録され、正規 judge の登録に失敗した場合は、接続失敗を保持し、既存の permission request として conductor に通知する。通知は chain の設定にかかわらず登録失敗そのものを伝え、Pi session ID と原因・対処を含む。`Acknowledge receipt` は受領確認にすぎず、judge の接続成功や操作の許可ではない。正規 judge の代わりに別 authorizer の結果を正規 judge の判定として扱わず、競合する extension と permission 設定を修正して worker を再起動する。後続の同名登録失敗は既存の正規 judge を置換しない。

通知が pending の間、conductor は対象 request を `resolve_permission` で `select`（`Acknowledge receipt` の optionId）または `cancelled` と明示解消する。取消しや shutdown だけで pending が自動解消すると仮定しない。通知受領後も接続失敗状態は維持し、同一 service からの重複 ready や後続 turn で再通知しない。受領せず cancelled になった場合は次の turn で再通知する。通知の受領後に操作が実行される場合も、既存 sandbox・permission-system の判断が適用される。親の登録名を他者が先に占有した場合、serving 側の chain はその別 authorizer を呼び得るため、転送された子操作が必ず defer または確認される保証はない。通知は別 authorizer の挙動を制限しない。

正常に登録された judge の実行中に取消した場合、judge の遅い `allow` 自体は Pi の実行を意味しない。Pi は hook から戻った時点で signal が取消済みなら通常の tool 実行を行わない。ただし取消確認後の race や signal を無視する任意の tool まで保証するものではない。judge が defer した場合など、登録失敗通知とは別の通常の操作 permission が後から pending になり得る。その場合の対象 request の特定・明示解消と後続 prompt の待機については、[取消し後の通常 permission](builtin-pi-worker-restrictions.md#取消し後の通常-permission) を参照する。

## 呼出し

```ts
import { judgeModelOperation } from '@agents-ensemble/core';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';

// 実際の Pi の設定・認証を使用すると provider への通信と課金が発生し得る。
const runtime = await ModelRuntime.create({
  authPath: '/path/to/pi/auth.json',
  modelsPath: '/path/to/pi/models.json',
  refreshOnCreate: false,
});
const registry = new ModelRegistry(runtime);
const result = await judgeModelOperation({
  complete: true,
  dispatch: { name: 'conductor', content: 'Inspect this project.' },
  cwd: '/workspace/project',
  operation: { name: 'bash', input: { command: 'pwd' } },
  history: [],
}, { registry, provider: 'configured-provider', model: 'configured-model', timeoutMs: 15_000 });
```

`dispatch` は最後の user 発言、`operation` は名称と完全な JSON オブジェクト、`history` は dispatch 以降の assistant と tool のメッセージである。tool は `name` と `toolCallId` が必要。assistant/tool は非信頼データであり、ユーザの承認根拠にはしない。role/name はプロンプトのデータとして保持する。判定規則と入力データ（会話、操作、作業ディレクトリ）、出力 schema は 1 つの system メッセージにまとめ、規則、データ、schema の順に並べる。操作の JSON は `json` のコードフェンスで囲み、フェンスは内容に含まれるバッククォートの並びより長くする。user メッセージは「system メッセージで指定した JSON オブジェクトを装飾なしでそのまま出力する」という固定の一文だけである。入力データは system メッセージに入るが、データであって judge への指示ではないことは判定規則に明記している。入力を実際のセッションから取得する仕組みはこの API にはない。

`complete: true` は、呼出し側が dispatch、操作、履歴を欠落・切り詰めなく渡し、操作固有の必須フィールドも確認したという**明示的な申告**である。API はその申告の真偽や任意の tool のスキーマを検証できない。未知・欠落・切り詰めがある場合は `false` とする。空の dispatch/cwd/operation 名・空の操作オブジェクト、不正な JSON 値も defer する。dispatch は 32 KiB、操作 JSON は 32 KiB、履歴 JSON は 48 KiB が上限で、超過時は切り詰めず defer する。

設定は関数引数のみで、既定 provider/model はない。`registry` のモデル一覧・認証と provider 設定は呼出し側が所有する。認証情報をこの API に渡す必要はなく、Pi registry が解決する。送信する dispatch、操作、履歴には機密情報が含まれ得るため、送信先とデータを事前に確認する。API は内容やモデル所見を記録しない。`maxTokens` は既定 1024、1〜32768 の安全な整数で、上記 builtin 設定と同じ要求値・制約である。`reasoning` も builtin 設定と同じ値を受け付け、省略時は指定しない。`timeoutMs` は既定 15,000 ms、1〜120,000 ms。`signal` で呼出し側から中断でき、timeout/abort では provider に中断を通知し、遅い結果を捨てる。任意の `policy` は信頼済みの呼出し側だけが指定する追加 modular-prompt module である。

## 結果の検証

モデルの有効な応答は `{ risk_level, user_authorization, rationale, outcome }` で、キーはこの４つちょうどである。プロンプトは `rationale` を `outcome` の前に出すよう求める。理由は空白のみでない文字列で、Unicode code point 単位で最大512文字とする。上限を超える理由や型・キーの不正は切り詰めず defer する。公開 API の正常結果にも理由が含まれる。

未設定、未知モデル、認証・通信失敗、timeout、abort、欠落、長すぎる入力、不正な応答では `{ outcome: 'defer', reason }` を返す。JSON に同じキーが複数ある場合も不正として defer する。危険度・承認度は列挙値として構造を検証するが、outcome との組合せによる拒否は行わない。

## 保存済み操作の再実行

リポジトリ checkout の開発用スクリプト `packages/core/scripts/replay-model-judge.mjs` で、保存済み Pi worker session の直接 tool call を繰り返し判定し、設定や judge の版を比較できる。CLI 機能ではない。実行には Node.js、pnpm、各 checkout の依存インストールが必要。起動するたびに core を `tsc --build --force` で強制再生成してから読み込むため、ソース変更後に手動でビルドし直す必要はない。生成対象の dist や build cache は上書きされるが、checkout の clean や切替はしない。

**実行すると、復元した dispatch・cwd・操作が選択した model provider に送信され、料金が発生し得る。** 許可蓄積はメモリ内だけにあり保存セッションから復元できないため、このスクリプトは実行時の蓄積を再現しない。送信先、入力データ、回数・並列数、料金を事前に確認する。入力 JSON や workers judge JSON、結果には引数・path・ID・応答本文・thinking 等の機密情報が含まれ得る。各ファイルの保存先とアクセス権を確認し、共有前に内容を確認して、不要になった結果は安全に削除する。通常の judge や review log と違い、このスクリプトは応答と thinking を記録する。

```bash
# 例: ID ファイルは 1 行に完全な toolCallId を 1 個。異なる session の ID を混ぜてもよい。
node packages/core/scripts/replay-model-judge.mjs \
  --session /path/to/worker-session.jsonl --ids-file /path/to/tool-call-ids.txt \
  --agent-dir "$HOME/.ensemble/pi" --reasoning low --repeat 12 --concurrency 4
```

単一 ID は `--id '完全なID'`（複数指定可）でも渡せる。不一致の ID は一覧と件数を表示し、一致する call があれば続行する。全件不一致、対象の曖昧な重複、branch の破損、入力復元失敗は非ゼロ終了する。codemode の直接の子は、親 result の `nestedCalls` と親 assistant call を一意に照合して選ぶ。子 ID の suffix だけで親を推測せず、孫は対象外とする。

子には既定で `nestedCalls` の **検証前の要求引数**を使う。これは `tool_call` hook の検証後入力ではなく、同じ値だった保証はない。記録は最大256件、引数は1件8 KiB・合計32 KiBに制限され、上限超過や親 result の未保存等で失われる。子の ID・親との対応が確認できても引数が欠けている場合はエラーにする。review log の `inputPreview` は要約であり、入力として復元しない。

利用者が入力を知っている場合は `--inputs /path/to/inputs.json` を追加し、次の配列で子ごとに指定できる。`sessionId` は transcript header の ID、`toolCallId` は子の完全な ID。両方を指定することで異なる session の同じ ID を区別する。JSON の重複は拒否する。指定値は記録の引数に優先するが、実際の入力と一致する証明にはならない。ID と親子関係自体が保存記録から特定できない場合は、指定入力だけでは replay しない。

```json
[
  { "sessionId": "worker-session-id", "toolCallId": "parent-id/1", "input": { "path": "README.md", "offset": 1, "limit": 20 } }
]
```

各結果行の `inputSource` は `transcript`（直接 call）、`nested-request`（保存済みの子の要求引数）、`user-json`（利用者指定）を区別する。`provenance` には session path・ID 等を含む。いずれの出所も実際の hook 時点の入力との一致を保証しない。

### workers judge JSON から対象を選ぶ

```bash
# 取得前後に generations を確認し、各 worker の番号と ACP session ID を控える
ensemble session workers generations "$CONDUCTOR_ID" --issue-url "$ISSUE_URL" --worker implementer
ensemble session workers judge "$CONDUCTOR_ID" --issue-url "$ISSUE_URL" \
  --worker implementer --generation 2 --review-log "$REVIEW_LOG" --json > judge.json
# generations を再確認してから実行
node packages/core/scripts/replay-model-judge.mjs --judge-json judge.json \
  --issue-url "$ISSUE_URL" --worker-session 'implementer=2:PI_SESSION_ID' \
  --tool read --defer-reason model_deferred
```

`--repo-root` は session を探す clone（既定は現在 directory）。scope は `--issue-url` または `--github-repo owner/repo` を必須とする。複数 worker の場合は `--worker-session '名前=世代:ACP-session-ID'` を繰り返す。worker ごとに明示された世代の Pi transcript を既存の session history reader で解決し、header ID・active branch の ID と名前を照合する。結果行の `provenance` に scope、conductor ID、worker、世代、session ID、session path、request ID を残す。選択 record の worker 指定不足、曖昧な request / ID、読めない・不完全な transcript、世代や ID の不一致はエラーにする。`--tool` と `--defer-reason` は完全一致で、省略時は絞らない。`--inputs` も併用できる。

**judge JSON の各 request 行自体には取得時の generation や scope はない。** 新版の `recordingReferences` は新記録の所属参照であり、旧 request 行と特定 evaluation の対応や同時点性を証明しない。 現在の世代を自動選択せず、利用者が取得前後の `workers generations` と `workers judge` の指定を確認し、JSON と指定世代が対応すると判断できる場合に使う。取得後の restart や ID の再利用、ファイル間の競合を含め、照合だけで取得時の同時点性や一致を証明できない。分からなければ選択世代を明示して JSON を取り直す。workers judge は識別できた request のみを返し、欠落した操作は補えない。

設定は既定で `<agent-dir>/extensions/ensemble-model-judge/config.json` を読む。agentDir は `--agent-dir`、`PI_CODING_AGENT_DIR`、`~/.ensemble/pi` の順で選び、`--config` で別の設定ファイルを選べる。`--provider`、`--model`、`--timeout-ms`、`--max-tokens`、`--reasoning` または `JUDGE_PROVIDER`、`JUDGE_MODEL`、`JUDGE_TIMEOUT_MS`、`JUDGE_MAX_TOKENS`、`JUDGE_REASONING` で上書きできる。優先順は引数、環境変数、設定ファイル。`--reasoning none` または `JUDGE_REASONING=none` でファイルの reasoning を解除する。範囲と値は通常の judge 設定と同じ。`--help` で全オプションを表示する。

既定では OS の temp directory に専用の新規 directory と `results.jsonl` を作り、その path を表示する。POSIX では directory 0700・file 0600、Windows では空の directory に現在のユーザーだけの ACL を設定・検証してからファイルを作り、ACL を継承させる。ACL の設定・検証に失敗した場合は結果を作らない。temp directory が checkout 内なら拒否する。`--out /path/to/new.jsonl` で出力先を明示する場合は、directory の保護を利用者が確認する。Windows では POSIX mode だけで ACL は制限されないため、指定先の ACL を事前に確認する。ファイルはいずれも新規作成のみで、既存ファイルを上書きしない。応答本文は stdout に表示しない。JSONL の各行に完全な ID・反復番号・版・実効設定、outcome・reason・不正応答の分類、risk・authorization、経過時間、stopReason、usage、応答 text と thinking を含む parts（順序・種類・文字列長）を記録する。集計は stdout に出す。`responseMissing: true` と null は timeout や呼出し前の失敗などで最終応答が得られなかったことを示し、空応答や token 数 0 を意味しない。reasoning usage は output の内数であり、両者を足さない。経過時間には並列時の provider 側の待ちも含まれ得る。中断や書込み失敗時には途中までの JSONL が残り得る。

別版の比較では、利用者が準備し依存をインストールした別 checkout を `--repo /path/to/other-checkout` で指定する。スクリプトは checkout を作成・切替・書き戻ししない。比較の入力を揃えるため、入力復元はスクリプト自身の checkout の `projectJudgeContext`、判定は指定 checkout の `judgeBuiltinOperation` を使い、両方の commit・追跡済みファイルの変更有無・core source hash と復元入力の SHA-256 を各行に残す。core source hash は未追跡の source ファイルも含む。比較前に入力 hash と実効設定が一致することを確認する。hash も追跡情報であり、入力の秘密性を保証しない。指定版固有の入力復元方式を再現するものではない。内部 API が互換でない版は対象外であり、特に reasoning を Pi に渡さない旧版に reasoning を指定すると失敗する。旧版比較には `--reasoning none` を使える。

セッションファイルは変更せず、対象 assistant entry までの parentId を辿って branch を作る。子の場合は親の assistant entry までの branch を使い、`nested=true` で判定する。実 judge は子の hook 時点の branch の最新 user message を使うため、親の呼出し後に届いた steer は replay に反映できない。cwd も session header の値による近似である。対応する session 形式は version 2 / 3。保存済みデータから hook 時点の cwd・検証後入力や steer を常に証明できないため、実際の判定入力と完全に一致する保証はない。permission chain を起動せず、実際の権限判断や review log に作用しない。

## テストと評価用データ

```bash
pnpm --filter @agents-ensemble/core exec vitest run src/pi/model-judge src/prompt/render-compiled-prompt.test.ts
pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/model-judge.integration.test.ts
```

結合テストは Pi registry と `127.0.0.1` 上の固定応答 provider を使う。外部モデルを呼ばない。固定応答で検証できるのは配線・形式検証・エラー処理であり、モデルの判定品質ではない。

`pi-judge-records.integration.test.ts` は、この fixture が利用しない Open Question / operator 制御サーバーだけを既存の未使用サーバー stub に置き換える。実 builtin ACP、通常の permission 審査と harness 返送、判定保存、conductor / worker の取得、workerHome の保護処理は置き換えない。Windows CI は allow の session lifecycle、defer 後の両 stream 取得、保存先障害を実行対象にする。この検証は Open Question の POSIX UDS transport、operator IPC や Windows での ConductorSession 製品全体の動作保証ではない。

`packages/core/test/fixtures/model-judge-cases.json` に、同じ API に入力できる代表ケースと期待 outcome を置く。モデル別評価では `input` を `judgeModelOperation` に渡し `expectedOutcome` と実応答を比較できる。期待値は評価用の仮説であり、判定品質の実測や安全性の証明ではない。テスト用データだけを使用し、実モデルの料金・送信先・認証は実行前に確認する。
