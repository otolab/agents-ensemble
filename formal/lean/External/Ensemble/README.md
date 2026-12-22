# Operator-Agent から見た Ensemble の外部契約（#1338）

[External の索引](../README.md) · [現行 control API](../../../../docs/live-open-question-control-api.md) · [operator input](../../../../docs/operator-input.md)

[Interface.lean](Interface.lean) は、稼働中 session に対し Operator-Agent が何を要求・観測でき、応答からどの事実を信じられるかを、Ensemble の内部実装から独立に表す。現行 API の意味を起点とし、新しい公開 receipt、追跡 API、replay、必達、期限、再送安全性を設けない。[Example.lean](Example.lean) は具体的な有限関係と局所的な境界の例である。**Lean モデルの充足は実装適合の証明ではない。**

## 境界と利用条件

- `Request`・`Facts`・`Observation` の一組は一つの通信試行を表す。`Session` / `QuestionId` は意味上の対象参照で、実際の socket path、文字列 ID、wire の field ではない。論理的な対象・同一試行の照合は、実通信で別の応答を取り違えない仕組みの証明ではない。
- 入力文字列は decode・正規化後の意味上の値。現行 API では回答 ID・本文と通常投入本文に trim 後の非空文字列が必要で、delivery 等の検証もある。`MessageQuery.valid` は一覧の件数と cursor の組合せを表す。wire schema、byte 上限、認証・endpoint discovery はモデル化していない。
- `Facts` は応答そのものから定義しない、その試行の受付・記録と読取り対象の意味上の事実。`Interface.outcome` は入力、事実、観測の関係であり、内部状態遷移、公開台帳や入力ごとの追跡 ID ではない。会話の事実を論理的に列挙しても、全履歴の保存・取得を要求したことにはならない。
- `Guarantees` は**得られた応答の正確さ**と、実際に配送された場合の配送指定の意味を求める。相手が応答すること、要求が必ず成功すること、配送が起きることは要求しない。成功についての保証を、無効入力や「質問が現在 open」のような利用者が知れない前提で免責しない。汎用 `error` と応答欠落から受付結果を確定しない。
- `TransportAssumption` は別の条件で、接続前に送っていない根拠が正しい場合にその試行の未受付などを読み取る。Ensemble が根拠を供給する保証ではない。エラー名・timeout・再接続だけから根拠を作らない。他者が同じ質問に回答したか、session 全体が停止したかも導かない。
- 読取りの各 sample は別。`RequestStartBound` は、client の request 開始時刻と sample 時刻を比較でき、開始後に sample したとする**利用側の別条件**である。request 開始時刻は保守的な鮮度参照であり sample 時刻ではない。条件がなければ時刻の下限も導かず、条件があっても全項目の同時性・現在の鮮度を導かない。状態報告の `reportedAt` は報告された時刻であって読取り時刻ではない。

## 七操作の意味と保証

| 操作 | モデル上の観測と、対応する独立した事実 |
|---|---|
| `open_questions.list` | 成功時の `questions` は、その読取りで open だった質問の情報だけ。`open_question_origin` は返却項目の由来を示す。別時点の回答可能性は保証しない。 |
| `open_questions.answer` | `answered` は同じ session・質問・回答本文の論理的な回答記録と conductor dispatch receipt の両方を示す。`recordedDispatchUnknown` は記録を示すが dispatch 確認の有無は決めない。`questionUnavailable` は処理時の対象不存在または回答済みの根拠に結び付く。質問の現在 open をクライアントへの前提にしない。 |
| `operator.message.send` | `messageAccepted` はその試行の受付だけ。`Delivery.intent` は `next`、落ち着くまで待つ `idle`、中断を試みる `interrupt` の要求意図を区別する。`DeliveryEffectSound` は実際に配送が起きた場合に、選択時の idle 待機条件の解消または operator 投入の優先扱いを求める。hold 中の送信不能な held work は idle の待機理由に含めない。中断成功・配送・完了・返答・永続化の保証ではなく、interrupt は独立 cancel ではない。 |
| `operator.session.shutdown` | `shutdownAccepted` は同じ session と `close` / `exit` の受付だけ。`worktreeIntent` は再開のため残す意図と適用可能な cleanup を求める意図を区別する。teardown・cleanup や再開の成功を受付時に保証しない。 |
| `session.observe` | `SessionView` の質問、enqueue 位置、活動分類、会話側の状態報告は、それぞれ対応する sample の事実に忠実。質問一覧とは別の読取り。活動分類は harness 側の観測に由来し、`working` / `waiting` / `unknown` は CPU、進捗、健全性や今後の完了を示さない。報告は会話側に由来し、活動分類とは別。 |
| `session.last_conductor_message.get` | 読取り時の最後の成功発言から本文・時刻・send 順を得る。bootstrap を含む。getter 未提供時も `null` が返るため、`null` だけでは成功発言の不存在を一般には証明できない。 |
| `session.conductor_messages.list` | 成功した非 bootstrap 発言とその send に対応する inbound を、稼働中の直近 100 件の保持範囲から取得する。`sendCount` 順、排他的な cursor / before / after、件数と `hasMore` を表す。inbound は batch の内容であり、個々の投入に対する回答を識別しない。`message_page_limit` / `message_page_maximum` は返却件数の上限を示す。 |

