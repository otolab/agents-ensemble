import OperatorAgent.Harness.Properties

/-! # 新機械の非空な正常・境界経路

受付参照0〜6、send参照0/1、制御試行参照0〜2、内容7、属性0/1の指定有限例。
手書き Phase ではなく同じ Step を使う。探索網羅・runtime の再現ではない。
正常更新の具体関係はこの例専用であり、一般の更新政策にはしない。
-/
namespace OperatorAgent.Harness.Queue.Example

/-- 同内容二受付の先行受付。 -/
def m1 : Request := ⟨0, .message ⟨7, 0⟩, .unclassified⟩
/-- 内容・属性は同じでも別受付。 -/
def m2 : Request := ⟨1, .message ⟨7, 0⟩, .unclassified⟩
/-- 未終結 S1 に対する Esc 相当の対象固定要求。 -/
def cancel : Request := ⟨2, .control 0 .cancel, .unclassified⟩

/-- 非正常更新は未使用。正常時だけ previous を保つ、この例専用の固定関係。 -/
def policy : Policy where
  returned := fun result before after => result = .succeeded ∧ after = before
  eligible := fun _ request => request.body = .message ⟨7, 0⟩

/-- 条件付き正常経路の開始点。全会話の初期値を採用するものではない。 -/
def start : State := initial .succeeded
/-- M1 受付後。 -/
def accepted : State := { start with requests := [m1] }
/-- S1 作用出力時の呼出し。実発行・引渡しはまだ不明。 -/
def firstCall : Call := ⟨[m1], false, false, none, []⟩
/-- S1 作用出力後。 -/
def sent : State := updateCall accepted 0 firstCall
/-- S1 未終結中の後続 M2 受付。 -/
def waiting : State := { sent with requests := [m1, m2] }
/-- 同じ S1 中の制御要求受付。 -/
def controlled : State := { waiting with requests := [m1, m2, cancel] }
/-- 要求列の受付順は保って M2 を優先する。 -/
def prioritized : State := { controlled with priority := [1] }
/-- S1 に対する制御作用を出した状態。 -/
def busy : State :=
  { prioritized with controls := put prioritized.controls 0 ⟨2, 0, .cancel, false⟩ }
/-- S1 の実発行が相関して判明した状態。 -/
def issued : State := updateCall busy 0 { firstCall with issued := true }
/-- S1 の Batch 引渡し根拠が得られた状態。 -/
def handed : State := updateCall issued 0 { firstCall with issued := true, handed := true }
/-- 実発行・根拠の両観測後の同じ S1。 -/
def observedCall : Call := { firstCall with issued := true, handed := true }
/-- 例の正常更新条件を満たして S1 が終結した状態。 -/
def normal : State := finish handed 0 observedCall (.returned .succeeded) .succeeded
/-- 同じ直前状態から unknown が返却された場合。 -/
def failed : State := finish handed 0 observedCall (.returned .unknown) .failed
/-- 直接返却なしで resume により対象終結・記録有無が判明した場合。 -/
def resumed : State := finish handed 0 observedCall (.resumed .present) handed.previous
/-- S2 を出した状態。C1 の返却はまだ不要。 -/
def second : State := updateCall normal 1 ⟨[m2], false, false, none, []⟩

/-- 指定した非空 Batch は、M1 しかない最初の状態で選択できる。 -/
theorem first_ready : CanSend policy accepted 0 [m1] := by
  simp [CanSend, Selection, Eligible, IsMessage, Ahead, policy, accepted, start, initial, m1, Active]

/-- 優先 M2 一件は属性と包含の選択条件を満たす。 -/
theorem second_selection : Selection policy handed [m2] := by
  simp [Selection, Eligible, IsMessage, Ahead, policy, handed, issued, busy, prioritized,
    controlled, waiting, updateCall, m1, m2, cancel]

/-- 発行通知がなくても受付・整理・制御作用まで進む非空経路。 -/
theorem pending_path : Reachable policy busy := by
  have a : Step policy start (.accept m1) [.accepted 0] accepted :=
    .accept start m1 (by simp [start, initial]) trivial
  have b : Step policy accepted (.send 0 [m1]) [.send 0 [m1]] sent :=
    .send accepted 0 [m1] first_ready
  have c : Step policy sent (.accept m2) [.accepted 1] waiting :=
    .accept sent m2 (by simp [sent, updateCall, accepted, m1, m2]) trivial
  have d : Step policy waiting (.accept cancel) [.accepted 2] controlled :=
    .accept waiting cancel (by simp [waiting, m1, m2, cancel]) trivial
  have e : Step policy controlled (.prioritize 1) [] prioritized :=
    .prioritize controlled m2 (by simp [controlled, m1, m2, cancel]) ⟨⟨7, 0⟩, rfl⟩
  have f : Step policy prioritized (.control 0 2) [.control 0 2 0 .cancel] busy :=
    .control prioritized 0 cancel 0 .cancel (by simp [prioritized, controlled]) rfl rfl
      ⟨firstCall, by simp [prioritized, controlled, waiting, sent, updateCall, put], rfl⟩
      trivial (Or.inl rfl)
  exact .next (.next (.next (.next (.next (.next (.initial .succeeded) a) b) c) d) e) f

