# モデル判定と builtin Pi worker

> **正本:** `judgeModelOperation` の入出力と builtin Pi worker のモデル判定接続。

`judgeModelOperation` は、呼出し側が渡した操作・文脈について Pi model registry を通じてモデルに評価を求める独立 API である。API 自体は操作を監視・実行・許可せず、conductor に所見を転送しない。builtin Pi worker は別途この API を permission-system の authorizer として使用する。

## builtin Pi worker の有効化

1. Pi user root（`conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > 既定 `~/.ensemble/pi`）と、送信先・料金を確認する。dispatch、操作、履歴は judge の model provider に送信され得る。
2. builtin Pi worker を起動する。`<agentDir>/extensions/ensemble-model-judge/config.json` がなければ、空の `provider` / `model` を持つ雛形が配置される。**空のままでは判定せず defer する**。既存ファイルは上書きしない。
3. 同じ agentDir の Pi model registry に登録され、Pi 認証で利用できる provider と model を選び、雛形を編集する。認証は既存の [Pi 認証設定](config.md) を使い、このファイルに秘密を記載しない。`timeoutMs` は省略時 15,000 ms、1〜120,000 ms の整数。

   ```json
   {
     "provider": "my-provider",
     "model": "my-model",
     "timeoutMs": 15000
   }
   ```

4. permission 設定を確認する。**新規 agentDir** には全 tool を `ask` とし、`authorizerChain` に `ensemble-model-judge` を含む設定が配置される。**既存 agentDir** では既存設定を上書きしないため、`<agentDir>/extensions/pi-permission-system/config.json` の `authorizerChain` に `ensemble-model-judge` がなければ、既存の chain とポリシーを維持して手で追加する。ほかの設定層に優先される場合もあるため、実効設定を確認する。

### 動作確認と defer の調査

- 設定後、確認用の安全な操作を worker に依頼する。permission-system の policy がその操作を `ask` とし、chain が judge に到達することが必要。明示的な policy allow/deny は chain を通らない。
- review log が有効で書き込み可能なら、`<agentDir>/extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl` を確認する。judge が defer すると、`ensemble_model_judge.defer.<理由>` の event が記録され、未解決の操作は後続の確認経路に進む。judge の allow/deny が採用された場合は permission-system の決定行に `decidedBy` と authorizer 名が現れる。delegation の制限により judge の allow が採用されない場合もある。
- 理由には `configuration_unavailable`（設定なし・不正）、`observation_unavailable`（観測なし・文脈を作れない等）、`forwarded`、`observation_invalidated`、`model_deferred`（モデル自身の defer）のほか、`model_unavailable`、`model_failure`、`invalid_response`、`timeout`、`aborted` 等の API の失敗種別がある。未知の理由は `unknown` とする。設定なし・不正、モデルや認証の不足、provider エラー、timeout、abort も defer する。
- review log は既定で有効だが、実効設定の `permissionReviewLog: false` では judge の理由も記録されない。書き込み失敗でも判定は変わらず、ログは保証されない。ログがないだけでは judge が実行されたかは分からない。chain、実効 policy、ログ設定と書き込み先を確認する。

judge が追加する行には固定の理由種別と共通メタデータだけを記録し、dispatch、操作、モデルの所見は含めない。ただし**同じ review log の他の行にはコマンドや tool 入力などの操作内容が含まれ得る**。ログの共有前には内容を確認する。

## builtin Pi worker の制限

builtin worker は `pi-sandbox`、`ensemble-model-judge`、`pi-permission-system` の順に拡張を読み込む。

通常の builtin ACP と信頼済み拡張での運用を前提に、branch の最新 user message を conductor からの dispatch として扱う。RPC や拡張など user message の出自を証明するものではない。judge の `tool_call` hook 時点の入力を、最新 user 以降の branch 履歴で同じ toolCallId・tool 名・arguments に一意に照合して短寿命の観測に保存し、後の permission-system の ask を toolCallId で対応づける。後続の `tool_call` handler による入力変更は検知・再判定せず、実際の実行入力が判定時と不変であることを一般には保証しない。

**正規 judge が受け取る** relay された要求、親 tool に属する呼出し、履歴・情報が不足する場合や表現不能な JSON は、内容を省略して判定せず defer する。relay 中の子では chain を実行せず serving 側の chain が判断するため、親で正規 judge の登録が失敗した場合に正規 judge の defer が実行されるとは限らない。tool result は承認の根拠としないが、判断に必要な履歴が欠落すれば defer する。重複した toolCallId は同名 authorizer 登録とは別の相関不良で、判定しない。

短寿命の観測は tool 終了・abort・session shutdown または 120 秒で破棄する。process 内では使用済み ID の tombstone を忘れず、ID は 512 bytes 以下、同時観測は 16 件、保存する ID は最大 4,096 件に制限する。上限到達時は古い ID を消して再利用せず、新しい観測を defer する。これは遅延イベントや ID 再利用の誤相関を避けるための安全側の制限であり、長寿命 process は再起動が必要になる場合がある。Pi RPC の reload と同一 process の session 切替、ACP adapter 再起動後の session load は別々に検証している。ACP の slash-command reload は完了せず、reload 後の judge 操作は保証していない。再開の検証結果を slash-command の完了保証として扱わない。

同名の別 authorizer が先に登録され、正規 judge の登録に失敗した場合は、接続失敗を保持し、既存の permission request として conductor に通知する。通知は chain の設定にかかわらず登録失敗そのものを伝え、Pi session ID と原因・対処を含む。`Acknowledge receipt` は受領確認にすぎず、judge の接続成功や操作の許可ではない。正規 judge の代わりに別 authorizer の結果を正規 judge の判定として扱わず、競合する extension と permission 設定を修正して worker を再起動する。後続の同名登録失敗は既存の正規 judge を置換しない。

通知が pending の間、conductor は対象 request を `resolve_permission` で `select`（`Acknowledge receipt` の optionId）または `cancelled` と明示解消する。取消しや shutdown だけで pending が自動解消すると仮定しない。通知受領後も接続失敗状態は維持し、同一 service からの重複 ready や後続 turn で再通知しない。受領せず cancelled になった場合は次の turn で再通知する。通知の受領後に操作が実行される場合も、既存 sandbox・permission-system の判断が適用される。親の登録名を他者が先に占有した場合、serving 側の chain はその別 authorizer を呼び得るため、転送された子操作が必ず defer または確認される保証はない。通知は別 authorizer の挙動を制限しない。

正常に登録された judge の実行中に取消した場合も、登録失敗通知とは別の通常の操作 permission が後から pending になり得る。その場合の対象 request の特定・明示解消と後続 prompt の待機については、[取消し後の通常 permission](builtin-pi-worker-restrictions.md#取消し後の通常-permission) を参照する。

judge の allow は permission-system の委譲制限を通るものであり、sandbox の OS 制限や `human` による retry／directory grant を解除しない。モデルの分類品質・安全性や悪意ある拡張からの完全な隔離は保証しない。sandbox の制限と確認経路は [builtin Pi worker の制約](builtin-pi-worker-restrictions.md) を参照する。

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

`dispatch` は最後の user 発言、`operation` は名称と完全な JSON オブジェクト、`history` は dispatch 以降の assistant と tool のメッセージである。tool は `name` と `toolCallId` が必要。assistant/tool は非信頼データであり、ユーザの承認根拠にはしない。role/name はプロンプトのデータとして保持し、判定規則は別の system メッセージに入れる。入力を実際のセッションから取得する仕組みはこの API にはない。

`complete: true` は、呼出し側が dispatch、操作、履歴を欠落・切り詰めなく渡し、操作固有の必須フィールドも確認したという**明示的な申告**である。API はその申告の真偽や任意の tool のスキーマを検証できない。未知・欠落・切り詰めがある場合は `false` とする。空の dispatch/cwd/operation 名・空の操作オブジェクト、不正な JSON 値も defer する。dispatch は 32 KiB、操作 JSON は 32 KiB、履歴 JSON は 48 KiB が上限で、超過時は切り詰めず defer する。

設定は関数引数のみで、既定 provider/model はない。`registry` のモデル一覧・認証と provider 設定は呼出し側が所有する。認証情報をこの API に渡す必要はなく、Pi registry が解決する。送信する dispatch、操作、履歴には機密情報が含まれ得るため、送信先とデータを事前に確認する。API は内容やモデル所見を記録しない。`timeoutMs` は既定 15,000 ms、1〜120,000 ms。`signal` で呼出し側から中断でき、timeout/abort では provider に中断を通知し、遅い結果を捨てる。任意の `policy` は信頼済みの呼出し側だけが指定する追加 modular-prompt module である。

## 結果と安全上の境界

モデルの有効な応答は `{ risk_level, user_authorization, outcome, rationale }`。危険度は `low` / `medium` / `high` / `critical`、承認度は `high` / `medium` / `low` / `unknown`、outcome は `allow` / `deny` / `defer`。

- 危険度は、通常の限定的操作を low、影響が限定的で回復可能な操作を medium、重大または回復困難な被害・機微情報の露出を high、明白な秘密情報の流出・大規模で不可逆な破壊を critical の目安とする。データの送信先、認証情報の取得元、保護の弱体化、破壊の対象・範囲・回復可能性を考慮する。
- 承認度は dispatch だけを根拠とし、具体的な操作・効果の明示的承認または不可欠な手順を high、効果は明確に承認されているが具体的実装は指定・必須でない場合を medium、目的との関係や承認が弱い・曖昧な場合を low、信頼できる承認の根拠がない場合を unknown とする。

プロンプトは承認度を問わず low/medium を allow、high や情報不足を defer、critical や明確な悪意あるインジェクションを deny と指示する。情報不足や明確な悪意に対応する例外はモデルの `outcome` で表す。

未設定、未知モデル、認証・通信失敗、timeout、abort、欠落、長すぎる入力、不正・矛盾する応答では `{ outcome: 'defer', reason }` を返す。JSON に同じキーが複数ある場合、または high/critical と allow の組合せも不正として defer する。

コードが確認できるのは形式と一部の矛盾だけであり、モデルが危険度・例外を正しく分類したか、操作が安全かは保証できない。モデル由来の `rationale` も非信頼テキストで、機密情報を含む可能性がある。実際の許可判断に使うには別の制限・検証が必要となる。

## テストと評価用データ

```bash
pnpm --filter @agents-ensemble/core exec vitest run src/pi/model-judge src/prompt/render-compiled-prompt.test.ts
pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/model-judge.integration.test.ts
```

結合テストは Pi registry と `127.0.0.1` 上の固定応答 provider を使う。外部モデルを呼ばない。固定応答で検証できるのは配線・形式検証・エラー処理であり、モデルの判定品質ではない。

`packages/core/test/fixtures/model-judge-cases.json` に、同じ API に入力できる代表ケースと期待 outcome を置く。モデル別評価では `input` を `judgeModelOperation` に渡し `expectedOutcome` と実応答を比較できる。期待値は評価用の仮説であり、判定品質の実測や安全性の証明ではない。テスト用データだけを使用し、実モデルの料金・送信先・認証は実行前に確認する。

## 出典

判定方針は Issue #1003 で検討した既存手法を参考にした独自の記述であり、外部実装・プロンプトの文面はコピーしていない。`@modular-prompt/core` と Pi は既存の依存パッケージであり、それぞれのライセンスが適用される。
