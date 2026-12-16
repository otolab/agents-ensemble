import Ensemble.DispatchRecovery.Interface
import «core».src.conductor.«transition-core».ContractChecks

/-!
# 中断時の budget の局所比較

下部の budget 値だけを読む部分射影であり、上部 View や遷移全体への refinement ではない。
workflow を含む下部 key をそのまま要求し、上部 BatchId との同一性を推測しない。
有限例は下部モデルの実行であり、runtime の到達性や cancel の因果を示さない。
-/
namespace Ensemble.Bridges.DispatchRecoveryBudgetChecks

open ConductorTransitionContract
open ConductorTransitionContractChecks

/-- 指定された下部 batch key の現在の計上単位。 -/
def chargedUnits (state : ConductorState Nat fixtureAssumption)
    (batch : InboxBudget.BatchKey Nat) : Nat :=
  InboxBudget.budgetLookup state.inbox.budget batch

/- 既存の縦断例: 以前の count 2 に attempt 20 の計上が加わり、対応確認で 1 単位だけ除外される。 -/
#guard chargedUnits interruptHeld.state 1 == 3
#guard chargedUnits interruptCorrected.state 1 == 2
#guard interruptHeld.state.inbox.gates.contains ⟨1, .budget⟩
#guard !(interruptCorrected.state.inbox.gates.contains ⟨1, .budget⟩)
#guard chargedUnits interruptHeld.state 3 == chargedUnits interruptCorrected.state 3
#guard interruptHeld.state.inbox.charges.any (fun c => c.batch == 1 && c.attempt == 20 && !c.excluded)
#guard interruptCorrected.state.inbox.charges.any (fun c => c.batch == 1 && c.attempt == 20 && c.excluded)
#guard (stepConductor interruptCorrected.state (.interruptConfirmed 1 20 1 90)).state.inbox ==
  interruptCorrected.state.inbox
#guard interruptCorrected.inboxEffects.any (fun effect => effect.kind == "correctRetryExhausted")

/- count 4 を注入した人工状態では、１単位訂正後も閾値 3 なので対象 gate を保つ。
   この注入状態が runtime で到達することを意味しない。 -/
private def aboveHeld := { interruptHeld.state with inbox := { interruptHeld.state.inbox with
  budget := InboxBudget.budgetSet interruptHeld.state.inbox.budget 1 4
  gates := interruptHeld.state.inbox.gates ++ [(⟨4, .ack⟩ : InboxBudget.Gate Nat)] } }
private def aboveCorrected := stepConductor aboveHeld (.interruptConfirmed 1 20 1 90)
#guard chargedUnits aboveHeld 1 == 4 && chargedUnits aboveCorrected.state 1 == 3
#guard aboveCorrected.state.inbox.gates.contains ⟨1, .budget⟩
#guard aboveCorrected.state.inbox.gates.contains ⟨2, .size⟩
#guard aboveCorrected.state.inbox.gates.contains ⟨4, .ack⟩
#guard chargedUnits aboveCorrected.state 3 == chargedUnits aboveHeld 3
#guard !aboveCorrected.state.hold.enabled
#guard aboveCorrected.inboxEffects.map (·.kind) == ["interrupted", "persistAck"]

/- 同じ count 3 でも、明示 resend は新たに計上しない。上部の attempt は ID と結果しか持たず、
   どちらのケースか count だけでは判別できない。これは下部の有限例であり View 全体の射影ではない。 -/
private def unchargedRestored := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 10 }, true⟩]
    [(⟨1, [10], 3, .unknown, true⟩, none)] [] false)
private def unchargedStarted := stepConductor unchargedRestored.state
  (.inboxEvent (.start 1 20 .explicit) false none none)
private def unchargedInvoked := stepConductor unchargedStarted.state
  (.inboxEvent (.invoked 20) false none none)
private def unchargedQueued := stepConductor unchargedInvoked.state
  (.queueArrival interruptTrigger (fixturePayload 90) false)