/-- 空の開始から受付・S1・後続受付・優先化・制御・発行・引渡しへ進む非空経路。 -/
theorem busy_path : Reachable policy handed := by
  have g : Step policy busy (.issued 0) [] issued :=
    .issued busy 0 firstCall (by simp [busy, prioritized, controlled, waiting, sent, updateCall, put])
  have h : Step policy issued (.handoff 0) [] handed :=
    .handoff issued 0 { firstCall with issued := true } (by simp [issued, updateCall, put])
  exact .next (.next pending_path g) h

/-- S1 未終結中でも後続要求と制御を保持し、制御返却を処理できるが S2 は出せない。 -/
theorem busy_boundary :
    m2 ∈ handed.requests ∧ cancel ∈ handed.requests ∧ Active handed 0 ∧
    (∃ t, Step policy handed (.controlReturned 0) [] t) ∧
    ¬ CanSend policy handed 1 [m2] := by
  have active : Active handed 0 := ⟨observedCall, by simp [handed, updateCall, put, observedCall], rfl⟩
  refine ⟨by simp [handed, issued, busy, prioritized, controlled, updateCall],
    by simp [handed, issued, busy, prioritized, controlled, updateCall], active, ?_, ?_⟩
  · exact ⟨_, .controlReturned handed 0 ⟨2, 0, .cancel, false⟩
      (by simp [handed, issued, busy, updateCall, put]) rfl⟩
  · intro ready; exact ready.2.2.2.1 0 active

/-- 正常時の更新条件を露出した一般の一段。関係を満たさないモデルには適用しない。 -/
theorem conditional_normal (p : Policy)
    (update : p.returned .succeeded handed.previous .succeeded) :
    Step p handed (.returned 0 .succeeded) [] normal :=
  .returned handed 0 observedCall .succeeded .succeeded
    (by simp [handed, updateCall, put, observedCall]) rfl (by decide) update

/-- 実際に上の条件を満たす例専用関係で、正常返却が起きてよい。 -/
theorem normal_step : Step policy handed (.returned 0 .succeeded) [] normal :=
  conditional_normal policy ⟨rfl, rfl⟩

/-- 正常後の S2 には局所投入・選択等の残り条件も必要だが、この例では満たせる。 -/
theorem normal_ready : CanSend policy normal 1 [m2] := by
  refine ⟨by simp [normal, finish, updateCall, put, handed, issued, busy, prioritized,
    controlled, waiting, sent, accepted, start, initial], by decide, rfl, ?_, ?_⟩
  · exact finish_no_active (reachable_serial busy_path)
      (show handed.calls 0 = some observedCall by simp [handed, updateCall, put, observedCall]) rfl _ _
  · exact second_selection

/-- S1 正常終結後は C1 未返却でも、他条件の下で S2 へ進める。 -/
theorem normal_path : Reachable policy second ∧
    Step policy normal (.send 1 [m2]) [.send 1 [m2]] second ∧
    second.controls 0 = some ⟨2, 0, .cancel, false⟩ := by
  have next : Step policy normal (.send 1 [m2]) [.send 1 [m2]] second :=
    .send normal 1 [m2] normal_ready
  exact ⟨.next (.next busy_path normal_step) next, next,
    by simp [second, normal, finish, updateCall, handed, issued, busy, put]⟩

/-- 同じ機械・同じ直前状態の unknown は終結＋failed、S2 不可となる。 -/
theorem unknown_path : Reachable policy failed ∧ failed.previous = .failed ∧
    ¬ Active failed 0 ∧ ¬ CanSend policy failed 1 [m2] := by
  have step : Step policy handed (.returned 0 .unknown) [] failed :=
    .unknown handed 0 observedCall (by simp [handed, updateCall, put, observedCall]) rfl
  exact ⟨.next busy_path step, rfl, (unknown_atomic step).2.1,
    fun ready => ready.2.1 rfl⟩

/-- resume のみで終結・記録有無を取り込めば、元 Promise 返却なしで次 send に進める。 -/
theorem resume_path : Reachable policy resumed ∧ resumed.previous = handed.previous ∧
    (∃ t, Step policy resumed (.send 1 [m2]) [.send 1 [m2]] t) := by
  have step : Step policy handed (.resumed 0 .present) [] resumed :=
    .resumed handed 0 observedCall .present (by simp [handed, updateCall, put, observedCall]) rfl
  refine ⟨.next busy_path step, rfl, ?_⟩
  refine ⟨_, .send resumed 1 [m2] ?_⟩
  refine ⟨by simp [resumed, finish, updateCall, put, handed, issued, busy, prioritized,
    controlled, waiting, sent, accepted, start, initial], by decide, rfl, ?_, second_selection⟩
  exact finish_no_active (reachable_serial busy_path)
    (show handed.calls 0 = some observedCall by simp [handed, updateCall, put, observedCall]) rfl _ _

