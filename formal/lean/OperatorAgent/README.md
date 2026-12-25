# OperatorAgent の設計

[Lean の入口](../README.md) · [方法論](../../../docs/contract-layers.md) · [ADR 0105](../../../docs/adr/0105-operator-agent-uppermost-structure.md)

人の入口と、二つの独立会話・共有スレッドを持つ理想本体を扱います。正常停止と次回再開の独立外形・子の限定詳細化は [ShutdownResume](ShutdownResume/README.md)、共有 Thread の個別・全体の外形と具体対応は [Thread](Thread/README.md)、既存の具体設計は [ThreadDialogue](ThreadDialogue/README.md)、[AssistantIO](AssistantIO/README.md)、[AssistantIngest](AssistantIngest/README.md) にあります。現行 runner は一会話です。

### AgentModuleの独立外形・意味的実行接続・二会話（#1330）

[AgentModule](AgentModule/README.md)に、Flowから独立した受付・保持・非重複・意図適合の局所外形と具体充足、同じcallのAgentSession操作・既存PromptSpecへ結ぶ内部接続、Conductor／kind付きWorkerの配線・非空例があります。[Core](Core/README.md)には独立した親の対象外形と、同じModuleモデルの別instanceを共有Threadへつなぐ具体配線・非空例があります。局所操作による他会話の非変更、明示的な内容観測・提示・受付、初期の別会話識別の保持をモデル内で証明しています。

同じPromptAttempt.use.validを内部の非重複証明と既存四条件の協力から導き、preservesへ適用しています。特定Thread情報から提示要求・実行入力への相関も有限経路で示しています。会話提示の独立外形ではPromptSpecからAgent実応答の由来を導き、受取から提示への非空経路と、通常応答なしのHarness異常提示を区別します。入力別の公開追跡案は取り下げています。旧inq-4の二択は取り下げ、Moduleの外形に成立条件を含め、HarnessがExternalとの対応を成立・維持・再確認する責任としています。区切り1の`Formation`は与えられた初期Agentの新規条件、実readの確認根拠、同じ資源を用いる実発行/Receipt/提示と二配置の具体経路を接続します。R1是正により、persistent方式の設定だけでは利用条件を満たしたとせず、同じ選択資源/実callの供給側persistentSession条件を前提に残して同じuseへ接続します。三協力だけで既存四条件を確保したという旧位置づけは訂正しています。実create成功からその条件を得る契約・resumeの一般再照合は未接続です。実観測への対応、残るextension/listener等の協力条件の具体的供給、親観測と提示列の全面統合、実providerの履歴非共有・実装適合は未接続であり、Issue全体の完成ではありません。従来の骨組みや集約import自体を接続証明にはしていません。

