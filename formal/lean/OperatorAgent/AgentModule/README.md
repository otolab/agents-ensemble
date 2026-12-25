# AgentModule：独立外形・内部実行接続・二環境の配線

[OperatorAgent](../README.md) · [Coreの配線](../Core/README.md) · [Issue #1330](https://github.com/otolab/agents-ensemble/issues/1330)

AgentModuleは入力を受けて会話を進め、会話の応答・活動状況を根拠付きで示す相手です。入力ごとのcall／結果／返信を追跡する公開保証は要請しません。Moduleの外形とHarness内部Flowを分けて記述し、二重wrapperにはしません。対象は**局所安全性、新規の意味的成立と対応維持、既知成功記録の限定した理想再開、意味的実行接続、会話提示、二環境の接続**です。Module全外形・Issue全体の完成ではありません。

| ファイル | 内容 |
|---|---|
| [Interface.lean](Interface.lean) | Flowに依存しない局所外形。受付・保持・非重複・意図適合 |
| [Flow.lean](Flow.lean) / [Refinement.lean](Refinement.lean) | 既存Queueと意図の確認・発行・実行記録、その局所外形への具体充足 |
| [Example.lean](Example.lean) | 制御まで含む非空経路。不適合対象・終結済み対象の発行禁止 |
| [Runtime.lean](Runtime.lean) | 同じcallのQueue実発行とAgentSession操作、完了記録、返却・handoffの接続 |
| [RuntimeProperties.lean](RuntimeProperties.lean) | 局所外形へのstep/stutter対応、実prompt非重複、発行・完了・返却の生成元、最終応答の帰属、会話識別の保存 |
| [RuntimeExample.lean](RuntimeExample.lean) | 受付から入力確定・実prompt・正常終結までの非空経路と、未記録返却の拒否・rejectからunknown返却・利用条件違反による停止経路 |
| [PresentationInterface.lean](PresentationInterface.lean) | 独立した会話提示外形。Agent発言とHarness状況の根拠、受取応答の提示可能性 |
| [Presentation.lean](Presentation.lean) | 同じModuleのRuntimeから外向き提示への接続、PromptSpecの適用と同じ会話の終端操作への生成元証明 |
| [PresentationExample.lean](PresentationExample.lean) | 複数入力を含む一発行・未終結中の追加受付・一応答の実提示、通常応答なしの異常提示 |
| [Resources.lean](Resources.lean) | 資源の共有語彙、同じ資源/callの既存利用宣言CallSupplyとpersistent条件。物理保存や実生成の証明ではない |
| [FormationInterface.lean](FormationInterface.lean) | Flowを参照しない新規成立条件・確認・資源対応維持の外形 |
| [Formation.lean](Formation.lean) | Harnessの資源選択・実read根拠・実発行use・同じInvocation/Receipt/提示、既存契約の適用 |
| [FormationPlacements.lean](FormationPlacements.lean) | 二会話それぞれの資源対応とReceipt交差禁止、既存Peer実行配線への投影 |
| [FormationExample.lean](FormationExample.lean) | 新規成立→確認→実発行→受領→提示の非空経路、資源差替え・対応崩壊・観測知識の限界、二配置 |
| [ResumptionInterface.lean](ResumptionInterface.lean) | Flowを参照しない既知記録の保持・理想再開後の読取の限定外形 |
| [Resumption.lean](Resumption.lean) | 元の実発行/settle所属から同じ資源・Receiptを保持する理想resumeへの接続 |
| [ResumptionExample.lean](ResumptionExample.lean) | C1の新read/提示、C2-Aの既受領結果反映、比較対象を限定した部分観測の境界 |
| [Reception.lean](Reception.lean) | B1の実発行由来・未受領局所tuple・同じ送出元/payloadの受領と旧settle後への合流 |
| [Usage.lean](Usage.lean) | 元実発行/元供給から同じ入力・応答・Receipt・提示前後の返却を接続する3a |
| [ToolInterface.lean](ToolInterface.lean) / [Tools.lean](Tools.lean) | 4.1：独立Tool外形、Agentへの提供、実call→要求→環境mock→対応結果のAgent返却と旧段への投影・非空例 |
| [ToolPort.lean](ToolPort.lean) | 同じTools.State上の空body局所段・開いた結果入力・実使用Receiptからreplyを構成するShowing・実settle登録根拠。Port単体では実Worker由来を保証しない |
| [PeerToolsInterface.lean](PeerToolsInterface.lean) / [PeerTools.lean](PeerTools.lean) | 4.2：生成依頼の往路と実Worker応答→元Tool結果の復路、任意受領/返却の過去由来、成立/分離への接続、同じfixtureの実一往復と逆向き合成 |
| [ConnectionInterface.lean](ConnectionInterface.lean) | 子に依存しない二会話の分離・提示／受付・通知の対象外形。Peerの依頼元・応答元保証 |
| [Connections.lean](Connections.lean) | 同じModuleモデルの別instance。内容観測・提示・受付・局所実行を分けた具体充足 |
| [Peer.lean](Peer.lean) / [PeerExample.lean](PeerExample.lean) | Conductor↔kind付きWorkerの親配線・生成元保証・依頼／返答の非空経路 |

## 局所外形の保証

`Flow.satisfies`は未終結不変条件と`LocalGuarantees`への具体充足です。Queueの到達性・`boundary_step`・`boundary_provenance`等から受付保持・send条件・包含・unknown反映を導きます。外形にQueue.Inputや内部Stateは埋め込んでいません。保持は「保持継続、または引渡し根拠を持つcallへの包含」であり、内部要求列の単調性を公開APIの無期限の全履歴保持要求にはしません。

元意図を受け、具体化・意味適合を確認した証拠を内部に保持し、発行はその証拠を使います。`control_matches`は保証全体を仮定せず、その確認と同じQueue制御から導きます。固定した`Interpretation.evaluation`だけで実表示・実状況への忠実性や一般の評価時点政策を示したとはしません。

`Example.control_path`・`normal_ending`は非空な同じFlowの経路です。`wrong_target_forbidden`・`stale_after_normal`は別対象への代用と古い終結対象への新たな発行を禁止します。解釈・投入規則は例専用で、網羅探索ではありません。

## 会話の外向き提示：入力別の結果を公開しない

[外形責任の見直し](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7903508089)に従い、入力ごとの外向き追跡案は取り下げています。一入力一call／一返信／個別結果／全入力必送信、受付IDの公開照会は要求しません。内部の受付保持・包含・call相関・直列性・制御適合は削っておらず、局所View／Observationは契約用の論理事象として使います。物理的な入口・観測口の数も定めません。

`PresentationInterface`は同じModuleの会話提示責務だけの独立外形です。`Output.agent`はAgent応答内容、`Output.harness`はHarnessの把握した状況で、入力ID／call／個別結果は含めません。stop分類も内部証明に残し、公開形式へ昇格させません。このsliceはPromptSpec.providedの最終応答を対象とし、streaming等の全発話形式は未モデル化です。

`Presentation.step_guarantees`は、**同じ受取記録**のprovidedを使い、既存PromptSpec.observesFinal／finalGeneratedからAgent発言の根拠を導きます。use.validや正常成功を前提にはしません。`shown_from_completion`は空台帳からの経路を既存Runtime経路へ写し、同じ会話選択の終端操作まで遡ります。call等はこの証明の内部証人であり、公開追跡操作ではありません。

真正性だけで終わらず、`Presentation.satisfies`は実応答を受け取った状態でその内容を示す**遷移が可能**であることも示します。`Presentation.Example.response_path`は二入力を一つのBatchへまとめ、その実行中に第三入力を受付し、一つの実応答を受け取って外向きに示す非空経路です。`Presentation.Example.received_and_grounded`で受取事実も空でないことを確認します。Queueのhandoff／返却を待つ公開結果通知にはしていません。

Harness状況の根拠は区別します。processingは現在promptが未決着であること（LLM計算中に限らない）、promptRejectedは記録されたpromptのreject事実（会話全体・全入力の失敗ではない）、issuanceBlockedは新発行が止められていることです。最後の値はModule全体の利用可能性や既存promptの終結を意味しません。`Presentation.Example.failure_path`／`failure_without_reply`は通常応答がなくてもrejectを示す別経路です。

提示は同じRuntimeに対するstutterであり、別のAgentを増やしません。全応答の提示必達・提示順・重複除去・一回性・意味上の依頼達成は保証しません。Core／Peerの既存対象配線は維持しており、この提示列と親の観測の全面統合までは示していません。Assistant応答を自動でThreadへ投稿する遷移も追加していません。

## 区切り1：新規の成立と同じ会話・資源への対応維持

[今回の合意](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7904644307)に従い、Moduleの外形に成立条件と成立後の振る舞いを置き、**HarnessがExternal Agentとの対応を成立させ、維持し、再確認する責任**を持ちます。「生成済みModuleへの通常操作でない」ことを理由に、生成責任をHarnessの外へ移していません。factory・第二wrapper・公開start/resume RPCも追加していません。`Formation`は新規の意味的成立と通常維持を扱い、限定した理想resumeは下記の`Resumption`で同じ状態へ接続します。

### 条件・内部管理・観測根拠

- **意味的成立条件**：`Formation.Start`は選ぶ資源の一致、永続方式の選択、内部の空台帳/空current、**供給されたProvision.initialAgent**のFreshとその会話との一致を要求します。内部状態に都合のよいAgentを存在量化して選び直す関係ではありません。`Fresh`は空message・空summary・idle・空contextで、新規状態として必要な理想条件です。`prepare`単独は内部状態の準備であり、実Agentの生成成功ではありません。`prepare_matches`は、別に与えた理想Agentがこれらの条件を満たした場合だけ同じ会話になることを証明します。globalに未使用のIDを確保したことまでは意味しません。
- **資源の保持と実使用**：`Provision`は供給された初期Agent理想状態、選択資源とその既存`SessionRecords`/`AdoptedAgentContract`を束ねます。Harness状態の`chosen`を保存し、`Step.invoke`は実引数`used`を選択と照合して同じ`Runtime.invoke`へ渡し、**実際のInvocation.resourcesへ保存**します。通常遷移の入口から自由な別発行を紛れ込ませないよう`noIssue`で分離します。終端は同じProvisionの既存記録・契約を使い、Receiptは同じInvocationを保存します。資源名を並べただけで、実発行と切れている構成ではありません。
- **同じ列と既存persistentSession条件**：`CallSupply`は供給元の資源・当該call・既存AgentUse宣言を保持します。`PersistentAt`はそれらの一致と、**その資源/当該callが既存persistentSession条件を満たすという供給側の前提**です。タグから充足を導く述語ではなく、従来のinMemory除外条件を残します。`issueUse`は実selectionとの照合と同一列への協力からsameLogを作り、persistentSessionには資源/callの照合・persistent方式の選択・供給側条件の**すべて**を必要とします。元の供給宣言を`Invocation.supply`へ、内部構成したuseを同じ`Invocation.use`へ保存します。低水準Runtime入口でも供給falseをtrueへ上書きして保存しません。serialだけは従来どおり内部の非重複から導きます。
- **契約適用の前提**：`controlled_use_valid`と`completion_preserves_managed`は、三協力（managedExtensions・同一列への協力・listenerSafe）**に加え、同じ選択資源/実callの供給側persistentSession条件**を要求します。内部の方式選択・資源照合・同じ発行/受領への保存・直列性と合わせ、同じPromptAttempt.use.validを導いて既存preservesへ渡します。valid全体は仮定せず、利用条件を設定保証だけへ狭めてもいません。物理fsync/crash耐久/I/O成功や実provider全面適合の新前提は追加していません。
- **Harnessが知れること**：`inspect`は既存の`AgentSession.readMessages`成功時の選択・実message列snapshotを保持します。`step_inspection_source`/`inspection_source`が先行する同じ実readへ遡り、`successful_check`が確認の非空な経路を与えます。単なるavailable Boolや、理想phaseの覗き読みで確認済みを作りません。snapshotは最新履歴とは限らず、空列からidle、旧call終結、記録不存在、次send可能を推論しません。意味的な`Fresh`を証明で参照できることも、Harnessがそれを実観測から知ったこととは別です。

### 保証・非空例・対応崩壊

`Formation.satisfies`は独立した成立/維持外形の対象部分を満たします。`step_bound`/`path_bound`は選択、現在Invocation、全受領Receiptの**実使用資源と、同じ供給宣言から同じuseのflagを構成した対応**を保存します。これだけでは供給条件充足を主張しません。`received_persistent`は、受領した同じInvocationに保存された資源/callの供給条件も前提にして、同じPromptAttemptのpersistentSession=trueを導きます。`shown_correspondence`は既存selection保存・`shown_from_completion`・`completion_has_invocation`・`completion_history`を使い、外向き提示から同じReceipt、同じcallの実発行、終端操作、同じ会話のPromptHistorySpecまで遡ります。`foreign_receipt_impossible`は別資源のReceiptへの交換を禁じます。call等は内部証人のままです。

`Formation.Example.response_path`は新規の意味的成立→実read→受付→同じcallの発行/保存/実行/受領→応答提示の具体的な非空経路です。`managed_preserves`は同じ記録へのvalid→preserves適用、`actual_use_managed`はserial=falseを内部で補いつつ、同じ資源/callの供給側persistentSession=trueを前提に、元宣言とvalidな実発行useを同じInvocationへ保持する例です。`received_condition`も同じ受領の供給条件を明示して適用します。`foreign_rejected`ではprompt内容が同一でも別sessionのReceiptへ交換できません。`management_necessary`では環境宣言がvalidでも別handle/managerを使えばBoundにならず、内部管理を落として環境条件だけから結論が出ないことを確認します。

`setting_not_supply`はpersistent設定を選んだ同じ到達状態から供給falseの発行が存在し、資源対応は保っても当該use.validは成立しないことを示します。`missing_supply_not_valid`はこの必要条件の一般形です。`other_supply_not_valid`は別資源/別callの供給trueを流用できないこと、`raw_supply_not_overridden`は低水準入口でも供給falseを上書きしないことを確認します。発行の一律禁止や新しい復旧政策は追加していません。

`old_session_not_fresh`/`old_provision_not_start`・`not_yet_checked`・`wrong_read_not_establishment`・`confirmation_is_not_idle`はそれぞれ、履歴のある任意Stateを新規と扱わないこと、理想Freshと観測確認の区別、不一致readの拒否、確認からidleを推論できないことを示します。`broken_correspondence`では会話selectionを差し替えるとBound/ConfirmedとsameLog=trueが失われます。崩壊した任意状態に新規成立からの保証を適用せず、失敗・idle・自動復旧を捏造しません。`previous_retained`は全Previousを保持します。

`two_conversations`は二つの同じModuleについて別々の成立・維持経路を取り、資源対応とReceipt交差禁止を示します。`peer_placement`と[Core側のformation_placement](../Core/Formation.lean)は、この具体経路を既存のConductor/kind付きWorker、Operator/Thread/Assistantの**実agent遷移**へ投影します。`Example.peer_run`/`core_run`/`separated_endpoint`は一方の非空経路、他方の独立会話、Thread非変更を示します。旧親の任意のagent遷移を資源管理済みと宣言したものではなく、今回のHarness管理を通す部分経路です。Module提示の親観測(D1)やAgent自身の投稿/宛先選択(D2以降)は別です。

### R1訂正記録

固定head `97e3a9af`の[過去報告](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7905178215)の項目4と当時のREADMEにあった「三協力と内部根拠だけで既存利用条件まで確保」「persistent=falseも設定で補う」という位置づけを撤回・訂正します。[独立検証R1](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7905419796)と[採用判断](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7905434774)に従い、**同じ選択資源/実際の当該callについて既存persistentSession条件を満たす供給側の根拠を前提に残します**。これは実inMemory誤利用を発見したという記録ではなく、利用条件充足への前提不足の是正です。設定の選択/保存の保証だけへ目的を狭める方法は採っていません。

### 今回も具体的には導けない命題

既存Externalには実create操作の契約がありません。したがって **実createの完了 ⇒ 指定handle/manager/session/branchの新規Agentが存在し、Freshと資源対応が成立する**、および **実handle/保存先の操作・記録がProvisionの理想状態/記録集合へ忠実に対応する**、という命題は導いていません。`Start`の意味的関係や有限例を、この命題の代用にしていません。型/設定も物理永続性の証明にはしません。これらを閉じるには実操作との接続根拠を得るか、必要な外部契約を別途採否判断する必要があります。新External仮定は追加しておらず、実create契約採用の裁定とその全面証明へは進んでいません。

## 区切り2a：既知成功の保持と既受領結果の反映

[2aの合意](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7906262936)に基づく限定接続です。`ResumptionInterface`は同じ資源・selection・確定message/summary・既受領記録・提示列の保持と、完全に読める条件下の新readを独立に記述します。公開resume RPC・受付票・call検索は追加していません。

**C1の由来**：`Settlement`は既存`Runtime.Step.settle`の同じ引数・同じcurrent Invocation・実終端操作・同じattemptの`member`です。`commit_step`はそのまま既存Formation遷移になり、`settlement_origin`は元の`Start`/管理prefixから実発行、同じ資源、実settleの所属、`PromptHistorySpec`を一緒に保持します。任意のPromptSpecと保存列の一致で所属を代用しません。`known_success_read`はそこから既知成功の同じReceiptを保ち、理想resume後の新readにも順序付き入力/応答追加が残ることを示します。成功/応答由来へvalidを後付けせず、`managed_preserves`ではR1後の同じ資源/実callの供給側persistentSessionと三協力を残し、元発行のserialから同じuse.valid→既存preservesを適用します。

**再開段の範囲**：既存Externalの介在変更のない理想`resume`だけを使います。初版の`Reopened`は受領後のquiet境界であり、実settle後には`committed_reopens`がquietを導きます。AgentUse全体へ新しいidle条件を課しません。`reopen_frame`は元call/Batch/use/supply/Receipt、実行印、未反映Queue、生成列、停止印、提示、過去snapshotを保存し、`reopen_local`はFlowへのstutterと局所保証を示します。旧Runtime.Step/Pathにresumeを紛れ込ませず、元prefixの由来を残して同じFormation状態へつなぎ、新initial/Startを作り直しません。保持したReceiptでの提示は履歴からの再構築ではありません。

**非空な接続**：`Resumption.Example.established_prefix`→`c1`→`fresh_read`→`present_kept`は既存成立経路のcall0/入力10/応答11から理想resume、新read `[10,11]`、同じReceiptの提示へ進みます。`fresh_read`は残っている空snapshotと新readを区別します。`managed_kept`は同じ供給前提を残した契約適用です。

**C2-A**：`Example.c2_a`はReceipt受領済みでもQueue.Activeが残る状態から、同じReceiptのcall/ReturnEvidenceを使う既存returnedへ反映する限定例です。read/resumeで未知結果を再発見したのではありません。`idle_not_next_send`はidle/read後も元callのActiveにより次CanSendが成立しないことを示します。`control_return_not_end`も制御返却を対象promptの終結根拠にしません。

**比較対象を限定した否定境界**：`compared_reachable`は同じ発行からsaved/rejectedCompletedへ至る既存経路、`partial_observations`はread列と理想resume後Stateの一致、対してphase/Receipt有無の違いを示します。Receiptを含むHarness全知識の非識別とは主張しません。`observed_unknown`は既存unknown返却観測済みと未反映を区別し、読取列だけでは返却反映を判別しない例です。`failed_read`/`empty_not_failure`はnoneとsome[]、旧snapshotと新readを区別し、`foreign_not_reopened`は外国資源への置換を拒みます。

**未接続**：理想resumeは全関数であり、実resumeの成功/失敗/拒否を観測・分類する操作ではありません。読取失敗や別selectionから新しい確認/不在証拠やHarness.resumeFailedを生成しません。実create/資源適合、crash復元、一般resume越しの相関存続、配送必達は示しません。B1（発行時相関が生きた遅延受領）は下記の別接続、B2（相関を失った旧call帰結の再発見）は未接続です。現在の原子的Runtimeに未受領中間段がないことは、Externalの不可能性ではありません。C1/C2-AはB1/B2や区切り2全体の完成根拠にはしません。

## 区切り2b/B1：元の経路で相関した結果の局所遅延受領

[局所接続の合意](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7906624341)に従い、`Reception`だけで一つの同一呼出しの終端→未受領→受領を分けます。汎用非同期runtimeではなく、既存Runtime.Step/Flow/Formation/Presentation/親配線は変更していません。

- **発行時**：`Example.channel`は実invokeが作るcurrentからInvocationを固定し、未来のpromise/provided/終端状態を参照しません。`issued_prefix`/`carried`が元の成立→実発行→入力保存/開始と同じ経路を示します。
- **終端時**：`Middle`は凍結Harness snapshotと終端後Externalのagent/finalを分ける小さい局所tupleです。待受currentは元Invocationのまま保持しますが、旧Runtime.currentの一般意味は変えず、Middleを旧State/Pathで到達したとは扱いません。`Ended`のstep/member/terminalは同じ実行の意味的由来証人で、Harnessが結果を検索するAPIではありません。
- **未受領**：`middle_frame`は受領台帳・Queue終結・提示・停止印と既受領応答の提示根拠を変えません。`middle_no_issue`/`middle_no_send`/`middle_no_return_handoff`はその待受/Activeを使い、新発行・再実行・返却/引渡しが成立しない局所ガードを示します。これらは凍結snapshotに対する前提検査であり、任意の旧Stepを中間へ混入させて安全という主張ではありません。blockedを一時操作する政策や、他の既受領結果の提示禁止は加えていません。
- **受領時**：`Payload`はpromise/providedだけで、call/Batch/resourcesを持ちません。`Delivered`は同じ実終端から元経路へ受け取った場合の局所辺です。送出元添字はモデルの由来であり、Harnessへ与えるID/相関oracleではありません。`payload_source`/`wrong_payload`/`foreign_source`は登録内容と送出元を別々に検査し、値が同じでも別送出元を当該受領にしません。`receive`は登録先を元Invocation、promise/providedをpayloadから構成し、member/PromptSpec/idleは証明にだけ使います。actualFinalと保存列は意味的記録部分であり、取得した値や受領検知値に読み替えません。
- **合流**：`registered`が元Invocationとpayloadの登録を示し、`joins`で受領後だけが旧settle後と一致します。その後に`joined_bound`/`joined_obligations`が旧prefixのBound・R1の同じuseの四条件→preservesを再利用します。旧履歴/実発行/memberの由来も`Ended.atomic`の同じ旧settle証人へ接続できます。中間へ旧path_bound等を直接適用しません。
- **具体例**：`Example.unreceived`は実finish後のExternal idleと、Harnessのcurrent保持/Receiptなし/Queue.Active/結果未提示を分けます。`reject_wrong`/`reject_foreign`は誤promise/提供値・同内容別call送出元を拒否し、`merged`→`returned`は同じcallの旧settle後から既存handoff/returnedへ進みます。

これは同じ結果を受領した場合の条件付き局所経路であって、Deliveredが必ず起きる・実callbackがこの辺へ忠実に対応するというExternal仮定ではありません。C1は既知記録保持、C2-Aは既受領結果反映、B1は相関が生きた遅延受領です。B1はresumeを挟まず、resume後のPromise/callback/経路存続、相関喪失後の検索/B2、配送必達、新復旧政策は未接続のままです。これらを一括受容・完成とはしていません。

## 区切り3a：既存経路による責任分担の接続

[判断](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7907463315)に従い、`Usage`は新Program/構成台帳やlistener実行系を加えず、同じ実発行・受領・提示・返却をつなぎます。`IssueAt`は元currentなしから当該currentを作った既存Formation段という命題で、保存する新台帳ではありません。

- **元由来と五条件**：`issuing_origin`/`issue_facts`は元Start/prefixから実invokeを遡り、元受付→同じBatch→実入力、非重複由来のserial、同じInvocation内の元CallSupplyの三条件の保存を示します。`obligations`は元supplyのmanagedExtensions/sameLog/listenerSafeとR1の同資源/実callのPersistentAtから、同じReceipt.prompt.use.validを導き既存preservesへ適用します。valid自体は前提にせず、serial以外を設定からtrueへ変えません。同じ資源にはAgent/manager/selectionも含みますが、実managerのwriter排他等を識別子一致から証明したものではありません。
- **入力・応答の帰属**：`origin`は同じ実終端memberとPromptSpecから、入力/Batch/受付保持、提供応答のactualFinal一致と当該実行での生成、同じReceiptの登録を結びます。この帰属にvalidや成功は要求しません。encoderはextensionではなく、providerのhandled/変換/replacement管理をModuleが実行したことにもなりません。Agent応答とHarness状況は引き続き別の提示です。
- **一本の条件付き接続**：`connected`は元発行/入力の証人・元供給条件→同じpromptのvalid/preserves・member/応答由来→同じReceiptのAgent提示と、その後の必要な非発行段の可能性を一緒に示します。`presentation_frame`は付随提示が全Runtime/選択資源/確認根拠を保存すること、`after_presentation`は原状態で可能だったreturned/handoff等を同じ前提で提示後も実行できることです。対象付き制御やhandoffの根拠、返却時のquiet等は省いていません。
- **非空例と境界**：`Example.both_paths`は同じ成立点から、提示なし/ありの両方が同じ正常returned後Runtimeへ至り、同Receipt/実行印を保つ経路です。`handoff_after_presentation`は必要前提付きの引渡しも示します。`original_false`/`foreign_supply`/`false_still_issued`/`presentation_boundary`は元false・別call/資源供給の流用、提示による別slot/資源への付替え・再実行を防ぐ境界です。valid不成立を事前の発行拒否政策にはしていません。「提示未実行」は「listener例外発生」ではありません。

**責任の境界**：通常のModule利用者は意図・入力・会話を利用する相手で、Conductor/Operatorへ毎回低レベルcall判定を要求しません。資源/実行環境の供給側には、当該callでのmanagedExtensions（handled/変換/replacementの管理と帰属/役割維持）、listenerSafe（例外/再入で必要処理を妨げない）、sameLogのwriter/branch/非破壊条件、persistentSessionの実供給が残ります。同一managerに直列化された注入/extension追記は許します。Module側の既存の責任は同じ資源で発行し、元条件を保持し同じ実行/提示/返却へ適用することです。

3aは実providerでどのhook構成が選択/登録され実際に適用されたかや、実listenerの例外/再入安全性を導きません。現Externalにはその操作/効果との対応がなく、構成選択で残供給条件を内部導出するなら必要な個別境界・政策の判断が別途必要です。新Programがないこと自体を不足とせず、3aだけで区切り3全体/四成果の完成や残責任の受容ともしていません。4.1のTool一往復とPeerToolsの4.2は下記の対象部分です。3a単独では二環境接続/D1まで保証しません。

## 区切り4.1：Tool提供から同じAgentへの対応結果返却

[計画合意](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7934505651)・[開始判断](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7934557201)に基づく上部だけの追加です。既存External.AgentSession/AgentBoundary、Runtime.Step/Formation.Step、製品TS・下部・Bridges・Peer/Coreは変更していません。

- **提供とAgent行為**：`External.Runtime.ToolProtocol`は識別/引数・提供設定の語彙と、既存AgentSessionへの条件付き対応です。`Tools.Step.provide`/`provide_agent`は一覧をHarness外のdecoderに置くだけでなく、同じ理想AgentのTool側設定へ渡します。`Calling.agent_step`はそのAgentに提供した同じ一覧、固定decoder、**同Invocationの有効な実callToolラベル**を必要とします。設定と部分解釈は経路のパラメータとして実行前に固定し、結果から存在量化して選びません。引数は抽象的なNat列で、実SDKのtool schemaやAgentの意味判断の忠実性ではありません。
- **独立境界**：`ToolInterface`はRuntime状態を使わず、提供、Agentの要求、引渡し、環境の結果生成、受領、Agent返却、通常提示を区別します。`Tools.satisfies`がこの局所安全性を満たします。環境は元の受取経路を保って返す必要があり、不一致を成功や架空エラーへ変換しません。常時進行・必達・全要求成功は約束しません。
- **実発生と相関**：`call_origin`/`issued_call`は同じ経路のprefix/実call段/suffixを保持して元成立と実invokeまで遡ります。生成列所属や別経路の等値を代用しません。私的`Route`は同じ資源のAgent/selection、元Invocation参照、単調な局所発行位置から作り、値の一意性・公開correlation ID APIを要求しません。`returning_source`は返却値を**同じ経路上の実call→引渡し→固定bodyでの環境生成→受領**へ順に戻します。要求をPacketに併記しただけの由来主張ではありません。
- **今回の結果源**：`ToolProtocol.Environment`は単一slotの部分Tool mockです。`handoff_environment`/`produce_environment`は対応段を与え、`At`/`stage_source`はそのslotの実段・前後状態を保持します。bodyの計算結果は操作成功を意味しません。実Worker応答/Thread append成功をこの結果源へ接続する責任は4.2/4.3に残り、今回完了とはしません。
- **迂回と制御**：`Safe`は通常入口の同じ後sessionに有効なcallTool/toolResultが対応する場合を検査します。管理中のraw toolResultも、解釈可能なcallの通常入口への隠蔽も通りません。`safe_same_phase`/`safe_idle`は既存の制御・提示・終端を一律禁止せず通せることを示し、元の段の前提は残します。旧終端後もslotは旧由来のまま、`ended_not_returning`が旧Agent返却を防ぎます。次のcallで局所slotを更新しても、旧外部操作の終了/取消/復旧を証明したことにはしません。遅延callbackや一般回復の政策は未決です。
- **既存保証への接続**：`step_projection`/`path_projection`は同じFormation段またはstutter、`bound`は元Startから同じ資源対応へ写します。既存受付・包含・直列性・対象付き制御、R1の同資源/当該callの供給前提を消しません。供給条件をTool設定からtrueへ昇格させず、既存PromptSpec/AgentUseの意味も変えません。

**非空例**：`Example.round_trip`は元成立→Tool提供→read/受付/実発行/入力保存/開始→raw40のtool3/引数7→境界要求→環境受領→結果11生成→受領→同AgentのtoolResultまで一つの経路です。`causal_source`は一般の由来定理を実適用します。`ordinary_output`は同じ40が生成列にあっても通常assistant生成は要求でないこと、`unprovided_raw`は未提供Toolの有効raw呼出しをtoolPendingのまま保持し、応答/成功にしないことを示します。`unsupported`は未対応/未提供/提供前、`guarded`はraw結果迂回、`foreign_prompt`は別Invocation経路、`repeated`/`repeated_return`は同raw・同引数・同結果の反復でも古い経路を使えず新経路で往復できる境界です。`not_final`では結果返却後もpromptは実行中、Receiptと会話提示はありません。

**仮定と未接続**：設定された理想モデル・既存採用契約下の条件付き接続と有限例です。任意の既存External/providerが新規約に従う証明、新External振る舞い仮定、実SDKのTool提供/生成/結果対応、物理配送、Tool本体実装、必達・必終結、未決失敗政策は追加していません。4.1単独ではD1の実提示→親観測や二環境の実操作は未接続です。Worker往復は下記4.2、具体Thread投稿→Assistant独立入力は4.3の対象です。今回の検査は新規3モジュール＋集約`OperatorAgent`の`lake build --wfail`（128 jobs）、変更Lean/影響先10ファイルの絶対パスLSP診断0、新規42＋接続依存16定理の公理検査、専用scratchの意味的境界10定理まで成功しました。公理は標準3種のみです。全libraryの最終全体buildは今回未実施です。固定headと詳細ログはIssue報告を正本とします。

## 区切り4.2：生成依頼の往路と実Worker応答のTool返却

[往路の判断](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7935755472)・[復路の合意](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7937198845)・[後段の開始](https://github.com/otolab/agents-ensemble/issues/1330#issuecomment-7938282299)による上部の対象部分です。`PeerTools.State.modules : Side → Tools.State`が唯一のModule状態で、単一bindingを段階的に伸ばします。Runtime/Connectionは読み取り専用射影です。既存Toolsのmock、独立ToolInterface、既存Peer/Connection/Formation/Runtime、Core、External、下部・Bridges・TSの意味は変更していません。

- **実callから往路へ**：`Step.capture`/`captured_call`は同じModuleの有効な実callToolを源にし、`dispatch`は元slotの実handoffを同じ段で実行します。固定`Routing.meaning`とresolver・役割照合からkind/bodyと実Workerを選び、実提示→fresh受付→包含Batchの実発行へ進みます。`issued_source`はその実段を順序付きprefix/suffixで遡ります。旧Peerの保持入力をAgent生成の代用にせず、未来Receiptも保存しません。
- **実使用Receiptから復路へ**：`ToolPort.Showing.run`は指定したそのReceiptで既存`Presentation.Step.reply`を構成します。`showReply`は実提示pre→postと同じ出力を、同Workerの局所提示位置とともに捕捉します。`observeReply`はそのoccurrenceを消費し、`result`はbindingの完全Tools.Originと現在の元handed slotを直接照合します。同値の別Receipt、観測値の検索、Packet.request一致だけで代用しません。一般childは空body Localだけで、自由なResultInput/mock.produceを開きません。
- **完全由来と段階由来の前提**：完全由来の`receipts_marked`/`issued_registration`/`showing_registration`は対応WorkerのFormation.Startによる空Receipt台帳から実発行→実settle登録→実使用Receiptを結びます。`Registration`は実引数/同Receipt/実後状態の証明述語で、新しい台帳ではありません。初期binding/pendingが空という段階由来の条件だけで、過去の登録やStartまで保証したとはしません。正常stop/AgentUse.valid/必達を一般由来へ追加しません。
- **過去由来と上書きの限界**：`produced_source`/`receive_origin`/`received_origin`/`returning_origin`は一般childの任意受領・返却も過去の同Origin/Packetの専用生成・実受領へ遡ります。現在bindingが上書きされても、**既に生成した結果**の由来は同じ到達関係内へ戻せます。一方、まだ捕捉していない旧応答は単一bindingの上書きで追跡できなくなる場合があります。上書きに取消・外部停止・廃棄・再送の意味はなく、一般復旧政策も追加しません。
- **反復の区別**：`request_retained`/`call_retained`/`no_reaccept`/`no_resend`は同参照再受付・同call再sendを既存fresh/CanSendから排除します。実invokeのfalseガードと`executions_preserved`から`delayed_receipt`が有効prefix上の同値A/B誤相関を排除します。値やInvocationの不一致を仮定する負定理ではありません。同じ保持Request/Batchの別callでの再選択は禁じません。`dispatch_route_grows`/`no_redispatch_path`は途中child・新capture・復路を含む任意suffix後のRoute再利用を排除します。閉じたA/B全反復例や全失敗経路の網羅検査ではありません。
- **主投影と共通保証**：実ResultInputを含むため、旧全域empty-body `module_path : Tools.Path …` は維持しません。`formation_path`と既存`Formation.path_bound`へ利用先`bound`を接続し同じ結論を維持します。Tool.position/pending/Originの保存・由来は親固有に証明し、旧局所対応と`lift_module`は再利用します。`connection_step`/`step_guarantees`/`satisfies`は各Frame・提示/受付条件を、`selection_preserved`/`distinct_selections`は会話識別を全新Stepで保ちます。元資源・供給・直列性・包含・意図適合・対象付き制御を落とさず、R1の供給不足を設定から充足させません。Safeのraw迂回排除は元Invocationが継続するManaged範囲のままです。

**同じfixtureの実一往復**：`Example.collaboration`の往路終点をそのまま`round_trip`が延長します。本文20→Conductor入力23→raw40の生成依頼本文7→実kind 3 Workerのfresh受付・実入力10・saveInput/start→同じInvocationのfinish11/実settle→そこで登録した`workerReceipt`を使うreply/capture→親観測→元Originの結果11→同Packetの受領→元Conductorの実toolResult11です。`round_trip_histories`はWorkerの11がfinish、Conductorの11がtoolResultで追加され、独立履歴がWorker`[10,11]`/Conductor`[23,40,11]`となることを示します。Conductorはまだrunningで、最終応答・自動Thread投稿はありません。

**逆向きの合成検査**：`Example.causal_round_trip`は具体的な最終returningに`returning_origin`を適用し、得た過去生成段・同Origin/value・prefixをそのまま`result_reply`へ、その提示証人を`showing_registration`へ渡します。実issue後bindingの既存証拠を結論に返し、同じprefixを`issued_source`/`captured_call`へ渡して、実call→実issue→同Receiptの実登録→実提示→観測→生成→受領→元Agent返却を接続します。Trueだけや値一致だけの検査ではありません。PathはPropの到達関係で、具体ログの一意復元や全同一端点経路のoccurrence一意性は主張しません。

**範囲と未接続**：一つの依頼Toolの実応答返却を全Tool/全入力の同期・個別返信政策にしません。数値・singleton・投入政策はこの充足例のみで、意味上の正解性やencoder単射性は示しません。未管理raw全般の禁止、未終結/unknownからの一般復旧・相関喪失後検索、SDK/provider適合、実配送・物理保存・必達/必終結、Core/Threadの4.3、Issue四成果の最終照合は残ります。自己検査と固定headはIssue報告を正本とし、独立検証/受入れを代行しません。

## External契約との対応：どこまで閉じたか

`Runtime`は、既存Flowをそのまま生観測の入口にはせず、意味的実行を接続した対象モデルです。

1. `invoke`が同じQueue callのBatch・入力・前列・利用宣言を保持し、Queueのissuedと同じinstanceのAgentSession.sendを共に進めます。`invoke_session`はそのsendが有効であることを導きます。
2. `progress`が同じsessionの非終端操作を通し、`settle`だけがfinish／reject／abortの後状態からPromptAttemptを作ります。終端後のidleは`terminal_idle`で既存AgentSession.stepから導き、環境に再要求しません。
3. その**同じ記録**の所属に既存`AdoptedAgentContract.prompt`を適用します。`provided`は独立に受けた値のままで、actualFinalと同じ値に定義して逃げません。`receipt_response`は`observesFinal`と`finalGenerated`から応答の帰属を導きます。
4. 返却は同じcallの完了台帳を、handoffはその台帳の正常成功と同じBatchを必要とします。`returned_from_completion`・`completion_has_invocation`は空台帳から、経路中の同じcall／Batchのsession sendと終端操作へ生成元を遡ります。`completion_history`は発行前・終端後の同じ列と選択を既存`PromptHistorySpec`へ接続します。無関係なraw通知を直接returned/handoffへ渡す構成子はありません。
5. `step_refines`と`step_guarantees`は、意味的接続の一段が局所Flowの一段かstutterへ写り、局所保証を保つことを示します。

**前提の種類**：AgentSessionの既存の理想操作と、指定記録集合に対する既存の採用Agent契約を使います。実providerやログreducerの適合は使っていません。`SessionRecords`自体が実記録の所属・フィールドの忠実性を未接続としているため、実観測からこの意味的操作への一般的対応は未証明です。名前だけのFaithful述語や新しいExternal公理では埋めていません。

入力は発行時に用いた純粋関数`encode : Batch → Nat`から作り、同じcallへの対応を保持します。一般の符号化が実内容を欠落なく表すこと、自然文の意味や属性の忠実な変換は未証明です。この相関を、全Batchの意味上の処理成功・物理保存・実I/Oのexactly-onceへ拡張しません。

`RuntimeExample.unknown_path`は同じ発行から入力確定後のrejectを経てunknownを返す別経路です。`unknown_is_not_pending`は実prompt決着後にもQueue返却反映前の未終結が残ることと、unknown返却済みでは未終結が消えprevious=failedとなることを区別します。全rejectの内部返却分類政策ではなく、個別入力の公開結果にもしていません。

## AgentUse：同じPromptAttemptへの条件付き導出と契約適用

- `execute_has_no_prompt`・`issued_serial`は、Queueの未終結直列性と、同じcallの実行印・再実行禁止から実prompt発行前の非重複を導きます。AgentUse.validやserialPrompt=trueを前提にしません。
- `invoke`は受取宣言のserial値をコピーせず、発行前の`current.isNone`から`callUse`を構成して**同じInvocation.useへ保存**します。`callUse_valid`が、内部の非重複証明と残る四条件の協力からそのvalidを導きます。単に定数trueを置くのではなく、内部不変条件を外すと発行前のisNone=trueを導けません。
- `InvocationAt`に発行前状態と同じuseの対応を保持し、`completion_use_valid`が経路を遡って**当該Receipt.prompt.use.valid**を導きます。`completion_preserves`は、この結果と決着を`receipt.spec.preserves`に実際に渡します。別のvalid useや、応答の存在を使う証明ではありません。
- `UseRemainder`はmanagedExtensions・sameLog・listenerSafe・persistentSessionという既存四条件の協力です。当該callの適用区間に必要な条件であり、開始時の設定確認だけで全区間を検証したことにはしません。serial条件をここへ渡しておらず、5条件を丸ごとModule利用者に課すものでもありません。内部extension／listener管理とsession manager・writer・branch等の具体的な協力の実供給・実適合は未検証です。

sameLogは既存どおり、同じ列・排他的な外部writer・branch変更や旧記録の破壊的変更がないことを意味します。**同一managerに直列化された注入／extension追記を許します。Module以外の追記禁止・queue空・注入禁止は追加していません。** AgentSessionのこのsliceが全ての注入操作を列挙しないことを、実Agentにそれらを禁じる条件へ読み替えません。

既存PromptSpecの前提は分けて使います。preservesは同じuse.valid＋決着を、observesFinal／finalGeneratedはvalidなしで応答帰属を、successAddsはresolve＋提供正常stopから順序付き追加を導きます。`receipt_response`と`receipt_success`は後二者の経路のままで、利用条件と応答帰属を相互に導きません。

`RuntimeExample.rejected_use_and_preserves`は正常応答がない同じreject記録でvalid導出→preserves適用を実行します。`annotation_supplied`は受取宣言のserial=falseを信用せず、同じ実発行へ入れたuseが内部根拠からvalidになる例です。`failure_path`・`stopped_no_issue`は残る協力条件が破れた際の別の停止経路を示します。停止は既存promptや履歴を消さず、違反時の必ずの停止・自動検出実装・一般回復政策を保証しません。

## 二環境と履歴非共有

`Connection.State.agents`は同じRuntimeモデルの二つの別instanceです。`Connection.step_guarantees`は、局所操作が他方の履歴・Moduleを変えず、媒体操作・通知・内容観測・提示がprompt実行や受付を暗黙に起こさないことを示します。`acceptance_is_not_prompt`は明示提示した同じ要求の受付も、まだprompt実行ではないことを示します。

履歴は各instanceの`AgentSession.State.messages`で、既存`ThreadDialogue.Agents.context`の入力／判断の観測リストの別名ではありません。新しい`observed`／`presented`も履歴とは別であり、旧観測sliceとの等値・一般的な対応は主張しません。`Core.Conversation.Example.thread_to_input`は特定note本文→観測材料→同じ本文の要求→Module受付→Batchから計算した入力の確定→その入力を含むmodel contextでの実行までを追います。一般の自然文意味変換の正しさは別です。

`selection_preserved`・`distinct_selections`は、初期に別のsession／branch選択を持つ二会話が、稼働中の有限経路でも別のままであることを示します。履歴の値が一致しないという要求ではありません。明示提示によって同じ情報を渡すことは許し、provider全域の物理的非共有や停止／resume越しの独立性は示しません。

- **Conductor↔kind付きWorker**：`Peer.step_guarantees`・`Peer.satisfies`が独立した親外形の接続保証を満たします。依頼観測の元はConductor Moduleが保持した要求、応答観測の元は同じWorker callの完了記録です。`Peer.Example.request_reply_path`は観測→提示→受付→実prompt終結→相手による応答観測を実際につなぎ、`no_fabricated_reply`が未記録の返答を禁止します。返信観測はConductorの履歴や次promptへ自動投入されません。
- **Operator→Thread→Assistant**：[Core](../Core/README.md)に独立親外形と配線を置きます。同じRuntimeモデルとThreadの既存Untimed契約から、追記・内容観測・提示・受付・実行をつなぎます。通知なしの観測経路もあり、通知先行を唯一の必須順序にしません。

## Dの早期読取確認（4.1着手前の調査記録）

三つを区別します。**D1**は親がModuleの発言を観測すること、**D2**はその内容から同じ内容・宛先の要求を構成して明示的に伝えること、**Agent自身の行為/宛先選択**はその発言やtool要求が当のAgentの選択から来たことです。保持入力の存在・有効なThread操作だけでは最後の由来は示せません。

- 既存材料には`ThreadDialogue.Agents.Judgment.write id content`/`.send source request`と`ThreadDialogue.Request.target/body`があります。`operationSupported`/`Enabled`はroleの判断と投稿/送信を結びます。ただし旧`context`の判断観測sliceであり、新しいAgentSession/PromptSpecが生成した判断との接続はありません。これを今回のAgent由来の証明と取り違えません。`External.DecisionMaker.Mock`もBehaviorの置き場だけです。
- 現在の`Peer.Step.dispatch`の根拠は送り手Moduleの**保持入力**です。Conductor Agentが生成した依頼や宛先選択の根拠ではありません。`Core.Conversation.Step.medium`も有効なThread操作までで、Agentがその投稿を選んだ根拠はありません。ここは「一般の意味的妥当性は未検証」という注意だけでは閉じません。
- 既存PromptSpec/Presentationからは、受取/提示した**同じAgent出力内容**を源にした構造的な変換を記述できます。明示的な内容表現・変換規則を与え、同じ出力→同じ本文/宛先→明示操作の対応を証明する範囲は、実tool観測を主張しない限り新Externalを必須としません。ただし自由なNatの意味解釈で「Agentの依頼」へ昇格させたり、Harnessが内容・宛先の意味判断を代行したりはできません。
- 既存`AgentSession.Action.callTool`は抽象messageだけで、tool名・引数・宛先の型付き生成事実がありません。実SDKの特定tool呼出しと同じ引数/宛先が当のAgentから来たと主張するには、その観測/生成対応の根拠が別途必要です。既存外形で表せなければ、必要な新External契約の文面と採否を人に返す判断点です。今回追加していません。
- 読取上の製品材料は`packages/core/src/dispatch/prompt-worker-tool.ts`の`createPromptWorkerTool`（worker/instruction→outboundQueue.enqueue）です。これは経路候補の静的読取であり、上のLean対応やAgent由来を検証した結果ではありません。

この調査後にTool機構の位置づけが人判断で採用され、4.1とPeerToolsの4.2は上記へ進みました。全応答自動投稿・入力別公開追跡・通知先行政策は追加していません。Workerの実提示からのD1は4.2の対象部分で、Thread側の具体操作との接続は4.3に残ります。

## 残る未接続・未決

- inq-2／3の入力別公開追跡案と旧inq-4の二択枠組みは取り下げています。「回答待ち」ではありません。成立と対応維持は上記の責任分担です。実create成功から成立条件を得る根拠と、resumeでの再照合/旧callの終結・記録有無を知る一般根拠は未接続です。公開開始／resume RPCは追加していません。
- 実呼出し・観測と意味的なAgentSession操作／記録集合への対応、実作用の実行回数、provider適合、一般の入力変換・表示／評価状況の忠実性。
- Module公開利用条件全体と、残るextension/listener等の内部管理・環境協力の具体的供給／実適合（3aでは既存経路への条件付き接続まで）。資源選択・selection照合・同じ資源/当該callの供給側persistentSession条件を同じuseへ接続していますが、既存条件を実供給する根拠は前提に残り、実物適合も別です。同じPromptAttempt.use.validの条件付き導出とpreserves適用は上記の範囲で証明しています。制御作用とExternal AbortSpec／InjectionSpecの実行対応も未接続です。
- 新モデルの公開再開・履歴復元、一般selector・参照寿命・全回復政策、通知の配送や提示・受付・応答の必達。旧保証は削除していません。

検証結果・固定head・人の判断はIssueを正本として記録します。既存Harness、下部、中間、Bridges、製品TypeScriptは変更していません。