/-- 同内容二受付は別単位。一方の Batch 根拠はもう一方の引渡し根拠にならない。 -/
theorem same_content_batch :
    m1.body = m2.body ∧ m1.ref ≠ m2.ref ∧
    m2 ∈ handed.requests ∧ HandoffSupported handed 0 m1 ∧ ¬ HandoffSupported handed 0 m2 := by
  simp [m1, m2, HandoffSupported, handed, issued, busy, prioritized, controlled,
    updateCall, put, firstCall]

/-- 作用出力、実発行、Batch 引渡しはこの例でも別々の段である。 -/
theorem output_is_not_handoff :
    sent.calls 0 = some firstCall ∧ firstCall.issued = false ∧ firstCall.handed = false ∧
    ¬ HandoffSupported sent 0 m1 ∧ HandoffSupported handed 0 m1 := by
  simp [sent, updateCall, put, firstCall, HandoffSupported,
    handed, issued, m1]

/-- 適格な優先 M2 を落として M1 だけを選ぶ道はない。 -/
theorem priority_blocks_lower : ¬ CanSend policy normal 1 [m1] := by
  intro ready
  have selected := priority_selection ready
    (high := m2) (low := m1)
    (by simp [normal, finish, handed, issued, busy, prioritized, controlled, updateCall])
    (by simp) (by simp [Ahead, normal, finish, handed, issued, busy, prioritized, updateCall, m1, m2])
    (by simp [Eligible, IsMessage, policy, normal, finish, handed, issued, busy, prioritized,
      controlled, updateCall, m2])
  simp [m1, m2] at selected

/-- 優先入力の属性条件が未成立なら、その強制選択は要求しない対。 -/
theorem ineligible_priority :
    ∃ (s : State) (r : Request), r ∈ s.requests ∧ r.ref ∈ s.priority ∧
      ¬ Eligible policy s r ∧ Selection policy s [m1] := by
  let r : Request := ⟨1, .message ⟨7, 1⟩, .unclassified⟩
  let s : State := { accepted with requests := [m1, r], priority := [1] }
  refine ⟨s, r, by simp [s], by simp [s, r], ?_, ?_⟩
  · simp [Eligible, policy, r]
  · simp [Selection, Eligible, IsMessage, Ahead, policy, s, r, m1]

/-- 古い制御返却は S2 を終結させず、元対象 S1 のまま記録される。 -/
theorem late_control : ∃ t, Step policy second (.controlReturned 0) [] t ∧
    t.controls 0 = some ⟨2, 0, .cancel, true⟩ ∧ Active t 1 ∧ t.previous = second.previous := by
  let t : State := { second with controls := put second.controls 0 ⟨2, 0, .cancel, true⟩ }
  refine ⟨t, .controlReturned second 0 ⟨2, 0, .cancel, false⟩ normal_path.2.2 rfl, ?_, ?_, rfl⟩
  · simp [t, put]
  · exact ⟨⟨[m2], false, false, none, []⟩, by simp [t, second, updateCall, put], rfl⟩

/-- resume 失敗は未終結のまま停止し、send ガードと独立に通知作用を出す。 -/
theorem resume_failure : ∃ t, Step policy handed .resumeFailed [.notifyHuman] t ∧
    Active t 0 ∧ t.stopped = true ∧ ¬ CanSend policy t 1 [m2] := by
  refine ⟨_, .resumeFailed handed, busy_boundary.2.2.1, rfl, ?_⟩
  intro ready; exact Bool.noConfusion ready.2.2.1

/-- 対応する根拠観測の後で、同じ Batch の受付について報告できる非空経路。 -/
theorem report_path : Step policy handed (.report 0 0) [.report 0 0] handed ∧
    Reachable policy handed ∧ ProvenanceGuarantees (view handed) (view handed) (.report 0 0) [.report 0 0] := by
  have report : Step policy handed (.report 0 0) [.report 0 0] handed :=
    .report handed 0 observedCall m1 (by simp [handed, updateCall, put, observedCall]) rfl rfl (by simp [observedCall, firstCall])
  exact ⟨report, .next busy_path report, boundary_provenance busy_path report⟩

