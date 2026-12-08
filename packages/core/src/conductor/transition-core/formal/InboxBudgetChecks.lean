import «core».src.conductor.«transition-core».formal.InboxBudget

/-! 有限 guard は意図と境界の例であり、凍結 TS や全履歴との同値性を証明しない。 -/
namespace ConductorTransitionContract.InboxBudgetChecks
open ConductorTransitionContract.InboxBudget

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
#guard restored.batches.map (·.units) == [2]
#guard restored.gates == []
#guard (step ⟨2, by decide⟩ fresh (.restore [itemA] [input] false)).1.gates == [⟨1, .budget⟩]
#guard selectEligible fresh 1 [10] && !selectEligible fresh 1 [10, 10]
#guard !selectEligible fresh 1 [99]
#guard selectEligible { fresh with hold := true } 1 [10]
#guard !selectEligible { fresh with hold := true } 1 [11]

-- invoked はそれ自体で gate を作らない。重複や事後 pre-call は変化させない。
#guard invoked.batches.map (·.units) == [3]
#guard invoked.gates == []
#guard step limit invoked (.invoked 20) == (invoked, [])
#guard step limit invoked (.preTransient 20) == (invoked, [])
#guard unknown.batches.map (·.units) == [3]
#guard unknown.gates == [⟨1, .budget⟩]
#guard (step limit invoked (.result 20 .unknown)).2 ==
  [{ kind := "notify", batch := 1, reason := some "retryExhausted" }]
#guard step limit unknown (.result 20 .unknown) == (unknown, [])

-- 未呼出しの failure と unknown を区別する。
#guard (step limit started (.preTransient 20)).1.batches.map (·.units) == [2]
#guard (step limit started (.result 20 .unknown)).1.batches.map (·.units) == [3]
#guard (step limit started (.result 20 .finished)) == (started, [])

-- 選択 / size と、別理由・別 batch が存在する resend の判定。
def selected := (step limit fresh (.select 2 [10])).1
#guard (step limit selected (.sizeResult 2 false)).1.gates == [⟨2, .size⟩]
#guard (step limit selected (.sizeResult 2 false)).1.batches.map (·.units) == [0]
#guard (step limit selected (.sizeResult 2 true)).1.batches.map (·.phase) == [.ready]
#guard (step limit unknown (.start 1 21 .explicit)).2.length == 1
#guard (step limit { unknown with gates := unknown.gates ++ [⟨2, .size⟩] } (.start 1 21 .explicit)).2 == []
def explicit := (step limit unknown (.start 1 21 .explicit)).1
#guard (step limit explicit (.invoked 21)).1.batches.map (·.units) == [3]

-- ack 確定では同一 batch の ack / budget のみを解除し、size と他 batch を保持。
def ackState : State := {
  items := [itemA, itemB]
  batches := [{ id := 1, items := [10], exempt := true, phase := .acknowledging, units := 3 },
              { id := 2, items := [11], exempt := false, phase := .sending, units := 1,
                attempt := some ⟨30, .initial, true⟩ }]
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

end ConductorTransitionContract.InboxBudgetChecks
