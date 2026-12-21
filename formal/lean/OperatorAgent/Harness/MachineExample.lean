import OperatorAgent.Harness.Properties

/-! # 新機械の非空な正常・境界経路

受付参照0/1/2、send参照0/1、制御参照0、内容7、属性0/1の指定有限例。
手書き Phase ではなく同じ Step を使う。探索網羅・runtime の再現ではない。
正常更新の具体関係はこの例専用であり、一般の更新政策にはしない。
-/
namespace OperatorAgent.Harness.Queue.Example

/-- 同内容二受付の先行受付。 -/
def m1 : Request := ⟨0, .message ⟨7, 0⟩⟩
/-- 内容・属性は同じでも別受付。 -/
def m2 : Request := ⟨1, .message ⟨7, 0⟩⟩
/-- 未終結 S1 に対する Esc 相当の対象固定要求。 -/
def cancel : Request := ⟨2, .control 0 .cancel⟩

/-- 非正常更新は未使用。正常時だけ previous を保つ、この例専用の固定関係。 -/
def policy : Policy where
  returned := fun result before after => result = .succeeded ∧ after = before
  eligible := fun _ request => request.body = .message ⟨7, 0⟩

/-- 条件付き正常経路の開始点。全会話の初期値を採用するものではない。 -/
def start : State := initial .succeeded
/-- M1 受付後。 -/
def accepted : State := { start with requests := [m1] }
/-- S1 作用出力時の呼出し。実発行・引渡しはまだ不明。 -/
def firstCall : Call := ⟨[m1], false, false, none⟩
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
def second : State := updateCall normal 1 ⟨[m2], false, false, none⟩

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
    .accept start m1 (by simp [start, initial])
  have b : Step policy accepted (.send 0 [m1]) [.send 0 [m1]] sent :=
    .send accepted 0 [m1] first_ready
  have c : Step policy sent (.accept m2) [.accepted 1] waiting :=
    .accept sent m2 (by simp [sent, updateCall, accepted, m1, m2])
  have d : Step policy waiting (.accept cancel) [.accepted 2] controlled :=
    .accept waiting cancel (by simp [waiting, m1, m2, cancel])
  have e : Step policy controlled (.prioritize 1) [] prioritized :=
    .prioritize controlled m2 (by simp [controlled, m1, m2, cancel]) ⟨⟨7, 0⟩, rfl⟩
  have f : Step policy prioritized (.control 0 2) [.control 0 2 0 .cancel] busy :=
    .control prioritized 0 cancel 0 .cancel (by simp [prioritized, controlled]) rfl rfl
      ⟨firstCall, by simp [prioritized, controlled, waiting, sent, updateCall, put], rfl⟩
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
  let r : Request := ⟨1, .message ⟨7, 1⟩⟩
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
  · exact ⟨⟨[m2], false, false, none⟩, by simp [t, second, updateCall, put], rfl⟩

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
    ⟨firstCall, by simp [busy, prioritized, controlled, waiting, sent, updateCall, put], rfl⟩⟩

end OperatorAgent.Harness.Queue.Example