/-- 独立 issued 通知より先に根拠が得られても、同じ call の発行知識と報告を支えられる。 -/
theorem handoff_before_issue_notice : ∃ t, Reachable policy t ∧
    Step policy busy (.handoff 0) [] t ∧ Step policy t (.report 0 0) [.report 0 0] t ∧
    busy.calls 0 = some firstCall ∧ firstCall.issued = false := by
  let c : Call := { firstCall with issued := true, handed := true }
  let t := updateCall busy 0 c
  have handoff : Step policy busy (.handoff 0) [] t :=
    .handoff busy 0 firstCall (by simp [busy, prioritized, controlled, waiting, sent, updateCall, put])
  exact ⟨t, .next pending_path handoff, handoff,
    .report t 0 c m1 (by simp [t, updateCall, put]) rfl rfl (by simp [c, firstCall]),
    by simp [busy, prioritized, controlled, waiting, sent, updateCall, put], rfl⟩

/-- 同内容の別受付、根拠のない別call、根拠欠落の各状態は報告を支えない。 -/
theorem unsupported_reports :
    (¬ ∃ r, r.ref = 1 ∧ HandoffSupported handed 0 r) ∧
    (¬ ∃ r, r.ref = 1 ∧ HandoffSupported second 1 r) ∧
    (¬ ∃ r, r.ref = 0 ∧ HandoffSupported busy 0 r) := by
  simp [HandoffSupported, handed, second, busy, prioritized, controlled, waiting,
    sent, updateCall, put, firstCall, m1]

/-- 同じ意図の別試行は排除していない。同じ試行の再出力とは区別する。 -/
theorem distinct_control_attempt : ∃ t,
    Step policy busy (.control 1 2) [.control 1 2 0 .cancel] t := by
  exact ⟨_, .control busy 1 cancel 0 .cancel
    (by simp [busy, prioritized, controlled]) rfl (by simp [busy, put, prioritized, controlled, waiting, sent, updateCall, accepted, start, initial])
    ⟨firstCall, by simp [busy, prioritized, controlled, waiting, sent, updateCall, put], rfl⟩
    trivial (Or.inl rfl)⟩

/-- B の通常入力・対象固定 push/Esc。同じ Message を使い、操作情報は内容に混ぜない。 -/
def ordinary : Request := ⟨3, .message ⟨7, 0⟩, .ordinary⟩
/-- 受付4の押出し操作。send 0をinterrupt対象、受付3を後続Messageの対象入力とする。 -/
def push : Request := ⟨4, .control 0 .interrupt, .push 3⟩
/-- 受付5のEsc操作。send 0へのcancelを意図し、新sendの原因にはしない。 -/
def escape : Request := ⟨5, .control 0 .cancel, .escape⟩
/-- 受付6の始め直し選択。記録だけで旧会話の停止や未終結を解除しない。 -/
def choice : Request := ⟨6, .restartChoice, .unclassified⟩
/-- send 0中に通常入力3を受け付け、同時に有効な最優先印を付けた状態。 -/
def entered : State := { handed with requests := handed.requests ++ [ordinary], priority := 3 :: handed.priority }
/-- 対象入力3を保持したまま押出し操作4を受け付け、制御はまだ予定していない状態。 -/
def pushWaiting : State := { entered with requests := entered.requests ++ [push] }
/-- 押出し操作4の未出力interrupt予定を保持し、send 0の終結は未判明の状態。 -/
def pushPlanned : State := { pushWaiting with planned := [4] }
/-- 操作4からsend 0宛ての試行1を出力し、その予定印だけを外した状態。 -/
def pushFired : State := { pushWaiting with controls := put pushWaiting.controls 1 ⟨4, 0, .interrupt, false⟩ }
/-- interrupt予定が未出力の間にsend 0が正常終結し、予定印4はまだ残る状態。 -/
def natural : State := finish pushPlanned 0 observedCall (.returned .succeeded) .succeeded
/-- 終結後に未出力予定4だけを取り下げ、対象入力3と要求・呼出し・既存試行を保持した状態。 -/
def withdrawn : State := { natural with planned := [] }
/-- 対象入力3を含む後続呼出し。操作由来は押出し受付4で、発行・引渡しは未観測。 -/
def operationCall : Call := ⟨[ordinary], false, false, none, [4]⟩
/-- 取下げ後の条件再評価を経て、入力3入り・操作由来4のsend 1を出力した状態。 -/
def operationNext : State := updateCall withdrawn 1 operationCall
/-- 通常入力3を保持してEsc操作5を受け付け、cancelはまだ予定していない状態。 -/
def escapeWaiting : State := { entered with requests := entered.requests ++ [escape] }
/-- Esc操作5のsend 0宛て未出力cancel予定を保持した状態。 -/
def escapePlanned : State := { escapeWaiting with planned := [5] }
/-- Esc操作5からsend 0宛ての試行2を出力し、その予定印だけを外した状態。 -/
def escapeFired : State := { escapeWaiting with controls := put escapeWaiting.controls 2 ⟨5, 0, .cancel, false⟩ }

