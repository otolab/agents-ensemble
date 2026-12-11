import «core».src.conductor.«transition-core».formal.InboxBudget

/-! 有限 guard は意図と境界の例であり、凍結 TS や全履歴との同値性を証明しない。 -/
namespace ConductorTransitionContract.InboxBudgetChecks
open ConductorTransitionContract.InboxBudget

/-- 値更新列のみの比較。全 conductor event や正規 step の refinement ではない。 -/
def updatesLedger (ledger : BudgetLedger Nat) (updates : List (Nat × Nat)) : BudgetLedger Nat :=
  updates.foldl (fun l u => budgetSet l u.1 u.2) ledger

def updatesFunction (f : Nat → Nat) (updates : List (Nat × Nat)) : Nat → Nat :=
  updates.foldl (fun current u => fun id => if id = u.1 then u.2 else current id) f

/-- 同じ有限 set 列は同じ初期読値から旧関数と ledger の全 ID 読値を保つ。 -/
theorem finiteUpdateCorrespondence (updates : List (Nat × Nat)) (ledger : BudgetLedger Nat)
    (f : Nat → Nat) (agree : ∀ id, budgetLookup ledger id = f id) (id : Nat) :
    budgetLookup (updatesLedger ledger updates) id = updatesFunction f updates id := by
  induction updates generalizing ledger f with
  | nil => exact agree id
  | cons u rest ih =>
    apply ih
    intro id
    cases u with
    | mk key value =>
      by_cases h : id = key
      · subst id; simp
      · simp [h, agree id]

