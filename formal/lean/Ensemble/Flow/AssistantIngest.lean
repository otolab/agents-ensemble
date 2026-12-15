import Ensemble.Flow.AssistantIO

/-! # watch 報告の取込みと ack（#1220）

単一の取込み制御を前提に、計画を保存してから投稿を一件ずつ保存する。計画への参加は
任意であり、受信した全報告の計画・記録・最終配送を保証しない。投稿ゼロの報告に ack
する規則はない。保存済み計画・完了根拠は回収しない抽象モデルで、実際の保持、安定 ID、
計画保存・投稿保存の観測と実装への接続は未検証。書込みエラー後の未保存部分は
assistant の判断を受けて更新し、保存済み投稿や report の同一性を保つ。
-/
namespace Ensemble.Flow.AssistantIngest

open Ensemble.Flow.AssistantIO

/-- 一つの投稿と、その内容を生む報告の抽象 ID。分割と統合を許す。 -/
structure PlannedPost where
  post : Post
  sources : List Nat
  deriving DecidableEq, BEq, Repr

/-- commit 前に assistant が整理した一つの計画と本文。 -/
structure Plan where
  id : Nat
  reports : List Nat
  outputs : List PlannedPost
  deriving DecidableEq, BEq, Repr

/-- 報告に対応する計画内投稿。 -/
def outputsFor (plan : Plan) (report : Nat) : List PlannedPost :=
  plan.outputs.filter (fun output => output.sources.contains report)

/-- 全 report に非空の投稿群があり、各投稿の参照元は計画内の報告に限る。 -/
def validPlan (plan : Plan) : Bool :=
  !plan.reports.isEmpty && plan.reports.all (fun report => !(outputsFor plan report).isEmpty) &&
  plan.outputs.all (fun output => !output.sources.isEmpty &&
    output.sources.all plan.reports.contains && output.post.author == .assistant) &&
  (plan.reports.eraseDups == plan.reports) &&
  ((plan.outputs.map (fun output => output.post.key)).eraseDups ==
    plan.outputs.map (fun output => output.post.key))

/-- 書込みエラーの観測。理由の提供は実行層に残る。 -/
inductive WriteError where
  | archived | missingThread | persistenceFailed | other
  deriving DecidableEq, BEq, Repr

/-- 一つの計画済み投稿に対応する書込みエラー。 -/
structure Failure where
  planId : Nat
  key : PostRef
  reason : WriteError
  deriving DecidableEq, BEq, Repr

/-- 永続計画、スレッドの保存済み投稿、保存を確認した投稿の集合。 -/
structure View where
  plans : List Plan := []
  posts : List Post := []
  completed : List (Nat × PostRef) := []
  acknowledged : List Nat := []
  failures : List Failure := []
  decision : Option Plan := none
  deriving DecidableEq, BEq, Repr

/-- 初期状態には計画も投稿もない。 -/
def initial : View := {}

/-- すでに commit した計画への所属。 -/
def planFor (s : View) (report : Nat) : Option Plan :=
  s.plans.find? (fun plan => plan.reports.contains report)

/-- 別の commit 済み計画に同じ投稿 ID を予約しない。 -/
def reservedByOther (s : View) (plan : Plan) : Bool :=
  s.plans.any (fun old => old.id != plan.id && old.outputs.any (fun existing =>
    plan.outputs.any (fun output => output.post.key == existing.post.key)))

/-- 保存観測を得た有効な計画だけを追加する。同一 report は別計画に入れない。 -/
def commit (s : View) (plan : Plan) (persisted : Bool) : Option View :=
  if !persisted || !validPlan plan || s.plans.any (fun old => old.id == plan.id) ||
      reservedByOther s plan || plan.reports.any (fun report => (planFor s report).isSome) then none
  else some { s with plans := s.plans ++ [plan] }

/-- 取り込み口の判定。再配送は既存計画へ合流し、新しい振分に入れない。 -/
inductive Admission where
  | existing (plan : Nat) | unplanned
  deriving DecidableEq, BEq, Repr

/-- commit 前の未計画報告は、振分・統合が可能な候補である。 -/
def admit (s : View) (report : Nat) : Admission :=
  match planFor s report with
  | none => .unplanned
  | some plan => .existing plan.id

/-- 保存状態との照合。ID が同じでも本文・author・ref などが異なれば衝突。 -/
inductive Match where
  | missing | exact | collision
  deriving DecidableEq, BEq, Repr

/-- 予定投稿の全 payload と実際の保存済み投稿を照合する。 -/
def matchPost (s : View) (planned : Post) : Match :=
  match resolve s.posts planned.key with
  | none => .missing
  | some actual => if actual == planned then .exact else .collision

/-- 計画内の投稿を取得する。 -/
def planned (s : View) (planId : Nat) (key : PostRef) : Option PlannedPost := do
  let plan ← s.plans.find? (fun p => p.id == planId)
  plan.outputs.find? (fun output => output.post.key == key)

/-- 全 payload の一致が確認されたときだけ完了集合へ加える。 -/
def confirm (s : View) (planId : Nat) (key : PostRef) : View :=
  match planned s planId key with
  | some output =>
    if matchPost s output.post == .exact && !(s.completed.contains (planId, key)) then
      { s with completed := s.completed ++ [(planId, key)] }
    else s
  | none => s