/-- 通常受付と同時に有効な優先印が入り、適格な劣後入力だけの選択を排除する。 -/
theorem ordinary_path : Reachable policy entered ∧
    Step policy handed (.accept ordinary) [.accepted 3] entered ∧
    entered.priority = 3 :: handed.priority ∧ ¬ Selection policy entered [m1] := by
  have step : Step policy handed (.accept ordinary) [.accepted 3] entered :=
    .accept handed ordinary (by simp [handed, issued, busy, prioritized, controlled, waiting,
      updateCall, ordinary, m1, m2, cancel]) ⟨⟨7, 0⟩, rfl⟩
  refine ⟨.next busy_path step, step, rfl, ?_⟩
  simp [Selection, Eligible, IsMessage, Ahead, policy, entered, handed, issued, busy,
    prioritized, controlled, waiting, updateCall, ordinary, m1, m2, cancel]

/-- 同じ通常受付を元入力として保持した push 要求を受け付ける。 -/
theorem push_accept : Reachable policy pushWaiting := by
  apply Reachable.next ordinary_path.1
  exact .accept entered push
    (by simp [entered, handed, issued, busy, prioritized, controlled, waiting, updateCall,
      push, ordinary, m1, m2, cancel])
    ⟨⟨0, rfl⟩, ordinary, by simp [entered], rfl, ⟨⟨7, 0⟩, rfl⟩⟩

/-- 存在する未終結対象に限り interrupt を予定する。 -/
theorem push_plan : Step policy pushWaiting (.planControl 4) [] pushPlanned := by
  exact .planControl pushWaiting push 0 .interrupt (by simp [pushWaiting])
    ⟨⟨0, rfl⟩, ordinary, by simp [pushWaiting, entered], rfl, ⟨⟨7, 0⟩, rfl⟩⟩ rfl (by decide) (by simp [pushWaiting, entered, handed, issued, busy, prioritized, controlled, waiting, sent, accepted, start, initial, updateCall])
    ⟨observedCall, by simp [pushWaiting, entered, handed, updateCall, put, observedCall], rfl⟩

/-- 予定印を同時に消して試行と作用を作る。既存 C0 はそのまま。 -/
theorem push_fire : Step policy pushPlanned (.control 1 4) [.control 1 4 0 .interrupt] pushFired := by
  exact .control pushPlanned 1 push 0 .interrupt (by simp [pushPlanned, pushWaiting]) rfl
    (by simp [pushPlanned, pushWaiting, entered, handed, issued, busy, updateCall, put, prioritized, controlled, waiting, sent, accepted, start, initial])
    ⟨observedCall, by simp [pushPlanned, pushWaiting, entered, handed, updateCall, put, observedCall], rfl⟩
    ⟨⟨0, rfl⟩, ordinary, by simp [pushPlanned, pushWaiting, entered], rfl, ⟨⟨7, 0⟩, rfl⟩⟩
    (Or.inr (by simp [pushPlanned, push]))

/-- 同意図でも対象未終結なら再予定化と別fresh試行の道は残る。 -/
theorem push_distinct_attempt : ∃ s t,
    Step policy pushFired (.planControl 4) [] s ∧
    Step policy s (.control 2 4) [.control 2 4 0 .interrupt] t := by
  let s := { pushFired with planned := [4] }
  have valid : WellFormed pushFired push :=
    ⟨⟨0, rfl⟩, ordinary, by simp [pushFired, pushWaiting, entered], rfl, ⟨⟨7, 0⟩, rfl⟩⟩
  have active : Active pushFired 0 :=
    ⟨observedCall, by simp [pushFired, pushWaiting, entered, handed, updateCall, put, observedCall], rfl⟩
  have plan : Step policy pushFired (.planControl 4) [] s :=
    .planControl pushFired push 0 .interrupt (by simp [pushFired, pushWaiting]) valid rfl (by decide)
      (by simp [pushFired, pushWaiting, entered, handed, issued, busy, prioritized, controlled,
        waiting, sent, accepted, start, initial, updateCall]) active
  let t := { pushFired with controls := put pushFired.controls 2 ⟨4, 0, .interrupt, false⟩ }
  have fire : Step policy s (.control 2 4) [.control 2 4 0 .interrupt] t :=
    .control s 2 push 0 .interrupt (by simp [s, pushFired, pushWaiting]) rfl
      (by simp [s, pushFired, pushWaiting, entered, handed, issued, busy, prioritized, controlled,
        waiting, sent, accepted, start, initial, updateCall, put]) active valid (Or.inr (by simp [s, push]))
  exact ⟨s, t, plan, fire⟩