private def unchargedHeld := stepConductor unchargedQueued.state (.interruptBegin 1 20 1 90)
private def unchargedConfirmed := stepConductor unchargedHeld.state (.interruptConfirmed 1 20 1 90)
#guard unchargedStarted.state.lease.isSome && unchargedHeld.state.lease.isSome
#guard (unchargedHeld.state.inbox.batches.find? (·.id == 1)).any fun b =>
  b.attempt.any (fun a => a.id == 20 && a.origin == .explicit && a.invoked)
#guard chargedUnits unchargedHeld.state 1 == chargedUnits interruptHeld.state 1
#guard chargedUnits unchargedConfirmed.state 1 == 3
#guard unchargedConfirmed.state.inbox.charges == unchargedHeld.state.inbox.charges
#guard unchargedConfirmed.state.inbox.gates.contains ⟨1, .budget⟩
#guard unchargedConfirmed.inboxEffects.map (·.kind) == ["interrupted", "persistAck"]
#guard unchargedConfirmed.state.history.interruptions == [(1, 20, 1)]
#guard unchargedConfirmed.state.lease.isNone && !unchargedConfirmed.state.hold.enabled
#guard (stepConductor unchargedConfirmed.state (.interruptConfirmed 1 20 1 90)).state.inbox ==
  unchargedConfirmed.state.inbox

/- 注入 gate ではない下部有限入力列。restore count 3 は budget gate を作り、durable の
   明示 reconnect reset はそれを recovery 停止に分離する。1→0 の訂正では復旧停止を保つ。
   runtime 到達性・因果確認の実供給は別であり、この列だけでは証明しない。 -/
private def retainedRestored := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 80, payload := fixturePayload 80 }, true⟩]
    [(⟨8, [80], 3, .unknown, true⟩, none)] [] false)
private def retainedExplicit := stepConductor retainedRestored.state
  (.inboxEvent (.start 8 44 .explicit) false none none)
private def retainedExplicitInvoked := stepConductor retainedExplicit.state
  (.inboxEvent (.invoked 44) false none none)
private def retainedFailed := stepConductor retainedExplicitInvoked.state
  (.inboxEvent (.result 44 .explicitFailure) false none none)
private def retainedReconnect := stepConductor retainedFailed.state
  (.batchReconnectRequested 45 8 44 1 true)
private def retainedConnected := stepConductor retainedReconnect.state (.reconnectResult 45 true)
private def retainedStarted := stepConductor retainedConnected.state (.batchSendRequested 8 46)
private def retainedInvoked := stepConductor retainedStarted.state (.sendStarted 46 (fixturePayload 80))
private def retainedQueued := stepConductor retainedInvoked.state
  (.queueArrival interruptTrigger (fixturePayload 90) false)
private def retainedHeld := stepConductor retainedQueued.state (.interruptBegin 8 46 2 90)
private def retainedConfirmed := stepConductor retainedHeld.state (.interruptConfirmed 8 46 2 90)
#guard chargedUnits retainedRestored.state 8 == 3
#guard retainedRestored.state.inbox.gates == [⟨8, .budget⟩]
#guard chargedUnits retainedFailed.state 8 == 3
#guard retainedFailed.state.inbox.gates == [⟨8, .budget⟩]
#guard chargedUnits retainedConnected.state 8 == 0
#guard InboxBudget.budgetLookup retainedConnected.state.inbox.generations 8 == 2
#guard retainedConnected.state.inbox.gates == [⟨8, .recovery⟩]
#guard !(retainedConnected.state.inbox.gates.contains ⟨8, .ack⟩)
#guard retainedStarted.state.lease.isSome && retainedHeld.state.lease.isSome
#guard chargedUnits retainedInvoked.state 8 == 1
#guard retainedInvoked.state.inbox.gates == [⟨8, .recovery⟩]
#guard retainedInvoked.state.inbox.charges.any (fun c =>
  c.batch == 8 && c.attempt == 46 && c.generation == 2 && !c.excluded && !c.notified)
