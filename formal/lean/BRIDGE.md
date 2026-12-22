# 下部契約の対応表

**#1238 下部変更中:** 正規 Lean から attempt attention / confirmation を除去し、batch recovery stop・inbox gate・hold は維持する。三状態は send と相関済み reconnect 等で更新し、reconnect 成功は unknown であり send 成功ではない。旧 attention / confirmation を現行 Lean として記述する以下の過去の比較は、その時点の記録であり現行下部には適用しない。TS はこの段階では未変更、Oracle の旧 fixture 射影との一致も未検証。詳細・有限比較は `Bridges/NoBatchReconnectComparison.lean` を参照。

上部 `Ensemble/Flow/`、下部 module、実装の対応を記録する。
本表は上下の同値や実行 trace の refinement を主張しない。

## 回答解釈の検討事項（#1311）

[回答解釈の対応と検討事項](Bridges/EscalationAnswer.md)は、現行下部の条件付き約束、
直接制約の有限照合、旧モデルの観測と未裁定の設計上の問いを区別する。上部との接続は未確認。

## 1 report の send 後の ack（#1228）

[理想外形](Ensemble/WatchAck/Interface.lean)は、1 report・1 send の正常成功後、同一 process の ack 処理中に send を再発行しないことを要求する。再起動後の再送を許す [ADR 0082](../../docs/adr/0082-operator-watch-acknowledgement-retry.md) の範囲であり、exactly-once や crash durability は扱わない。これは実 runner の保証の証明ではなく、三層の方法論を試すモデルである。

| 部分 | 記述と示したこと | 限界 |
|---|---|---|
| Agent runtime | [外形](External/Runtime/Prompt/Interface.lean)は、正常成功の今回入力と提供された実際の最終応答が、開始前の列を prefix とする同じ論理列に順に記録されることを要求する。[例](External/Runtime/Prompt/Example.lean)は充足可能性を示す。namespace は `Agent.Prompt` のまま。 | 選んだ成功時の記録部分のみを抽出し、#1210 全体の仕様との形式的な含意、実 Agent の適合、今回応答の実観測や生成の帰属は示していない。`Attempt` や `Spec` は実 call の忠実な供給を証明しない。新しい `External.Runtime.Mock` との対応も未接続。 |
| 親の詳細化 | [Composition](Ensemble/WatchAck/Composition.lean) は attempt ID・入力・開始前の列を相関し、Agent の記録保証を使って理想の成功遷移を導く。send 子には retry を含めるが、親は ack 中の再送要求を拒否する。`forward` は各段が理想の一段または stutter になること、`noSendDuringAck` は send 発行が不可能なことを示す。 | この配線が全 send 発行経路を覆うのはモデルの構成上の事実であり、実 runner に同じ網羅性があることを示さない。成功イベントは相関と Agent 外形を満たす場合にのみモデル化し、違反時の実行は扱わない。 |
| ack の置き換え | [Replacement](Ensemble/WatchAck/Ack/Replacement.lean) は既存下部 `OperatorAckContract.step` の phase・input・effect を ack 外形に射影し、`input_step` で受理だけでなく遷移と effect が外形に従うことを示す。[Concrete](Ensemble/WatchAck/Concrete.lean) は下部を組み込んだ親の対応保持、許された入力への遷移可能性 `ack_enabled`、親の一段と理想への `forward`、ack 中の再送禁止を示す。 | effect の実行、report と ack 対象の実相関、非同期の結果供給、実行時到達性と公平性は示さない。1 report を固定したモデルには実 ID の供給はない。下部の TS 全般の適合を新たに証明したものでもない。 |

環境条件 `R` は ack 外形の phase に応じて、要求中の ack の成功・失敗、待機完了、停止を受け取ること。`C` は下部 phase に対し同じ種類の結果を与える条件で、`r_implies_c` は **全下部状態・入力について R(project state, input) ⇒ C(state, input)** を示す。今回は射影に沿って両条件を定義したため、含意は成り立つが、C が置き換え可能な最大範囲であることは示していない。`Reachable` は `initialState` と `step` で別に定義し、`reachable_input` は到達状態にも結果を適用できると示す。実際には `input_step` は到達性なしで成立し、到達性が必要な証明ではない。環境が R を守ることや、結果がいつか届くことは仮定であり証明しない。

[Checks](Ensemble/WatchAck/Checks.lean) は初期状態から send・成功・ack 失敗・待機・再試行・成功の各段、待機中の停止、初回と 3 retry の失敗による枯渇、ack 中の再送要求拒否を示す。下部 effect の `acknowledge`・`notifyAndWait`・空を別に検査し、開始前の待機完了が C の外で下部に無視される例も示す。これらは有限モデル例であり runtime trace ではない。

`run-operator-conversation.ts` の `finished` / `completed` と #1210 の今回の正常最終応答を伴う `PromptSucceeded` の同値・相関、send 外形と実 runner の接続は未検証。実行層が send の全口、prompt / attempt / 応答・report の相関、ack effect と結果をどう供給するかは別途必要。今回、実行コードは変更していない。

検証: `(cd formal/lean && lake build --wfail)` と Lean LSP、`lake env lean Ensemble/WatchAck/Axioms.lean`。公理確認では定理は公理なしまたは Lean の `propext` のみに依存する。TS テストは実行していない。

## Agent session の履歴（#1213）

[`AgentSession.lean`](External/Runtime/AgentSession.lean) は `ensemble session` 等が参照する履歴を中心とした **Agent への理想的な要求**であり、Pi の実装適合を公理化しない。送信、入力の確定、入力を含む context での LLM ターン、assistant の tool 呼出し・tool 結果・応答の確定、選択 branch の列取得、介在変更のない再開を一続きにする。具体例は [`AgentSessionChecks.lean`](External/Runtime/AgentSessionChecks.lean)。これは実在 API の呼出し順や全 trace の仕様ではなく、実行時到達・Pi の一般適合を証明しない。

理想の `messages` は #1210 と同じ確定済み message の値の列で、本文の重複を許す。管理 entry と保存された compaction 要約は通常 message と混ぜない。`readMessages` は同一 session・選択 branch を完全に読めるとき列を返す。選択違いや読取不能は `none`、空の履歴は `some []`。`resume` は同じ選択に対し、外部の介在変更がなく読取・再開が可能な場合の理想操作である。実際の障害判定や session の同一性の供給、外部 resource の解放や物理的耐久性は示さない。

理想の `step` は入力の確定前にターンを開始せず、確定前の abort / reject は今回の入力を追加しない。確定後は入力とそれまでの確定済み message を保持する。停止後の中断応答の生成を要求せず、中断応答があるときは終了前の assistant message として表す。`abortKeepsMessages` / `rejectKeepsMessages` は任意の理想状態の一段の保持、`readAfterResume` は同じ選択を完全に読めるときの帰結。これらは現実の段階を常に観測できることや、保存失敗時に未保存なら未処理であることを保証しない。外側からの abort / reject の結果だけでは入力の残存は分からず、列の取得と別の根拠が必要。本文一致だけで今回の call の帰属を決めない。再送・重複排除は対象外で、二重送信の扱いはベストエフォートという operator の方針を背景とする。

#1210 の `PromptSpec` 等は変更していない。`PromptHistorySpec` は既存 `PromptAttempt` の前後と同じ選択・message 列を結び、正常有限例で既存 `PromptSpec` と両立することを示す。`AbortSpec` は提供された対象の最終 aborted 応答を別途要求する。`InjectionSpec` は処理済み注入の観測・保存を別に定める。この理想 run は注入や extension の独立追記をモデル化しておらず、既存の許可を禁止しない。新旧の全操作の合成、実記録の忠実な供給は未接続。

| 関心 | Pi 1.6.1 の限定根拠 | 限界 |
|---|---|---|
| 履歴取得・再開 | `SessionManager.getBranch` は選択 leaf の親を辿り、全 entry を返す。既存 Pi 直接 fixture は通常 prompt 後の file-backed 再 open で branch を比較した。 | 全 entry と message 列は同じではない。`branch` の leaf 移動だけは書き込まれず、`_buildIndex` は最後の entry を leaf にする。読取時の不正行 skip、存在しない path の新規 session 化もあり、あらゆる選択・破損で同じ履歴や完全性を保証するとは未検証。 |
| retry・compaction | `buildSessionProjection` は選択 path、context edit と最新 compaction を反映する。既存直接 fixture は retry の error assistant が branch に残り projection から外れる例を観測。compaction summary は独立 entry から context に作られる。 | 例は一般保証ではない。model に渡る全 context・変換・すべての retry / compaction を検証していない。 |
| abort・reject・追記失敗 | 既存直接 fixture では active-stream abort 後に user と aborted assistant が残り、assistant 追記失敗による reject 後も先行 user が残った。別例では user 追記失敗後、user は live のみにあり、error assistant が branch に残った。 | 理想の確定前後と、実際の append 失敗・部分物理 write・未観測の帰属は別。これらの有限例から全 abort / reject の保存や不在は導けない。 |
| 既知の不適合 | 429 を模した user 追記失敗後の retry で stop / resolve に至り、今回 user は branch と retry context にない限定例がある。 | #1210 の成功追記義務への既知例。今回応答と call の接続面での対応は有限モデルに別途与えたもので、fixture 自体はその対応を直接 assert していない。Pi 全体の適合評価ではない。 |

`SessionManager._persist` の同期 write / append や file-backed 再 open の限定例を、fsync・crash 後の保持に読み替えない。追加 probe は行っていない。詳しい直接 fixture と #1210 の観測・未保証は次節に残す。

## Pi との接続面（#1210）