/-- 制御返却があっても対象 send 未終結なら操作 Message は送れない。 -/
theorem interrupt_return_not_enough : ∃ t, Reachable policy t ∧
    Step policy pushFired (.controlReturned 1) [] t ∧ ¬ OperationReady t push [ordinary] := by
  let t := { pushFired with controls := put pushFired.controls 1 ⟨4, 0, .interrupt, true⟩ }
  have ret : Step policy pushFired (.controlReturned 1) [] t :=
    .controlReturned pushFired 1 ⟨4, 0, .interrupt, false⟩ (by simp [pushFired, put]) rfl
  refine ⟨t, .next (.next (.next push_accept push_plan) push_fire) ret, ret, ?_⟩
  simp [OperationReady, push, t, pushFired, pushWaiting, entered, handed, updateCall, put, firstCall]

/-- 予定中に対象自然終了。返却と対象終結を混同しない。 -/
theorem natural_step : Step policy pushPlanned (.returned 0 .succeeded) [] natural :=
  .returned pushPlanned 0 observedCall .succeeded .succeeded
    (by simp [pushPlanned, pushWaiting, entered, handed, updateCall, put, observedCall]) rfl (by decide) ⟨rfl, rfl⟩

/-- 未出力予定だけを取下げ、元入力/操作/既存制御試行を保持する。 -/
theorem withdrawal_step : Step policy natural (.withdraw 4) [] withdrawn := by
  exact .withdraw natural push 0 .interrupt { observedCall with ending := some (.returned .succeeded) }
    (by simp [natural, finish, updateCall, pushPlanned, pushWaiting]) rfl (by simp [natural, finish, updateCall, pushPlanned, push])
    (by simp [natural, finish, updateCall, put]) (by decide)

/-- 取下げ後も既存条件で再評価できる。対象終結だけで送信義務にはしない。 -/
theorem withdrawn_ready : CanSend policy withdrawn 1 [ordinary] ∧ OperationReady withdrawn push [ordinary] := by
  have reachable := Reachable.next push_accept push_plan
  refine ⟨⟨?_, by decide, rfl, ?_, ?_⟩, ?_⟩
  · simp [withdrawn, natural, finish, pushPlanned, pushWaiting, entered, handed, issued,
      busy, prioritized, controlled, waiting, sent, accepted, start, initial, updateCall, put]
  · exact finish_no_active (reachable_serial reachable)
      (show pushPlanned.calls 0 = some observedCall by simp [pushPlanned, pushWaiting, entered, handed, updateCall, put, observedCall]) rfl (.returned .succeeded) .succeeded
  · simp [Selection, Eligible, IsMessage, Ahead, policy, withdrawn, natural, finish, updateCall,
      pushPlanned, pushWaiting, entered, handed, issued, busy, prioritized, controlled,
      waiting, ordinary, push, m1, m2, cancel]
  · refine ⟨by simp [withdrawn, natural, finish, updateCall, pushPlanned, pushWaiting],
      ⟨⟨0, rfl⟩, ordinary, by simp [withdrawn, natural, finish, updateCall, pushPlanned, pushWaiting, entered], rfl, ⟨⟨7, 0⟩, rfl⟩⟩, ?_⟩
    exact ⟨0, { observedCall with ending := some (.returned .succeeded) }, ordinary, rfl,
      by simp [withdrawn, natural, finish, updateCall, put], by decide,
      by simp [withdrawn, natural, finish, updateCall, pushPlanned, pushWaiting, entered], rfl, ⟨⟨7, 0⟩, rfl⟩, by simp⟩

/-- 非空の自然終了/取下げ/操作 send 経路。空由来や別入力への差替えはできない。 -/
theorem natural_push_path : Reachable policy operationNext ∧
    Step policy withdrawn (.sendFor 4 1 [ordinary]) [.send 1 [ordinary]] operationNext ∧
    operationNext.calls 1 = some operationCall ∧ ordinary ∈ withdrawn.requests ∧
    4 ∉ withdrawn.planned ∧ push ∈ withdrawn.requests := by
  have send : Step policy withdrawn (.sendFor 4 1 [ordinary]) [.send 1 [ordinary]] operationNext :=
    .sendFor withdrawn push 1 [ordinary] withdrawn_ready.1 withdrawn_ready.2
  exact ⟨.next (.next (.next (.next push_accept push_plan) natural_step) withdrawal_step) send,
    send, by simp [operationNext, updateCall, put],
    by simp [withdrawn, natural, finish, updateCall, pushPlanned, pushWaiting, entered], by simp [withdrawn],
    by simp [withdrawn, natural, finish, updateCall, pushPlanned, pushWaiting]⟩

