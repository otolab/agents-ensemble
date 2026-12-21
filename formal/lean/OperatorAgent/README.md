# OperatorAgent の設計

[Lean の入口](../README.md) · [方法論](../../../docs/contract-layers.md) · [ADR 0105](../../../docs/adr/0105-operator-agent-uppermost-structure.md)

人の入口と、二つの独立会話・共有スレッドを持つ本体を扱います。共有 Thread の個別・全体の外形と具体対応は [Thread](Thread/README.md)、既存の具体設計は [ThreadDialogue](ThreadDialogue/README.md)、[AssistantIO](AssistantIO/README.md)、[AssistantIngest](AssistantIngest/README.md) にあります。

### operator-agent の最上部：構造の骨組み（#1277）

`OperatorAgent` は Ensemble Core の席・配線を import しない独立 library。`OperatorAgent.lean` が入口と本体の骨組み、および既存モデルの例を集約 import する。集約は本体への接続ではない。既存 ThreadDialogue・AssistantIO・AssistantIngest は具体設計と性質を持つ。骨組みとの実配線・関係の証明、実 runtime 適合は示していない。

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/Interface.lean`](Interface.lean) | システムの独立した最上部外形の置き場 |
| [`OperatorAgent/Entry/Human.lean`](Entry/Human.lean) | 人の起動・対話・明示操作の入口の置き場 |
| [`OperatorAgent/Core/Interface.lean`](Core/Interface.lean) | 本体の独立した外形の置き場 |
| [`OperatorAgent/Core/Wiring.lean`](Core/Wiring.lean) | 二 instance・役割別接続・共有媒体・外部相手の置き場 |
| [`OperatorAgent/Harness/Interface.lean`](Harness/Interface.lean) | 一会話の受付・送信・引渡し根拠と、意図の保持・制御の対象相関を表す部分外形。対象解釈などは未形式化 |
| [`OperatorAgent/Harness/Example.lean`](Harness/Example.lean) | 旧部分外形の有限例を保存。新 Machine の証明ではない |
| [`OperatorAgent/Harness/Vocabulary.lean`](Harness/Vocabulary.lean) | 内部状態に依存しない境界語彙。旧三状態等もここに抽出 |
| [`OperatorAgent/Harness/Machine.lean`](Harness/Machine.lean) | 要求列中心の最小状態・共用遷移。単一主体の要求整理と send 直列性 |
| [`OperatorAgent/Harness/Properties.lean`](Harness/Properties.lean) | 新 Machine の保存証明・一回性・独立外形の初回対象部分への射影と充足 |
| [`OperatorAgent/Harness/MachineExample.lean`](Harness/MachineExample.lean) | 同じ新 Machine 上の非空な正常／停止・unknown／resume・優先選択等の指定有限例 |
| [`OperatorAgent/Thread/Interface.lean`](Thread/Interface.lean) | 個別 Thread と全体の独立外形。三群の時刻なし対象部分と時刻付き理想 |
| [`OperatorAgent/Thread/ThreadDialogue.lean`](Thread/ThreadDialogue.lean) | 基底モデルの時刻なし対象部分の条件付き具体充足・有限例。[対応と未接続](Thread/README.md) |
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

`Interface.lean` の `Queue.View`／`BoundaryStep` は Machine の State を使わない独立した観測・条件である。`Properties.view` と `boundary_step` が、**send 出力の必要条件、直接 unknown の原子的反映、resume の反映と previous 不変、resume 失敗の停止＋通知作用**の四条件を具体充足する。これは旧 `Guarantees` 全体への充足でも、Harness 全外形の詳細化完了でもない。通知配送、実観測からモデル入力を作ること、一作用の実行・重複実行防止、遅延制御の実対象適合は未検証。生通知の数・物理到着順・不在を仮定せず、ポートによる第二 scheduler・一律異常処理を追加していない。

| 旧資産 | 初回の扱い／新機械での対応 |
|---|---|
| `Previous`／`SendResult`／`Recorded` | 意味を変えず Vocabulary に抽出。旧利用者も同じ型を使う |
| `serialAcrossRun`、`returnedSettles`／`resumeSettles`、failed 禁止 | 旧定理は保存。新 Step については `reachable_serial`／原子的反映等を別に再証明 |
| occurrence の一回性、保持、古い制御返却 | 旧定理は保存。新受付の参照一意性・終結以後の二重反映禁止・要求保持・制御 frame を別に証明。Aでは個別試行の一回性・生成元と順序・元対象保持を追加証明。全旧定理の移設はしない |
| `eventOrigin`／各 EarlierIssue・EarlierObservation、報告の実事実対応 | 旧資産を保存。Aの `report_lineage`／`control_lineage` は必要な新経路の生成元と順序を別に証明。`HandoffSupported` だけの主張から報告作用まで接続。旧全定理・実事実対応の全面移植ではない |
| `serialAfterRestore`／`ConsistentRestore` | 旧条件付き定理を保存。新機械への復元・証拠供給の全面移植は次の区切り |
| `ControlMatchesAt`／`targetRace`／`recheckAfterWithdrawal` | 旧説明用の性質・例を保存。対象意図の一般解釈・評価時点、自然終了後の未出力予定取下げ・押し出し再評価の新機械への移行は未完 |
| `resumeFailureBoundary`／`stoppedUntilHumanChoice` | 旧性質を保存。新機械は失敗停止＋独立通知作用と停止保存まで。人の始め直し・回復操作は未移行 |

#### A：根拠と報告・制御の生成元（#1312）

[採否](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7899227243)に基づき、同じ Queue に報告入力/作用を追加した。call の `handed` は**同じ call の Batch 全体の根拠知識の要約**として維持し、根拠ID・証拠台帳・別履歴は作っていない。handoff 観測は既存 call の発行知識と引渡し知識を同時に更新できる。したがって独立した `issued` 通知の先着は要求せず、作用出力・実発行・引渡しという意味上の区別は維持する。

- `Path` 自体に含まれる Step の入力/作用を `path_origin` で分解する。`report_lineage` は、同じ受付の accept → その受付を含む同じ call/Batch の send 出力 → 対応する handoff 観測 → report 作用の順序を示す。`call_members_held` は報告時にも元受付の内容・属性が保持されることを示す。これは永続 journal や全履歴公開の要求ではない。
- `control_lineage` は元要求の先行受付と、保持された意図からの fresh な個別試行の出力を示す。`control_origin_retained` と既存の `control_return_frame` は遅い返却でも元対象を保つ。`no_repeated_control` は同一 occurrence の再出力だけを禁止し、同意図の別試行を禁止する政策にはしない。
- `Interface.Queue.ProvenanceGuarantees` と `Properties.boundary_provenance` は、既存四条件とは別に、受付成功・保持、send の包含/先行保持、根拠付き報告、制御出力の元要求/freshness、元対象保持、返却根拠を独立外形へ接続する。外形の保持保証は対応する引渡し根拠がなければ失わないという範囲で、内部の単調な要求記録をそのまま永久保持要求にしない。報告の先行受付は到達性を前提に証明し、不整合な任意復元状態に自動適用しない。外形は引き続き Machine を import せず、内部の Path/状態構造を複製しない。
- 追加例は `report_path`、`handoff_before_issue_notice`、`unsupported_reports`、`distinct_control_attempt`。`report_forbidden` により同内容の別受付・別call・根拠欠落を理由とする誤報告は禁止される。先行通知なしの根拠/報告経路も非空である。初回の42定理・例の意味は保ち、共通接頭経路だけを `pending_path` に切り出して再利用した。

モデル内で根拠が記録されたことと、**実際に引き渡されたこと**は別である。後者には実観測が同じ call/Batch の実事実に忠実である等の接続条件が必要で、この段階では採用も充足も証明していない。報告作用も配送・意味理解・処理完了を保証しない。

Bに残すのは通常入力/Esc/押し出しの操作由来、対象messageとoperation Messageの対応、自然終了時の未出力予定取下げ/保持/再評価、人の始め直し選択の入口である。Aで「一要求一作用」「send由来はBatch内messageだけ」「全制御要求に必ず外部試行」等を仮定していない。全復元・一般selector・failed/hold回復・物理接続は未接続/未決のまま。

旧モデル内証明・新モデル内証明・指定有限例・実物適合は別の根拠区分である。受入条件を削減したのではなく初回の作業順序を区切った。TS／Pi、Core の配線、既存 ADR は変更しない。

既存 External の import は仮定の参照であり、既存 Agent 契約・実物との接続を意味しない。仮定の内容、外部からの観測供給、実際の二会話の独立性はこの骨組みでは形式化していない。