#guard chargedUnits retainedHeld.state 8 == 1
#guard retainedHeld.state.inbox.gates.contains ⟨8, .recovery⟩
#guard chargedUnits retainedConfirmed.state 8 == 0
#guard retainedConfirmed.state.inbox.gates == [⟨8, .recovery⟩, ⟨8, .ack⟩]
#guard retainedConfirmed.inboxEffects.map (·.kind) == ["interrupted", "persistAck"]
#guard retainedConfirmed.state.lease.isNone && !retainedConfirmed.state.hold.enabled
#guard retainedConfirmed.state.pendingCancel.isNone
#guard !(canDispatch retainedConfirmed.state)
/- 対象限定復旧停止と ack 待ちは、保存確定まで両方を保つ。 -/
private def retainedAckFailed := stepConductor retainedConfirmed.state (.inboxEvent (.ackResult 8 false) false none none)
private def retainedAckSaved := stepConductor retainedAckFailed.state (.inboxEvent (.ackResult 8 true) false none none)
#guard retainedAckFailed.state.inbox.gates == [⟨8, .recovery⟩, ⟨8, .ack⟩]
#guard retainedAckFailed.inboxEffects.map (·.kind) == ["retryAck", "notify"]
#guard (stepConductor retainedAckFailed.state (.dispatchCommit 40 0 true none)).dispatchSelection.isNone
#guard (stepConductor retainedAckFailed.state (.batchSendRequested 8 47)).actions.isEmpty
#guard retainedAckSaved.state.inbox.gates.isEmpty
#guard retainedAckSaved.state.inbox.items.isEmpty
#guard retainedAckSaved.state.history.interruptions == [(8, 46, 2)]

/- 閾値跨ぎの訂正は予算停止だけを解除し、同対象 recovery と他の停止を保つ。
   ここは条件を切り分けるための注入状態であり、runtime 到達性を示さない。 -/
private def bothHeld := { interruptHeld.state with inbox := { interruptHeld.state.inbox with
  gates := interruptHeld.state.inbox.gates ++
    [(⟨1, .recovery⟩ : InboxBudget.Gate Nat), (⟨4, .ack⟩ : InboxBudget.Gate Nat)] } }
private def bothConfirmed := stepConductor bothHeld (.interruptConfirmed 1 20 1 90)
#guard chargedUnits bothConfirmed.state 1 == 2
#guard !(bothConfirmed.state.inbox.gates.contains ⟨1, .budget⟩)
#guard bothConfirmed.state.inbox.gates.contains ⟨1, .recovery⟩
#guard bothConfirmed.state.inbox.gates.contains ⟨2, .size⟩
#guard bothConfirmed.state.inbox.gates.contains ⟨4, .ack⟩
#guard !bothConfirmed.state.hold.enabled && bothConfirmed.state.pendingCancel.isNone
#guard bothConfirmed.inboxEffects.any (fun e => e.kind == "correctRetryExhausted")

/- 閾値未満の人工的な stale budget gate も 1→0 という訂正だけでは解除しない。
   正規 reset が作る停止は recovery であり、この人工 gate を正当化しない。 -/
private def staleBudgetHeld := { retainedHeld.state with inbox := { retainedHeld.state.inbox with
  gates := retainedHeld.state.inbox.gates ++ [(⟨8, .budget⟩ : InboxBudget.Gate Nat)] } }
private def staleBudgetConfirmed := stepConductor staleBudgetHeld (.interruptConfirmed 8 46 2 90)
#guard chargedUnits staleBudgetConfirmed.state 8 == 0
#guard staleBudgetConfirmed.state.inbox.gates.contains ⟨8, .budget⟩
#guard staleBudgetConfirmed.state.inbox.gates.contains ⟨8, .recovery⟩
#guard staleBudgetConfirmed.inboxEffects.map (·.kind) == ["interrupted", "persistAck"]

/- reset 前からの他 gate と hold は保持する。別 gate があれば対象再送も許さない。 -/
private def retainedOtherInbox := { retainedReconnect.state.inbox with
  gates := retainedReconnect.state.inbox.gates ++
    [(⟨9, .size⟩ : InboxBudget.Gate Nat), (⟨10, .ack⟩ : InboxBudget.Gate Nat)] }
private def retainedOther := { retainedReconnect.state with
  inbox := retainedOtherInbox
  hold := { retainedReconnect.state.hold with enabled := true } }