/-- 対象が終結した取下げ後には同じ要求の予定は復活しない。 -/
theorem no_revival : ¬ ∃ t, Step policy withdrawn (.planControl 4) [] t := by
  rintro ⟨t, step⟩
  apply ended_no_replan (target := 0) (call := { observedCall with ending := some (.returned .succeeded) })
    (by simp [withdrawn, natural, finish, updateCall, put]) (by decide) ?_ step
  intro r held ref other kind body
  simp [withdrawn, natural, finish, updateCall, pushPlanned, pushWaiting, entered, handed,
    issued, busy, prioritized, controlled, waiting] at held
  rcases held with rfl | rfl | rfl | rfl | rfl <;> simp_all [m1, m2, cancel, ordinary, push]

/-- 操作 Message の handoff/報告にも A の保証をそのまま接続できる。 -/
theorem operation_report : ∃ t, Reachable policy t ∧
    Step policy t (.report 1 3) [.report 1 3] t ∧
    ProvenanceGuarantees (view t) (view t) (.report 1 3) [.report 1 3] := by
  let t := updateCall operationNext 1 { operationCall with issued := true, handed := true }
  have handoff : Step policy operationNext (.handoff 1) [] t :=
    .handoff operationNext 1 operationCall natural_push_path.2.2.1
  have report : Step policy t (.report 1 3) [.report 1 3] t :=
    .report t 1 { operationCall with issued := true, handed := true } ordinary
      (by simp [t, updateCall, put]) rfl rfl (by simp [operationCall])
  have reachable := Reachable.next natural_push_path.1 handoff
  exact ⟨t, reachable, report, boundary_provenance reachable report⟩

/-- interrupt 出力済みの場合は未返却のまま S2 へ進め、古い返却は S1 に残る。 -/
theorem issued_push_late_return : ∃ s t, Reachable policy s ∧
    Step policy s (.controlReturned 1) [] t ∧ Active t 1 ∧
    t.controls 1 = some ⟨4, 0, .interrupt, true⟩ := by
  let ended := finish pushFired 0 observedCall (.returned .succeeded) .succeeded
  have finishStep : Step policy pushFired (.returned 0 .succeeded) [] ended :=
    .returned pushFired 0 observedCall .succeeded .succeeded
      (by simp [pushFired, pushWaiting, entered, handed, updateCall, put, observedCall]) rfl (by decide) ⟨rfl, rfl⟩
  let s := updateCall ended 1 operationCall
  have send : Step policy ended (.sendFor 4 1 [ordinary]) [.send 1 [ordinary]] s :=
    .sendFor ended push 1 [ordinary] withdrawn_ready.1 withdrawn_ready.2
  let t := { s with controls := put s.controls 1 ⟨4, 0, .interrupt, true⟩ }
  exact ⟨s, t, .next (.next (.next (.next push_accept push_plan) push_fire) finishStep) send,
    .controlReturned s 1 ⟨4, 0, .interrupt, false⟩ (by simp [s, ended, finish, updateCall, pushFired, put]) rfl,
    ⟨operationCall, by simp [t, s, updateCall, put], rfl⟩, by simp [t, put]⟩

/-- Esc には cancel の非空経路があるが、操作 send の原因にはならない。 -/
theorem escape_path : Reachable policy escapeFired ∧
    Step policy escapeWaiting (.planControl 5) [] escapePlanned ∧
    Step policy escapePlanned (.control 2 5) [.control 2 5 0 .cancel] escapeFired ∧
    (∀ batch, ¬ OperationReady escapeWaiting escape batch) := by
  let s := { entered with requests := entered.requests ++ [escape] }
  have accept : Step policy entered (.accept escape) [.accepted 5] s :=
    .accept entered escape (by simp [entered, handed, issued, busy, prioritized, controlled,
      waiting, updateCall, escape, ordinary, m1, m2, cancel]) ⟨0, rfl⟩
  let t := { s with planned := [5] }
  have plan : Step policy s (.planControl 5) [] t :=
    .planControl s escape 0 .cancel (by simp [s]) ⟨0, rfl⟩ rfl (by decide)
      (by simp [s, entered, handed, issued, busy, prioritized, controlled, waiting, sent, accepted, start, initial, updateCall])
      ⟨observedCall, by simp [s, entered, handed, updateCall, put, observedCall], rfl⟩
  let u := { s with controls := put s.controls 2 ⟨5, 0, .cancel, false⟩ }
  have fire : Step policy t (.control 2 5) [.control 2 5 0 .cancel] u :=
    .control t 2 escape 0 .cancel (by simp [t, s]) rfl
      (by simp [t, s, entered, handed, issued, busy, updateCall, put, prioritized, controlled,
        waiting, sent, accepted, start, initial])
      ⟨observedCall, by simp [t, s, entered, handed, updateCall, put, observedCall], rfl⟩
      ⟨0, rfl⟩ (Or.inr (by simp [t, escape]))
  exact ⟨.next (.next (.next ordinary_path.1 accept) plan) fire, plan, fire, fun _ => escape_not_send rfl⟩