/-- 未保存投稿に限り同期保存を試す。成功観測なし・collision は状態を変えない。
一致済みは追記せず照合し、下部の重複 ID 拒否を冪等成功へ変更しない。 -/
def write (s : View) (planId : Nat) (key : PostRef) (persisted : Bool) : View :=
  if s.failures.any (fun failure => failure.planId == planId) then s else
    match planned s planId key with
    | none => s
    | some output =>
      match matchPost s output.post with
      | .collision => s
      | .exact => confirm s planId key
      | .missing => if persisted then confirm { s with posts := s.posts ++ [output.post] } planId key else s

/-- 未保存の予定投稿に対する書込みエラーを assistant へ渡す。 -/
def reportFailure (s : View) (failure : Failure) : Option View :=
  match planned s failure.planId failure.key with
  | none => none
  | some output =>
    if matchPost s output.post == .exact || s.completed.contains (failure.planId, failure.key) then none
    else some { s with failures := s.failures ++ [failure] }

/-- エラーを受けた assistant の判断を記録する。行先の意味的妥当性は検査しない。 -/
def decideUpdate (s : View) (proposal : Plan) : Option View :=
  if (s.decision.any (fun previous => previous.id != proposal.id)) ||
      !(s.failures.any (fun failure => failure.planId == proposal.id)) then none
  else some { s with decision := some proposal }

/-- 計画更新を拒否する理由と、保存失敗を区別する。 -/
inductive UpdateError where
  | noDecision | missingPlan | invalidPlan | idConflict | savedChanged | acknowledgedChanged
  | referenceConflict | persistenceFailed
  deriving DecidableEq, BEq, Repr

/-- 予定から削除した投稿への参照が残っていないか。保存済み投稿も調べる。 -/
def referencesMoved (s : View) (old proposal : Plan) : Bool :=
  let removed := old.outputs.filter (fun output =>
    !(proposal.outputs.any (fun next => next.post.key == output.post.key)))
  let otherOutputs := (s.plans.filter (fun plan => plan.id != old.id)).flatMap Plan.outputs
  let references := s.posts ++ proposal.outputs.map PlannedPost.post ++ otherOutputs.map PlannedPost.post
  references.any (fun post => match post.ref with
    | none => false
    | some target => removed.any (fun output => output.post.key == target))

/-- 判断に沿う計画を保存する。既保存投稿、ack 済み報告と直接 ref の整合を守る。
更新失敗や不整合では旧計画と判断を保ち、自動振替は行わない。 -/
def commitUpdate (s : View) (persisted : Bool) : Except UpdateError View := do
  let proposal ← match s.decision with
    | none => throw .noDecision
    | some plan => pure plan
  let old ← match s.plans.find? (fun plan => plan.id == proposal.id) with
    | none => throw .missingPlan
    | some plan => pure plan
  if !validPlan proposal || old.reports != proposal.reports then throw .invalidPlan
  if reservedByOther s proposal then throw .idConflict
  if old.outputs.any (fun output =>
      (matchPost s output.post == .exact || s.completed.contains (old.id, output.post.key)) &&
        !proposal.outputs.contains output) then throw .savedChanged
  if old.reports.any (fun report => s.acknowledged.contains report &&
      outputsFor old report != outputsFor proposal report) then throw .acknowledgedChanged
  if referencesMoved s old proposal then throw .referenceConflict
  if !persisted then throw .persistenceFailed
  pure { s with
    plans := s.plans.map (fun plan => if plan.id == old.id then proposal else plan)
    failures := s.failures.filter (fun failure => failure.planId != old.id)
    decision := none }

/-- 報告の非空の対象すべてに保存確認がある場合だけ ack 可能。 -/
def canAck (s : View) (report : Nat) : Bool :=
  match planFor s report with
  | none => false
  | some plan =>
    let outputs := outputsFor plan report
    !outputs.isEmpty && outputs.all (fun output =>
      s.completed.contains (plan.id, output.post.key) && matchPost s output.post == .exact)

/-- 外部 ack の開始。配送の成功・失敗や retry の進行は局所 ack 契約に残す。 -/
def acknowledge (s : View) (report : Nat) : Option View :=
  if canAck s report then some { s with acknowledged := s.acknowledged ++ [report] } else none

/-- ack の開始には対象投稿の保存確認が必要。 -/
theorem ackNeedsEvidence (s t : View) (report : Nat) (h : acknowledge s report = some t) :
    canAck s report = true := by
  simp [acknowledge] at h
  exact h.1

/-- ack を開始した報告には、非空の対象と各投稿の保存照合がある。 -/
theorem ackTargetsConfirmed (s t : View) (report : Nat) (h : acknowledge s report = some t) :
    ∃ plan, planFor s report = some plan ∧ !(outputsFor plan report).isEmpty = true ∧
      (outputsFor plan report).all (fun output =>
        s.completed.contains (plan.id, output.post.key) && matchPost s output.post == .exact) = true := by
  have evidence := ackNeedsEvidence s t report h
  cases found : planFor s report with
  | none => simp [canAck, found] at evidence
  | some plan =>
    refine ⟨plan, rfl, ?_⟩
    simpa [canAck, found] using evidence

/-- 任意の照合は完了集合を削除しない。 -/
theorem confirmMonotone (s : View) (planId : Nat) (key : PostRef) :
    ∃ suffix, (confirm s planId key).completed = s.completed ++ suffix := by
  unfold confirm
  split <;> simp_all
  split <;> simp_all

/-- 計画に属さない報告は ack できない。 -/
theorem unplannedNoAck (s : View) (report : Nat) (missing : planFor s report = none) :
    canAck s report = false := by
  simp [canAck, missing]

end Ensemble.Flow.AssistantIngest