private def retainedOtherReset := stepConductor retainedOther (.reconnectResult 45 true)
#guard retainedOtherReset.state.inbox.gates.contains ⟨8, .recovery⟩
#guard !(retainedOtherReset.state.inbox.gates.contains ⟨8, .budget⟩)
#guard retainedOtherReset.state.inbox.gates.contains ⟨9, .size⟩
#guard retainedOtherReset.state.inbox.gates.contains ⟨10, .ack⟩
#guard retainedOtherReset.state.hold.enabled
#guard (stepConductor retainedOtherReset.state (.batchSendRequested 8 46)).actions.isEmpty

/- 以下は既存 owner の受理情報から上部根拠を作る局所的な候補で、実行層の配線ではない。
   durable key に限定する部分射影であり、他 workflow との ID 対応は別途必要。 -/
open Ensemble.Flow.DispatchRecovery

/-- durable gate の理由だけを上部に写す有限例。全 View の射影ではない。 -/
private def projectGate (g : InboxBudget.Gate Nat) : Option Ensemble.Flow.DispatchRecovery.Gate :=
  if g.batch.scope != .durable then none else
  match g.reason with
  | .budget => some (.budget g.batch.id)
  | .recovery => some (.recoveryExclusive g.batch.id)
  | .ack => some (.ack g.batch.id)
  | .size => none

#guard retainedRestored.state.inbox.gates.filterMap projectGate == [.budget 8]
#guard retainedConnected.state.inbox.gates.filterMap projectGate == [.recoveryExclusive 8]
#guard retainedConfirmed.state.inbox.gates.filterMap projectGate == [.recoveryExclusive 8, .ack 8]

private def ownerEvidence (s : ConductorState Nat fixtureAssumption)
    (batch : InboxBudget.BatchKey Nat) (attempt generation : Nat) : Option ChargeEvidence :=
  let view := s.inbox.view s.hold.enabled
  let receipt := InboxBudget.stepDetailed s.inboxLimit view (.interruptConfirmed batch attempt generation)
  match receipt.accepted with
  | some (.interruptConfirmed b a gen) =>
    if batch.scope != .durable then none else
    if a.invoked && a.origin != .explicit then
      match view.charges.filter (fun c => c.batch == batch && c.attempt == attempt && c.generation == gen) with
      | [charge] => some ⟨b.id.id, a.id, gen, .charged, s.inboxLimit.val, charge.notified⟩
      | _ => none
    else some ⟨b.id.id, a.id, gen, .uncharged, s.inboxLimit.val, false⟩
  | _ => none

/- 受理分岐に依存するため、単に caller が選んだ分類を受ける検査ではない。
   外側 Send の lease / trigger / 因果の検査は別である。 -/
#guard (ownerEvidence interruptHeld.state 1 20 1).map (·.status) == some .charged
#guard (ownerEvidence interruptHeld.state 1 20 1).map (·.notified) == some true
#guard (ownerEvidence unchargedHeld.state 1 20 1).map (·.status) == some .uncharged
#guard (ownerEvidence unchargedHeld.state 1 20 1).map (·.status) != some .charged
#guard (ownerEvidence verticalLeased 21 31 1).map (·.status) == some .uncharged
#guard (ownerEvidence interruptHeld.state 2 20 1).isNone
#guard (ownerEvidence interruptHeld.state 1 21 1).isNone
#guard (ownerEvidence interruptHeld.state 1 20 2).isNone
#guard (ownerEvidence interruptCorrected.state 1 20 1).isNone
private def duplicatedCharge := { interruptHeld.state with inbox := { interruptHeld.state.inbox with
  charges := interruptHeld.state.inbox.charges ++ interruptHeld.state.inbox.charges.filter
    (fun (c : InboxBudget.Charge Nat) => c.batch == 1 && c.attempt == 20 && c.generation == 1) } }
private def zeroCharge := { interruptHeld.state with inbox := { interruptHeld.state.inbox with
  budget := InboxBudget.budgetSet interruptHeld.state.inbox.budget 1 0 } }