/-- Esc 後も対象終結と他条件がそろえば、別要求から独立 send を出せる。 -/
theorem escape_allows_independent : ∃ s t, Reachable policy t ∧
    Step policy escapeFired (.returned 0 .succeeded) [] s ∧
    Step policy s (.send 1 [ordinary]) [.send 1 [ordinary]] t := by
  let s := finish escapeFired 0 observedCall (.returned .succeeded) .succeeded
  have ended : Step policy escapeFired (.returned 0 .succeeded) [] s :=
    .returned escapeFired 0 observedCall .succeeded .succeeded
      (by simp [escapeFired, escapeWaiting, entered, handed, updateCall, put, observedCall]) rfl (by decide) ⟨rfl, rfl⟩
  have ready : CanSend policy s 1 [ordinary] := by
    refine ⟨?_, by decide, rfl, ?_, ?_⟩
    · simp [s, finish, updateCall, put, escapeFired, escapeWaiting, entered, handed, issued,
        busy, prioritized, controlled, waiting, sent, accepted, start, initial]
    · exact finish_no_active (reachable_serial escape_path.1)
        (show escapeFired.calls 0 = some observedCall by simp [escapeFired, escapeWaiting, entered, handed, updateCall, put, observedCall])
        rfl (.returned .succeeded) .succeeded
    · simp [Selection, Eligible, IsMessage, Ahead, policy, s, finish, updateCall, escapeFired,
        escapeWaiting, entered, handed, issued, busy, prioritized, controlled, waiting,
        escape, ordinary, m1, m2, cancel]
  exact ⟨s, _, .next (.next escape_path.1 ended) (.send s 1 [ordinary] ready), ended, .send s 1 [ordinary] ready⟩

/-- 通常入力由来の send も同じ入力を含み、選んだ操作を記録する。 -/
theorem ordinary_send : ∃ t, Reachable policy t ∧
    Step policy withdrawn (.sendFor 3 1 [ordinary]) [.send 1 [ordinary]] t ∧
    (view t).operationOrigins 1 = some [3] := by
  have ready : OperationReady withdrawn ordinary [ordinary] :=
    ⟨natural_push_path.2.2.2.1, ⟨⟨7, 0⟩, rfl⟩, by simp [ordinary]⟩
  have reach : Reachable policy withdrawn :=
    .next (.next (.next push_accept push_plan) natural_step) withdrawal_step
  exact ⟨_, .next reach (.sendFor withdrawn ordinary 1 [ordinary] withdrawn_ready.1 ready),
    .sendFor withdrawn ordinary 1 [ordinary] withdrawn_ready.1 ready, by simp [view, updateCall, put, ordinary]⟩

/-- push 対象入力の代わりに別受付だけを入れる operation Message は作れない。 -/
theorem push_input_required : ¬ OperationReady withdrawn push [m1] := by
  intro ready
  obtain ⟨target, call, message, body, found, ended, held, ref, msg, member⟩ := push_guard ready rfl
  have eq : message = m1 := by simpa using member
  subst message; simp [m1] at ref

/-- 独立 send は同じ入力でも空由来の別判断。push の由来消去 Step ではない。 -/
theorem independent_same_input : ∃ t,
    Step policy withdrawn (.send 1 [ordinary]) [.send 1 [ordinary]] t ∧
    (view t).operationOrigins 1 = some [] := by
  exact ⟨_, .send withdrawn 1 [ordinary] withdrawn_ready.1, by simp [view, updateCall, put]⟩

/-- 人の選択は要求に記録するだけ。failed/停止は解除せず、新会話を作らない。 -/
theorem human_choice : ∃ s t, Reachable policy s ∧ Step policy s (.accept choice) [.accepted 6] t ∧
    choice ∈ t.requests ∧ t.previous = .failed ∧ t.stopped = true := by
  let s := { initial .failed with stopped := true }
  let t := { s with requests := [choice] }
  exact ⟨s, t, .next (.initial .failed) (.resumeFailed (initial .failed)),
    .accept s choice (by simp [s, initial]) trivial, by simp [t], rfl, rfl⟩

/-- 同じ選択受付は未終結も勝手に閉じない。独立通知は send ガードを通らない。 -/
theorem human_choice_active : ∃ s t, Reachable policy s ∧
    Step policy handed .resumeFailed [.notifyHuman] s ∧
    Step policy s (.accept choice) [.accepted 6] t ∧ Active t 0 ∧ t.stopped = true := by
  let s := { handed with stopped := true }
  let t := { s with requests := s.requests ++ [choice] }
  exact ⟨s, t, .next busy_path (.resumeFailed handed), .resumeFailed handed,
    .accept s choice (by simp [s, handed, issued, busy, prioritized, controlled, waiting,
      updateCall, choice, m1, m2, cancel]) trivial, busy_boundary.2.2.1, rfl⟩

end OperatorAgent.Harness.Queue.Example