境界は ensemble と Pi SDK **AgentSession** の間。[採用する上部契約](External/Runtime/AgentBoundary.lean)、Pi 1.6.1 の[外部観測モデル](Ensemble/Agent/Pi/Contract.lean)、[部分射影](External/Runtime/Pi/Projection.lean) を分ける。旧 [Bridges/PiAgent.lean](Bridges/PiAgent.lean) は import shim として残す。adapter は ensemble 側であり、この契約の材料・反例にしない（[境界訂正](https://github.com/otolab/agents-ensemble/issues/1210#issuecomment-7723259533)、[修正後の採用判断](https://github.com/otolab/agents-ensemble/issues/1210#issuecomment-7727876291)）。Pi 本体の変更や harness コア・他 backend・#1193 / #1209 の判断は対象外。

この下部は **外部の非同期モデルであり、既存 TS 同期コアの下部ではない**。`observe` は観測を外から与える reducer で、整合しない列も受け付ける。イベント到着、帰属根拠、選択 chain の正しさ、全 trace の Pi 適合や実行時到達性は証明しない。Lean の有限例は probe に対応づけた抽象観測であり、probe と一般の実装適合を証明したものではない。

### ensemble が採用する契約

`PromptSpec` / `AbortSpec` は観測 reducer と独立した Agent の義務であり、Pi が一般に満たすという公理ではない。`AgentUse` は ensemble が prompt を決着まで直列化し、実行中や listener から再入しないこと、handled・変換・replacement を管理し入力と応答の役割・帰属を保つこと、listener が処理を妨げないことを要求する。同じ論理列を扱い、外部 writer・branch 移動・旧記録の破壊的変更を制限するが、同じ manager に直列化された steer / followUp や extension の追記は禁じない。永続化可能な session が必要で、`inMemory` はこの契約の範囲外。

`SessionRecords` は対象 session の prompt・abort・注入・queue 操作と履歴の記録集合、`QueueStep` は単段 `QueueSpec` の引数の束。`AdoptedAgentContract R` は各所属記録に対応する Spec、abort の対象 prompt 所属、kind ごとの区間全体の履歴の単一性、履歴と操作・実処理注入の双方向の所属対応を要求する。`adoptedSuccess` と `adoptedAbortedSaved` はこれらの仮定からの帰結。所属は実際の呼出し・操作・履歴の発生で決まり、結果や保存成功を見て選ばない。不明だから除外してよいわけではない。実記録の所属と各フィールドの実値への対応の供給は **#1210 で未接続**だが、Agent の観測提供や保存の義務の前件ではない。忠実性を公理化せず、任意の自由な記録に Spec を仮定せず、Pi 全域適合や production 判定器も主張しない。#1213 の列取得・再開等とは別で、この未接続を自動移管しない。

論理列は永続化可能な session の同一列に確定した message の値の写しで、live state や model projection と別。`PromptSucceeded` は、今回 prompt の Promise resolve と、Agent が接続面に今回 call の最終応答として提供した assistant の正常 `stop` のみ。保存結果、追記エラー、内部 started / settled / normalRun、利用条件、isolation、判定器の unknown を成功に含めない。resolve だけでは成功ではないが、観測不足から実際の非成功も導かない。

`PromptSpec.successAdds` は成功なら **resolve 時点**で旧列 prefix と今回の実効入力・提供された今回応答を順序付きで追加する Agent 義務。注入の有無で免責しない。前置・中間・後置に tool / retry 等を許し、入力を先頭・応答を末尾と固定しない。`successAtResolve` は仕様からの帰結で、Pi 適合の証明ではない。成功以外を含む `PromptSpec.preserves` は caller の `AgentUse` 下の通常保持で、成功時の無条件 `successAdds` はそれより強い要求であり論理矛盾ではない。Pi に合わせて caller 免責を success に追加しない（[判断](https://github.com/otolab/agents-ensemble/issues/1210#issuecomment-7728605431)）。部分追記・managed extension の副作用を許し全体 rollback を要求しない。

今回応答は今回入力後に当該処理で生成され、この call の最終応答として提供された assistant。注入を含む混合入力への応答は許し、意味的品質や元入力だけへの回答、run 全体の最後の assistant との一致は要求しない。以前や無関係な応答の流用は許さない。`provided` は列から導かない接続面の提供、`actualFinal` と `generatedAfterInput` は実際の当該処理・生成の抽象記録で、`PromptSpec.observesFinal` / `finalGenerated` が提供の正確さ・漏れのなさ・生成後の帰属を Agent に要求する。これらは成功の前提でも外部忠実性の公理でもない。具体的な SDK 戻り値、event、相関 ID や API を指定・実装せず、Pi が観測を供給できるかは別の適合評価である。`Promise<void>` だけを根拠に Pi 全面不適合とは断定しない。

`AbortSpec` は、同じ `PromptAttempt` を target として保持し、その prompt と abort の両 Promise の **resolve / reject 双方を含む決着**後に idle を要求する。target は `R.prompts` に属し、`PromptSpec.observesFinal` の正確な応答提供義務が適用される。元 prompt 決着時に target の最終応答として提供された aborted 応答を、両決着後の列に追記する。`adoptedAbortedSaved` は実際の対象最終応答が aborted なら提供と保存を接続し、欠落・独立 pending・追記エラーで免責しない。元 prompt 決着時と両決着後は別時点であり、全ての途中 aborted message を最終応答とは仮定しない。`callerNoInterveningOps` は両決着と idle 観測の間に caller が後続操作で状態を変えない義務で、内部 retry / compaction を免責しない。未生成応答の生成、abort 対象入力の保存、完了しない処理の活性、provider / tool や外部副作用の全停止は追加要求しない。`QueueSpec` は abort **自体**の非 clear と別の drain / clear を区別し、全項目の残存を保証しない。

注入は受付・処理・永続化を分ける。`QueueSpec` は handled と queued、FIFO・`oneAtATime` / `all` を区別し、steering の run 開始・turn / tool 境界、followUp の通常停止直前を安全な処理時点とする。`QueueHistorySpec` は queue ごとの区間の初期状態と各段の before / after を連鎖させ、実処理順の `InjectionAttempt` の occurrence 列が取得された taken の平坦列の `List.Sublist` であることを要求する。`historyUnique` は対象 session・記録区間全体で同じ kind の履歴を一つに束ね、所属する全操作・全処理を分割履歴で扱って逆順を隠すことを防ぐ。initial は区間開始時の queue の意味状態で、記録所属は実発生を全件対象とする。異なる kind の履歴は許す。受付ごとに異なる抽象 occurrence ID であり、同じ本文でも区別する。Pi の ID や queue 監視 API を仮定せず、未処理や clear を許す。`InjectionSpec` はこの**同じ実処理記録**に、入力と処理時点の正確・漏れのない接続面報告と、決着までの列追記を要求する。報告の欠落、内部 finalized、追記エラーで義務は消えない。受付・drain 自体は処理や保存ではなく、無条件必達・即時保存・clear 必須・消えた全件の保存は要求しない。履歴を実発生の全件に対応させる供給は未検証で、Pi 適合の証明ではない。

`projectAttempt` の提供応答、実際の最終応答・生成、時点付きの列は別々に与えた有限照合の値で、直近 `selectedChain` から決着時の列や提供された応答を自動生成しない。この射影や `SessionRecords` の忠実な供給は未接続だが、それを Agent の提供・追記義務や成功の免責前件にはしない。実行時分類・production 適合は未検証。

Q0 の無条件 resolve → 追記と Q1 の利用条件＋resolve → settled / idle / 追記は **却下**し、接続面の今回正常応答を伴う成功 → 今回入力・応答の追記を採用。Q2 は両決着（reject 含む）後 idle、提供された中断応答の追記、abort 自体の queue 非 clear を採用し、queue 空・全停止・副作用 rollback は保証しない。列取得と branch / 内容の詳細、再開、retry / compaction と context、失敗後の列側の詳細は [#1213](https://github.com/otolab/agents-ensemble/issues/1213) に分ける。fsync、crash durability、再 open の一般保証は含めない。
### 旧候補と観測根拠

| 問い | Pi 1.6.1 の静的根拠・限定 probe | 未保証・上部への接続 |
|---|---|---|
| **Q0**: `prompt` resolve なら今回の入力と assistant が追記済みか | `prompt(): Promise<void>`。`_preparePrompt` で input handled なら run に進まず return。副作用のない handled 直接例では resolve・イベントなし・entry 不変。 | 無条件には **成り立たない**。assistant entry の存在も成功本文を意味しない。`handledDoesNotMeetQ0` はこの観測と限定 fixture の不在根拠を下部 trace に与えた例であり、Pi 全域の証明ではない。 |
| **Q1**: 通常利用で resolve 後に settled・idle・今回の論理追記を確認できるか | 通常直接例では `agent_end → agent_settled → resolve`、settled 内で idle、実再 open に user / assistant。retry 例は複数 `agent_end` の後に settled・resolve。 | 利用条件と resolve **だけ**からの要求は却下。handled、書込み失敗、通知妨害等がある。`Q1ControlledResolve` は旧候補の比較用であり採用契約ではない。 |
| **Q1 readback**: 今回の二 entry を再 open で確認できるか | 通常直接例では file-backed manager を再 open し、branch ID を比較。`SessionManager._persist` は会話開始時に同期書込み、以後 `appendFileSync`。 | `Reopen.read` は実読み直しの別観測。raw から再 open を自動生成しない。実在ファイルの再読と fsync・電源断後の durability は別。 |
| **Q2**: abort 後の対象 prompt・idle・履歴・queue はどうなるか | `AgentSession.abort` は retry / compaction / branch summary / core agent を abort し `waitForIdle` を待つ。active-stream 直接例では両 Promise の await 後に idle、再 open に user と aborted assistant、followUp が残ることを確認。 | 両 Promise の決着自体は停止や副作用の巻戻しを保証しない。対象 call との abort 相関は外部根拠を要する。queue 空は導けず、abort と元 prompt の相互決着順も一般化しない。独立 `executeBash` は `abortBash` が別。 |

旧観測 view の `UseConditions` は直列 call、listener 内 prompt 回避、並行注入・branch 移動の抑制、既知 extension、排他的 writer という**旧候補前提**である。採用契約の `AgentUse` は並行注入を一般に禁止せず、今回応答の成功・追記保証に isolation を要求しない。いずれも Pi や既存 harness 全経路の実行時保証ではなく、`Q1` の結論を真にする仮定でもない。listener は同期呼出しで、例外は後続の観測や追記を妨げ得る。settled event は呼出し ID を持たず、`settledForCall` は外部で相関できた場合の ghost である。

`idle` は最後の既知の prompt / abort 呼出し、resolve / reject、または `agentStart` より後の観測だけを保持し、それらの事象で `none` にする。対象と相関した両 Promise の決着後に新たな idle 観測がなければ Q2 の idle は確認できない。未観測の変化、通知欠落、現在時刻の全域状態は保証しない。queue は直近 snapshot または未観測時の初期値 `[]` のままで、この view は観測自体や決着後に取得されたことを自動保証しない。Q2 の queue を決着後の観測として読むには、別途その時点の根拠が要る。

### Pi との局所対応

静的根拠は `packages/core/package.json` / lockfile に固定された `@earendil-works/pi-coding-agent`、`pi-agent-core`、`pi-ai` 1.6.1 の配布物。以下の対応は制御フローの読解であり、Lean と実装の同値を表さない。

| Pi の関数・型 | Lean の表現 | 境界と未保証 |
|---|---|---|
| `AgentSession.prompt` / `_preparePrompt` / `_startRun` | `promptCall`、`promptResolved` / `promptRejected`、`Call.promise` | 解決は void。handled / queued / started / deferred は説明用 `Disposition` ghost で、public hook の取得を要求しない。実行中の通常入力は `streamingBehavior` 未指定で reject、指定時は queue し得る。並行 preflight 全経路は未検証。 |
| `Agent.processEvents` / `AgentSession._handleAgentEvent` | `liveAdded`、`PublicEvent.messageEnd`、`entryAdded` を別段 | core は live に push、extension と public listener に通知後 `appendMessage`。public message_end は保存成功の通知ではない。listener が返す Promise は await しない。 |
| `SessionManager.appendMessage` / `_appendEntry` / `getBranch` | `Entry` の ID / parent / kind、`raw` / `leaf` / `selectedChain` | memory entry と file を区別。append 失敗時の memory rollback は部分的な physical write の原子性ではない。branch と ID は Pi の invocation ID ではない。 |
| `buildSessionProjection` / `SessionManager.open` | `projectionObserved` / `reopenObserved` | projection、実再 open、raw は独立の外部観測。再 open failure と未実施は下部では別。 |
| `abort` / `waitForIdle` / `isIdle` | `abortCall` / 決着、call ごとの `abortForCall`、`idleObserved` | abort の対象 `targets` は外部相関 ghost で Pi 公開 ID ではない。呼出しと決着の targets の整合や重複 abort の識別は検証しない。相関・abort return は prompt の決着、stopReason / settled の aborted、全停止、queue や履歴の消去を意味しない。未相関なら `BothAwaited` は成立せず、Q2 の含意が空虚に真でも idle の確認にはならない。`isIdle` は独立 bash を含まない。 |
| `steer` / `followUp`、core `PendingMessageQueue` / `runLoop` | 操作と `queuesObserved`、二つの queue | hook が handled なら queue されない。idle の直接呼出しは通常 queue するだけで run を開始しない。FIFO の drain は `one-at-a-time` / `all`；steering は開始時や turn / tool 後、followUp は通常停止直前。error / abort / clear / concurrent enqueue で最終配送を仮定しない。 |
| `_prepareRetry` / `_checkCompaction` / `_runAutoCompaction` | `RetryEvent` / `CompactionEvent`、projection | 失敗 assistant は raw に残り context edit で projection から除外され得る。overflow は compaction 後 continue、threshold は完了応答を再試行しない。compaction failure、retry event と prompt reject は同義ではない。詳細 payload・全経路は省略。 |
| `agent_end` / `agent_settled` / stopReason | `PublicEvent`、`StopReason`、Promise と idle を独立に保持 | `agent_end` は一つの core loop の終わりで session の settle ではない。stopReason `error` / `aborted` は Promise reject ではない。tool の start / end は Pi の観測で、tool 成功や副作用停止を保証しない。 |

### 今回の entry の相関と部分射影

`Call.baseline` は call 時の raw ID、`Entry.origin` は `current callId` / `other` / `unknown` の外部根拠である。callId と live message key は観測側の ghost で Pi API 値ではない。`evidence` は指定 chain に含まれ baseline にない、kind が対応し `current` の根拠を持つ entry を `present` とする。`absentOnChain` は **明示された完全性根拠**があり、同 kind の未相関 entry がない場合のみ。そうでなければ `unknown`。assistant は raw で最初に相関した entry を選び、最終・成功応答の選択ではない。ID 差分、役割、順序、本文の一致だけから帰属を確定しない。chain / ID の妥当性、一意性、帰属・完全性の供給は未接続。`project` は call が見つからなければ none、実再 open の成功以外を上部では none にまとめる。reopen の観測時点とその後の変更にも注意する。

### 直接 probe と有限 trace

`packages/core/src/conductor/pi-boundary-probe.test.ts` は adapter を使わず、実 AgentSession、file-backed manager、faux provider、制御した extension を使う。下表の ghost ID、帰属、完全性は fixture に限定した観測者の根拠で、Pi が発行するものではない。

| 直接 probe | Lean 側の対応 | 読み方 |
|---|---|---|
| 通常 prompt・再 open・直後の次 prompt | `normalTrace` / `normalMeetsQ1` / `normalMeetsReadback` | 具体的な観測と仮定を射影した有限例。利用条件だけの一般保証ではない。`noReadbackDoesNotMeetQ1` は再 open 観測を除いたモデル内比較。 |
| handled input | `handled` / `handledDoesNotMeetQ0` / `controlledHandledDoesNotMeetQ1` / `handledWithEffectSpec` | 副作用なし extension の fresh session と、custom message を追記する extension の例。後者は manager branch の観測で、初回 user 前の file flush を意味しない。 |
| user append failure | `appendFailure` | user が live のみに残り、error assistant が raw に残る。次の prompt の faux provider context では失敗 user を含まなかった限定例；これは永続的な除外の保証ではない。 |
| active stream abort / followUp | `abortTrace` / `abortDoesNotImplyEmptyQueue` / `injectedPromptSuccessAndSpec` / `queuedInjectionRecorded` | 両 Promise の await 後に idle と queue を観測。次 prompt 後、この fixture の列順は first、aborted、next、next answer、queued、queued answer。run の最終 assistant は queued 入力の応答。有限例の call 応答 31 の接続面提供は別途与えた対応であり、fixture がその提供を検査したという主張ではない。一般的な必達や固定 grammar ではない。有限列は決着順の一例で、Promise の実際の相互決着順を主張しない。 |
| assistant の追記失敗と error assistant の追記失敗 | `partialReject` / `partialRejectSpec` | error assistant が保存され resolve する場合と、reject しても先に保存された user が残る場合。注入は実書込み前で、物理部分 write は扱わない。 |
| user 追記失敗から retry 後に stop / resolve | `retryAfterFailedInput` / `retrySuccessViolatesSpec` | **Pi の既知不適合例**。`429` 追記失敗後に resolve・branch 最後の assistant は stop だが、今回 user は branch と retry context にない。有限モデルはその応答の call への接続面提供・時点を別途与え、成功かつ追記義務違反を示す。直接 fixture は public `message_end` / `agent_settled` と call ID の対応を assert していない。 |
| message replacement、deferred prompt、retry、双方の persistence 失敗 | Pi 直接 probe と静的根拠 | public event と entry の相関、listener 内 prompt の早い resolve、retry、resolve / reject と live / raw の分離を観測。各々すべての競合や例外の一般化ではない。 |
| `pi-length-recovery.test.ts` | Pi-only 既存例 | compaction failure、context edit、次の prompt と再 open の限定観測。全 compaction を網羅しない。 |

`normalRecordsAdopted` / `normalRecordsHaveSuccess` は非空の人工集合、`missingRecordsNotAdopted` は違反記録を含む集合を検査し、実記録供給や Pi 適合を証明しない。`adoptedNormalSpec` / `normalSuccessAtResolve` は与えた接続観測・時点の有限例。`retrySuccessViolatesSpec` は 429 の限定事実と別途与えた今回応答の相関の下で成功と義務違反を同時に示す。`injectedPromptSuccessAndSpec` は注入混在でも成功・追記が成立し run の最後と異なる今回応答を許す人工例。`omittedFinalViolatesSpec` / `oldFinalViolatesSpec` は提供欠落・以前の応答の流用を拒否する。`queuedInjectionRecorded` / `unreportedInjectionStillOwed` / `acceptedOnlySpec` は処理と受付・報告・保存を分ける。`orderedQueueSpec` / `allQueueSpec` と `reversedProcessingRejected` / `skippedHeadRejected` は連鎖・取得と実処理順を正負で検査し、`unprocessedAllowed` / `clearedQueueSpec` は未処理・clear を許す。`missingQueuedItemRejected` は同じ実処理記録に保存義務がかかることを検査する。`split20Spec` / `split21Spec` は分割した各履歴が局所的には成立すること、`splitRecordsNotAdopted` は reviewer の全操作・全処理を含む分割集合が契約違反となることを検査し、`distinctKindsAllowed` は異なる kind を許す。`outsideAbortTargetRejected` / `omittedAbortedRecordsRejected` / `mismatchedAbortedViolatesSpec` / `missingAbortedViolatesSpec` は対象所属、最終応答の報告と保存の欠落を検査する。`adoptedAbortReady` / `rejectedAbortReady` / `rejectedAbortBusyViolatesSpec` は resolve・reject を含む両決着後の idle を検査する。これらは Pi の一般的な実行到達性や適合の証明ではない。

file-backed manager でも `_persist` は最初の user / assistant まで setup / custom entry を flush しないため、任意の append の正常 return はその時点での物理書込みを意味しない。message replacement は `message_end` 通知前に適用され、入力本文・役割や event と entry の相関は管理と外部根拠を要する。旧 entry の参照は shallow であり、変更しない利用条件を置く。

`beforeUserAppend` は messageEnd 直後の raw 未追記の途中 guard。`staleIdleDoesNotMeetQ1` / `staleIdleDoesNotMeetQ2` は古い idle を使えない有限例、`unrelatedAbortNotBothAwaited` は別 call の abort を相関しない有限例である。これらと `unknownState` はモデル内検査であり、一般の Pi trace の到達性を証明しない。`normalTrace` / `abortTrace` の ghost 相関、選択 chain、利用条件は検査用に与えたもので、これらの供給や実 trace の全順序を証明しない。

既存 DispatchRecovery の「入力を LLM 処理前に session log に記録し、cancel は LLM 処理だけを止める」前提と、handled・append failure を含む Pi 実装の適合は**未接続**。#1210 の[従来の判断](https://github.com/otolab/agents-ensemble/issues/1210#issuecomment-7722547586)は既存モデルの変更や A/B 裁定、リスク受容を行っていない。#1219 の前提採用と理想モデルへの接続は次節に記す。実 provider、listener 妨害の全種類、run 前 abort、非協力 tool、物理部分 write、crash durability、一般的な上下 refinement は未検証。

検証: `(cd formal/lean && lake build --wfail)`、Lean LSP と定理 axioms。既存 Pi 直接 probe 12 件・production typecheck は旧 head `dd98d28f` の結果であり、今回 TS 不変のため再実行していない。試験は fixture・Pi 版・入力を限定する。

## conductor dispatch への接続（#1219）

[#1219](https://github.com/otolab/agents-ensemble/issues/1219) は、ensemble が期待する #1210 の Agent 契約を設計前提として採用する。加えて [ADR 0099](../../docs/adr/0099-interrupt-dispatch-reordering.md) の、send 入力は LLM 処理前に conductor session log に記録され、cancel は記録済み入力を取り除かないという前提を維持する。`AbortSpec` 単独からこの入力保持は導けないが、前提を採用する妨げにはならない。Agent の session log と Issue owner の snapshot は別物である。現 Pi の違反が判明した場合は別バグとして扱い、実適合の証明やリスク受容を前提の採用条件にはしない。

| 接続点 | 採用前提・下部の規則 | 実行層が引き受ける接続と未検証 |
|---|---|---|
| 正常成功 | `AgentUse` の直列 prompt の下で、`PromptSucceeded` は今回 prompt の resolve と今回の最終応答として提供された assistant の正常 `stop` | 今回の call・応答と attempt を相関する。resolve 単独や以前の応答を成功根拠にしない。観測不足から実際の非成功を推論せず、`Send` の分類根拠に応じて failed / unknown を分ける。adapter が観測を供給する |
| interrupt | cancel 呼出し時の対象 attempt と terminal `cancelled` を照合し、上記の入力保持を前提にその batch を再送しない | cancel return 自体は取消の証拠ではない。照合と入力保持は別。遅い fallback は既受理結果を上書きせず、durable ack の確定まで対象停止を維持する |
| reconnect / retry | operation・batch・attempt・generation と三状態を区別し、既存 reconnect・session 同一性・復元契約を維持する | 同一 batch・内容・順序での復旧と同一 session の対応を接続する。reconnect 成功を送信成功としない。failed / unknown 後の履歴への重複可能性と復旧通知は後述の ADR 0098 に従い、取消と混同しない |

この表は将来の接続責務であり、現 runtime の適合や利用者保証の実現を示さない。GitHub の再提示と回答 intent の保存境界は Agent 契約から導けない。旧 worktree の[GitHub 相関](https://github.com/otolab/agents-ensemble/issues/1173#issuecomment-7728238182)と[回答 intent](https://github.com/otolab/agents-ensemble/issues/1173#issuecomment-7728694529)は限定的な観測と未完の材料である。

[Agent session の理想モデル](External/Runtime/AgentSession.lean) は、ADR 0099 の前提に対応する要求を表す。理想 `step` では `send` 後の `saveInput` が入力を `messages` に追加して `inputSaved` とし、`start` はその段階で入力を含む妥当な context に限る。したがって idle からの有効な通常操作列では、モデル上の LLM ターン開始より入力確定が先になる。任意の人工初期状態について、それ以前の `saveInput` の実行を推定するものではない。

[AgentSessionChecks.lean](External/Runtime/AgentSessionChecks.lean) の `abortKeepsMessages` / `rejectKeepsMessages` は、任意の理想状態 `s` と `t` について、それぞれ `step s .abort = some t` / `step s .reject = some t` を仮定し、`t.messages = s.messages` を示す**一段の定理**である。モデルの `abort` / `reject` は取消 API の呼出しではなく対象 prompt の決着を表す。確定後の入力を含む列については、その一段で確定済み message が消えないという対応になる。確定後の tool 等を含む有限操作列は同ファイルの `partialActions` 例で検査している。これらは `AbortSpec` 単独から入力保存を導くものでも、全 runtime trace の保存証明でもない。理想 `messages` と実 session log、今回 call / terminal の相関を接続する責務は実行層に残り、具体 Agent の適合、実際の確定段階の観測、未保存なら未処理であることや物理 crash durability は別である。

### Issue owner・保存・復元の接続設計

以下は実装前の設計であり、現在の runtime が提供する保証ではない。裁定・作業記録は [#1219](https://github.com/otolab/agents-ensemble/issues/1219)、利用者契約は [ADR 0088](../../docs/adr/0088-conductor-durable-inbox-recovery-contract.md) / [0091](../../docs/adr/0091-conductor-uncertain-send-retry-budget.md) / [0098](../../docs/adr/0098-reconnect-batch-recovery.md) / [0099](../../docs/adr/0099-interrupt-dispatch-reordering.md) を参照する。0098 / 0099 は proposed であり、#1219 が指示する既裁定の範囲で用いる。

**境界の採用前提:** producer の識別子は対象を識別し、ack はその識別された対象に作用する。同じ ID は同じ対象として扱う（[オペレータ校正](https://github.com/otolab/agents-ensemble/issues/1219#issuecomment-7731067078)）。この前提の下で conductor は既存 ID を handoff と復元時の照合に使う。内容から別対象を導入せず、ID / token / CAS の再設計、個別 producer の適合証明、全発生保持を前提の採用条件にしない。これは設計上の公理的前提であり Lean の `axiom` 宣言でも、exactly-once の保証でもない。現 monitor の ID 別 pending と ID 指定 ack は静的実装観察であって前提の証明ではない。先の候補方式は採用案ではなく取り下げた調査である。

#### owner と入力

Issue session には、下部 `ConductorState` / `stepConductor` の規則を正本とする **単一 canonical owner** を置く。queue / held の所在と内容、選択・batch、lease、agent 三状態、対象別 stop、hold、inbox gate / budget / charge と履歴を一体として更新する。driver、既存 queue / lifecycle、store writer は入力供給・action 実行・射影であり、独立した dispatch の正本を並走させない。operator-agent の owner、GitHub cursor / pending、worker outbox、Agent session log は各境界のまま残す。`Send.lean` の action は外部 I/O 成功ではなく、`History.lean` は部分履歴で、保存や restart freshness を証明しない。

| 入力元 → owner 入力 | 相関・受理と実行層の責務 |
|---|---|
| operator input / worker outcome / permission / GitHub → arrival・inbox acceptance | 種別・内容・順序・既存 item ID、hold 例外、選択に必要な属性を検証して渡す。permission は下記の登録根拠も実 registry から供給する。producer 所有の再提示元と inbox を区別し、永続受理前に成功を返したり send しない。worker outcome は outbox commit 後から回収を保証し、それ以前は保証外。サイズ・容量の受理前拒否では元を未 ack に残す |
| scheduler / driver → `dispatchSchedule` / `dispatchCommit` / send request | owner の queue / held、priority・eligibility・turn・hold・各 gate から選択し、選択は send でない。commit は同じ順序付き member と payload を batch へ移す。batch scope、item ID、attempt、generation を保持し single lease の下で一度だけ呼ぶ。formatter の完成 request に envelope / recovery notice を含めサイズを測る |
| Agent / adapter → started・result・cancel terminal | 実 call と attempt、提供された今回の最終 assistant と stop を相関する。`finished` は resolve **かつ**今回の正常 stop、観測不足は unknown。failed / unknown の根拠は分け、未相関・旧 attempt の result は新 lease を更新しない。cancel 対象は呼出し時の batch / attempt / generation / trigger；return のみでは終結しない |
| reconnect / availability → operation・result / `batchAvailabilityUpdated` | 明示 `/reconnect` は lease がなければ直接要求し、send 中は即拒否して interrupt を案内する。通常 queue や待機 lane に入れない。自動 reconnect は別。operation・batch・先行 attempt・generation・lease を照合し、受理した send / reconnect / availability を順に反映する。重複無害性を仮定せず send result の `available` で独立上書きしない |
| store / producer → acceptance / ack / discard result、restore | 同じ plan・snapshot revision・対象 ID と保存結果を結ぶ。action 発行や callback 到着だけを rename 成功にしない。不確実結果は失敗確定や空として扱わず停止する。下部の既知 ID guard は acceptance 中、pending、discard、durable batch membership を見るが、実保存・再提示の接続を証明しない |

通常成功は相関済み結果を受理し、durable batch は delivery ack rename 後に当該停止だけを解く。failed / unknown は batch と過去結果を残し、reconnect 成功と次 send を別に観測する。復旧は同一 logical batch / member / 内容 / 順序、新 attempt、最新の復旧通知を使う。自動 retry は残 budget と gate に従い、明示 reconnect **成功一操作**につき対象 batch だけを一度 reset する。failed / unknown の復旧では先行 provider 処理・外部副作用が残る可能性を伝え、session log に入力が重複し得る。agent 直前結果は起動時 unknown、成功 send で succeeded、failed / unknown send で failed、照合済み cancel は不変、reconnect 成功 / 相関済み availability true は unknown、失敗 / false は failed。相関は下部 guard に従い、後着でも受理された更新を反映する。

interrupt は短い整合区間の終了時に現在の send を対象とする。対象と terminal `cancelled` の照合だけが取消の根拠であり、照合済み batch は再送しない。charge の対象世代の一回訂正と閾値通知訂正を適用し、durable ack の確定まで停止を保つ。API 不在 / reject は warning 付き next fallback、正常完了は通常成功、照合不能や failed / unknown は取消と推定しない。遅い fallback / 旧結果で確定済み結果を上書きしない。Agent の入力保持は別の採用前提であり、取消が外部副作用を巻き戻すとは言わない。

`initialPrompt` は通常 batch ではない。失敗後に batch を捏造しない。明示 reconnect 成功はその初回失敗由来の確認を解き「再送対象 batch なし」と示すが、send 成功や他 gate の解除ではない。Cursor bootstrap が確認済み incomplete のときだけ次の eligible event または復旧 request に compiled prompt を添え、旧 store の unknown は明示判断を待つ。初回 CLI / environment 入力は別 queue item。初回処理の一部や session log の状態を推測しない。再開時、保存根拠のない初回結果は不明として関連停止を保持し、送信済みとも未送信とも断定しない。

#### 保存 A・復元の対応

既存 `SessionResumeStore` と session write lease を拡張し、別 durable owner / store を設けない。既存 `conductorAgentId`・backend・session / resume の同一性、Cursor bootstrap、worker / open question、GitHub cursor を維持する。permission の raw payload は secret を含み得るが ADR 0088 の保存範囲に従い保持し、session log にも残り得る。未完了 item は期限削除せず、容量不足では新規受理を止めて通知する。下表は保存する**意味と復元先**であり、現在の store に下記 canonical fragment が既にあるという主張でも、最終 wire schema でもない。

| 保存する情報 | 検証・復元先 |
|---|---|
| snapshot version / revision、owner の ID 発行 sequence、session identity | 既存 store の同じ ownership / lease で読み、形式・所属・参照整合と freshness を検証。再起動後の ID 衝突、古い generation / 同 snapshot の重複適用を拒否し、正当な再読込と再適用を区別する。外部 store の巻戻し一般を検出する保証は追加しない |
| 未選択 item の ID・kind・payload・属性・queue / held 順序、hold・selection continuation・turn、隔離対象 | canonical owner の対応する所在と内容へ一括復元。未知は空にせず、未選択は eligibility / priority / hold に戻す。permission の生存不明は下記の隔離へ |
| 確定 batch の scope / ID・ordered member と不変の request 内容、notice、attempt / result / history、generation・budget / charge・訂正、理由別 gate / stop、discard 済み ID | 内容と membership の参照・一意性・対象 / 世代を検証し、owner の batch / history / inbox / stop に復元。完了や discard の状態は各確定点で反映し、discard 後の同一 producer item を復活させない。既存の discard 防止を一般 dedup 台帳に拡張しない |
| producer cursor / pending、回答 intent / receipt、bootstrap 状態 | 各既存 producer・回答照合・bootstrap の復元先に渡す。inbox と矛盾する組合せや不明な旧形式を成功 / 既知空に変換しない |

復元は同じ検証済み snapshot 全体から候補を組み立て、すべての必要参照・revision・ownership を確認してから一括 install する。その間は admission、handoff、provider dispatch を抑止する。部分適用・古い結果・不正 snapshot は進めず、同一 snapshot を再読込して回復できるよう正本を保持する。未対応の旧 snapshot に情報がない場合は既存の移行・明示判断に従い、未知を既知空と偽らない。再開時に live lease / resolver を復元しない。保存済み確定 batch で provider 呼出し前か結果が不明なら delivery-unknown として扱い、restart notice と元 batch を同じ request で送る。ack 確定済みなら再送しない。agent 状態は restart 時 unknown、既存 session identity で resume し、別 Agent を新規作成して同一 session とみなさない。

主な commit 点は (1) **inbox admission** の snapshot rename 後に受理・成功応答、(2) **batch 確定 / invocation marker** の保存後に provider 呼出し、(3) **terminal / delivery ack** の snapshot rename 後に当該 batch の停止解除、(4) **discard** と再取込抑止の同時確定後に当該 gate 解除。GitHub は (1) で pending 削除と inbox 追加を同一 snapshot rename で確定する。既知 ID の再提示は既存 guard の意味で照合し、保存前拒否や rename 未確定を handoff 成功にしない。producer handoff と (3) の delivery ack / それに伴う cursor 更新は別境界である。

保存 A の permission 付き初回確定では、先行 write を待ち候補検証・serialization を済ませた後、最終登録照合 → 同期 write / rename → canonical commit → provider 呼出しを callback / await / 再入のない同一 JS turn で行う（[合意](https://github.com/otolab/agents-ensemble/issues/1173#issuecomment-7723838728)）。rename 後・provider 前 crash も保存済み確定 batch を unknown として復元する。同期 I/O、getter / serializer の再入と lease 有効性を検証する。invocation 不明は保守的に budget 1 単位、確実な呼出し前の一時失敗だけを除外し、3単位は物理 invocation hard cap ではない。

保存結果が不確実なら新規 write / handoff / provider を停止し、現在 lease と owner を保持する。restart の検証済み snapshot または既存の照合で旧値 / candidate を確定し、owner と保存済み revision を整合させてからのみ解除する。照合不能・lease 失効・不整合なら所有権を保持し、勝手に成功や再送を決めない。全経路への live 照合を新義務にせず、ack-only retry は send budget に含めない。稼働中の成功観測後 ack 保存失敗は ack だけを retry し停止・通知、ack 前 crash 後は unknown に戻る。rename は application commit であり fsync / 電源断保持や外部副作用の一回性は保証しない。

回答は既存の質問 before / after・回答と event を **intent 保存 → YAML 更新 → queue 追加 + receipt 保存** の順で扱う。成功応答と queue 公開は最後の保存後。復元は保存済み intent を before / after の YAML と照合して続行し、競合は停止する。receipt は質問・item・回答・時刻を対応づけ terminal 後も保持し、既存契約の同一 replay は新 item を作らず、異なる回答は拒否する。YAML だけから未処理と推測しない。旧 worktree の回答 intent 照合は限定 probe であり、全保存経路の live 照合の証拠ではない。

permission は実 registry の**登録単位**を受理・選択時に照合し、終了 / 置換を確認した未選択 queue / held の当該通知だけを内容とともに退役する。単なる ID 不在や古い登録の終了を新登録の終了根拠にしない。確定 batch は登録終了後も同内容・同 membership で再送し、新しい全停止や分解を設けない。再送 / 復元の通知は履歴であり live resolver や権限を復元しない。現登録なしの応答は拒否し、現在の依頼との違いを表示・文書・実経路で確認する。同 ID の別登録を旧応答で誤解決しないことは既存 API からは証明されていない。restart 後の未 batch permission で登録生存が不明なら失効と決めず対象のみ隔離し、明示確認 / discard で解決する。他 item / gate と batch 単位の既存 discard 条件は保つ（[inq-3](https://github.com/otolab/agents-ensemble/issues/1173#issuecomment-7687002659)、[inq-4](https://github.com/otolab/agents-ensemble/issues/1173#issuecomment-7687628831)、[inq-5](https://github.com/otolab/agents-ensemble/issues/1173#issuecomment-7723351213)）。現行の下部 Lean には登録相関退役が未接続である。

##### permission 登録相関・退役の入力境界

- **受理時の根拠:** `PermissionPipeline.evaluate` が deferred として `PendingPermissionRegistry.add` した直後、`admitConductorPermission` の `onDeferred(pending)` が受け取る実 registry の `PendingPermission` と request ID・worker ID を、通知の owner item ID に結び付ける。`presentPendingPermission` の表示用 copy や本文・createdAt・ID 一致だけを登録根拠にしない。登録直後から捕捉までの連続性と現在の `get(id)` を確認できない場合は、別登録に結び付けず照合不能とする。捕捉は表示・通知 callback より前に行う。これは実行層への配線設計であり、現在の `onDeferred` が owner へ根拠を渡しているという観測ではない。
- **比較と連続性:** process 内で登録時の実 entry 参照と registry の `get(id)` を比較するだけでなく、その登録以降の当該 ID の `add`・`take`・`takeForWorker` による終了 / 置換を、後続 callback / 通知より前に漏れなく owner に反映し、捕捉した登録が途切れていないことを確認する。`takeForWorker` は返された entry と対象 worker を照合する。同一 object の再 `add` も元登録を終了 / 置換したものとし、再び同じ参照になっても旧根拠を復活させない。既存 registry の変更経路でこの連続性を観測できない期間・経路があれば、その期間をまたぐ参照一致は根拠にせず照合不能にする。これは process-local な登録と item の関連付けであり、永続 token、外部 API、worker 再照合 API や restart をまたぐ同一性を新設しない。
- **選択・最終保存:** 未選択 queue / held から選ぶ際に捕捉根拠と現在の登録を照合し、候補作成後も、先行 write 待機と serialization の後、上記の同期確定区間の先頭で全候補 permission を再照合する。同一登録と連続性を確認できた場合のみ、その item を含む batch の保存・commit・provider 呼出しへ進む。他の gate・lease・選択 guard も引き続き必要。最終照合と provider 呼出しの間に callback / await / 再入を許さない。

| 照合結果 | owner と実行層の処理 |
|---|---|
| **同一登録を確認** | owner に結び付けた未 batch item を通常の eligibility / hold / gate で選択する。確認は permission の allow / deny でも配送成功でもない |
| **元登録の終了 / 置換を確認** | 対象 item と捕捉した登録の対応、および未選択・未 batch の所在を再確認し、inq-3 の限定退役でその item を queue または held と内容から一緒に除く。新登録や他 item / gate は変えず、delivery ack / discard / 成功に読み替えない。候補は再選択し、退役前の候補を保存・送信しない |
| **照合不能** | 未受理なら受理成功・provider 呼出しを行わない。保存済みの未 batch item なら、失効と決めず内容・所在を保持して対象だけを送信から隔離し、明示確認 / discard の既存導線に渡す。他の eligible item と gate は通常どおり扱う。registry 不在だけでは対象登録の終了を恒久的に証明せず、参照だけで restart 後の生存を推定しない |

代表競合と期待結果:

1. 登録 A の通知が遅れて到着する前に同 ID の B が `add` された場合、A に結び付く登録根拠と A の置換を確認できれば、受理済みの A の未 batch 通知だけを退役し、未受理なら A を受理しない。いずれも B は変更しない。A と登録の対応や置換を確認できなければ A を B と結び付けず照合不能として扱う。ID や本文の一致だけから B の通知とみなさない。
2. A の cleanup 結果が B の登録後に遅れて通知されても、cleanup が示すのは A の終了だけであり、A の item / 登録に照合した限定退役に限る。owner は B の item や registry entry を削除しない。これは worker 単位 cleanup 自体が現在の B を対象にするかどうかとは別の話である。A の終了を示す根拠がない単なる ID 不在は退役根拠にしない。
3. 選択後・最終照合前に A が終了 / 置換されたら、最後の照合で A を退役または照合不能として隔離し、古い候補を commit / provider 呼出ししない。同じ instance の再 `add` でも連続性を失った A を現登録とみなさない。最終照合から同期 commit / provider 呼出しまでの区間には登録変更を割り込ませず、commit 後の終了は確定 batch を巻き戻さない。
4. restart 後は process-local な entry 参照・連続性を復元できないため、未 batch 通知は対象のみ unknown として保持・隔離し、明示確認 / discard に渡す。確定 batch は inq-4 に従い同内容で復旧し、履歴表示を live 権限としない。

上記は未選択通知の登録相関・退役の接続であり、`resolveAndFulfill` が現在の registry entry を ID で解決する既存 API に、同 ID の別 live 登録への旧応答を拒否する新保証を加えない。実登録なしの応答拒否、履歴と現在の依頼の表示の区別は後続の実経路で検証する。通常 UUID や producer ID の採用前提を permission 応答の安全性の証明に使わない。

#### 旧成果の扱いと後続ゲート

旧 #1173 は参照材料であり一括移植しない。旧 owner / snapshot の相関・整合検査、回答 intent / failure probe、permission・reconnect の有限例は設計材料として再評価する。旧 GitHub 方式や旧 control lane、全 test pass の主張は採らない。旧 full core の **96 failed / 2529 passed / 7 skipped** は当時の結果で、driver 33・transition 21・inbox 12・provisional removal 11・queue 9・session 8・issue 2。API 消滅による fixture failure を含むが全件 obsolete や同一原因とは断定しない。旧 trace は 11例104段の限定比較であり全面移行ではない。

後続実装は (1) canonical reducer / permission の必要な契約と trace を揃え、(2) queue・hold・lifecycle・driver を同一 owner に一体接続、(3) store A・admission / batch / ack / discard・回答 intent と検証済み restore、(4) Agent 観測・producer handoff・permission・initialPrompt を主経路に繋ぎ、(5) 回帰・利用者文書 / changeset を仕上げる。段階的作業中も二重 owner を本番正本として並走させない。

旧 test の保護は削除せず移行先を明示する: `NoEventLoss`・選択 / queue / hold / 内容と通知は owner の reducer と driver の実経路へ、登録 guard / stale / 隔離は実 registry と restart へ、確定 batch の本文・順序・各 gate / budget は send・retry・保存復元へ、provider body と inbound / session log は実 session の request assertion へ、回答・保存失敗は intent / YAML / receipt と別 process restart へ、operator-agent は独立 owner の既存 suite へ。置換できない保護の削除は理由を記録しレビューする。

実装受入では `pnpm test`、`cd formal/lean && lake build --wfail`、再作成 trace の不一致 0 と比較不能範囲の明示、受理保存→応答、batch 確定→provider、terminal→ack→cursor、intent→YAML→queue + receipt と代表的 restart / 保存失敗を確認する。stale / duplicate / 再入、permission、他 gate、初回 prompt、実 provider body の保護も検査する。利用者文書・changeset・独立レビューが必要。

### 検証範囲と未接続

Agent の観測供給・対象相関、owner / store / producer の実行経路への接続、および具体 Agent / producer の採用前提への適合は未検証である。有限 trace、静的対応、旧 probe はそれぞれの範囲の証拠に限り、runtime 全域や外部 exactly-once を示さない。`successAtResolve` / `adoptedSuccess` / `adoptedAbortedSaved` / `drainFifo` の以前の Lean LSP 検査は標準 `propext` を報告したが、それらは各 Spec / 記録の仮定下の定理であり、前提供給や runtime 接続の証明ではない。

## スレッドを介した二者の対話（#1188・#1205）

#1303 の個別・全体の Thread 独立外形、基底モデルの時刻なし対象部分の具体充足と前提は [Thread/README.md](OperatorAgent/Thread/README.md) を参照。#1314 の同期書込み・停止・読取り・再開・既読位置と External の限定接点、要求候補と未接続も同文書に記す。親の保存スロットとの構造的一致と履歴射影に加え、[中間](Bridges/ThreadStorage.lean)で追記成功・既知失敗・通常停止再開時の Thread ID・投稿者の履歴射影を下部の保存状態と条件付きで結ぶ。全体の下部置換や実保存の証明ではない。

#1220 の assistant I/O・取込み計画・投稿 ref の責務と未接続は [ThreadDialogue.md](Bridges/ThreadDialogue.md#assistant-の入出力1220) を参照。既存下部の局所対応と実装への未接続は引き続き区別する。

上部 [`ThreadDialogue/Model.lean`](OperatorAgent/ThreadDialogue/Model.lean) と [`ThreadDialogue/Agents.lean`](OperatorAgent/ThreadDialogue/Agents.lean) は operator-agent の構造の性質文面であり、#1188 の inq-14 で人の合意を得た。operator と assistant は独立した会話履歴を持つ LLM Agent(+harness) で、共有スレッドは共通 LLM 履歴ではなくそれぞれの外部媒体。operator はユーザー対話とスレッド操作、assistant は外部イベント・スレッド内容の整理と記録、および conductor への送信を担う。通知、内容観測、LLM 入力・判断、harness の操作は区別する。conductor 内部は対象外。別 OS process や session 復元方式は決めず、実装の構成・接続も保証しない。共通 factory は共有履歴や同じ dispatch policy の根拠ではない。詳細な再利用済み・候補・政策差分と未接続は [ThreadDialogue.md](Bridges/ThreadDialogue.md) に置く。

| 上部の関心 | 既存下部の局所的な接点 | unmapped・境界 |
|---|---|---|
| assistant のイベント整理と記録 | selection core は外部が準備した候補位置の優先選択のみ | スレッドの意味判断、分割・統合、general への記録と保存は **unmapped**。選択は追記や配信を意味しない。 |
| 通知・保留 | hold core は二つの gate と OR edge の局所判断 | 二者の担い手、書き込み通知と再通知は **unmapped**。現行 queue は report の移動と通知を担う。 |
| watch ack | ack core は一回の ack の段階・retry 要求 | スレッド追記との相関・順序と停止後の回復は **unmapped**。ack は記録成功や conductor 回答の receipt ではない。 |
| 依頼と conductor 送信 | #1207 の `AgentHarnessContract` は統合入口で抽象試行の発行要求・初回結果取込み・再送判断を記述する。現行の通常 message と open question 回答には UDS 実装がある | 実 ID・観測の対応とこの下部の接続は **unmapped**。実装一致や復元を保証しない。 |
| スレッド・既読、アーカイブ | 新設計の [`thread-storage` 下部](Packages/operator-agent/src/thread-storage/Contract.lean) と稼働中の既読・受付順の slice は局所的な履歴、追記拒否、general、既読、FIFO と保存根拠を記述 | 五操作（reopen を含む）の同期 success は次の抽象読取りに反映され、失敗は不変。TS の配置は未決で、物理保存・回収や上下 refinement ではない。実受付・保存根拠、選択と追記の接続は **unmapped**。既読保存は best effort で、遅れれば再開後に相手投稿が再び未読になる場合がある。 |

受信、追記、送信試行、結果不明、queue 受付の観測を区別する。通常文からの判断と送信試行は上部の有限例で接続するが、実行層は未接続。inq-13 により、不明を異常結果として記録・assistant に返し、harness による当該試行の自動再送を禁止する。operator 相談は保証しない LLM 方針で、新たな LLM 呼び出しや元書き込み ID を一律停止条件にしない。不明試行の自動再送事象と実試行の相関・記録返却は [#1193](https://github.com/otolab/agents-ensemble/issues/1193) に未接続。例は上部 relation の有限履歴で、実装の到達性、保存成功、exactly-once、全受信イベントの記録や最終配送を示さない。

### Agent + harness の新しい下部（#1207）

[`Packages/core/src/agent-harness/Contract.lean`](Packages/core/src/agent-harness/Contract.lean) は、対応 TS export のない新規設計の暫定下部である。実装との一致は未検証。`HarnessState` は別寿命の Agent 進行・外部 tool 試行・抽象 allocator を持ち、`stepHarness` で要求から試行・初回結果取込みまでをつなぐ。局所検査の範囲であり、上部や runtime との refinement ではない。

| Agent | 骨格の接点 | 政策と未接続 |
|---|---|---|
| operator | user 入力・スレッドの明示入力、model・tool の進行 | 対話や pull、入力選択と操作の政策。保存・通知、実履歴との対応は未接続。 |
| assistant | 外部入力・スレッドの明示入力、model の tool 送信試行 | 内容整理・送信の判断。watch 取込み、スレッド記録、通知、実行層への相関は未接続。 |
| Issue conductor | 外部入力の受理・選択と model の進行 | worker・permission・GitHub 等の政策、batch・優先順位と実装への対応は未接続。既存 model send lease と外部試行を同一視しない。 |

`CallId` は一 model 内の tool 呼出識別子。新規要求の検査、抽象 ID 発行、waiting 記録、未返却 `(call, attempt)` と使用済み call の登録、ID 付き送信要求は一遷移であり、拒否に部分更新・送信 effect はない。初回結果は骨格が相関し、元 model が稼働中なら実行中 context、終了後なら後続入力へ取り込む。結果返却で未返却対応だけを消し、使用済み call は model 終了まで残して同 model 内の再要求を拒否する。終了時には両者を消し、試行記録と allocator は保持する。次 model は同番号を使えるが古い attempt の結果は混ぜない。不明既報後の遅延確定を記録のみに反映する意識的な判断は別である。

再送判断は waiting / unknown / failed / accepted / missing を区別し送信しない。failed retry 実行は未モデル化で、禁止や全 tool API の完成を意味しない。hold、selection、watch ack の既存局所契約は政策の材料であり、新下部への実行時接続を保証しない。owner ごとの allocator の実管理、実 ID 対応・再起動後の衝突回避、結果の真正性、自動操作の分類、I/O と保存の atomicity、結果到着・処理完了は外側に残る。詳細は [ThreadDialogue.md](Bridges/ThreadDialogue.md) を参照。

## #1172 の規則分類（#1180）

ADR 0099 の書き直し後の静的照合。次の表は旧 #1172 の各規則について、廃止・置換・維持と対応の限界を個別に記す。一般 trace、上下の refinement、実行時到達や保存完了の証明ではない。通常 queue / held / selection と interrupt 専用の保留・順序を混同しない。

分類中の「支えている」は記した有限例や局所対応に限る。「判定できない」は対応する情報・入口が不足することを意味し、実装が不適合だと断定しない。#1163 の item 規則も別 view のまま維持する。

### 具体化した対応と未接続

旧規則4件に加え、#1180 の新規 `AgentResultRecord` を示す。

| 上部の規則 | 暫定判定 | 下部の対応と根拠 | 残る判断・未接続 |
|---|---|---|---|
| `InterruptedHeld` | 置換 | 照合済み cancelled は `CancelTermination` / `InterruptBudgetCorrection` で終結と計上訂正を表す。 | 対象と terminal 結果・計上根拠の実供給、上下の全射影は未接続。 |
| `GateRemovalEvidence` | 維持・改訂 | 閾値跨ぎの対象 budget 訂正と normal の相関済み通常完了・照合済み取消による寿命終了、ack / discard の根拠を区別する。 | 根拠の実供給と上下の全射影は未接続。 |
| `NormalFinishRelease` | 維持 | 相関済み normal finished は対象 budget gate のみ除き、budget・hold・他 gate を維持する。 | 上部 completed 履歴と下部 active batch 除去の射影は未接続。 |
| `AgentResultRecord` | 追加・限定支持 | 【有限検査】正規 send / reconnect / 相関済み報告と取消の三状態更新、二結果順を局所検査。 | 全 view / event の射影、報告と正規結果の同一性、相関の実供給は未接続。 |
| `RestartRestoresSavedInterrupts` | 廃止 | interrupt 専用の保留・順序とその restart 復元は不要。 | unknown batch の部分入力組立は `TypedRestore` で別途維持し、全 phase の復元を保証しない。 |

### 残る49規則の静的対応

【分類方法】「支えている」は必ず各行に書いた条件・入力範囲に限る静的支持であり、行全体・runtime への適合を意味しない。「支えていない」は明記した直接対応の下の具体的不一致、「判定できない」は必要な状態・観測・入口の対応が欠ける場合。「下部の範囲外」は実行層の引受先と前提を記載する。一般証明がないことだけは判定不能の理由にしない。下部の `Send` / `InboxBudget` / `History` / `Hold` は `Packages/core/formal/conductor/transition-core/` 配下。共通の未接続は caller の入力妥当性、非同期順序、初期状態と実行層への配線であり、右欄に行固有の不足を記す。

| 上部規則 | 暫定分類 | 対象範囲・静的根拠 | 未接続・前提 |
|---|---|---|---|
| `WellFormedPreserved` | 維持・判定できない | 上部 view の局所 well-formedness と下部 `dispatchCommit`・seen ID が材料。 | ID・member・初期条件と全遷移の射影は未接続。 |
| `ResultCorrelation` | 維持・改訂 | `ResultCorrelation` は対象 lease・attempt と terminal cancelled を相関し、未完了 reconnect への lease 引継ぎも区別する。 | driver による正しい terminal 分類と全射影は未接続。 |
| `HistoryPreserved` | 維持・支えている（受理後の result 履歴の追加） | 【静的対応】`History.normalResult` / `applyInbox` の result 受理は既存 results に追加する。attempt は invocation 等で既存 entry を更新する。 | 初期以前、全未解決 batch の `SameContents`・attempt 全履歴と restart の再構成は別途必要。 |
| `CancelDoesNotSettle` | 維持・改訂 | begin / fallback は対象と generation を照合し lease・budget・通常 hold を保つ。fallback は対象付き warning を要求する。 | warning 受領と cancel API・結果の実相関は未接続。 |
| `ReleaseHeldInOrder` | 一部廃止・一部維持 | interrupt 固有の保留列と元順復帰は廃止。通常の明示解除で hold を false にし lease を保つ条件は `HoldRelease` に維持。 | 上部の有限例は下部や runtime との一般対応を示さない。通常 hold の queue / held は別に維持する。 |
| `PendingInterruptRetained` | 廃止 | 中断 batch を後で再送するための pending 保留は設けない。 | 未確定取消の相関情報と通常 queue は別に維持する。 |
| `InterruptOrderRecorded` | 廃止 | interrupt 順序台帳と hold の同時登録は不要。 | `pendingCancel` は未確定対象の相関のみを保持する。 |
| `InterruptOrderPreserved` | 廃止 | interrupt の順序台帳とその保持義務は不要。 | 取消後の入力選択は通常 selector に委ねる。 |
| `InterruptPrecedesRedispatch` | 廃止 | trigger 先行と中断 batch の再送は不要。 | 独立した gate は迂回しない。 |
| `HoldPersists` | 維持・改訂 | 通常 hold は明示解除まで保持し、interrupt 開始・確認は変更しない。明示解除後の条件は `HoldRelease`。 | restore 供給値と実行側の明示解除の区別は未接続。 |
| `HeldDoesNotBypass` | 廃止 | interrupt 保留 batch を前提とした固有規則は不要。 | 通常 hold / gate の独立した選択制約は維持する。 |
| `StartCorrelation` | 維持・改訂 | lease・gate・agent status・対象取消観測・request を条件とする。 | 上部観測列と下部 state の一般射影は未接続。 |
| `BatchObservationCoverage` | 維持・判定できない | `dispatchCommit` は ordered member を固定する。 | member ごとの dispatch 観測履歴の一回性・同一 attempt への射影は未接続。 |
| `NoUnjustifiedReplay` | 維持・改訂 | reconnect / 明示 resend / restart の根拠を区別し、取消済み batch の再送を除く。 | 操作履歴と notice の上下射影は未接続。 |
| `ExplicitResendOnce` | 維持・判定できない | 明示 origin は自動計上しない局所材料。 | 上部 resend operation ID の一回性・履歴と有効消費への射影は未接続。 |
| `ReleasedHeldPriority` | 廃止 | interrupt による ready 優先と先行 trigger 例外は不要。 | 通常 selector の選択条件は別に維持する。 |
| `InterruptedRedispatch` | 廃止 | interrupt 由来の元 batch 再送は行わない。 | failed / unknown の reconnect 復旧は別。 |
| `ReconnectRedispatch` | 維持・判定できない | `batchReconnectRequested` / `reconnectResult` と `normalCommitted`〜`autoRetry` が局所材料。 | 上部成功観測、直近結果、同一 request と runtime callback の相関は未接続。 |
| `FailureWaitsForRecovery` | 維持・支えている（matching batch の failed / unknown 受理） | 【静的対応】`InboxBudget.stepDetailed` の result は先行 attempt を記録し phase を unknown / exhausted とし、`Send.sendResult` は対象 batch の recovery stop と history を記録する。 | 上部 `LastResult` / `recoveryWaiting` との対応と caller の結果分類は未接続。 |
| `FinishedAndAck` | 維持・改訂 | durable の通常完了と照合済み取消は ack 待ちに入り、ack 保存成功まで send を停止する。 | 保存や通知成功、上部全 view の射影は未接続。 |
| `NewObservationsSupported` | 維持・判定できない | accepted receipt / history は局所事実を記録。 | 上部 observation 全種と発生 event の射影、caller の結果分類は未接続。 |
| `ObservationsPreserved` | 維持・判定できない | `History` は結果等を追加するが上部 observation 列そのものではない。 | 上部観測列の owner と初期観測の対応がない。 |
| `WorkerFailureNotification` | 維持・限定 | 下部は通常 completed の対象 worker failure について整理要求を出す。取消は送信成功ではない。 | 実整理・受領や上部の全結果分類との射影は未接続。 |
| `FailureRemovalEvidence` | 維持・判定できない | 完了時 action と discard が局所材料。 | 未処理集合の正本・実整理・全除去経路の根拠は未接続。 |
| `NotificationCorrelation` | 維持・判定できない | `workerFailuresDelivered` は batch に対応する要求。 | 上部 notificationCleared と attempt / result の同一性、実受領ではなく要求という差は未接続。 |
| `ReconnectStarted` | 維持・支えている（独立と送信中 automatic の局所受理） | 【静的対応・有限検査】独立 `batchReconnectRequested` と、send lease を保つ `automaticReconnectStarted` は対象・世代・未使用 operation を照合し budget を変えない。後者は開始済みの登録で action を再発行しない。 | start の実行と登録の整合、ID の供給と上部 PendingAttempt の射影は未接続。 |
| `ReconnectOperationCorrelation` | 維持・支えている（独立と送信中 automatic の局所相関） | 【静的対応】automatic は operation / batch / attempt / generation と結果状態を保持し、重複・異対象を拒否。 | 上部 activeReconnect へは `result = none` のみ射影する候補。結果先着後の下部記録は send 決着待ちであり、上部の active 操作ではない。全 view と driver ID は未接続。 |
| `ReconnectCorrelation` | 維持・支えている（局所 automatic 結果・非 reset） | 【有限検査】両結果順、lease 引継ぎ、異 operation / batch / attempt / generation、重複と成功時 budget / generation 不変。独立経路も維持。 | 実際の開始・結果と観測の接続、completed history と除去済み active batch の射影は未接続。 |
| `LeaseChangesOnlyOnEvidence` | 維持・支えている（有限の send / reconnect 引継ぎ例） | 【有限検査】send 結果または中断確認は未完了 operation に lease を渡し、その結果が解放。結果先着では send lease を保持する。 | legacy inbox の preTransient と上部 event の対応、restore / discard との競合、全状態射影は未接続。 |
| `UnmatchedReconnectStops` | 維持・判定できない | stale / 異対象の拒否は有限例。 | 上部の unmatched による全 eligible 停止・warning と外側の誤帰属防止は未接続。 |
| `ReconnectOpportunity` | 維持・判定できない | batch reconnect 後の再試行には有限例がある。 | 上部 eligible と下部 gate / phase の対応、fresh ID の供給前提が未接続。scheduler の公平性は上部も要求しない。 |
| `ExplicitReconnectReset` | 維持・支えている（受理済み新規 operation の明示成功） | 【静的対応】`batchReconnectRequested` / `reconnectResult` は対象と世代を照合し、`InboxBudget.resetBatchBudget` は対象を0・世代更新、他 batch の読値を維持する。既出 operation は開始を拒否。 | 上部 `resetOperations` と有効消費 ledger の射影、実 ID 供給は未接続。 |
| `ReconnectIsolation` | 維持・支えている（matching batch reconnect の局所性） | 【静的対応・有限検査】明示成功の対象 budget reset、durable 復旧停止と他 gate / hold 保持。上部で復旧停止の生成を durable に限定。 | 上部全 gate / exclusive の寿命と実行層状態は未接続。有限射影は全 trace を示さない。 |
| `ExclusiveUntilAck` | 維持 | durable recovery stop は matching ack / discard 保存成功まで保持する。 | 全入口・restore・上部 view の射影と保存完了は未検証。 |
| `DiscardAfterCommit` | 維持・判定できない | 対象 discard action / gate の局所遷移がある。 | batch 全体の墓標と再取込抑止の保存確定は reducer 外で、結果の真正性と他 gate 保持の射影は未接続。 |
| `BootstrapDecisionOnly` | 維持・下部の範囲外（実行層の責務） | 旧 Store の unknown 判断・保存は bootstrap / store owner。 | 下部は同じ判断保存関係を持たず、実行層の保存結果と射影は未接続。 |
| `DeferredPresentationHonest` | 維持・下部の範囲外（実行層の責務） | UI / session 表示 owner が受理・保留・相関済み中断を区別する必要がある。 | 下部は表示 view を持たず、因果付き表示は未接続。 |
| `DeferredApplyOpportunity` | 維持・下部の範囲外（実行層の責務） | 整合更新区間と deferred 適用は session / driver owner。 | 上部 `deferredApplicationAvailable` は前提付きのモデル内存在証明で、runtime 接続ではない。 |
| `DeferredAppliedAfterWindow` | 維持・下部の範囲外（実行層の責務） | 同一 process で区間終了後に適用する進行は session / driver scheduler owner。 | 公平性・wake-up・終了しない区間は未検証。 |
| `HoldExemptEligibility` | 維持・判定できない | `Hold` / `Selection` の例外選択が局所材料。 | 上部 singleton batch の otherwiseEligible と `eligible` の射影は未接続。 |
| `NoBatchReconnect` | 維持・判定できない | 独立 reconnect の lease / 結果は局所材料。 | bootstrap、confirmation、送信数と no-batch 観測を合わせた view は未接続。 |
| `NoBatchNextRequest` | 維持・下部の範囲外（実行層の責務） | 初回 prompt と eligible event の選択・request 構築は session / driver owner。 | bootstrap decision と同一 request の対応は未検証。 |
| `OneShotSafety` | 維持・下部の範囲外（実行層の責務） | 非 TTY one-shot の admission、shutdown 前の復旧、error 表示は session / CLI owner。 | 下部の停止・budget は部分材料だが全 view は未接続。 |
| `OneShotObservationsSupported` | 維持・下部の範囲外（実行層の責務） | session / CLI が reconnect・send・error 観測と実結果を区別する必要がある。 | 観測正本と初期履歴は未接続。 |
| `OneShotOpportunity` | 維持・下部の範囲外（実行層の責務） | session / CLI が前提成立時の各操作経路を提供する必要がある。 | 存在性は未検証であり成功・時間・公平性を意味しない。 |
| `AcceptanceConsistent` | 維持・判定できない | 下部 `queueArrival` は選択属性と内容を保存。 | 旧 Flow item 状態と accepted 観測の iff / 同一 kind は未接続。保存 commit の保証ではない。 |
| `PendingDiscardConsistent` | 維持・判定できない | 下部は batch discard を持つが旧 Flow の pending item → discarded 観測とは異なる。 | 対象・同一 kind と iff の射影は未接続。 |
| `WatchRetryConsistent` | 維持・判定できない | watch report の外部 scope と requeued 観測を要する。 | 下部と runtime に scope の独立した根拠と item 状態の iff は未接続。Issue interrupt と混同しない。 |
| `CompletionRecordConsistent` | 維持・判定できない | matching lease / history は局所材料。 | 旧 Flow の completed 集合、外部 accepted 分類、相関済み結果との iff と既存記録保持は未接続。 |

### 旧 #1172 inq-1：計上の訂正は維持

有効消費の訂正は維持する。`ChargeEvidence` は batch / attempt / 世代・計上済み / 未計上 / 訂正済み・閾値・通知要求済みを別に表し、照合済み取消時に未訂正の自動 invocation の１単位だけを除外する。明示 resend や未計上では減額せず、再確認で二重除外しない。旧 interrupt 保留・順序の維持は廃止した。owner の根拠の真正性、driver からの相関供給、process 越しの保存は未接続。

### 旧 #1172 inq-2：閾値訂正と独立 gate は維持

計上訂正による解除は、閾値以上から未満に跨いだ場合だけ。[`DispatchRecovery/ComparisonChecks.lean`](Bridges/DispatchRecovery/ComparisonChecks.lean) は下部 [`ContractChecks.lean`](Packages/core/src/conductor/transition-core/ContractChecks.lean) の fixture を使い、durable の 3→2、未計上 3→3、人工状態 4→3、他 gate の保持を有限検査する。通知訂正は要求であり受領ではない。durable recovery と budget は別理由であり、取消後は ack gate と、存在する対象 recovery stop を ack 保存成功まで保つ。

[#1180 セッション inq-2](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684442582) は別の寿命終了根拠として normal の照合済み取消で対象 budget gate を解除する。上部 `NormalCancelEvidence` / `CancelTermination` と下部 `InboxBudget.interruptConfirmed` はこれを表し、未計上・非閾値跨ぎでも他 gate を保つ。`DispatchRecovery/Example.lean`、`ContractChecks` と `DispatchRecovery/ComparisonChecks.lean` の有限例は局所条件・人工入力を示し、上下の全遷移の refinement や runtime 到達性・実際の照合供給を示さない。旧 #1172 の ADR 0101 番号付き判断とは区別する。trigger 先行、回復 gate の interrupt 例外、因果鎖と中断 batch の再送は廃止した。

### 裁定材料の補足

- normal finished と照合済み cancelled の gate 解除はそれぞれ相関済み寿命終了を根拠とし、取消の計上訂正とは別。budget 値の reset は意味しない。
- backend の前提は、入力を LLM 処理前に conductor の session log に記録し、cancel は LLM 処理だけを止めること。ensemble は send ごとに検証しない。provider の副作用や配送の完了は保証しない。
- cancel API の正常 return だけは terminal 結果の証拠ではない。cancel 呼出し時の対象 attempt と terminal `cancelled` を照合する。driver の実供給は未接続。
- 不完全な保存入力を完成済み snapshot とみなさない。既存 recovery inbox の process 内 Map / TTL は永続 snapshot ではない。

### 旧 #1172 inq-6：fallback と defer は維持・縮約

取消不能・不確実な場合は対象付き warning を要求し、現在の lease・budget・通常 hold を維持して後続の terminal 結果を待つ。更新区間中の到着は受理後に遅延適用し、適用時点の current send を参照する。warning の実受領、scheduler の公平性、timeout や進行は保証しない。旧 interrupt 順序責務を fallback 後に保持する規則は廃止した。

### 旧 #1172 inq-5：interrupt 復元は廃止、部分入力の組立境界は維持

[`TypedRestore.lean`](Packages/core/formal/conductor/transition-core/TypedRestore.lean) は unknown batch と history / content / hold の owner 別部分入力の組立候補。`none` と `some []`、budget / generation / gate、内容・履歴の局所整合と freshness を区別し、不足・不一致・stale・再適用を拒否する。`lastAttempt` の参照先について inbox と history の member を照合するが、過去の全 attempt の一致は要求しない。全必要 owner の外部 commit 確認前には `mayResume` を許さない。[`TypedRestoreChecks.lean`](Packages/core/formal/conductor/transition-core/TypedRestoreChecks.lean) は下部局所有限例であり、保存済みであること、全 phase の復元、atomic commit、既存 reducer や runtime dispatch 抑止への接続は証明しない。対応する TS export と実装との一致、上部比較・置換・runtime 適合は未確認。Checks の namespace は `ConductorTransitionContract.TypedRestoreChecks`。

interrupt の held / ready・順序台帳・trigger 先行・interrupt 由来 restart 復元は対象外。#1174 で必要な保存元・freshness・各 owner の実 commit と部分失敗の設計を別途確認する。

### 旧 #1172 inq-4：automatic reconnect と lease の引継ぎは維持

send 中の automatic reconnect は operation / batch / attempt / generation を相関し、send と reconnect の結果を別に受け取る。reconnect 結果先着では send lease を維持し、send 結果先着で operation が未完了なら reconnect lease に引き継ぐ。自動成功は budget を reset せず、他 gate を解除しない。`ContractChecks.lean` の `activeReconnectFirst` / `activeSendFirst` は両順序の有限例で、runtime 到達や callback の真正性ではない。

[#1180 セッション inq-3](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684512612) と [inq-4](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684927891) に従い、上部 `AgentResultRecord` と正規下部 `ConductorState.agentStatus` は三状態を扱う。起動・restart の初期値は unknown、send completed は succeeded、failed / unknown は failed、照合済み取消自体は不変。reconnect 結果と相関済み availability 報告は全起点で成功 / true → unknown、失敗 / false → failed、各受理を順に反映する。`agentAvailable` は三状態から導く send 資格の Boolean 射影であり、独立 gate ではない。他 gate と lease は別に必要。旧 ADR 0101 番号付き判断とは別。

【有限検査】`ContractChecks` は人工的な三起点、send 3結果 × reconnect 2結果 × 両順、取消と両順、send の `available` 省略 / true / false、相関報告 true / false・不一致 / stale・同じ guard を通る再入力と履歴を検査する。正規結果と報告の同一性の判定や新たな重複排除はなく、後着入力が更新し得る。有限例は実経路の到達性、重複が無害であること、上下全遷移の refinement を示さない。

【旧比較との差・未接続】旧 Boolean lifecycle は send result の `available` 省略時に値を保持し、指定時に上書きする。正規下部はその値を状態に使わず send 結果で更新するため、完全な旧 lifecycle 適合ではない。`ConductorDispatchLifecycle` の旧 Boolean 互換比較は別の射影で、三状態の保証ではない。旧 oracle の Boolean 射影は succeeded / unknown を区別しない。TS の相関供給、報告と正規 send / reconnect 結果が同一通知かの判定、重複排除や実経路の接続は未検証。#1173 / #1174 で確認するが、新しい機構の実装を無条件に要求するものではない。

### driver の情報供給と候補 owner

batch key、attempt、budget generation、reconnect operation ID を各操作の開始から結果まで相関して渡すことは driver / owner の責務。通常 cancel は呼出し時の対象と terminal `cancelled` の照合を要し、API 不在・失敗・不確実時は対象付き warning と fallback を分ける。実行時の相関供給、process 間 freshness、callback と reducer の直列化は未接続。通知 action は実受領ではない。


## #1118 の下部形状と未接続

下の #1119 の記述は変更前の静的対応であり、ここに記す新しい下部形状と一部異なる。inbox の自動 attempt は閾値への計上時に budget gate と通知要求を出す。旧 Bridge の「invoked 直後に gate が欠ける」という定理は成り立たない。送信 attempt と reconnect operation は、それぞれ同種の受理済み ID の再利用を拒否する。実行層が新しい ID を供給できることや process を跨ぐ一意性は未確認。

`interruptBegin` は batch / attempt / generation と到着済み入力を照合し、未確定の取消対象を記録する。通常 hold は変更しない。`interruptConfirmed` は同じ相関と lease を条件に、照合済み terminal cancelled を受けて対象 attempt を終結させ、計上済み invocation の一単位だけを除外する。durable は ack 待ちに入り、保存成功まで recovery stop を保つ。driver の相関供給は未検証。

queue 到着は選択属性と opaque 内容を保存する。`dispatchCommit` は選択結果の ordered member を共通 batch に登録し、queue / held から同一遷移で除去する。内容 table はコピーせず保持し、所在・membership の正本は queue / held または batch である。workflow を含む `BatchKey` で normal / durable の同じ外部 batch ID を区別し、durable restore / ack は normal batch を置換しない。既存の payload を持たない初期射影から内容を推測しない。所有の一般不変条件は未証明。

`ContractChecks.lean` の `normalCommitted`〜`normalDuplicateSuccess` は、選択確定時には計上せず、invocation → failed → 相関付き明示 reconnect → 対象だけ reset → 同じ batch の新 attempt を有限入力で検査する。同じ外部 ID の durable budget と failed 履歴も保持する。`autoReconnect` 以下の有限例は自動成功の非 reset、明示失敗・別 batch / prior / 世代・重複 / 遅延結果、他の size gate の保持を検査する。結果完了時に別 attempt の attention を解除しない有限例もある。これは全 stale 状態の証明ではない。reset は成功結果一回に限り、通知受領や実送信を意味しない。driver が operation / batch / prior attempt / generation を供給できることは未検証。

interrupt 固有の順序台帳・trigger 先行・中断 batch の再送は廃止。通常 queue / held と selector は独立して維持する。`cancelFailed` 等は fallback の有限例、`DispatchRecovery/ComparisonChecks.lean` は訂正と durable ack の有限例で、一般 trace や runtime 到達性を意味しない。worker failure の整理要求は通常の完了分類に従い、取消を send 成功としない。

停止は `stops` の attempt 別 attention / batch 別 recovery、inbox の batch 別 budget・recovery・size・ack gate、hold と shutdown を独立に保持する。相関付き batch reconnect が対象 recovery stop のみを解除し、他の停止を消さない。durable recovery stop は対象復旧のための送信を許し、ack 保存の確定まで維持する場合がある。budget gate は閾値を跨ぐ計上訂正など、その理由に対応する根拠で別に解除する。`attentionAttempt` は旧比較用の最初の attention の導出射影であり正本ではない。`batchAvailabilityUpdated` は active batch lease・attempt・世代を照合する。旧無相関 `availabilityUpdated` は no-op で、旧 oracle は unsupported → 後続 unmapped とする。旧 gate 語彙は scope を持たないため `StopGate.toGate_ofGate` の往復は durable に限定する。

【durable reconnect・指定範囲の有限検査】正規入口 `stepConductor` の `inboxEvent.start` は、gate が非空で全て対象 batch の recovery gate のとき、shutdown なし・lease なし・agent 利用可・`stops` 空なら reconnect origin の外側判定を通す。内側の phase・recovery・attempt・hold 等の判定は別に必要である。`ContractChecks.lean` の `durableInboxRecovery` は開始と gate 保持、`durableInboxOtherGate` / `durableInboxStopped` は他 gate または attention stop がある場合の拒否を検査する。これは任意の `blocked` 射影での保証ではない。別入口 `batchSendRequested` には既存の budget / recovery gate 例外がある。**この inbox start の規則は現行 TS に未実装**で、実装は [#1238](https://github.com/otolab/agents-ensemble/issues/1238) が担当する。

【discard・実装との静的対応】内側が pending discard の batch と理由を照合して保存成功を受理した場合だけ、外側はその batch の recovery stop を解除する。失敗や不一致では解除せず、attention、別 batch・別 scope の stop と他 gate は残る。`discardScopedState` 以降の有限例はこれらと hold の維持、size 理由、次の選択、ack 待ちの discard 拒否を検査する。現行 TS の `stepConductorInboxCore`（`packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts`）も batch と理由を照合し、discard 成功後に対象 gate を除く。旧 core の `keeps a retry-exhausted stop until discard commits, then resumes other batches` は同じ停止解除に対応する有限テストであり、Lean と TS の全域同値ではない。`committed = true` が実際の保存確定を表すこと、不明な保存には結果入力を出さないことは driver 側の前提で、モデル内の受理や有限検査は実保存を保証しない。

旧 oracle の active attempt snapshot に世代は存在しないため、その attempt の invoked / result は unsupported → 後続 unmapped とし、世代を推測しない。旧 hold buffer の queue 写しも正規の内容所有を表さないため unsupported とする。TS 実装・fixture の変更や trace 比較は行っていない。

### 条件別の材料と境界

| 条件 | 正規定義 / 有限例 | 未接続・仮定 |
|---|---|---|
| 同一 batch の復旧、明示 reset / 自動非 reset | `dispatchCommit`、`batchReconnectRequested` / `reconnectResult`、`normalCommitted`〜`autoRetry` | 外側が operation / batch / prior / generation を供給する保証 |
| stale、他の停止と durable ack | `batchAvailabilityUpdated`、`multipleStops`、`durableRecoveryStart`〜`durableRecoveryAck` | 全状態の証明、driver callback の相関供給 |
| B1: 3 単位目の通常成功と停止の局所解除 | `InboxBudget.stepDetailed` の normal finished、`b1Start100`〜`b1NextInvoked`、`b1FinishedWithOtherStops` | 後者の他 gate / stop は注入状態での有限例。全 trace や runtime 到達性は未証明。履歴・計上は維持 |
| cancel 対象照合、fallback、durable ack | `interruptBegin` / `interruptConfirmed` / `interruptCancelFailed`、`cancelFailed`、`DispatchRecovery/ComparisonChecks.lean` | driver の対象・terminal 結果の相関、保存 / restart と deferred application、一般 trace の証明 |
| member / 内容の保持 | `InboxBudget.Batch` と `queuedContents` / `inboxPayloads`、`collidingDurableAck` | opaque payload と正規化 table の一般不変条件 |
| worker failure 通知 | `workerFailuresDelivered` と matching completed の有限例 | 完了分類の caller、実際の通知整理、durable restore の種別情報は未接続 |
| 起動 prompt、非 TTY、永続 commit | 下部に投影しない | 各実行層で別途接続・確認が必要 |

### 追加の責務割当（未接続）

reviewer の補足に従い、`UnmatchedReconnectStops` の全 eligible 停止・warning、`ExplicitResendOnce` の operation ID 一回性、観測・通知の正本と実受領は既存契約を実装するための引受先が未接続として保持する。inq-1 により裁定済み・支持済みにはならず、引受先を割り当てられなければ別途諮る。

### #1119 からの変更と TS 書き換え箇所

- `packages/core/src/conductor/transition-core/conductor-transition-core.ts` の `stepConductorCore` と `selectConductorDispatchBatchCore`: 選択確定の batch 所有、対象別停止、相関付き availability / reconnect、取消対象の照合。旧単一 attention と無相関 `agent.availability` はそのまま対応しない。
- `packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts` の inbox 遷移: workflow 付き key、共通 budget 世代、invocation 時の閾値 gate / 通知、対象計上の除外、durable-only ack / restore。
- `packages/core/src/conductor/conductor-session-driver.ts` の `waitForDispatchBatch` / `runEventConductorSend` と interrupt / reconnect 分岐: cancel 対象と terminal cancelled の相関、warning fallback、failed / unknown の reconnect 復旧に必要な ID 供給。実配線できることは未確認。
- `packages/core/src/conductor/conductor-send-reconnect.ts` と lifecycle caller: 自動・明示 operation の相関、接続結果と send 結果の別表示、他 gate の尊重。bootstrap / 非 TTY / 保存と worker failure 通知の後処理は別途確認する。

## 現行の停止と解除 (#1119)

【履歴・静的対応】以下は ADR 0098 / 0099 に変える**前**の比較記録である。現在の [`Contract.lean`](Packages/core/src/conductor/transition-core/Contract.lean) は三状態を使い、旧 Boolean availability と send 結果更新は上記 #1180 の差がある。以下の旧比較を現在の正規下部・上部との一般適合と扱わない。

| 現行の停止要因 | 止める判断 | 更新・解除と残るもの |
|---|---|---|
| shutdown 要求または実行停止の観測 | send・reconnect 要求と schedule | それぞれ別の入力で設定する。発行済み lease は取り消さない。この下部に解除入力はない。 |
| inbox の任意の stop gate | 通常 send と schedule | ack 成功は対象 batch の ack / budget、discard 成功は対象の一理由を解除する。失敗時は残る。明示 resend には別の受理条件がある。詳細は下の #1105。 |
| lease | send・reconnect 要求、confirmation | matching result や未送信 abort 等で解放する。古い result は無操作。 |
| availability / attention | send 要求 | availability 更新または reconnect 結果と confirmation は別の入力。成功した reconnect は attention、hold、inbox gate を解除せず、再送 action を出さない。 |
| dispatch hold | 保留対象の移動と held からの選択 | 明示解除後も held 自体は残る。通常 queue の immediate source が先、次に eligible な held、最後に通常 queue。hold は `canDispatch` の条件ではない。 |
| turn・idle・source・byte 制限 | 選択する batch | `dispatchSchedule` は caller の option と state の turn / continuation から決める。選択、queue / held からの除去、開始は別入力。 |

schedule は send 要求と違い、lease・availability・attention を直接見ない。`dispatchSelection` は action と、選択時の scheduled 観測をまとめた射影であり、外側の `none` は未記述または別入力、`some none` は選択なし。`queueAccepted` と `turnsUpdated` も観測・action の別欄である。選択は配送や開始を意味しない。

### TS と下部の対応

| TypeScript のファイル | 関数・入力 | Lean の定義 |
|---|---|---|
| `packages/core/src/conductor/transition-core/conductor-transition-core.ts` | `stepConductorCore`：`send.requested` / `send.started` / `send.result`、`applySendResultLifecycle` | `stepConductor` の `sendRequested` / `sendStarted` / `sendResult`、`canDispatch` |
| 同上 | `reconnect.requested` / `reconnect.result` / `agent.availability` / `recovery.confirm` | `reconnectRequested` / `reconnectResult` / `availabilityUpdated` / `recoveryConfirm` / `recoveryConfirmUnspecified` |
| 同上 | `queue.arrival` / `queue.remove` / `dispatchHold.set` / `dispatchHold.buffer` / `dispatchHold.remove`、`isHoldableDispatchEvent` | `queueArrival` / `queueRemove` / `holdSet` / `holdBuffer` / `holdRemove`、`isHoldable` |
| 同上 | `dispatch.schedule`、`selectConductorDispatchBatchCore`、`selectDispatchBatchCore` | `dispatchSchedule`、`selectDispatch`、`Selection.selectBatch` |
| 同上 | `dispatch.continuationConsumed` / `dispatch.batchSettled` / `dispatch.turnsAfterBatch` / `dispatch.turnsAfterSend` | `continuationConsumed` / `batchSettled` / `turnsAfterBatch` / `turnsAfterSend` |
| 同上と `packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts` | inbox restore / select / start / invoked / result / size / ack / discard | `stepConductor` の `inboxRestore` / `inboxEvent` と `InboxBudget.stepDetailed`。詳細は #1105 の表 |
| `packages/core/src/conductor/conductor-session-driver.ts` | cancelled と queue 上の interrupt による confirmation 要否・次の dispatch の判断 | 旧 TS の静的対応。cancel 呼出し時の対象と terminal 結果の相関は未接続 |

【現行の非対称】`isHoldableDispatchEvent` は `harness.connectivity.recovered` を非 trigger でも保留する。`selectDispatchBatchCore` は通常 queue の選択主体を trigger に限る一方、`selectConductorDispatchBatchCore` は解除済み held の**全件**が `canDispatchConductorSendCore` を満たせば mode を確認せず全件を選ぶ。そのため inform の connectivity だけでも、held と turn 条件が揃えば選ばれる。部分選択では通常 selector を使い、idle は許可、byte 上限は既定値になる。これは静的読解であり、runtime 到達性や不具合の判定ではない。

【指定範囲のモデル内例】`ContractChecks.lean` の `stopSend`〜`stopDiscarded` は、失敗・reconnect・confirmation と inbox gate・hold を別々に追う人工入力列。既存 TS test `applies send results only to the active attempt and preserves confirmation rules`、`models reconnect as a start effect and result event only`、`keeps a retry-exhausted stop until discard commits, then resumes other batches` に部分対応するが、同一 trace の実行はしていない。`informOrdinary` / `informSelected` は上記非対称のモデル内例で、単独 inform の runtime 到達性は未確認。`choiceOperator` / `choiceContinuation` は byte 制限と continuation を検査し、既存 TS test `arbitrates a released hold in the existing immediate/held/queue order` は選択順に部分対応する。これらは全域同値ではない。

【抽象化・未接続】caller が event の ID を TS object identity に対応づけ、kind / mode・source 名・idle・UTF-8 byte 数と、旧 hold 射影の kind / trigger を矛盾なく渡す。一般選択に必要な属性がない場合は未記述とし、選択なしと区別する。負の max turns は 0、負の byte 上限は `none`、未指定の上限は 1048576 に対応づける。異常な JS number、本文、stale permission の prune、idle option の決定、外側の waiter・予約・非同期順序、provider、永続化と再送は扱わない。TS の `lastFailureClass` の state は射影せず、failure class を結果観測に保持する。TS は completed の bool と任意の failure class を受け、下部の failed / unknown の区別は caller が与える。confirmation の attempt 省略は別 constructor で表し、いずれも lease 中は解除しない。bootstrap・issue loop 全体・reminder の時刻と通知はこの Issue の範囲外であり、#1030 の対象外決定や #1094 の bootstrap 保留解除ではない。旧 narrow `holdSelect` は限定射影として残し、一般選択を別の理想契約にしない。

## Issue session の停止と再開 (#1031)

上部の文面は [`Ensemble/SessionResume/Interface.lean`](Ensemble/SessionResume/Interface.lean)、証明と有限例は [`Ensemble/SessionResume/Example.lean`](Ensemble/SessionResume/Example.lean)。一件に注目する view と例示 relation は、方式や実際の保存を表すものではない。

| 対応先 | 対応と未接続 |
|---|---|
| ADR 0088 §§2–3 | `CommittedOutcomeRetained` は outbox commit 後から inbox commit まで同じ結果を保持する**必要条件**、`HandoffPreservesOrigin` は受理時の同一性と拒否時の outbox 保持。`OutcomeRecoveryPossible` は環境の受理を含む経路の存在。実 outbox の durable commit、再提示元へのアクセス、handoff ack、inbox commit の protocol・実装対応は **unmapped**。最終配送、電源断、outbox commit 前の損失は保証しない。 |
| ADR 0091 / `Bridges/ConductorRestoreComparison.lean` | `UnknownNeedsEvidence` は同一 attempt について根拠なしに unknown を確定へ変えない条件。`NoLateSendMisattribution` は旧 send 応答を別 attempt に付けない条件。根拠の実取得・永続化、budget / marker、`selectedUnknown` の具体 relation からこの view への射影は **unmapped**。結果 unknown の一律再送禁止ではなく、既承認の条件付き recovery を変更しない。 |
| `Flow/Properties.lean` / `Flow/BatchRecovery.lean` | 一件 view は batch・全 member・pending・ack / discard を表さず、restore を跨ぐ trace relation と `BatchRecoveryStep` の接続は **unmapped**。`OutcomeRecoveryPossible` と例示有限経路は #855 の全 reachable pending `RecoveryPossible` を代替しない。 |
| 現行 runtime | `WorkerSession` / `openWorkerAcpSession` の保存 ID と `session/load`、`WorkerRuntime` → `ConductorInbox` → `SessionEventQueue`、conductor factory の resume は静的な関連箇所。現行の completed stale filter、保存結果不明、旧 producer からの再提示と相関、permissions / authority の判断に関する上部 trace refinement は **unmapped**。現行 runtime に commit 後回収を実装済みとは主張しない。 |

`AuthorityRequiresDecision` は未許可から許可への変化に独立の判断を求める上部条件である。`exampleSafety` はこれを含む上部条件を例示 `Step` の更新から示す。任意 relation では `unauthorizedAcrossRun` / `noStartWithoutDecision` が上部条件を前提に判断なしの開始を排除し、`observationGrantViolatesSafety` / `lateGrantViolatesSafety` が指摘された権限獲得を含む relation の不適合を示す。`decisionEnablesResumeWitness` は別の判断を含む開始経路を示す。判断の実行主体・妥当性と runtime への接続は **unmapped**。`retainedUntilInbox` は任意 relation が保持条件を満たすという前提の下で有限実行を扱う。`unknownAcrossRun` は例示 relation の根拠なし有限実行に限る。`exampleOutcomeRecoveryPossible` は受理 event を選べる例示 relation の可能性であり、環境の進行保証ではない。有限 witness は commit 前後の停止、観測欠落、旧 send 応答、再停止、handoff 拒否後の受理、別途与えた権限を示すが、特定の ID の生成・保存、provider の生死、live authority の妥当性を証明しない。

`Bridges/ConductorRestoreComparison.lean` の before-start 候補は、caller が渡した identity と ledger の view を再 snapshot する局所性質を示す。実際に世代をまたいで unknown attempt の同一性と budget を保存・復元する仕組み、正規 restore と Flow への接続は **unmapped**。候補の値の保持を、永続保存や実復元の成功とは読まない。

`outbox` は inbox commit 前の回収責務を表す一件の意味上の view であり、物理 outbox の削除・ack は意味しない。`inbox` も commit の view である。これらの実状態からの射影は未定義。`logicalSession` / `AttemptKey` / `Outcome.origin` は対象を区別する抽象名で、実 ID の一意性や開始時から全 child を識別できる前提ではない。論理 Issue session の名前を復元時に得て照合できること自体は **unmapped**。旧 worker outcome と旧 conductor send result は別で、例示 relation の旧 send 観測 stutter は committed outcome の破棄を許すものではない。inbox commit 後の ack / 明示 discard、観測した send success の未 ack crash、複数 outcome の同時進行、provider 停止 / 継続自体はこの view では扱わない。保存順序や不明時の全体停止も選んでいない。counter の不一致は[既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題として残す。

## shutdown と conductor 下部（#1079）

【上部仕様・静的対応】照らす先は `Ensemble/Shutdown/Interface.lean` の一 attempt view。下表は局所的に支える部分と未接続を分けたもので、上部 relation の合成証明ではない。

| 上部規則 | 下部が支える局所部分 | 不足・意味の違い・対象外 |
|---|---|---|
| `StartNeedsStartEvent` | 選択、lease 要求、matching `sendStarted` を別にし、開始観測は matching start に限る。 | `started` は lease 単位、上部は実 send 開始。実行層の入力順・実呼出しと上部 view の射影は未接続。選択が最終的な開始に至る保証はない。 |
| `StartFactPreserved` | 停止要求・実行停止観測は現在の lease と `started` を変えない。 | result は現在 lease の `started` を消す。これは attempt 開始履歴の保存を証明せず、履歴を持たないことだけで上部違反とも断定しない。履歴と射影は未接続。 |
| `JudgmentNeedsEvidence` | 停止入力は `lastResult` を変えない。結果分類は caller 入力である。 | 上部 judgment と根拠 event・根拠の妥当性は表さない。未開始でも matching result を受ける局所条件だけから根拠の十分性は言えない。 |
| `StartExcludesNotInvoked` | 選択や停止だけから開始や確定結果を作らない。 | 下部は `notInvoked` judgment を持たず、矛盾排除の全体条件は未接続。 |
| `RequestPreservesFacts` | `shutdownRequested` は mode のみを記録し、現在の lease・started・結果を維持する。 | mode 付き TS event は現行 session から未接続。上部の要求とこの event の対応、開始履歴・judgment の対応は未証明。実行停止観測を要求と同一視しない。 |
| `LateObservationPreservesJudgment` | 現在の matching result を入力として扱う。 | 待機終端、遅延観測と判断の反映を区別する状態や event は下部にない。実行層の遅延結果の扱いは未接続。 |

【現行の局所決定】最初の `shutdownRequested` mode を保持し、異なる再要求でも上書きしない。`executionShutdownObserved` は別の flag を立て、毎回 `stopExecution` action を返す。後者の再観測時も action を返すことは TS reducer の現行決定であり、上部規則の帰結ではない。二つの状態を OR にした gate は send / reconnect の新規要求を拒否するが、これは上部に照らす先がない局所決定であり、shutdown 要求後の実 send 開始の一律禁止ではない。発行済み lease は停止で取り消さず、matching start / result は別入力として受ける。実行層が action を実行する保証はない。

【指定範囲の有限検査】追加 guard と既存 `conductor-transition-core.test.ts` のケースの対応は次のとおり。同一 trace や全入力の同値は意味しない。

| 下部 guard / 対象 | 既存 TS ケースと限界 |
|---|---|
| `requestedClose`・`requestedAgain` の mode と空 action | `keeps queue and held items when shutdown precedes lease acquisition` は単一要求に部分対応。異 mode 再要求の既存ケースは未確認。 |
| `observedOnly`・`requestThenObserved`・`observedThenRequest` の mode / flag / gate | `observes execution shutdown without inventing a mode or revoking an issued lease` は観測のみの例。両順序の既存ケースは未確認。 |
| `observedAgain` を含む `stopExecution` action | 同ケースは初回観測に部分対応。再観測の既存ケースは未確認。 |
| 両停止入力による lease / started 保持、`startedAfterStop`・`resultAfterStop` | `keeps queue payload ownership and accepts started/result after reentrant shutdown`、`observes execution shutdown without inventing a mode or revoking an issued lease` に部分対応。TS の payload-free transfer は下部にない。 |
| 停止後の send / reconnect 要求拒否 | `keeps queue and held items when shutdown precedes lease acquisition` と実行停止観測ケースは send に部分対応。停止後 reconnect 拒否の直接対応ケースは未確認。 |
| `operatorSelected` と queue 保持・複数候補 / held / hold / 適格性の領域外 guard | `keeps selection, send lease acquisition, and actual send start distinct`、停止前の queue 保持ケースに部分対応。領域外を同じ形で検証する既存ケースは未確認。 |

異 mode 再要求、両順序、再観測と選択領域境界は、照合テストの人工入力列で TS と Lean をそれぞれ検査する。有限例は runtime 到達性を示さない。

【未接続】provider 停止・結果確定、取消し、永続化、再配送、Open Question drain、process 終了、session resume、#855 の `RecoveryPossible` と実行層の配線は対象外。結果が失敗か unknown かの TS 上の区別も従来どおり未接続。詳細な射影と差分は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。

## retry budget と inbox gate（#1105）

【上部仕様と局所契約】対象は accepted ADR 0088 / 0091 に基づく [`RetryBudget/Interface.lean`](Ensemble/RetryBudget/Interface.lean) と、凍結 `conductor-inbox-transition-core.ts`。下部 [`InboxBudget.lean`](Packages/core/formal/conductor/transition-core/InboxBudget.lean) は10入力の gate / budget に必要な射影であり、TS の全機能や上部 relation の全履歴を保証しない。`step` の閾値は正の引数、TS との有限照合は3を使う。runtime での設定可能性を意味しない。`stepConductor` はこの helper を呼び、inbox の gate・batch と外側 lease / hold / lifecycle を一つの state で受け渡す。旧 `stepInbox` の独立状態は除き、受理・完全 restore を `stepConductor` に統合した。notice の純粋構築は `recoveryStartCandidate` として残し、正規 step が受理後に同じ helper を呼ぶ。TS / Lean の全入力についての同値性は示さない。

`ContractChecks.lean` は正規の accept → commit → select → 外部 preflight → start → invoked → result と、復元 recovery / resend の有限経路を検査する。正規 state は完全な logical batch の attempt 履歴を持たず、Flow state との対応や旧草案の定理は未移行。検査は runtime 到達性や全域的な同値を意味しない。

#1127 では旧草案の独立 `State` / `Event` / `step` と全 writer / 保存欄を実除去し、`ConductorState` / `stepConductor` を正規実行境界とした。旧 item kind / status・lease metadata・history / source を正規入力から捏造せず、旧 state / event の adapter や二重実行はない。正規 inbox の accept と明示 commit、select / preflight / start / invocation、result / ack / discard を区別する。旧比較は明示入力と純粋候補に限定し、実行受理や Flow 全体対応とはしない。既存 `inboxAcceptUnclassified` は persist 要求のみで、classified commit 結果から item や accepted を生成しない未接続の予約として残る。詳細・旧名は [ConductorCore.md](Bridges/ConductorCore.md#現行構成) と [最終旧名表](historical/LegacyReducerInvariant1127.md)。

### 状態・入力・観測の責務

inq16 では正規 `ConductorState.history` に、外側 gate 成功後の一回の typed inbox receipt と通常 send / reconnect の既存 guard から部分履歴・seen attempt ID を記録し、`lastResult` は同じ履歴から導出する。旧履歴・allocator・reconnect・confirmation・item status writer は全て退役。caller ID を維持し、省略 ID や source / kind / global freshness を補わない。restore / ack / discard 成功は明示入力・受理に限り、runtime 到達や Flow 全体対応は主張しない。旧 shutdown / stopped と tick / now も inq17 で退役し、明示 mode の正規要求と別の停止観測を境界とする。停止 action は完了ではなく、session mode caller の接続と停止観測の一時 state 利用は未検証範囲。旧名と未代替は [history](historical/HistoryInvariant1127.md)、[shutdown](historical/ShutdownInvariant1127.md)、[最終旧 reducer](historical/LegacyReducerInvariant1127.md) を参照。

inq11 により旧 total budget 欄と正規 batch 内 count を除去し、正規 inbox の有限 ledger を唯一の live owner とした。inq12 により旧 start と旧 restore 試作の budget writer・旧単独閾値を除去し、正規 select / invoked / unknown / 実入力 count を使う restore と phase / gate 受理を最終基準に採用した。正規 select が batch 不在の既存 ID を選ぶと count は 0 に初期化される。旧 reader は後続区切りで退役した。旧 schedule / selector は退役し、仮想 restore も inq14 で退役した。これらは runtime 到達性や旧・正規の一般同値の証明ではない。詳細と旧保証の対応は [ConductorCore.md](historical/ConductorCoreStages1127.md#inq11--inq12-finite-ledger-と計上受理境界)。

次の表は `InboxBudget` helper の局所 view を説明する。正規 `stepConductor` は別途、同じ state で accept / payload / tombstone と外側 lease / attention を扱うが、その runtime 接続や永続性は保証しない。

| 下部の情報 | 判断・観測に必要な理由、初期根拠、更新 | 落とす区別 |
|---|---|---|
| 全 pending item の ID / hold 免除 | 初期 fixture または restore 入力から受け、選択は指定 ID の存在・非空・重複なしを自ら判定。ack / discard 成功で対象 member を除く。 | helper の view は item 本文・producer・pending acceptance・tombstone を持たない。正規 step は payload / accept / tombstone を別欄で保持するが、永続性は含まない。 |
| batch の ID / ordered member / phase と batch 独立の有限 budget ledger | restore 入力は一意 ID を検証し count を ledger に設定。batch の count は ledger から読む。未登録は 0、batch 不在 ID も保持する。 | 物理保存、ID の生成・履歴、一意性の runtime 保証。任意の初期 Core 自体の batch ID 一意性は型で強制しない。fixture の ID 表は string → Nat の一対一対応という仮定。 |
| batch の hold 免除・recovery 可否・active attempt の ID / origin / invoked | restore / selection 入力からの分類、start・invoked・pre-call・result で更新。matching と同一 active attempt の再加算を区別する。 | holdClass の免除種別間の差、既終了 attempt の ledger、実 invocation の証拠。restore の units から過去の attempt を導かない。 |
| 全 gate の `(batch, reason)` 順序付き list | restore 入力と size / result / ack / discard から更新。全 gate が通常 selection を止め、明示 resend は対象 budget gate 以外の gate があれば止まる。 | gate の永続保存、外側の attention / lease。順序・重複は射影で落とさない。 |
| 局所 hold と pending discard | hold は初期 fixture または restore 入力、pending は discard 要求 / result。discard の相関は `(batch, reason)`。 | holdClass の分類の真実性、外側 hold・実 send の停止、要求固有 ID と保存成功の真実性。 |
| ordered action / observation | preflight・start・dispatched・pre-call retry・ack / discard persist・retry・notify・scheduled / discarded を種類・対象・関連 ID で比較。 | `processResumeNotice`、通知の本文・選択肢・受領。notice の受渡しは従来の別 projection のみで比較する。 |

`select` は caller が batch / member ID 列を与える要求であり、操作者指定と自動候補を区別しない。下部は結果を注入されず、独立再生した事前 state と入力から判定する。入力列の順序は受理後も保持する。hold 免除は入力属性から分類し、局所 hold とその通過判断を別々に扱う。上部 hold と同一であり、外側の実行可否も同じという対応は別の未検証仮定である。`stepConductor` の `send.requested` / 狭い hold selection は同じ inbox state の gate から停止を判定する。ただし任意 trace についての停止保証や、全体 refinement は未証明。

### 10入力の局所担当

| TS 入力 | 下部が扱う部分 | 残る部分 |
|---|---|---|
| `inbox.restore` | 一意 ID の複数 batch・入力 count・recovery 可否・全 gate と局所 hold の再構築。重複 ID は全 state no-op | 過去 attempt の ledger、永続 snapshot の妥当性・tombstone。入力外 ID の budget は保持 |
| `inbox.batch.select` | gate・局所 hold・member 所在と競合に基づく要求の受理 | 候補生成・一般 scheduler・全 membership 契約 |
| `inbox.batch.start` | helper は reason 別の gate / hold・active attempt。正規 step は lease / availability / attention も確認する。 | 明示 selection ID の実行層との対応 |
| `inbox.send.invoked` | matching active attempt の一回の計上・observation | 実呼出し根拠、全履歴の attempt identity |
| `inbox.send.preInvocationTransientFailure` | 未 invoked の非計上、retry 要求 | 根拠の真実性、既計上後の再分類 |
| `inbox.send.result` | 未確認 unknown / finished / 明示失敗の局所 count・gate・action。正規 step は外側 lifecycle も更新する。 | TS unknown と上部の結果区分の対応、実行層との接続 |
| `inbox.sizePreflight.result` | size gate・非計上・通知 action | サイズ計測・再検査 |
| `inbox.deliveryAck.result` | 失敗時 retry / 通知、成功時対象解除 | 保存確定・耐久性・retry の実行 |
| `inbox.batch.discard` | 対象と gate の確認、pending と persist 要求 | 操作者選択・保存実行 |
| `inbox.batch.discard.result` | matching 成否・対象 item / gate の局所削除 | 要求固有の相関、再取込防止・耐久性 |

TS が実際に解除する gate と上部 `mayClear` の**許可集合**は別であり、「同じ batch の他理由を常に保持」という追加条件は置かない。

| 事象 | 上部が解除を許す対象 batch の理由 | 凍結 TS が実際に解除する理由 |
|---|---|---|
| ack committed | ack / budget | ack / budget（同じ batch の size と他 batch は保持） |
| discard committed | budget / size | 要求の `gateKind` に一致する理由のみ（同じ batch の別理由と他 batch は保持） |
| size resolved | size | この10入力には discard 以外の size 解除 event がない |

これらは局所状態を直接与えた有限例も含む。`restore` の gate 再構築は通常解除の非干渉として扱わない。上部 `discardCommitted` が要求する保存上の確定・再取込防止は TS の result flag だけからは得られない。要求と結果に固有 ID はなく、同じ `(batch, gateKind)` の再要求中に来た古い result を区別できない。有限実行の入力は同組の result の受理を示すが、その結果が本当に旧要求由来だったか、runtime で到達可能かは未観測。相関を下部や adapter が補わず、分類保留の接続上の差候補とする。

### 上部6規則への支援と差

【対応仮定つき有限検査】[`RetryBudget/ComparisonChecks.lean`](Bridges/RetryBudget/ComparisonChecks.lean) は下部 [`InboxBudgetChecks.lean`](Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean) の fixture を部分射影し、上部 [`RetryBudget/Interface.lean`](Ensemble/RetryBudget/Interface.lean) の述語を評価する。event・attempt、通知や選択 ID には比較仮定がある。規則が event に適用されないため自明に true になる場合は、検査を通過した保証として数えない。未観測の値は埋めず、置き換えや runtime 接続を証明しない。

| 上部規則 | 検査した局所部分 / 状態 | 未接続・適用外 |
|---|---|---|
| `ConservativeCharge` | fresh invoked の units と仮定した ledger の一段を検査。下部は同一 active invoked を二重計上しない。 | ledger は fixture の比較仮定であり restore の count から得られない。他 event では述語は自明 true。 |
| `ExcludeKnownPreCall` | 未 invoked の pre-call と仮定した非計上 ledger を検査。 | 根拠の取得・真実性、既計上 attempt の未決再分類。他 event は自明 true。 |
| `ExhaustionStops` | 下記の invoked 直後は、対応仮定の下で **false**。 | result は同一 attempt の二度目の invoked に写さない。通知の本文・選択肢・受領は観測不足。他 event は自明 true。 |
| `IndependentStops` | fresh invocation の事前条件と、size 超過の非計上・gate・通知 action を仮定つき有限 guard で検査。 | 外側の実 dispatch・全通常 send の保証ではない。他 event は自明 true。 |
| `ExplicitResend` | 他 gate の阻止と明示 invocation の自動 units 非加算は下部 guard。上部述語は架空の selection ledger を仮定した一例のみ。 | TS に selection ID がなく、1選択高々1回を接続できない。明示 invocation の表示合算も未決。 |
| `ResolutionIsolation` | ack 失敗・commit の有限例を、action を retry 要求・通知発出とみなす仮定で検査。複数 batch の gate 非干渉は別途有限照合。 | 全 event / 履歴での保証、通知受領、継続 retry、実保存確定、discard 上部 event の根拠は未接続。 |

【A 候補・人の裁定前】restore count 2 → recovery start → invoked で、TS と下部は count 3、batch / item 保持、budget gate なし。重複 invoked は再加算せず、同じ attempt の unknown result で初めて gate と通知 action が現れる。2単位が別の既計上 attempt に由来し今回が fresh、TS invoked が上部の実呼出しに対応するという仮定の下、`exhaustedInvocationWithoutGate` は**任意の上部 result・通知一覧・選択肢の値**で `ExhaustionStops` が false と示す。gate 欠落と通知・選択肢の観測不足は別であり、後者が存在しないとは判定しない。result をまとめれば中間段を隠すため、各段を保持する。lease は budget gate ではない。runtime 到達性、上部への実際の対応と A/B は未裁定。

【A 候補・人の裁定前】discard pending 中に同じ batch の明示 resend を開始し、finished result が ack gate を追加した後、元の discard committed result を渡すと、TS と下部は batch / item と budget gate を除去し、ack gate を残す。後続 ack result は batch 不在のため無操作。上部の `ResolutionIsolation` は ack gate がある batch の `discardCommitted` を禁止する。`discardCommittedWhileAckPending` はこの局所段が通知一覧・retry flag に依存せず false になることを検査する。ただし TS の result が保存上の確定と再取込防止を含む上部 event に対応すること、実行層でこの順序が到達することは未接続で、runtime 欠陥と断定しない。

【指定範囲の有限 guard と既存 TS test】[`InboxBudgetChecks.lean`](Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean) の restore / budget / ack は `restores the same unknown batch, tracks retry budget units, and keeps ack retry separate`、複数 batch と gate は `keeps retry budgets batch-local while retry exhaustion stops shared dispatch`、pre-call と未確認 unknown は `retries only a confirmed pre-invocation transient without counting a send` / `charges an uncertain automatic send even when invocation was not confirmed`、hold と混合 batch は `does not let an exempt item make a mixed batch bypass a later hold`、discard は `keeps a retry-exhausted stop until discard commits, then resumes other batches` / `blocks hold bypass under a size stop and clears only the committed discard gate` にそれぞれ部分対応する。既存テストは意図の証拠であって上部仕様の正本ではない。同一 trace や一般同値を示さない。

TS↔下部の段ごとの観測、元33段と追加分の別集計、単一値変異、射影外の詳細は [TRACE-COMPARISON.md](TRACE-COMPARISON.md#1105inbox-gate--budget-の独立再生) を参照。

## conductor transition core

Issue [#955](https://github.com/otolab/agents-ensemble/issues/955) のパイロットと #956 の境界整備を扱う。
`packages/core/src/conductor/transition-core/index.ts` は今回の内部 import 入口として追加し、
既存の本番 call site をこの barrel 経由に切り替えた。npm package exports や外部利用者向け API は追加していないが、既存の `@agents-ensemble/core/operator-runtime` が公開する `ConductorDispatchLifecycle` は payload の型制約と実行時拒否が変わる。

### 対応

| 上部 `Ensemble/Flow/` | 下部 `transition-core` | 対応状況 |
|---|---|---|
| `AcceptanceConsistent`（process-local な新規 item と受理観測） | `stepConductor` の inbox accept / accept result | 【照合候補】accept は保存前の要求、accept result は commit 後の局所観測。四箇所の既知 ID を拒否する条件はあるが、上部への ID・状態・観測の射影、実 commit / producer handoff、全 event の trace は **unmapped**。 |
| `PendingDiscardConsistent`（pending item と破棄観測） | `stepConductor` の inbox discard result | 【照合候補】下部は選択済み batch の保存確定後に batch / item を除去し tombstone と観測を出す。上部の pending item 破棄と同一視できず、ID・状態・観測の射影は **unmapped**。batch 全体と再取込抑止は `DispatchRecovery.DiscardAfterCommit` の別規則で、view 間も未接続。 |
| `WatchRetryConsistent`（対象を外部分類した watch report） | operator-agent の report retry | 【照合候補】`ObservedHistory.retrySaved` は限定例で保存後の再投入と遅延した結果を一段に写す。scope の正しさ・網羅性、ID、一般 trace と runtime は **unmapped**。Issue interrupt の取消とは別。 |
| `CompletionRecordConsistent`（相関済みの完了結果と attempt 記録） | `stepConductor` の send / inbox result | 【照合候補】結果受理と attempt の相関に関わる局所 guard はあるが、`ResultAcceptance` の実際の根拠、履歴・completed への射影と view 間の対応は **unmapped**。send 完了と delivery ack は別。 |
| dispatch 観測・結果と状態の対応（旧 `ObservationConsistent` は削除。reconnect / interrupt は `DispatchRecovery.lean` の `StartCorrelation` / `ResultCorrelation` が候補） | `stepConductorCore`、Lean `stepConductor` | 【静的対応】lease を取る要求と開始を分け、matching start で渡された data を observation に返す。結果は completed / failed / unknown を区別する。上部の view との射影、実 send 開始との厳密な対応、全 trace は `unmapped`。 |
| `BatchRecoveryObservationConsistent` の batch recovery と全 member coverage | `conductor-inbox-transition-core.ts` の `stepConductorInboxCore`、Lean `ConductorTransitionContract.stepConductor` | `batches` の member ID は accept 時の重複拒否に使えるが、完全な recovery ledger・全 member の Flow observation coverage・状態と attempt の対応はない。通知・membership・budget は同じ state で扱うが、上部との整合、永続化、実行層との接続は **unmapped**。 |
| `RecoveryPossible`、再送の根拠（`DispatchRecovery.lean` の `NoUnjustifiedReplay`。旧 `NoAutomaticInputReplay` は削除） | conductor / inbox の複数 event と外側の lifecycle | 【静的対応】下部は失敗確定と結果不明を分け、confirmation は再送 action を返さず attention のみを解除する。ただし完全な attempt 履歴を持たず、再送の根拠の全 trace は `unmapped`。確認と matching result の lease 解放は回復の局所材料だが、全 reachable pending の有限回復経路、他 gate・外部結果は `unmapped`。環境成功・配信を約束しない。上部の定義・性質は変更しない。 |
| 境界値と JSON wire | `boundary-value.ts`、`core/formal/conductor/transition-core/Wire.lean`、`WirePayload` | TS の公開入出力を runtime 検証し、専用 codec と Lean wire parser を例で往復検証する。上部には wire の性質がなく、TS/Lean の全入力同値や JS 値から Lean 値への証明はない。一般化された `BoundaryPayload` の述語は依然として呼び出し側が与える。 |

### 公開境界の棚卸し（#956）

`transition-core/index.ts` の定数以外の conductor / inbox 公開関数は共通 wrapper で**全引数と正常戻り値**を検証する。`create*State` の初期値、各 `step` の state / event / state・effect、選択・判定・射影 helper の引数と戻り値も対象。出力検証には、有限値の加算が overflow する場合も含む。値を変更せず再投入時に再検証する。内部 reducer を直接 import するコードは公開境界外であり、この wrapper の保証は及ばない。

| 入出力・生成元 | 取り扱い |
|---|---|
| `send.requested.payload` → lease / `startSend.payload` | driver の `ConductorDispatchPayload` と operator-agent の `{ batch }` が `beginSend` に渡る。型制約と runtime 検証の後、元の参照を受け渡す。例外時は予約を解放し、選択イベントを消費しない。 |
| `SessionEvent` / permission `request.raw` | ACP / broker の `raw: unknown` は維持。conductor permission は policy 評価と pending 登録前に検証し、queue の取り込みでも検証する。conductor 専用の絞り込み型を使用する。登録後の失敗では新規 pending を除去し、inbox processor は待機側を reject する。 |
| `ConductorInboxItem.payload` | durable inbox 側の入力から受理・永続化 action / state に移る opaque 値。`BoundaryValue` と wrapper で制約する。値の内容は重複判定に使わない。 |
| `deliveryUnknownBatches[].processResumeNotice` → batch / restart action | 復元時の optional 値を保持し、restart recovery 時に `undefined` でなければ action に渡す。正常戻り値も検証する。実環境でどの値が生成されるかは未確認。 |
| codec / assertion | `assertBoundaryValue` は値そのものを検証し、`encodeBoundaryValue` は毎回再検証して新しい wire を作り、`decodeBoundaryValue` は wire と graph を検証する。通常の reducer 実行で codec を通さない。 |

`CursorBootstrapProjection.status` の `'unknown'` は文字列リテラルであり、未検証 `unknown` 型ではない。

#### 値域と wire

値域は `undefined`、`null`、boolean、string、有限 number、穴のない通常配列、通常または null prototype の plain object。共有は許可し、循環、Proxy、accessor、symbol / 非列挙 key、配列の追加 property、非有限数と特殊 prototype は拒否する。optional property の不在と存在する `undefined`、`null`、`-0`、object prototype を区別する。property の writable / configurable 等と参照同一性は wire の保証外（通常経路の参照は維持）。

wire は `version`、`root` と平坦な node table からなる tagged JSON。文字列と object key は UTF-16 code unit の整数列で、Lean JSON parser が孤立 surrogate を U+FFFD に置換する問題を避ける。Lean の `Wire.fromJson` / `toJson` は node / graph の検証と表現を持ち、`WireValid` はその Lean 側往復を条件とする。`ContractChecks.lean` は wire fixture の実行確認と、有効な wire payload の保持定理を置き、TS ↔ Lean の fixture は `boundary-wire-lean.test.ts` を使う。これは有限個のテストであり、TS validator と Lean parser が任意の malformed JSON や任意の値で一致するという証明ではない。特に Lean の JSON 数値表現は JavaScript の `-0` や丸めをそのままモデル化しないため、生成された正規 wire を用いる。既存の ACP、送信本文、watch state の serialization は変更しない。

### ズレの分類

#### C — 境界の型

#955 時点では payload / notice が `unknown` で、JSON への変換可能性も実行時に検証されなかった。#956 では上記の型・runtime・codec を追加したが、TypeScript と Lean の対応はテストとレビューによるもので、機械的な全入力同値性は未証明。一般化 Lean 契約の任意 predicate は concrete wire の保証ではない。実際に production producer が非許容値を出したと確認したわけではない。

ID 表現の C は下記の **fixture 境界に限定して**明示する。一般の runtime 接続は未接続のまま。TS の conductor attempt・inbox item・batch ID は `string`。下部は複数種別に一つの `Id` 型引数を使い、oracle は `Nat` を選ぶ。共有 Vocabulary の `EventId` / `AttemptId` / `BatchId` も `Nat` の abbrev で、モデル内の種別分離ではない。型一般化や Lean の等値だけでは TS の同一性・一意性を証明しない。

#### fixture ID の対応と条件（#1152）

【静的対応】[`TraceIdentity.lean`](Bridges/Oracle/TraceIdentity.lean) と [`trace-identities.ts`](../../packages/core/test/conductor-trace/trace-identities.ts) は異なる境界型を用い、実際の oracle 入力と TS 観測射影の各 lookup を通す。TS reducer への入力文字列そのものは変えず、Lean 側で初期状態と入力 event を写す。TS の state / action / observation は比較射影で写す。fixture と expected wire の形式は不変。

| 種別 / scope | 対象 field（現在の対応射影に限る） | 対応 |
|---|---|---|
| attempt / 同一 lifecycle owner | send・inbox send・reconnect の要求、started / invoked / result / confirm、初期 attention、状態・action・observation の lease / attempt（初期 lease は未対応） | 同じ `ids` 表。send・inbox send・reconnect は別表にしない。 |
| inbox item / 同一 inbox | pending acceptance / item、discarded IDs、batch members、accept / restore / select、関連 state / action / observation | 同じ表の item lookup。Flow `EventId` への射影ではない。 |
| batch / 同一 inbox | 初期・restore batch、members の所属、gate / pending discard、select・start・size・ack・discard と状態・action・observation | 同じ表の batch lookup。conductor mode が空 / 非空だけを見る gate は ID を写さない。 |
| hold 参照 / fixture 内の object | 初期 queue / held、buffer queue、選択と state / effect の参照 | `holdRefs` の別対応。object 参照同一性を番号に写し、文字列 ID 表とは独立。番号は下部への境界で Nat に消去する。 |

【仮定と有限検査】各 fixture の `ids` は比較に使う定義域の全 ID を含む固定写像で、異なる文字列に異なる非負 safe integer を割り当てる。TS `readFixture` は表全体の値・単射性と key、および対応する初期状態・入力 event の ID field の well-formed UTF-16 を検査し、使用時 lookup は欠落を拒否する。比較途中の ID も well-formed UTF-16 を要求する。通常 JSON を経由するため、入力 ID と表 key が TS / Lean 間で同一文字列に復元されることが前提（孤立 surrogate は許さない）。これは #956 の payload 用 tagged wire の保証とは別であり、任意 JSON や文字列の往復定理ではない。直接 Lean executable を呼ぶ場合は TS 検査が走らないため、呼出側が表全体の単射性・定義域・well-formed な文字列と JSON 復元の一致を保証する。Lean lookup は使用時の欠落・Nat・safe integer 上限を検査するが、表全体を検証しない。hold も TS 側の参照と番号の一対一検査が必要。

固定写像は同種内で等値・非等値を保存する。Lean `equality_iff_of_injective` は**単射を仮定した一般関数**のこの事実の証明であり、実 JSON 表が前提を満たす証明ではない。共通表は同じ文字列を異種で使うと同じ Nat にする。型は Nat に消去されるので異種間の不等性を保証しない。現行対象の ID 比較は各種内だが、異種を直接比較する処理の追加時は再検討が必要。hold の Nat も他種と衝突し得る。型付き lookup のコンパイル検査と trace 実行は、field の意味付け・全 runtime 入力を証明しない。

写像の単射は ID の**生成時 freshness**、全履歴の一意性、`AttemptAllocator` の算術、上部の coverage 等の他の前提を導かない。restore 前後に同じ論理 item / batch を扱うなら両側で同じ固定写像と同一性根拠が必要。別 owner は独立した scope であり、同一文字列から同一 attempt と判断しない。process restart 後には同じ文字列の別 attempt があり得るため、generation 等の外部根拠なしに接続しない。operator-agent の selection 位置・ack 回数・hold gate はこの ID 対応の対象ではない。operator marker や Flow `EventId` への具体的射影、restart を跨ぐ identity / freshness、任意 runtime trace の refinement は未接続。有限比較の結果は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。

#### Inbox の重複 ID 判定 — B（Lean 契約側の見落とし）

TypeScript の `hasItemId` は `pendingItems`、`pendingAcceptances`、`discardedItemIds`、`batches[].itemIds` の四箇所を照合する。commit 済み discard の ID は tombstone に残り、同じ ID の再取り込みを拒否する。`conductor-inbox-transition-core.test.ts` の discard test（1136–1144 行）はこの拒否を確認している。

#955 の [B 裁定](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534)を受け、旧 `InboxState` / `inboxHasItemId` に tombstone と batch membership を追加した。その後 #1127 で旧独立 state を除き、`ConductorState` と `knownInboxItemId` / `stepConductor` に統合した。`ContractChecks.lean` は各集合にある ID の拒否と fresh ID の受理を検査する。これは有限 guard であり、TS との全域一致、永続性や実行層での到達性を意味しない。

**実装の静的対応（到達性の候補）:** `stepConductorInboxCore` の `inbox.restore` は入力の `pendingItems` と batch の `itemIds` を別々に写し、その包含関係を検査しない。空の pending / tombstone と、`itemIds = [x]` の delivery-unknown batch を持つ restore 入力を与えると、続く `inbox.accept x` は `hasItemId` の batch 条件で拒否されるとソースから読める。旧 Lean 判定ではこの membership を表せなかった。select は全 member を pending から選び、ack / discard commit は batch と item を同時に除去するため、この restore 入力を使わない通常経路の独立差は別途確認が必要である。

**reducer の有限実行:** 空 state に `inbox.restore`（`pendingItems = []`、batch `id = "batch"` / `itemIds = ["member"]` / budget 1 / notice `{message: "resume"}`、hold false）を渡し、次に `inbox.accept` で `"member"` を渡す2回の呼出しを実行した。restore 後は pending / tombstone が空、membership に `"member"` があり、accept は effect を返さず受理待ちも空だった。有効な永続 snapshot や本番 producer からこの入力に到達するか、通常経路で独立差が生じるかは未確認。restore の入力整合性について仕様判断や A/B 裁定を行っていない。詳細は [#1030](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7471959047)。

**指定初期状態の有限照合:** tombstone の拒否・fresh 受理と、batch membership の拒否・fresh 受理をそれぞれ2段ずつ、TS snapshot と Lean の accept 射影で照合した。4段すべて equal。初期 state を直接与えた例であり、上記 restore → accept を Lean が再生した結果ではない。手順と比較範囲は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。

### send 開始・結果・確認（#1047）

照らす規則は、【上部仕様】選択と開始は別で、dispatch 観測は開始に対応すること、失敗確定後の通常 input 自動再送を禁じ unknown には承認済みの例外を区別すること、到達可能な pending ごとに回復可能な有限経路が存在すること、状態と観測を整合させること。下部は send 要求と開始の別、matching result・確認と lease の局所状態を表す。#1071 の後は hold 関連の狭い選択も表すが、上部命題の合成証明ではない。再送、終了後の再選択、provider、永続化や停止からの復元はこの局所状態の外にある。

【静的対応】matching lease の result は started 前でも受理・解放し、開始観測を補わない。旧 ToBe `step` の開始済み guard と `sendResultBeforeMatchingStartIsStutter` は旧入口とともに除去した。正規入口の結果を旧 schedule から導けるという意味ではない。ID を指定した confirmation は matching かつ lease なしの場合だけ解除する。TS の `recovery.confirm` は ID 省略でも解除するため、A/B 未裁定の差として残す。非完了で `requiresConfirmation = false` の場合は既存 attention を維持する。三値分類と availability は caller の入力であり、その正しさは保証しない。result に付随する failureClass は内容を判定しない opaque な observation として渡し、三値の根拠にはしない。

【上部仕様と静的対応】再送の根拠を述べるのに必要な同一 item・attempt と結果履歴、通常送信／operator resend／restart recovery の origin は局所契約にない。確認は再送ではないが、それだけで根拠のない再送がないことは示せない。item 状態と dispatch 観測の対応も未接続（旧 `NoAutomaticInputReplay` / `ObservationConsistent` は削除済み）。`RecoveryPossible` の lease・availability・attention は局所状態で別々に表すが、pending item、他 gate と環境を含む有限回復経路は未接続。これらは上部性質の証明ではない。

【照合用観測】oracle wrapper の `lastFailureClass` は受理された result observation からのみ更新し、TS の同名状態と比較する補助情報である。failureClass の解釈、結果分類の正当性、上部保証の根拠にはしない。result observation 自体の failureClass も別に比較する。通常 JSON 射影では不在と `undefined` を null にまとめるが、固定 TS snapshot は両者を wire で区別する。

#### 有限 guard と既存 TS reducer test の対応

【指定範囲の有限検査】下部の `ContractChecks.lean` は `Nat` の attempt 7 / 8、固定 payload、個別の一段または request → start → result → confirmation の有限例を使う。既存 `conductor-transition-core.test.ts` との対応は下表の静的な対応であり、同じ trace や同値を証明しない。

| guard / 対象 | 対応する既存 TS test | 限界 |
|---|---|---|
| `sendRequestResult` の lease / action / payload | `keeps selection, send lease acquisition, and actual send start distinct` | TS は参照保持も確認。Lean の payload は不透明値 |
| `sendStarted` の started / observation 数 | 同上 | TS は observation の内容も確認。Lean guard は個数のみ |
| `success` の lease 解放・attention・completed | `observes execution shutdown without inventing a mode or revoking an issued lease` | TS は shutdown を挟む別経路。結果分類の保持は TS に対応欄なし |
| `failed` の lease 解放・attention・failed | `applies send results only to the active attempt and preserves confirmation rules` | TS test は開始前 result。TS の transport class から failed 確定とは言えない |
| `unknown` の lease 解放・attention・unknown | 同 test の非完了 result と部分対応 | reducer の入力だけでは unknown を識別できず、三値の直接対応ケースなし |
| `earlyResult` の開始前解放・started なし・result observation のみ | 同 test の matching result | 固定 attempt 7 の unknown result を直接検査し、架空の dispatched を許さない。実 provider の開始や全入力への主張ではない |
| `staleResult` の lease 維持・observation なし | 同 test の stale result | TS 例は開始前、Lean 例は開始後 |
| `staleConfirm` / `matchingConfirm` | 同 test の不一致 / 一致 confirmation | TS の省略 ID 解除は下部の入力にない |
| `activeConfirm` の lease 中の確認抑止 | 同ファイル内に直接対応する確認ケースは未確認 | Lean は attention と active lease を手で組み合わせた初期 state。到達性は未検証 |

【未検証】未送信時の隔離・予約解放・lease 終端・attention は実行層と組み合わせる別の経路。`send.abortUnsent` / `send.transferControl` は契約に「まだ」書いておらず、対象外として決めたものではない。matching result による lease 解放から、全 lease 解放や crash 下の無条件解放を導かない。

### reconnect（#1055）

【現行挙動と判断の区別】この節は旧 Boolean lifecycle の比較であり、現在の正規三状態を保証しない。現行 TS と旧 reconnect の局所モデルでは reconnect と attention（confirmation gate）は独立し、reconnect 自体は失敗 prompt を再送しない。条件を満たす batch 相関付き reconnect の下部モデルは、対象 recovery stop を解除しても attention を維持する（[#1118 の下部形状](#1118-の下部形状と未接続)）。これは runtime の一般的な到達性や再送経路の実装を示さない。

一方、[ADR 0098](../../docs/adr/0098-reconnect-batch-recovery.md) は通常 batch の相関済み reconnect 後の復旧送信を定め、[DispatchRecovery 上部規則](Ensemble/DispatchRecovery/Interface.lean)は条件を記す。旧判断と衝突する範囲の優先関係は [#1117 の記録](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7533661978)を参照する。ADR の Status、判断の効力、下部の局所例と runtime の実装状況を同一視しない。上部・下部の一般的な接続や runtime 適合は未証明。

【上部仕様】先に照らしたのは `ReconnectRestoresAvailability`（成功した結果の**直後**に available）、`ReconnectResumes`（成功後、dispatch まで継続 eligibility と scheduler 弱公平性を仮定した無限実行の進行性）、`ReleaseIndependent` の reconnect 要求による hold・attention 保持と他の解除操作による lease・pending reconnect 保持である。成功自体、成功後の availability の永続、他 gate の解除、send 完了や配送は含まない。

| 入力・状況 | 下部の局所保証と上部への接続・限界 |
|---|---|
| 明示要求、lease なし・shutdown なし | 排他的 reconnect lease と `startReconnect` action を返し、availability・attention を維持。action は実行完了ではない。Flow の pending reconnect / queue、retry・frozen と、下部 hold・held から上部への射影を表さず、`ReleaseIndependent` 全体は **unmapped**。 |
| 要求拒否（lease 中または shutdown） | 状態・effect を維持する。send と reconnect は同じ lease を使い、双方の要求は排他的。これは待機要求の保存や処理順を保証しない。 |
| matching 明示結果 | lease を解放し、成否を availability に設定し、結果を観測する。attention を維持し send action を返さない。成功直後の一段は `ReconnectRestoresAvailability` を支えるが、Flow の全成功 event との対応や後続入力による維持は **unmapped**。 |
| stale／別種 lease の結果 | 状態・effect を維持し、成功した Flow event に射影しない候補として記録する。lifecycle の `settleReconnect` は token・数値 ID・attempt ID・kind の不一致で例外を投げるが、この例外は reducer 契約にはない。射影は全 trace の証明ではない。 |
| 自動経路などの外部 availability 更新 | 結果値だけを反映し lease・attention・send 開始や直近結果を維持、send action も返さない。TS は attempt 相関なしで更新する。callback の相関や正当性の**引き受け手は未確認**であり caller が保証済みとはしない。Flow の明示 reconnect event との対応は **unmapped**。後続の明示結果と外部更新の順序で最後の値は変わりうる。 |
| confirmation | 既存契約は matching ID かつ全 lease なしで attention のみ解除。reconnect 自体は attention を解除しない。TS の ID 省略時受理は #1047 の A/B 未裁定を維持する。confirmation の成立から availability・hold・送信成功を導かない。 |

【静的対応】`beginReconnect` / `settleReconnect` と `agent.availability` の reducer を対応箇所として読む。`setAgentAvailable` は availability 以外の state（lease、attention、queue 等）を維持するが、Lean は後述する hold 用の queue 射影を持つが、Flow の queue や `pendingReconnects` との対応は表さない。実際の通知・call の順序、transport、認証、process crash、callback の寿命・相関、TS / Lean の全入力同値は未検証。ToBe の明示 matching 射影は局所材料であり、自動 callback は #1127 inq-2 に従い started-send / attempt に相関せず更新する。

【進行性】下部は availability、lease と attention の一部を表すだけで、対象 item の継続 eligibility、scheduler の公平性、selection 後の実開始応答を引き受けない。有限例は `ReconnectResumes` の証明ではない。履歴・再送 origin がないため、reconnect の局所 action に send がないことも、根拠のない再送がないこと（`NoUnjustifiedReplay`）の証明ではない。

#### 有限 guard と既存 TS test の対応

| 追加した `#guard` | 既存 TS test・限界 |
|---|---|
| `reconnectStart` / `reconnectSuccess` / `reconnectFailure` の action・結果・availability・attention | `conductor-transition-core.test.ts` の `models reconnect as a start effect and result event only`。固定 ID の局所例。 |
| `confirmDuringReconnect`・成功後の attention 維持 | `conductor-dispatch-lifecycle.test.ts` の `requires explicit confirmation after an incomplete send`、`keeps availability and confirmation as independent state`。lifecycle と reducer は別層。 |
| `reconnectStale` / `oldResult`、`reconnectRejected` / `blockedReconnect` / `blockedSend` | reducer 意図テストの直接対応は未確認。初期状態や入力列は有限例で、runtime 到達性は未検証。 |
| `autoDuringSend` / `autoDuringReconnect`、`failureAfterAuto` / `autoAfterFailure` / `autoAfterSuccess` | reducer 意図テストに直接対応は未確認。driver の reconnect test は別層の材料であり、callback 相関の証明ではない。 |

### dispatch hold と狭い選択領域（#1071）

この節の D と `holdSelect` は #1071 の狭い射影・既存 trace 照合の記録である。#1119 の一般選択は[現行の停止と解除](#現行の停止と解除-1119)を参照。trace adapter の比較領域は広げていない。

【上部仕様】`Eligible` は各 item ID に pending と lifecycle ready を要求し、operator input / permission stall を hold の対象外とする。それ以外は hold OFF かつ当該 ID が held 外である必要がある。`HoldExemptDelivered` は、任意の有効な**無限実行**・時点・pending stall ID について、dispatch まで eligibility が継続し scheduler が弱公平なら、いつか dispatch されるという条件付き性質である。有限の選択例は公平性、進行性、send 完了や配送を示さない。`ReleaseIndependent` は各解除操作について対象外の停止要因を保持する。dispatch hold 解除時には held の変更を許すが、変更を要求しない。

【現行コアと caller の境界】`dispatch.schedule` 自体は通常 queue の hold 対象を hold だけで除外しない。driver の `waitForDispatchBatch` が hold 中の選択に先立ち `bufferDispatchHoldEvents` を呼ぶ。下部契約はその順序を自動化せず、buffer 入力が来た場合の局所遷移を記述する。したがって同期 core 単独で通常 queue の対象を必ず阻害するとは主張しない。これと別に、現行 selector は hold 中の **held 再選択**を抑止する。driver の呼出し順序の合成は中間の未接続であり、上部との合成・全到達状態も未検証。公開入出力型の不足は具体化していないため C とせず、driver が存在するため D とも断定しない。A / B の裁定や runtime 不具合とも判定しない（[#1030 の元の分類案](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507083184)、[訂正](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507524849)）。

`HoldState Id` は hold flag、通常 queue、held の ID・種類・trigger、autonomous turn を表し、`ConductorState` の同じ状態に組み込む。hold の設定、外部から渡された queue の buffer、held の明示除去、および狭い選択は `stepConductor` の event。buffer は現行 TS と同様、holdable がなければ state を変更せず、あれば渡された queue を対象に held に追加する。解除も選択も held を消さず、明示除去は選択とは別。send、reconnect、availability は同じ hold 状態を引き継ぐが、送信の完了、消費、保存・復元と driver は接続していない。

**全 held 領域 D:** 選択前に hold OFF、通常 queue 空、held 非空・全件 worker、turn 上限未達（`maxTurns = 0` は無制限）、shutdown / inbox gate が開いている場合。D は事前状態だけから判定し、選択の結果を入力に与えない。領域内では held 全件を順序どおり選択し、選択と scheduled observation を比較する。TS の通常 queue と held 間の競合は queue 空の条件により発生しない。#1071 の `holdSelect` 射影では、held が部分的に送信可能な場合、他種 held、競合や continuation を含む一般選択は領域外であり、`selectionUnmodelled` 印で表す。#1119 の一般選択は別の入力 `dispatchSchedule` として同じ状態へ接続した。hold 中は held を選ばない局所条件を `selectionWithHeldSuppressed` 印に残し、通常 queue の結果は未記述とする。これらは TS の action や選択なしとは解釈しない。shutdown / inbox gate では結果のない選択 action を表すが、今回の trace adapter はその gate を比較領域に含めない。別に hold ON・通常 queue が単独の trigger permission stall・shutdown / inbox gate が開いている狭い領域を扱う。stall の選択は held を解除・消費しない。`maxTurns` は非負整数として写せる場合に限る。

【上部との未接続】TS の解除は held を残し、選択後も保持する。上部 held にそのまま写すと解除後の `Eligible` と held 選択の対応がつかない。これは保持と阻害の意味上の射影未接続であり、C と分類しない。一般の ID・参照同一性の境界論点とは別に扱う（[#1030 訂正](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507524849)）。旧 ToBe 草案は解除時に held を空にしていたが、[#1127 inq-7](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7538795083) の承認により保持へ変更した。inq15 で旧 held 欄・writer と、解除後も held ID を除外する旧 selector / schedule を退役した。正規の条件付き held 選択と Flow `Eligible` の接続は未証明。`ReleaseIndependent` は解除時の held 消去を要求しない。詳細と旧保証の範囲は [ConductorCore.md](Bridges/ConductorCore.md) を参照。retry・frozen・report / conversation hold・pending reconnect、項目の受理・永続化、Flow item / ID・dispatch 観測や scheduler との対応がないため、`Eligible` の全項目・`ReleaseIndependent` の全解除操作・`HoldExemptDelivered` の全実行は **unmapped**。

#### 有限 guard と既存 TS test の対応

| `ContractChecks.lean` の例 | 既存 TS reducer test・限界 |
|---|---|
| `holdBuffered` の holdable を held に移し、operator / reconnect / stall を通常 queue に残す | `holds eligible events in arrival order and leaves bypass events queued`。固定種類・固定 ID に限り、buffer caller の順序は検証しない。 |
| `holdReleased` の OFF と held 保持、`removeHeld` の明示除去 | `arbitrates a released hold in the existing immediate/held/queue order`、`removes held payload only after lease and retains it through shutdown result`。後者は lease / 実行層を含み同一 trace ではない。 |
| `allHeldDomain`、turn / queue / hold による領域外、`selectAllHeld`、`singleStallDomain` と非 trigger | 上記 arbitration test と `holds eligible events ...` に部分対応。単一 stall の実際の選択は別 fixture で有限照合し、一般選択や配送は未検証。 |
| `coreHoldBuffered` → `coreHoldReleased` → `holdSelect` の held 維持、availability 更新時の hold 保持、shutdown 時の結果なし選択 action・領域外の未記述印 | `keeps selection, send lease acquisition, and actual send start distinct` 等に部分対応。固定 initial state のみで、全操作・全停止要因の独立性は未証明。 |

### 下部 Lean が扱わないもの

- `ConductorTransitionContract.stepConductor` は send、reconnect、hold、inbox budget に加え、必要属性が揃った queue / held の一般選択を同じ state で扱う。詳細と未接続は [#1119 の表](#現行の停止と解除-1119)。未送信 abort は通常 send lease に限り、transfer、待機 reconnect、全状態・全 event はまだモデル化しない。
- 旧 `stepInbox` の item 重複検査は `knownInboxItemId`、notice 構築は `recoveryStartCandidate` に残し、正規 `stepConductor` が呼ぶ。完全 restore は item / batch / notice / tombstone を入力から置換する。匿名 membership は ID を捏造しない局所重複検査に限る。durable persistence と実行層はモデル化しない。
- TS reducer と Lean 定義の同値、production producer から reducer までの接続、外部 action の実行、上部 Flow の trace property は証明していない。
- codec の全入力往復定理、TS runtime 検証と Lean parser の同値、production 値の実流通は証明・確認していない。

## operator の局所コア・実行層・主体間の対応

operator の局所コアは同期判断の三スライスであり、runner 全体の一つの reducer ではない。下表は呼出し側の静的対応と有限テストの根拠であって、全 trace の refinement や新しい合成性質を証明しない。現行 owner と停止・失敗時の意味は [lifecycle 正本](../../docs/conductor-dispatch-lifecycle.md#operator-agent-の局所判断と実行層) に記す。

| 下部の出力 / 外部結果 | 引き受ける実行層 / 次の端点 | 有限例・残る未接続 |
|---|---|---|
| `stepHold`: 2 gate と OR edge | operator queue の `setConversationHold` / `setHold` が gate を保存し、実 report の移動・通知を行う | [hold の Checks](Packages/operator-agent/src/dispatch/hold-transition-core/ContractChecks.lean) / [TS 例](../../packages/operator-agent/src/dispatch/hold-transition-core/index.test.ts) は16単一遷移。[queue](../../packages/operator-agent/src/dispatch/operator-dispatch.test.ts) と [runner watch](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts) は有限 runtime 例。上部の全操作・観測は `unmapped` |
| `selectPriority`: 分岐別位置 → user / candidate / none | selector / queue が候補と実参照を準備し結果を batch に戻す。runner が予約・lease・watch commit・最終検証を実行 | [selector Checks](Packages/operator-agent/src/dispatch/selection-transition-core/ContractChecks.lean) / [TS 例](../../packages/operator-agent/src/dispatch/selection-transition-core/index.test.ts) は12固定例。選択は保存・send 開始と別。上部 `ScheduledDispatches` は `unmapped` |
| 全 committed member → `operator.send.started` → `operator.send.startMarker` | runner が同一 batch の全 occurrence を DTO にし、operator helper が lifecycle を mark。返る effect の source は runner の結果処理へ戻る | [core Checks](Packages/core/src/conductor/transition-core/ContractChecks.lean) / [TS 例](../../packages/core/src/conductor/transition-core/conductor-transition-core.test.ts)、[実 runner 例](../../packages/operator-agent/src/run/run-operator-conversation.test.ts)、[複数 report / retry](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts)。外部通知はない。実本体到達・Flow `dispatched` は `unmapped` |
| send completion → `stepAck` effect | runner の ack adapter が watch pool に commit 時の report IDs を渡し lock・保存を行う。失敗時は ack のみ再試行 | [ack Checks](Packages/operator-agent/src/watch/ack-transition-core/ContractChecks.lean) / [TS 例](../../packages/operator-agent/src/watch/ack-transition-core/index.test.ts) は固定有限列、[ack adapter](../../packages/operator-agent/src/run/run-operator-agent-ack.test.ts) と watch runner は有限 runtime 例。相手 conductor の回答 receipt ではない |
| 別 Issue session への operator message | `send_operator_message` → UDS `operator.message.send` → session `SessionEventQueue`。要求に対する `queued` はその queue への受理 | [UDS test](../../packages/core/src/session/open-question-control.test.ts) / [session test](../../packages/core/src/conductor/conductor-session.test.ts) は受理 / dispatch と Open Question 回答を区別。provider 完了・cross-process ID 対応は `unmapped` |
| Issue session の snapshot → operator watch | `session.observe` 等 / 保存 fallback → watch cursor / pending 保存 → operator queue → commit / send / ID ack | [watch runner](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts) は local UDS / fake model・保存・retry / ack の有限例。全 cross-process history・外部副作用・`NoEventLoss` は `unmapped`。at-least-once の report replay / peer 重複を exactly-once に読み替えない |
| stop / EOF / signal、reconnect、retry の外部結果 | runner / waiters、watch pool、lifecycle がそれぞれ取得・処理。reconnect 内部は model 外 | [runner watch](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts) の commit / retry × exit / EOF / SIGINT barrier、独立時計 retry、[recovery](../../packages/operator-agent/src/run/run-operator-agent-recovery.test.ts) の reconnect 成否と late SIGTERM、[conversation](../../packages/operator-agent/src/run/run-operator-conversation.test.ts) の late send result は有限例。`process.emit` は実 OS signal の証明ではない |

member の position は invocation 内、attempt ID は local lifecycle 内、watch report ID・conductorAgentId・UDS request ID・Flow EventId はそれぞれ別の名前であり、共通の永続 ID と仮定しない。`Nat` と TS の `number` / string ID の変換・同一性は未定義の **C（境界型）**。Flow や主体間の未対応は `unmapped` / D 候補だが、局所契約に event がないことだけから引き受け手不在を断定しない。duplicate start の effect 再生成と `abortUnsent` の guard 不在を含め、A / B の裁定や defect はこの対応表から導かない。物理 held queue や session 単位 frozen retry と上部の粒度差も、その事実だけでは反例ではない。

## operator の send 開始 marker

`runTtyConversation` は commit 後の実 batch を検証し、全 user / report occurrence を順序付き DTO に射影する。`sendOperatorWithReconnect` は既存の callbacks と method / receiver を準備してから `ConductorDispatchLifecycle.markOperatorSendStarted` を呼び、捕捉した `agent.send` を呼ぶ。`stepConductorCore` の `operator.send.started` は matching non-inbox lease の `sendStartedAttemptId` と `operator.send.startMarker` observation を返す。lifecycle は effect を返し runner が局所保持・結果処理の source として消費する。外部 event stream、相手への receipt、永続 ledger は作らない。既存 conductor の `send.started` / `dispatched`、最終検証前のログ `conductor.send.started`、結果後の report `batch.sent` は別である。

DTO の position はその attempt 内の occurrence、attempt ID は lifecycle instance 内、任意 reportId と conductorAgentId は現存値であり、いずれも Flow `EventId` と無条件に同一視しない。reportId の空文字と不在を保持する。commit 時の参照・frozen ID / payload は watch owner が持ち、user / report 内容を DTO に複製しない。`Contract.lean` の `stepOperatorMarker` は lease guard と marker list の局所射影だけ。`ContractChecks.lean` と TS test の有限例は一致の根拠であって、TS / Lean 全入力同値ではない。Lean の `Nat` と TS の `number` / string ID の変換・同一性は未定義。

| 関心 | 対応 / 未接続 |
|---|---|
| selector → 開始 | selection core の位置を queue が実参照へ戻し、commit / 再検証後に runner が DTO を作る。DTO 全 occurrence の有限 runtime 例を検査するが、Flow 全 member coverage の証明ではない。 |
| hold → 開始 | hold core は queue gate を決め、runner は既存 queue を選択する。gate から send / 外部配送は導けない。 |
| send 結果 → ack | 既存結果処理が report ID を ack core / watch 保存に渡す。ack は相手 conductor の回答 receipt ではない。未完了 report retry は新 attempt、reconnect / ack retry は開始ではない。 |
| `Flow.Observation.dispatched` | **unmapped**。marker 後に call の throw / callable proxy / process crash が起き、本体未到達でも marker が残り得る。#855 / ADR の実開始の意味を論理 marker に読み替えず、marker の存在から実開始、provider 受理・完了、各 SDK 試行を証明しない。 |
| 主体間 handoff | UDS の queue 受理、watch の poll / persist / operator queue、operator 自身の model send は別端点。ID の cross-process correlation、全 trace refinement・公平性・exactly-once は未証明。 |

marker 失敗は checked transition の state 代入前で、runner は agent を呼ばず、finish 済み user を rollback せず未送信参照を隔離し reservation release / lease settle / confirmation を各1回試みる。report の durable freeze は巻き戻さない。`holdUnsent` は best effort であり、cleanup failure や process crash を含む無条件の保持・解放保証ではない。重複 marker の effect 再生成と `abortUnsent` の guard は既存挙動を変更していない。

## operator watch ack の局所契約

`packages/operator-agent/src/watch/ack-transition-core/index.ts` の `createAckState` / `stepAck` と、同じディレクトリの `OperatorAckContract.initialState` / `step` は、1 回の ack 処理の状態・試行数・次操作を対応させる。`operator-watch-ack.ts` の `retryOperatorWatchAcknowledgement` が effect を実行する。これは内部モジュールの export であり npm package の公開 API は追加しない。

| 上部・実行層の関心 | 対応と限界 |
|---|---|
| 再送の根拠（`NoUnjustifiedReplay`。旧 `NoAutomaticInputReplay` は削除） | `unmapped`。ack core は user input や送信を扱わず、上部の再送条件を証明しない。実行層は ack のみ再試行するが、この局所契約だけでは runner 全体の挙動を導けない。 |
| `ResumeWatchPreservesReportHold` / operator の `ReleaseIndependent` | `unmapped`。hold・解除操作をこの core は持たない。 |
| `NoEventLoss` など合成性質 | `unmapped`。保存、配信、プロセス間 handoff を含む上部性質は局所 ack の結果から導けない。 |
| ack の成功 / 失敗・待機結果 | `stepAck` / `OperatorAckContract.step` の局所対応。実 Error、callback の例外、時間、EOF / signal、保存と lock は async adapter と呼出側に残る。effect 実行や永続化の成功を Lean は保証しない。 |

`ContractChecks.lean` の `#guard` は初期 state と具体的な列（初回成功、失敗後の待機と停止、2 回失敗後の成功、4 回失敗と terminal 再開始）に限る。探索ではなく、列の長さは最大 9 event、試行数 0〜4、retry 数 0〜3、待機は 5,000 ms の例である。`index.test.ts` に同じ列を並記する。`initialStart` は開始の 1 遷移だけの定理で、`#print axioms` は `propext` のみ。これは全 trace の性質や TS との同値性ではない。`operator-watch-ack.test.ts` は実 adapter と既存 waiter の個別ケースを検査し、runtime 全体の網羅を主張しない。

**境界型の C**: Lean の計数は `Nat`、TS の `AckState` は `number` であり、不正な値を実行時に拒否しない。対応を主張するのは初期状態から adapter が effect に応じて結果を返す列であり、任意の外部生成 state についての同値性は未検証。未接続とズレは失敗条件にしない。

## operator hold の局所契約

`packages/operator-agent/src/dispatch/hold-transition-core/index.ts` の `stepHold` と同居する `OperatorHoldContract.step` は conversation / report の2 gate と setter に対して次 state と OR の edge を返す。`createOperatorDispatchQueue` が二つの値の唯一の process-local owner であり、`setConversationHold` / `setHold` は core の結果を適用して `updateHold` で report の実移動と通知を行う。同期 listener の再入・例外、held / pending の実参照・順序・件数、clock、送信・保存・lock は core の外。edge が `unchanged` でも通知する。npm の公開 export は追加していない。

| 関心 | 対応と未接続 |
|---|---|
| `ResumeWatchPreservesReportHold` | `/resume-watch` は実行層から `setConversationHold(false)` を呼ぶ。下部の gate 更新は手動 gate を保持するが、上部の操作全体・観測・trace への接続は `unmapped`。 |
| operator の `ReleaseIndependent` | 二つの gate は局所的に独立だが、retry、frozen、他主体の lease 等は下部に含まれず、上部の性質全体は `unmapped`。 |
| `held` の粒度 | operator は最後の gate 解除で物理 held report を pending に戻す。Flow の抽象 `held` と物理 queue を直接同一視しない。既存の [`Composition.md`](Bridges/Composition.md) は operator 物理 held を隠す候補観測を記録しているが、全操作の観測忠実性は未証明。 |
| selection・送信・ack・保存 | `unmapped`。gate 操作から配信の成功・停止後の回復を導かない。#855 の命題も変更しない。 |

`ContractChecks.lean` の4行の表は4 state × 2 setter × 2 boolean 値の16単一遷移を固定値で計算する。`index.test.ts` は同じ表を TS で検査する。Boolean の組合せには網羅的だが、任意 trace・queue・TS/Lean の機械的同値性の証明ではない。型付き TS 呼出しの値と tag を前提とし、不正な JavaScript 値の実行時拒否は追加していない。queue と縦経路のテストは有限の runtime 観測であり、実 provider・process 間の保証ではない。

## operator selector の局所契約

`packages/operator-agent/src/dispatch/selection-transition-core/index.ts` の `selectPriority` と同居する `OperatorSelectionContract.selectPriority` は、呼出側が用意する分岐別の位置列から user / focus / OQ / continuation / normal・aged / fallback の優先順位を選ぶ。結果は `none` / `user` / 候補位置・理由・continuation 使用であり、送信を意味しない。内部 module の export であり、npm の新しい export はない。

| 関心 | 対応と限界 |
|---|---|
| 候補の順序 | 外側の `selectOperatorDispatchBatch` は現行どおり分岐ごとに filter / stable sort し、元候補の位置を射影する。同一候補が複数の列に現れてよく、dedup しない。focus / continuation の一致は元候補順。`reportType === 'open_question'` と `priority === 'open_question'` は別条件。 |
| 候補構築・実参照 | queue / selector が session grouping、時刻、ready latch と deadline metadata、frozen retry、実参照、UTF-8 byte 制限、選択後の current 判定を持つ。ready user があっても候補構築の latch は従来どおり行い、byte 超過時に report へ fallback しない。counterfactual の latch は別の WeakSet を使う。 |
| `ScheduledDispatches` 等の上部性質 | 局所 core は選択後の commit・send 開始・結果・観測・公平性を扱わず `unmapped`。#855 の全体性質、主体間 event contract、保存や停止の保証は導かない。 |
| frozen / retry | session ごとの候補と ready 期限は外部で準備する。上部 `frozen` / 単一 `retry` と operator の session ごとの意味・期限は粒度が異なり、全体の観測対応は未接続。既存 [`Composition.md`](Bridges/Composition.md) も参照。 |

`ContractChecks.lean` の12個の `#guard` と `index.test.ts` の対応表は、分岐優先と重複位置等の固定有限例であり、全入力・全 trace の TS/Lean 同値性ではない。TypeScript の位置は `number`、Lean は `Nat` で、不正な外部生成値を拒否する validator はない。実行層が同じ候補配列から生成した有効な位置の射影を前提とする。候補順の正本は外側であり、Lean は時計や sort の数値意味をモデル化しない。

公開 `selectOperatorDispatchBatch` の `number` には `NaN` や ±`Infinity` も入る。有限値に限定・正規化せず、元の分岐別 comparator を保つ。`operator-dispatch.test.ts` は NaN で共通 sort と分岐別 sort が異なる具体例、±Infinity と tie、複数件 batch の実参照を runtime で確認する。通常 runner での非有限値への到達性や外部 consumer の存在は未確認で、これらを defect と断定しない。