#guard (ownerEvidence duplicatedCharge 1 20 1).isNone
#guard (ownerEvidence zeroCharge 1 20 1).isNone
#guard (ownerEvidence interruptLaterGeneration 1 20 1).isNone
#guard (stepConductor interruptHeld.state (.interruptConfirmed 2 20 1 90)).state.inbox == interruptHeld.state.inbox
#guard (stepConductor interruptHeld.state (.interruptConfirmed 1 21 1 90)).state.inbox == interruptHeld.state.inbox
#guard (stepConductor interruptHeld.state (.interruptConfirmed 1 20 2 90)).state.inbox == interruptHeld.state.inbox

/- 訂正後は除外済み記録が残り、同じ owner 局所操作の再実行も 2→2。
   二回目の確認は Send / inbox とも受理しないため、corrected event を発行する経路ではない。 -/
private def repeatedExclusion := InboxBudget.excludeInterruptedCharge 3
  (interruptCorrected.state.inbox.view true) 1 20
#guard InboxBudget.budgetLookup repeatedExclusion.1.budget 1 == 2
#guard repeatedExclusion.1 == interruptCorrected.state.inbox.view true
#guard repeatedExclusion.2.isEmpty
#guard interruptCorrected.state.inbox.charges.any (fun c =>
  c.batch == 1 && c.attempt == 20 && c.generation == 1 && c.excluded)

/-- 訂正後の読み取り分類。新しい確認 event の受理や再発行を意味しない。 -/
private def ownerCorrectedEvidence (s : ConductorState Nat fixtureAssumption)
    (batch : InboxBudget.BatchKey Nat) (attempt generation : Nat) : Option ChargeEvidence := do
  let b ← InboxBudget.findBatch (s.inbox.view s.hold.enabled) batch
  if batch.scope != .durable || b.phase != .acknowledging ||
      !s.history.interruptions.contains (batch, attempt, generation) ||
      InboxBudget.budgetLookup s.inbox.generations batch != generation then none
  else match s.inbox.charges.filter (fun c => c.batch == batch && c.attempt == attempt && c.generation == generation) with
    | [charge] => if charge.excluded then
        some ⟨batch.id, attempt, generation, .corrected, s.inboxLimit.val, charge.notified⟩ else none
    | _ => none

#guard (ownerCorrectedEvidence interruptCorrected.state 1 20 1).map (·.status) == some .corrected
#guard (ownerCorrectedEvidence unchargedConfirmed.state 1 20 1).isNone
#guard (ownerCorrectedEvidence interruptCorrected.state 2 20 1).isNone
#guard (ownerCorrectedEvidence interruptCorrected.state 1 21 1).isNone
#guard (ownerCorrectedEvidence interruptCorrected.state 1 20 2).isNone

private def upperEmpty : View := ⟨[], none, false, none, [], [], [], none, [], [], [], [], [], [], [], [], .unknown⟩
private def upperBefore : View := { upperEmpty with
  budget := [(1, 3), (3, 1)], gates := [.budget 1, .other 2, .ack 4, .budget 3] }
private def upperAfter : View := { upperBefore with
  budget := [(1, 2), (3, 1)], gates := [.other 2, .ack 4, .budget 3],
  observations := [.retryCorrectionRequested 1 20 1] }
private def upperAbove : View := { upperBefore with budget := [(1, 4), (3, 1)] }
private def upperAboveAfter : View := { upperAbove with budget := [(1, 3), (3, 1)] }

/- 下部 owner の入力例から生成した根拠を、独立の上部局所条件に渡す。
   これは同一値に関する有限比較であり、全 View 射影ではない。 -/