def limit : { n : Nat // 0 < n } := ⟨3, by decide⟩
def itemA : Item := ⟨10, true⟩
def itemB : Item := ⟨11, false⟩
def fresh : State := { items := [itemA, itemB] }
def input : Restored := ⟨1, [10], 2, .unknown, true⟩
def restored := (step limit fresh (.restore [itemA] [input] false)).1
def started := (step limit restored (.start 1 20 .recovery)).1
def invoked := (step limit started (.invoked 20)).1
def unknown := (step limit invoked (.result 20 .unknown)).1

-- restore、正の threshold、選択 membership と hold。
#guard restored.batchUnits == [2]
#guard restored.gates == []
#guard (step ⟨2, by decide⟩ fresh (.restore [itemA] [input] false)).1.gates == [⟨1, .budget⟩]
#guard selectEligible fresh 1 [10] && !selectEligible fresh 1 [10, 10]
#guard !selectEligible fresh 1 [99]
#guard selectEligible { fresh with hold := true } 1 [10]
#guard !selectEligible { fresh with hold := true } 1 [11]

-- invoked の閾値到達段で gate と通知を出し、後続 result や重複では再通知しない。
#guard invoked.batchUnits == [3]
#guard invoked.gates == [⟨1, .budget⟩]
#guard (step limit started (.invoked 20)).2 ==
  [{ kind := "dispatched", batch := 1, items := [10], attempt := some 20 },
   { kind := "notify", batch := 1, reason := some "retryExhausted" }]
#guard step limit invoked (.invoked 20) == (invoked, [])
#guard step limit invoked (.preTransient 20) == (invoked, [])
#guard unknown.batchUnits == [3]
#guard unknown.gates == [⟨1, .budget⟩]
#guard (step limit invoked (.result 20 .unknown)).2 == []
#guard step limit unknown (.result 20 .unknown) == (unknown, [])

-- 対応確認後の局所補正。lease や中断の因果の受理は外側の責務。
def interruptedWithOtherStops : State :=
  { invoked with gates := invoked.gates ++ [⟨1, .size⟩, ⟨2, .budget⟩], hold := true }
def corrected := excludeInterruptedCharge limit.val interruptedWithOtherStops 1 20
#guard corrected.1.batchUnits == [2]
#guard corrected.1.gates == [⟨1, .size⟩, ⟨2, .budget⟩] && corrected.1.hold
#guard corrected.2 == [{ kind := "correctRetryExhausted", batch := 1, attempt := some 20 }]
#guard excludeInterruptedCharge limit.val corrected.1 1 20 == (corrected.1, [])
#guard excludeInterruptedCharge limit.val interruptedWithOtherStops 1 99 == (interruptedWithOtherStops, [])
#guard excludeInterruptedCharge limit.val interruptedWithOtherStops 2 20 == (interruptedWithOtherStops, [])
def nextBudgetGeneration := resetBatchBudget interruptedWithOtherStops 1
#guard budgetLookup nextBudgetGeneration.budget 1 == 0
#guard nextBudgetGeneration.gates == interruptedWithOtherStops.gates
#guard excludeInterruptedCharge limit.val nextBudgetGeneration 1 20 == (nextBudgetGeneration, [])

-- 未呼出しの failure と unknown を区別する。
#guard (step limit started (.preTransient 20)).1.batchUnits == [2]
#guard (step limit started (.result 20 .unknown)).1.batchUnits == [3]
#guard (step limit started (.result 20 .finished)) == (started, [])

-- 選択 / size と、別理由・別 batch が存在する resend の判定。
def selected := (step limit fresh (.select 2 [10])).1
#guard (step limit selected (.sizeResult 2 false)).1.gates == [⟨2, .size⟩]
#guard (step limit selected (.sizeResult 2 false)).1.batchUnits == [0]
#guard (step limit selected (.sizeResult 2 true)).1.batches.map (·.phase) == [.ready]
#guard (step limit unknown (.start 1 21 .explicit)).2.length == 1
#guard (step limit { unknown with gates := unknown.gates ++ [⟨2, .size⟩] } (.start 1 21 .explicit)).2 == []
def explicit := (step limit unknown (.start 1 21 .explicit)).1
#guard (step limit explicit (.invoked 21)).1.batchUnits == [3]
#guard (step limit explicit (.result 21 .unknown)).1.batchUnits == [3]
#guard (step limit (step limit explicit (.invoked 21)).1 (.result 21 .unknown)).1.batchUnits == [3]

-- 正規 initial の start は非計上、invoked と未 invoked unknown は各々一回だけ計上。
def initialReady := (step limit selected (.sizeResult 2 true)).1
def initialStarted := (step limit initialReady (.start 2 30 .initial)).1
def initialInvoked := (step limit initialStarted (.invoked 30)).1
#guard initialStarted.batchUnits == [0]
#guard initialInvoked.batchUnits == [1]
#guard (step limit initialStarted (.result 30 .unknown)).1.batchUnits == [1]
#guard (step limit initialInvoked (.result 30 .unknown)).1.batchUnits == [1]

-- ack 確定では同一 batch の ack / budget のみを解除し、size と他 batch を保持。
def ackState : State := {
  items := [itemA, itemB]
  batches := [{ id := 1, items := [10], exempt := true, phase := .acknowledging },
              { id := 2, items := [11], exempt := false, phase := .sending,
                attempt := some ⟨30, .initial, true, none⟩ }]
  budget := [(1, 3), (2, 1)]
  gates := [⟨1, .ack⟩, ⟨1, .budget⟩, ⟨1, .size⟩, ⟨2, .budget⟩]
  hold := true }
#guard (step limit ackState (.ackResult 1 false)).1 == ackState
#guard (step limit ackState (.ackResult 1 false)).2.map (·.kind) == ["retryAck", "notify"]
#guard (step limit ackState (.ackResult 1 true)).1.gates == [⟨1, .size⟩, ⟨2, .budget⟩]
#guard (step limit ackState (.ackResult 1 true)).1.batches == ackState.batches.drop 1
#guard (step limit ackState (.ackResult 1 true)).1.items == [itemB]
#guard (step limit ackState (.ackResult 1 true)).1.hold

-- discard の相関は batch / reason のみ。失敗・誤対象・再要求・重複を区別する。
def discState : State := { unknown with gates := [⟨1, .budget⟩, ⟨1, .size⟩, ⟨2, .budget⟩] }
def discPending := (step limit discState (.discard 1 .budget)).1
#guard discPending.discard == some ⟨1, .budget⟩
#guard step limit discPending (.discardResult 1 .size true) == (discPending, [])
#guard (step limit discPending (.discardResult 1 .budget false)).1.discard == none
#guard (step limit discPending (.discardResult 1 .budget true)).1.gates == [⟨1, .size⟩, ⟨2, .budget⟩]
def discDone := (step limit discPending (.discardResult 1 .budget true)).1
#guard step limit discDone (.discardResult 1 .budget true) == (discDone, [])

-- pending discard 中の resend 成功でも、後続 result は元の pending に相関する。
def pendingDiscard := (step limit unknown (.discard 1 .budget)).1
def pendingResend := (step limit pendingDiscard (.start 1 21 .explicit)).1
def pendingInvoked := (step limit pendingResend (.invoked 21)).1
def pendingAck := (step limit pendingInvoked (.result 21 .finished)).1
def pendingCommitted := (step limit pendingAck (.discardResult 1 .budget true)).1
#guard pendingAck.gates == [⟨1, .budget⟩, ⟨1, .ack⟩]
#guard pendingAck.discard == some ⟨1, .budget⟩
#guard pendingCommitted.gates == [⟨1, .ack⟩]
#guard pendingCommitted.items == [] && pendingCommitted.batches == []
#guard step limit pendingCommitted (.ackResult 1 true) == (pendingCommitted, [])

-- batch 不在 ID の値は架空 batch を作らず、別 ID の restore / 更新でも保持する。
def budgetOnly : State := { fresh with budget := [(99, 4)] }
def budgetRestored := (step limit budgetOnly (.restore [itemA] [input] false)).1
#guard budgetOnly.batches.isEmpty && budgetLookup budgetOnly.budget 99 == 4
#guard budgetLookup budgetRestored.budget 99 == 4 && budgetLookup budgetRestored.budget 1 == 2
#guard budgetLookup (step limit budgetRestored (.start 1 20 .recovery)).1.budget 99 == 4
#guard budgetLookup (step limit (step limit budgetRestored (.start 1 20 .recovery)).1 (.invoked 20)).1.budget 1 == 3

-- ID 重複は同 count でも異 count でも拒否し、items / hold / gate / budget も更新しない。
def duplicateSame : List Restored := [input, input]
def duplicateDifferent : List Restored := [input, ⟨1, [11], 9, .size, false⟩]
#guard step limit budgetRestored (.restore [itemB] duplicateSame true) == (budgetRestored, [])
#guard step limit budgetRestored (.restore [itemB] duplicateDifferent true) == (budgetRestored, [])

-- 新規 canonical select の従来の初期化は同 ID の共有 count を 0 にする。
def priorIdBudget : State := { fresh with budget := [(1, 3), (99, 4)] }
def selectedPriorId := (step limit priorIdBudget (.select 1 [10])).1
#guard budgetLookup selectedPriorId.budget 1 == 0 && budgetLookup selectedPriorId.budget 99 == 4

-- 一時受理情報は同じ分岐で返す。空 effect や同一 state を拒否と混同しない。
def detailedUnknown := stepDetailed limit initialStarted (.result 30 .unknown)
#guard detailedUnknown.effects.isEmpty
#guard detailedUnknown.accepted.isSome
#guard match detailedUnknown.accepted with
  | some (.result batch attempt .unknown) => batch.id == 2 && attempt.id == 30 && !attempt.invoked
  | _ => false
#guard (stepDetailed limit initialStarted (.result 30 .finished)).accepted.isNone
def emptyState : State := {}
def detailedRestore := stepDetailed limit emptyState (.restore [] [] false)
#guard detailedRestore.state == emptyState && detailedRestore.effects.isEmpty
#guard match detailedRestore.accepted with | some (.restore [] [] false) => true | _ => false
#guard (stepDetailed limit budgetRestored (.restore [itemB] duplicateSame true)).accepted.isNone
def detailedAck := stepDetailed limit ackState (.ackResult 1 true)
#guard detailedAck.effects.isEmpty
#guard match detailedAck.accepted with
  | some (.ack batch true) => batch.id == 1 && batch.items == [10]
  | _ => false
#guard (stepDetailed limit ackState (.ackResult 99 true)).accepted.isNone
#guard step limit ackState (.ackResult 1 true) == (detailedAck.state, detailedAck.effects)

end ConductorTransitionContract.InboxBudgetChecks