活動分類の意味、質問の状態や発言の由来は `Facts` が表す意味上の事実であり、Lean が内部の worker、Registry、harness や conductor の出力を調べてその事実を作るわけではない。回答の yes/no 判定・選択肢解決アルゴリズムはここでは規定しない。状況に回答 metadata が現れた場合の情報は表すが、回答文字列から特定の metadata を導く定理はない。記録は現行の回答保存／通常 resume 用の論理記録で、物理 fsync や SessionResumeStore mirror の flush 成功を成功条件にしない。

発言一覧の `historyAtList` は「その読取り時までの意味上の成功発言」を表すための論理値であり、全履歴を実際に保持する要求ではない。実際の UDS は稼働中の bounded な履歴であり、再開後に引き継ぐ保証はない。別 API である Operator-Agent の provider history list、watch / listen の polling、silent baseline、保存値 fallback、欠落の replay はこの七操作に含めない。bootstrap に対する最後の発言と一覧の違いは表す。

## 非空例と導けないこと

`Outcome` は契約の正確さを定義に埋め込まず、具体的な入力・事実・応答を列挙する。`mock_guarantees` と `mock_transport` で、それぞれ提供側保証と通信側条件を確認し、`nonempty` で実際の受付結果を示す。

- 通常投入の受付だけが成立し、配送・処理・永続化・返答は未成立でもよい。実際に idle 投入が配送された場合の有限例も持つ。二つの投入と一つの発言を同じ有限関係に置けるが、結果の並置は実行トレースや因果関係の証明ではない。
- 一覧では open でも回答処理時には利用不能になり得る。回答記録後の dispatch 不明は、実際の dispatch 完了・未完了の両方と両立する。
- 終了受付は teardown 完了を意味しない。接続前の未送信根拠と、受付済み／未受付のどちらとも両立する欠落やエラーを区別する。再接続後も両方と両立する。
- `null_does_not_prove_no_success` は getter 未提供時の限界、`bootstrap_not_in_list` は対象範囲を示す。異なる session、虚偽の受付・回答・活動・inbound を成功として返す結果は `ResponseSound` に反する。
- 質問、活動、状態報告の読取り時刻が異なり、報告の `reportedAt` も異なる具体例を持つ。これは sample の時刻を実際の応答から常に取得できる保証ではない。

## 他の作業との対応と未接続

- [#1339 の部分契約](../../Ensemble/Communication/Control.lean): `messageAccepted` / `messageAccepted` の事実が受付確認 A、`EvidenceSound` / `TransportAssumption` が通信根拠 B、`acceptanceKnowledge` が知識の読取りに対応する。通常投入の配送意図・session 対象をこちらで区別するが、拒否・エラーから未受付を導く C は未採用。再接続だけで過去の知識と整合条件を狭めない点も同じ。直接の Lean bridge や両モデルの一般的な詳細化は未証明。
- [#1330](https://github.com/otolab/agents-ensemble/issues/1330) の conversation-oriented `OperatorAgent/AgentModule/PresentationInterface.lean`（調査時点の `5f348fef`）は、会話発言や inbound を利用側に提示する対応先。こちらの `Message` / `MessageFact` は対象 session、成功発言、inbound、bootstrap の範囲を意味上保持する。#1330 の Flow 完成に依存せず、両側の型や実行関係の接続・一致は未証明。
- 既存の `OperatorAgent/Core/Wiring.lean` への親配線、watch と外部 Ensemble の実接続、下部・中間層との照合、UDS transport の相関、実装の各失敗経路や保存の実物適合は未実施。今回の有限例はそれらの証拠ではない。運用上の retry 判断もこの契約の保証には含めない。

## 検証

`Interface.lean` と `Example.lean` を lake root に登録する。Lean LSP の診断、対象 build、全体の `lake build --wfail`、禁止記述と主要定理の公理依存を作業時に確認する。結果は Issue / PR に記録する。