区切り2aの[Resumption](AgentModule/README.md#区切り2a既知成功の保持と既受領結果の反映)は、元の成立経路に実在する発行・終端・SessionRecords所属から、同じFormation状態の理想resume、新read、既知成功記録の保持・同じReceiptでの提示（C1）を接続します。元call/Batch/use/supply/Receiptと元prefixを保持し、新initialや履歴からのReceipt再構築は行いません。受領済みReceiptのQueue未反映を同じcallの既存returnedへ反映するC2-Aも示します。read/resumeの部分観測が一致する例では、比較するphase/Receipt/返却反映の違いを限定し、Harness全知識の非識別へ一般化しません。R1後の四条件は同じuseへの前提に残し、成功/応答由来へvalidを後付けしていません。実resumeの成否分類、resumeをまたぐ受領相関の存続、相関喪失後の再発見B2は未接続です。既存Runtimeの原子性はExternalの不可能性を意味せず、C1/C2-Aだけで区切り2全体を完成とはしません。

区切り2b/B1の[Reception](AgentModule/README.md#区切り2bb1元の経路で相関した結果の局所遅延受領)は、実invokeで固定し引き継いだ経路と、同じ実行から提供されたpayloadの由来を分けます。未受領の局所tupleは凍結Harnessのcurrent/台帳と終端後Externalを分離し、旧State/Pathの意味を変更しません。新発行/再実行・返却/引渡しを局所に防ぎ、同内容の別送出元や誤payloadを当該受領にしません。payloadを使った登録後が旧settle後と一致したところで旧Bound/四条件/履歴由来と既存returnedへ合流します。これは受領が起きた場合の経路であり、実配送/実callback適合/必達・resume越しの経路存続/B2の証明ではありません。既存External/Harness/Runtime.Stepと親配線は変更していません。

区切り3aの[Usage](AgentModule/README.md#区切り3a既存経路による責任分担の接続)は、元Start/管理prefix/実invokeから入力・Batch・元CallSupplyと同じReceiptを結び、内部serial/資源対応と既存供給条件を分けて同じprompt.use.valid→preservesへ適用します。応答由来は同じmember/PromptSpecから別に導き、validを後付けしません。既存提示をしなくてもreturnedへ進め、提示後も同Receipt/対象/実行印/必要返却の根拠を保つ非空経路を示します。Program/台帳/新観測核は追加せず、encoderをextension管理とは扱いません。通常の利用者に毎回低レベルcall判定を求めず、資源/実行環境供給側のmanagedExtensions/listenerSafe/writer等の既存協力と、実provider構成の選択/適用・例外/再入の適合は残します。3aで区切り3全体や四成果が完成したとはせず、4/Dは未着手です。

### operator-agent の最上部：構造の骨組み（#1277）

`OperatorAgent` は Ensemble Core の席・配線を import しない独立 library。`OperatorAgent.lean` が入口と本体の骨組み、停止・再開 slice、および既存モデルの例を集約 import する。集約は骨組み全体への接続ではない。停止・再開 slice の独立外形と子の全対象一段の詳細化は [ShutdownResume](ShutdownResume/README.md) を参照。既存 ThreadDialogue・AssistantIO・AssistantIngest は具体設計と性質を持つ。骨組み全体との実配線・関係の証明、実 runtime 適合は示していない。

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/Interface.lean`](Interface.lean) | システムの独立した最上部外形の置き場 |
| [`OperatorAgent/ShutdownResume/`](ShutdownResume/README.md) | 正常停止・次回再開の独立 slice、子からの一段詳細化・外部の限定接点・有限例 |
| [`OperatorAgent/Entry/Human.lean`](Entry/Human.lean) | 人の起動・対話・明示操作の入口の置き場 |
| [`OperatorAgent/Core/Interface.lean`](Core/Interface.lean) | 旧骨組みと、二会話・共有媒体の独立した稼働中対象外形 |
| [`OperatorAgent/Core/Wiring.lean`](Core/Wiring.lean) | 旧Componentsの保存と、Module二instance・Threadの対象配線・充足証明。[範囲](Core/README.md) |
| [`OperatorAgent/Harness/Interface.lean`](Harness/Interface.lean) | 一会話の受付・送信・引渡し根拠と、意図の保持・制御の対象相関を表す部分外形。対象解釈などは未形式化 |
| [`OperatorAgent/Harness/Example.lean`](Harness/Example.lean) | 旧部分外形の有限例を保存。新 Machine の証明ではない |
| [`OperatorAgent/Harness/Vocabulary.lean`](Harness/Vocabulary.lean) | 内部状態に依存しない境界語彙。旧三状態等もここに抽出 |
| [`OperatorAgent/Harness/Machine.lean`](Harness/Machine.lean) | 要求列中心の最小状態・共用遷移。単一主体の要求整理と send 直列性 |
| [`OperatorAgent/Harness/Properties.lean`](Harness/Properties.lean) | 新 Machine の保存証明・一回性・独立外形の初回対象部分への射影と充足 |
| [`OperatorAgent/Harness/MachineExample.lean`](Harness/MachineExample.lean) | 同じ新 Machine 上の非空な正常／停止・unknown／resume・優先選択等の指定有限例 |
| [`OperatorAgent/Thread/Interface.lean`](Thread/Interface.lean) | 個別 Thread と全体の独立外形。三群の時刻なし対象部分と時刻付き理想 |
| [`OperatorAgent/Thread/ThreadDialogue.lean`](Thread/ThreadDialogue.lean) | 基底モデルの時刻なし対象部分の条件付き具体充足・有限例。[対応と未接続](Thread/README.md) |
| [`OperatorAgent/Thread/Storage.lean`](Thread/Storage.lean) / [`StorageChecks.lean`](Thread/StorageChecks.lean) | 保存の外部要求候補と、同期・停止・読取り・再開・既読位置の限定接点・有限例。[仮定と未接続](Thread/README.md#保存既読と-external-の接点1314) |
| [`OperatorAgent/Wiring.lean`](Wiring.lean) | 最上部の入口と本体の配線の置き場 |

Harness の草案は [#1312 の構造案](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7864571136) と受付合意を足場に、未引渡しと未終結、前回状態を区別する。内容と受付単位も分け、同内容二件のうち一件に根拠を得ても他方が残る有限例を置く。発行時に未終結 send がなく、前回状態が failed でないことは必要だが、failed からの回復や他の投入条件は未完成である。

発行・根拠観測・未終結・制御返却は論理履歴から導く。新規開始からの `eventOrigin`、`evidenceHasEarlierIssue`、`reportHasEarlierObservation`、`sendReturnHasEarlierIssue`、`controlReturnHasEarlierIssue` は、履歴に現れた事実の生成元と順序を示す。`noRepeatedInput`・`noRepeatedSend`・`noRepeatedControl` は論理 occurrence の再利用を、`serialAcrossRun` は未終結の重複を排除する。`serialAfterRestore` は到達可能な過去との履歴一致を条件とした非重複に限り、復元された全観測の整合や証拠の供給は示さない。論理履歴は実装の台帳、全履歴保持・公開・永続化を要求せず、具体 ID の採番や再利用も定めない。

引渡しの観測・報告には同じ受付単位と発行済み batch の対応を要求する。実際にその send に引き渡されたことを言うには、Agent／runtime と接続からの観測が実際の対象と事実に忠実である必要がある。`EvidenceSoundAt` はその条件の候補を露出するが、外部仮定の採用・充足も実 runtime 適合も示さない。

対象制御は [conductor の採用方針](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7864668901)に従い、送信側意図の受付・保持・公開と、一回の発行済み制御の元意図・対象・返却を分ける。遅い返却の元対象保持と別 send の未終結保持は部分外形の性質である。一方、意図が何を指すかと、実際に発行した対象がその意味に適合することは未接続で、対応関係を置いただけでは示せない。評価時点、参照の公開方法・寿命、受付後の参照再利用、送信可否や回復に関わる他の状態更新も未決・未形式化である。有限例はこれらを決定するものではない。

R3〜R5 の読み合わせ用に、failed は `other` だけでは解除しないこと、時点付き状況の処理中・未引渡し、resume 失敗後の停止と人への別の通知入口を追加した。通知入口は失敗 Agent を呼び出す操作と論理的に分けたもので、実際の経路の独立性や配送は未検証。人が始め直しを選ぶまで停止を保つが、選択後の自動復旧や新会話の構造は決めていない。`ControlMatchesAt` は評価時点と解釈を与えた場合の適合で、実際の発行に強制する完成契約ではない。`LateControl.targetRace` は表示時 S1・発行判断時 S2 の解釈例であり、時点の決定ではない。`recheckAfterWithdrawal` の先行記録は説明用の有限例で、実物の記録や全入力に必要な条件ではない。通常入力の最優先化・Esc の操作単位、押し出し入力と send の相関、属性・記録の一般条件と回復根拠は未完成である。

### 要求列中心の Machine：初回の具体化（#1312）

[着手採否](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7898933221)に基づく追加は `OperatorAgent.Harness.Queue` 名前空間に置く。既存の send 直列性を新たな外部仮定にせず、`Step` と到達不変条件で支える。旧 `Interface`・旧 `Example` の証明／例は、共通三状態等の語彙抽出以外は変更せず残した。旧資産の移行と、新機械の成立範囲を混同しない。

- **依存**：`Vocabulary` が根。`Interface` と `Machine` はそれぞれ語彙に依存し、外形は Machine を import しない。`Properties` が両者を参照して対応を示す。今回 `Refinement` 専用ファイルは作らず、空の骨組み・重複モデルを増やしていない。
- **状態**：受付単位と内容・属性を持つ要求列が保持の正本。呼出しは Batch 包含、作用出力、実発行知識、Batch 全体の引渡し根拠、終結原因を区別する。制御試行は元要求と対象を保持する。priority は要求整理の印で、別メッセージ列ではない。初回の候補は後から優先化された入力を先に扱う。`Selection` は適格な優先入力を除き劣後入力だけを選ぶ道を禁止し、進行や全 selector を決定しない。
- **局所未決**：`Policy.returned` はモデルごとに固定した正常／取消等だけの更新関係。返却以外から使えず、unknown は直接 `finish ... .failed` で反映する。`Policy.eligible` は属性・先行呼出し記録の条件の置き場で、failed／停止／未終結禁止は `CanSend` に明記する。新 External 仮定ではない。全表・failed／hold 解除・selector 評価時点は未決。回復遷移をまだ置かないことを永久停止の外形契約とはしない。
- **主要証明**：`reachable_serial`、`unknown_atomic`／`unknown_forbids_send`、`resume_atomic`、`ending_across_path`／`no_second_result`、`previous_preserved`、`request_retained`／`reachable_distinct_requests`、`priority_selection`、`control_return_frame`。`failed_retained` は `Safe` を必要とし、新規開始からの `reachable_safe` でその条件を供給する。局所正常更新表を制限して証明していない。任意初期／復元状態が同じ条件を満たすことは未証明。
- **非空の経路**：`busy_path` は M1 受付・S1 出力後にも M2／制御要求を受付し優先化・制御・発行／引渡し観測に進む。`busy_boundary` では S2 は出せない。`normal_path` は同じ機械で S1 正常終結後に S2 を出す（C1 は未返却のまま）。`unknown_path` は同じ直前状態から終結＋failed・S2 不可。`resume_path` は元 Promise の直接返却なしで対象終結と記録有無を反映し、他条件下で次 send に進む。
- **例の範囲**：参照0/1/2、内容7、属性0/1の指定経路・命題であり網羅探索ではない。`conditional_normal` は未決の更新条件を明記し、`Example.policy` はその条件を実際に満たす例専用関係。正常時に previous を保つ例を一般の政策へ昇格させない。`same_content_batch`／`output_is_not_handoff`／`priority_blocks_lower`／`ineligible_priority`／`late_control`／`resume_failure` が正常と境界を照らす。

#### 外形への初回対応と未移行一覧

`Interface.lean` の `Queue.View`／`BoundaryStep` は Machine の State を使わない独立した観測・条件である。`Properties.view` と `boundary_step` が、初回の **send 出力の必要条件、直接 unknown の原子的反映、resume の反映と previous 不変、resume 失敗の停止＋通知作用**の四条件に加え、下記の局所補完も具体充足する。これは旧 `Guarantees` 全体への充足でも、Harness 全外形の詳細化完了でもない。通知配送、実観測からモデル入力を作ること、一作用の実行・重複実行防止、遅延制御の実対象適合は未検証。生通知の数・物理到着順・不在を仮定せず、ポートによる第二 scheduler・一律異常処理を追加していない。

| 旧資産 | 初回の扱い／新機械での対応 |
|---|---|
| `Previous`／`SendResult`／`Recorded` | 意味を変えず Vocabulary に抽出。旧利用者も同じ型を使う |
| `serialAcrossRun`、`returnedSettles`／`resumeSettles`、failed 禁止 | 旧定理は保存。新 Step については `reachable_serial`／原子的反映等を別に再証明 |
| occurrence の一回性、保持、古い制御返却 | 旧定理は保存。新受付の参照一意性・終結以後の二重反映禁止・要求保持・制御 frame を別に証明。Aでは個別試行の一回性・生成元と順序・元対象保持を追加証明。全旧定理の移設はしない |
| `eventOrigin`／各 EarlierIssue・EarlierObservation、報告の実事実対応 | 旧資産を保存。Aの `report_lineage`／`control_lineage` は必要な新経路の生成元と順序を別に証明。`HandoffSupported` だけの主張から報告作用まで接続。旧全定理・実事実対応の全面移植ではない |
| `serialAfterRestore`／`ConsistentRestore` | 旧条件付き定理を保存。新機械への復元・証拠供給の全面移植は次の区切り |
| `ControlMatchesAt`／`targetRace`／`recheckAfterWithdrawal` | 旧説明用の性質・例を保存。Bで具体対象の未出力予定取下げ・保持・条件付き再評価を新機械に接続。一般意図/評価時点・実対象適合は未決/未検証 |
| `resumeFailureBoundary`／`stoppedUntilHumanChoice` | 旧性質を保存。新機械で失敗停止＋独立通知、Bで人の選択受付/記録と旧状態非回復を接続。実新会話生成・回復は未接続 |

#### A：根拠と報告・制御の生成元（#1312）

[採否](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7899227243)に基づき、同じ Queue に報告入力/作用を追加した。call の `handed` は**同じ call の Batch 全体の根拠知識の要約**として維持し、根拠ID・証拠台帳・別履歴は作っていない。handoff 観測は既存 call の発行知識と引渡し知識を同時に更新できる。したがって独立した `issued` 通知の先着は要求せず、作用出力・実発行・引渡しという意味上の区別は維持する。

- `Path` 自体に含まれる Step の入力/作用を `path_origin` で分解する。`report_lineage` は、同じ受付の accept → その受付を含む同じ call/Batch の send 出力 → 対応する handoff 観測 → report 作用の順序を示す。`call_members_held` は報告時にも元受付の内容・属性が保持されることを示す。これは永続 journal や全履歴公開の要求ではない。
- `control_lineage` は元要求の先行受付と、保持された意図からの fresh な個別試行の出力を示す。`control_origin_retained` と既存の `control_return_frame` は遅い返却でも元対象を保つ。`no_repeated_control` は同一 occurrence の再出力だけを禁止し、同意図の別試行を禁止する政策にはしない。
- `Interface.Queue.ProvenanceGuarantees` と `Properties.boundary_provenance` は、既存四条件とは別に、受付成功・保持、send の包含/先行保持、根拠付き報告、制御出力の元要求/freshness、元対象保持、返却根拠を独立外形へ接続する。外形の保持保証は対応する引渡し根拠がなければ失わないという範囲で、内部の単調な要求記録をそのまま永久保持要求にしない。報告の先行受付は到達性を前提に証明し、不整合な任意復元状態に自動適用しない。外形は引き続き Machine を import せず、内部の Path/状態構造を複製しない。
- 追加例は `report_path`、`handoff_before_issue_notice`、`unsupported_reports`、`distinct_control_attempt`。`report_forbidden` により同内容の別受付・別call・根拠欠落を理由とする誤報告は禁止される。先行通知なしの根拠/報告経路も非空である。初回の42定理・例の意味は保ち、共通接頭経路だけを `pending_path` に切り出して再利用した。

モデル内で根拠が記録されたことと、**実際に引き渡されたこと**は別である。後者には実観測が同じ call/Batch の実事実に忠実である等の接続条件が必要で、この段階では採用も充足も証明していない。報告作用も配送・意味理解・処理完了を保証しない。

#### B：代表操作の判断・作用・由来を同じ Step に接続（#1312）

[着手合意](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7899601931)に基づく最小追加。`Request.operation` は不変な型付き印で、通常入力は既存 message、Esc/push は既存 control body を使う。push の印は対象入力の受付refだけを持ち、対象send/制御種別は body が正本。`WellFormed` が印/body/参照先入力の整合を確認する。未分類要求は全制御分類や固定 lifecycle に閉じ込めない。

- **判断と由来**：独立 `send` と操作指定 `sendFor` を別の内部判断入力にした。両方が `CanSend` を通り、後者だけが選んだ要求の `OperationReady` も通る。成功した一つの Step が同じ Batch の send 作用と call を作り、`operationOrigins` を独立なら空、操作指定ならその操作の singleton に固定する（順序に意味なし）。任意由来列を渡す入口はない。`sendFor_atomic` と `operation_lineage` が判断/ガード/記録の生成元を結ぶ。`call_origin_retained`／`call_origin_across_path` は Batch/由来を保存する。入力包含だけで全独立sendをpush由来にせず、全原因の網羅・複数push合成は主張しない。
- **通常入力**：`accept` が受付と有効な最優先印を同時に反映する（`ordinary_accept`）。別 `prioritize` 前の空隙はない。要求整理用の印は send でも消費しない（`send_keeps_priority`）。`Selection` の適格優先入力を落とさない制約と併用し、次 Batch だけに限定しない。全scheduler/進行中Batchの変更政策は未決。`control_not_ordinary` は通常入力を制御の生成元にしない。
- **Esc/push**：`escape_not_send` はEscを操作sendの原因にしないが、別要求の独立sendは禁止しない。pushは対象callの存在/終結、保持された対象入力のBatch包含を明示条件にし、previous/停止/全未終結不在/優先/属性等も既存ガードで検査する。対象終結を `Policy.eligible` に隠さず、interrupt返却だけで送らない。
- **予定と取下げ**：`State.planned` は未出力予定の要求refだけ。予定化も出力も同じ対象の `Active` が必要。出力時に予定印を消してfresh試行を記録する。終結後の `withdraw` は印だけを取り除き、`withdraw_frame` が入力/要求/call/由来/既出力試行の保存を示す。`ended_no_replan` と終結保存により同じ終結対象への再予定化を防ぐ。未終結対象への別fresh試行は一律永久禁止しない。送信条件の再評価可能性は送信義務ではない。
- **人の選択と外形**：`restartChoice` の受付を同じ要求列に記録するだけで、previous/停止/未終結を解除しない。`OperationPermits`／`OperationGuarantees` と `boundary_operations` が選択操作・対象終結/入力包含・同一Step由来・受付優先・予定/取下げ・選択の非回復を独立外形へ接続する。独立通知は既存 `resumeFailed` のsendガード外作用を維持し、別物理経路/配送必達は示さない。
- **指定例**：`ordinary_path`／`ordinary_send`、`escape_path`／`escape_allows_independent`、`interrupt_return_not_enough`、`natural_push_path`／`no_revival`、`push_input_required`、`operation_report`、`issued_push_late_return`、`independent_same_input`、`human_choice`／`human_choice_active`。追加受付ref3〜6、制御試行1/2で代表一操作の経路と禁止の対を照らす。網羅探索/実runtime再現ではない。

Aの64定理名と旧経路を維持した。`batch_birth`／`batch_origin`／`report_lineage` の命題は、先行判断入力を `.send` だけから `.send` または `.sendFor` の `IsSendInput` へ拡張した。新しい作用出力入口を扱うための変更であり、同一受付→同一call/Batchのsend作用→同じhandoff→報告という順序は変えない。`operation_report` でもAの `boundary_provenance` を充足する。旧モデル資産は変更していない。

一要求一作用、全send原因はBatch内messageだけ、全制御要求に必ず外部試行、全制御返却待ち、万能安全確認は追加しない。全復元・一般selector/評価時点・全更新表・failed/hold回復・実新会話生成は未接続/未決。モデル入力と実判断の一致、実作用の対象適合・観測相関・通知配送は別の未検証接続で、新External仮定は採用していない。

#### 局所補完：未終結管理・成功受付の整合と保証水準（#1312）

[着手合意](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7900089072)に沿って、独立外形と既存機械の間に残っていた局所的な約束を補った。新状態・履歴・External 仮定・全復元条件は追加していない。

- **未終結**：`BoundaryStep` は send 作用出力後の同じ call の未終結を要求する。既に未終結の call が解けるのは同じ call に相関した直接返却又は対象ターン終結＋記録有無の `resumed` だけで、`ending` の内容もその入力に一致する。`send_active`／`settlement_has_cause` と強化した `boundary_step` が、任意の既存 Step についてこれを示す。Safe や到達性を新前提にしていない。
- **制御返却**：独立外形の `boundary_control_keeps_unsettled` は消去原因限定から旧未終結の保存を導く。全 View・全記録の等値 frame は導かない。機械の `control_return_frame` が示す calls 全体・previous・制御元対象等の保存とは保証水準が異なる。
- **成功受付**：`ReceptionConsistent`／`OperationGuarantees.acceptedConsistent` は、ordinary の message、escape の cancel、push の interrupt と受付前に保持された対象 input ref の message を要求する。unclassified は追加分類しない。`well_formed_view` が既存 WellFormed の全分岐との対応を示し、`boundary_operations` が成功 accept の保証として充足する。不正入力の不存在を周囲へ仮定せず、受付時の対象 call の存在/Active も要求しない。要求全体の WellFormed 不変条件を新たに全経路証明したものではない。

**作用列と非重複の照合**：機械の Step 定義では send/sendFor の作用は send 一件の singleton、他の構成子は send を出さない。この構造と CanSend、`reachable_serial` が機械の既決の非重複を支える。独立外形の「出力前に未終結なし」だけでは、列内の各 send が同じ before を見るため、同じ effects 列の複数 send を排除できない。
[件数補完の採否](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7900182642)に沿い、BoundaryStep に `effects.countP (fun effect => match effect with | .send _ _ => true | _ => false) ≤ 1` を追加した。集合や ref の異なりではなく列の出現回数であり、同値な send 二重出現も二件として排除する。`send_count` が既存 Step の singleton/非 send 出力から充足を示し、`boundary_step` が接続する。新 scheduler・外部仮定・履歴は不要である。
これは既決の非重複の記述漏れを埋める局所条件で、新 Active の生成原因限定・任意外形者の全経路非重複・全記録の frame まで示すものではない。未終結を真偽任意にはできず、出力後条件と消去原因限定も守る必要がある。

**根拠の種類と時間順**：外形の reportSupported/controlSupported 等は各時点の保持・包含・根拠・元対象を要求する。新規開始からの機械では、既存の共通 Path と `acceptance_origin`／`report_lineage`／`control_lineage`／`operation_lineage` が生成元と先行順序を示す。独立外形者の全 Path 性質まで移したわけではなく、第二の履歴も作らない。実事実への忠実相関や任意復元の整合は別の未検証事項である。
名前付き定理と Step 定義/ガードの制約は分ける。列内 send 一件は既存 Step 構成子が制約しており、今回 `send_count` で明示証明して独立外形にも接続した。未終結消去原因も以前の Step の制約から今回 `settlement_has_cause` として明示証明した。旧 `settlementHasCause` を新外形へそのまま適用したのではない。

**局所 Policy の引数と限界**：固定パラメータであることは、具体的な意味や全更新表が採用済みという意味ではない。

| 実型 | 参照できるもの／できないもの |
|---|---|
| `returned : SendResult → Previous → Previous → Prop` | unknown 以外の返却結果と更新前後 previous の局所関係。対象 ref・属性・call 表・時刻等を動的に検査する引数はない |
| `eligible : (Ref → Option Call) → Request → Prop` | Request の内容/属性/操作印と call 表の Batch・issued・handed・ending・操作由来を参照できる。要求列全体・priority・previous・stopped・制御試行・汎用意図/状況・時刻・実外部記録は引数にない |

属性 Nat の意味や実保存を評価済みとはしない。call の `ending.resumed .present` は記録有りという論理入力の反映で、実記録の忠実性を検証したものではない。unknown の同遷移 failed 反映、resume の対象終結＋記録有無/previous 不変は Policy.returned に委ねない。eligible は CanSend の failed/停止/全未終結不在/選択条件や push の対象終結・入力包含を免除できない。全政策・failed/hold 回復は決めていない。
`Safe` は Serial と failed 時の未終結不在であり、`failed_retained` の前提である。`reachable_safe` は新規開始からその前提を供給するが、不整合な任意復元に同じ性質を供給しない。今回の局所外形充足はその前提と分けている。

**汎用意図から具体 ref へ**：旧 `ControlMatchesAt meaning situation control` は解釈・時点付き状況を与えた適合命題で、旧 Guarantees や新 Step の発行に強制されていない。`LateControl.targetRace` は明示対象/allProcessing の時点差の例で、評価時点の採用ではない。`visibleProcessing` と Queue の Active も自動的に一致しない。
上部で必要な約束は「採用した意図解釈と評価状況への適合根拠なしに、古い表示/未判明対象を現在の別 call で代用しない。具体化済み要求・試行の対象を別 call へすり替えない」である。Queue は後半を、保持された body.target の Active 照合と試行の元対象保存で支える。受付前に正しい ref を選んだことと前半への Queue の充足対応は未接続である。次節の強化版は上部の要求であり、Queue の充足証明ではない。
各意図の解釈/時点に採用根拠があれば確認し、未決の具体政策を選ぶ必要がある場合は conductor 経由で人へ返す。一般 selector・変換主体をここで確定せず、未接続の受容や受入条件の緩和も意味しない。

#### 意図適合を含む独立上部の入口（#1312）

[合意](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7900432756)に沿い、`IntentGuarantees`／`IntentSatisfies` を意図適合まで含む上部の入口とする。旧 `Guarantees`／`Satisfies` は強化前の材料で、二つの完成契約から選ぶものではない。`IntentGuarantees.legacy` と `intentSatisfies_legacy` は強化版から旧保証/充足への包含を示すが、逆向きは示さない。
`controlMatches` は実際の controlIssued に、元意図に対応する評価状況での `ControlMatchesAt` を要求する。meaning と `evaluation : State → Intent → Situation` は判定前に固定し、対象に合う状況が事後的に存在すればよいとはしない。
評価状況は元意図と解釈規則に従って対応づけ、発行対象を正当化するため選び直してはならない。固定関数でも都合のよい状況を返せるため、固定性だけでこの忠実対応を証明したとはしない。意味不明の Faithful 述語や新 External 仮定で代替していない。
`Example.LateControl.intent_nonempty` は明示 S1 と処理中指定の強化保証そのもの、充足条件、実際の制御発行 Step を持つ。既存例の State/履歴/Step は変更せず、未充足の外部前件による空虚な例や常に無発行での機能達成にしていない。`intent_fixed_pair` は同じ意図・意味・対応状況で S1 適合/S2 不適合を示し、S2 が現状処理中でも代用できない。`intent_generic_pair` は汎用指定の状況別対象差だけを示し、一般の単一評価時点政策ではない。
Queue は具体 ref 以後の局所外形・機械であり、これを最上部へ呼び換えない。元意図、対応評価状況、具体 target の適合根拠、それらと実出力との対応が不足し、強化版への充足定理は作っていない。全 selector・ID 寿命・変換主体・Pi 適合も採用/証明せず、今回は独立要求の記述と指定有限例までで、Issue 全体の受入判断は別である。

**通知の論理作用と接続経路**：Step.resumeFailed と BoundaryStep は停止＋send ガード外の notifyHuman 出力を保証する。旧 HumanNoticeRoute も失敗 Agent 呼出しと別の論理入口である。実際の通知出口まで失敗 Agent 呼出しに依存しない接続経路をつなぐ責務は別であり、具体的な経路条件の外部仮定としての採用も、その充足も示していない。配送成功・必達・物理経路の独立性まで保証せず、新 transport・再試行機構も作らない。

旧モデル内証明・新モデル内証明・指定有限例・実物適合は別の根拠区分である。受入条件を削減したのではなく初回の作業順序を区切った。TS／Pi、Core の配線、既存 ADR は変更しない。

従来の骨組みにあるExternalのimport自体は仮定の参照であり、実物との接続を意味しない。#1330の意味的実行接続・二会話配線の対象証明は[AgentModule](AgentModule/README.md)と[Core](Core/README.md)で区別する。外部からの実観測供給と実providerでの二会話の独立性は、引き続き未検証である。

### 独立Toolと共通接続（#1330）

これは既存の #1318 草案説明とは別の、AgentModuleと独立ToolのLeanモデル内の接続である。Tool追加のために共通接続規則を変更せず、AgentがToolと引数を選び、固定設定がinstance・操作の解釈とThread著者を決める。

| 層 | ファイル | 役割 |
|---|---|---|
| A1 | [Tool/Interface.lean](Tool/Interface.lean) | 資源・操作・成立・根拠・結果を分けた独立Tool外形 |
| A1 | [Tool/UseCases.lean](Tool/UseCases.lean) | Worker依頼とThread投稿の論理的な操作・結果の意味 |
| A1 | [AgentModule/ToolConnection.lean](AgentModule/ToolConnection.lean) | 固定設定のもと、同じModuleとTool instanceの受領・資源進行・結果提供を接続 |
| B | [Tool/Worker.lean](Tool/Worker.lean) | 実Workerの発行・登録・lookup・同Receipt提示と論理Toolを固定射影で接続 |
| C | [Tool/Thread.lean](Tool/Thread.lean) | 一つの共有Threadの実appendと論理Tool・成功Ackを接続 |
| A2 | [AgentModule/ToolConnectionProperties.lean](AgentModule/ToolConnectionProperties.lean) | 共通接続の有限経路で、実返却から実call・同instanceの受領・成立・根拠・offer・ResultInput・receiveまでの由来を証明 |
| D | [AgentModule/Integration.lean](AgentModule/Integration.lean) | B/Cの具体往復にA2を適用し、同じ共有ThreadからAssistantの観測・提示・Module受付に至る有限例 |

共通接続ではToolの成立、根拠、結果提供、Module受領、元Agentへの返却を別に扱う。A2の返却由来は、固定設定の有限経路上で**実返却が起きた場合**の安全性であり、開始時のcaller `pending = none`を必要とする。Toolの初期currentが空である必要はこの返却由来にはない。固定射影は同じ実資源段を論理操作へ結び、全Toolの必呼出しや必達・必終結を要求しない。

Workerの結果は、依頼を含むBatchの対応する実Invocationについて提供された応答であり、依頼の個別の意味的達成を保証しない。Threadの成功Ackは非archiveの実appendとその新Entryの位置に基づく論理的な投稿成功であり、実保存・配送ではない。Dは実行中caller、整合したWorkerと実登録、既存の非空Thread履歴と非archive対象、Assistantへのfresh受付と既存Provision契約を用いる指定例である。Assistantは内容を明示的に観測・提示してModuleに受付し、同じモデルのOperatorとは別instance・別会話である。観測や提示を受付、受付をAgentへの実入力と混同しない。

未接続・対象外は、DのAssistant受付後のLLM実入力、実SDK/provider/物理資源適合、実保存・配送、resume越し相関、製品TypeScript、人へのHarness適用、Ensemble Core固有配線の流用である。旧未完成 `Core/ThreadAppend.lean` と `Core/ThreadToolsInterface.lean` はこの接続の対象外で保持のみ。Dの親経路接続は指定有限例に限り、任意の共通Tool段の親射影や全配置の一般詳細化ではない。全件必送信・自動投稿・個別必返信も保証しない。