#guard (ownerEvidence interruptHeld.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperBefore upperAfter 1 20 ev)) == some true
#guard (ownerEvidence interruptHeld.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperBefore upperAfter 1 21 ev)) == some false
#guard (ownerEvidence unchargedHeld.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperBefore upperBefore 1 20 ev)) == some true
#guard (ownerEvidence interruptHeld.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperAbove upperAboveAfter 1 20 ev)) == some true
#guard (ownerEvidence interruptHeld.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperBefore { upperAfter with observations := [] } 1 20 ev)) == some false
#guard (ownerEvidence interruptHeld.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperAbove { upperAboveAfter with gates := [] } 1 20 ev)) == some false
#guard (ownerCorrectedEvidence interruptCorrected.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperAfter upperAfter 1 20 ev)) == some true
#guard (ownerCorrectedEvidence interruptCorrected.state 1 20 1).map
  (fun ev => decide (InterruptBudgetCorrection upperAfter { upperAfter with budget := [(1, 1), (3, 1)] } 1 20 ev)) == some false

/- この単純 gate 射影では、下部の 1→0 は上部の閾値跨ぎ根拠にならない。
   durable の復旧停止を別理由としてどう射影するかは未接続。 -/
private def upperRetainedBefore : View := { upperEmpty with budget := [(8, 1)], gates := [.budget 8] }
private def upperRetainedAfter : View := { upperRetainedBefore with budget := [(8, 0)] }
#guard (ownerEvidence retainedHeld.state 8 46 2).map (·.status) == some .charged
#guard (ownerEvidence retainedHeld.state 8 46 2).map (·.notified) == some false
#guard (ownerEvidence retainedHeld.state 8 46 2).map
  (fun ev => decide (InterruptBudgetCorrection upperRetainedBefore upperRetainedAfter 8 46 ev)) == some true
#guard (ownerEvidence retainedHeld.state 8 46 2).map
  (fun ev => decide (InterruptBudgetCorrection upperRetainedBefore { upperRetainedAfter with gates := [] } 8 46 ev)) == some false

/- normal explicit resend: 人工入力の内側受理情報を使った局所比較。外側 lease・因果の照合、
   全 gate の射影や runtime 到達性は別である。別 workflow の key は同一視しない。 -/
private def normalKey : InboxBudget.BatchKey Nat := ⟨.normal, 1⟩
private def normalExplicit : InboxBudget.State Nat := {
  items := [⟨10, true⟩]
  batches := [{ id := normalKey, items := [10], exempt := true, phase := .sending, attempt := some ⟨20, .explicit, true, some 1⟩ }]
  budget := [(normalKey, 3)]
  generations := [(normalKey, 1)]
  gates := [⟨normalKey, .budget⟩, ⟨normalKey, .size⟩, ⟨2, .budget⟩] }
private def normalExplicitReceipt := InboxBudget.stepDetailed ⟨3, by decide⟩ normalExplicit
  (.interruptConfirmed normalKey 20 1)
#guard match normalExplicitReceipt.accepted with
  | some (.interruptConfirmed b a 1) => b.id == normalKey && a.origin == .explicit && a.invoked
  | _ => false
#guard normalExplicitReceipt.state.budget == normalExplicit.budget
#guard normalExplicitReceipt.state.charges == normalExplicit.charges
#guard normalExplicitReceipt.state.gates == [⟨normalKey, .size⟩, ⟨2, .budget⟩]
#guard normalExplicitReceipt.effects.map (·.kind) == ["interrupted"]
private def normalUpperBefore : View := { upperEmpty with budget := [(1, 3)], gates := [.budget 1, .other 2] }
private def normalUpperAfter : View := { normalUpperBefore with gates := [.other 2] }
private def normalExplicitEvidence : Option ChargeEvidence :=
  match normalExplicitReceipt.accepted with
  | some (.interruptConfirmed b a gen) =>
    if b.id == normalKey && a.origin == .explicit then some ⟨b.id.id, a.id, gen, .uncharged, 3, false⟩
    else none
  | _ => none
#guard normalExplicitEvidence.map (fun ev => decide
  (InterruptBudgetCorrection normalUpperBefore normalUpperAfter 1 20 ev true)) == some true
#guard normalExplicitEvidence.map (fun ev => decide
  (InterruptBudgetCorrection normalUpperBefore normalUpperAfter 1 20 ev)) == some false
#guard (InboxBudget.stepDetailed ⟨3, by decide⟩ normalExplicit
  (.interruptConfirmed normalKey 20 2)).state == normalExplicit

end Ensemble.Bridges.DispatchRecoveryBudgetChecks
