import «core».src.conductor.«transition-core».formal.Send

/-!
# 正規 inbox gate の固定経路

size / ack / discard は正規 inbox event のみを使う。入力された preflight や
persistence の結果は外部から与えられ、実際の I/O の成功を証明しない。
旧 gate trace や一般 TS / Lean 同値の代替ではない。
-/
namespace ConductorTransitionContract.GateTraceChecks

open ConductorTransitionContract

/-- 正規 inbox に受理する具体的な item。payload の内容は検査しない。 -/
private def pending : InboxPending Nat Unit (fun _ => True) :=
  ⟨⟨8, ⟨(), True.intro⟩⟩, true⟩

private def otherPending : InboxPending Nat Unit (fun _ => True) :=
  ⟨⟨9, ⟨(), True.intro⟩⟩, true⟩

private def seed : ConductorState Unit (fun _ => True) Nat :=
  { lease := none, agentAvailable := true, attentionAttempt := none }
private def accepted := (stepConductor seed (.inboxAccept pending)).state
private def firstCommitted := (stepConductor accepted (.inboxAcceptResult 8 true)).state
private def otherAccepted := (stepConductor firstCommitted (.inboxAccept otherPending)).state
private def committed := (stepConductor otherAccepted (.inboxAcceptResult 9 true)).state
private def selected := (stepConductor committed
  (.inboxEvent (.select 21 [8]) false none none)).state
private def oversized := (stepConductor selected
  (.inboxEvent (.sizeResult 21 false) false none none)).state
private def discard := stepConductor oversized
  (.inboxEvent (.discard 21 .size) false none none)
private def failedDiscard := stepConductor discard.state
  (.inboxEvent (.discardResult 21 .size false) false none none)
private def retryDiscard := stepConductor failedDiscard.state
  (.inboxEvent (.discard 21 .size) false none none)
private def discarded := stepConductor retryDiscard.state
  (.inboxEvent (.discardResult 21 .size true) false none none)

#guard committed.inbox.items.map (·.id) == [8, 9]
#guard selected.inbox.batches.map (·.items) == [[8]]
#guard selected.inbox.batches.map (·.phase) == [.checking]
#guard oversized.inbox.batches.map (·.phase) == [.oversized]
#guard oversized.inbox.gates == [⟨21, .size⟩]
#guard discard.inboxEffects.map (·.kind) == ["persistDiscard"]
#guard discard.inboxEffects.map (·.items) == [[8]]
#guard discard.state.inbox.discard == some ⟨21, .size⟩
#guard failedDiscard.inboxEffects.map (·.kind) == ["notify"]
#guard failedDiscard.state.inbox.discard.isNone && failedDiscard.state.inbox.gates == [⟨21, .size⟩]
#guard retryDiscard.inboxEffects.map (·.items) == [[8]]
#guard discarded.inboxEffects.map (·.items) == [[8]]
#guard discarded.state.inbox.batches.isEmpty && discarded.state.inbox.items.map (·.id) == [9]
#guard discarded.state.inbox.gates.isEmpty && discarded.state.inboxDiscarded == [8]
#guard (stepConductor selected
  (.inboxEvent (.sizeResult 99 false) false none none)).state.inbox == selected.inbox
#guard (stepConductor oversized
  (.inboxEvent (.discard 99 .size) false none none)).state.inbox.discard.isNone
#guard (stepConductor discard.state
  (.inboxEvent (.discard 21 .size) false none none)).inboxEffects.isEmpty
#guard (stepConductor discard.state
  (.inboxEvent (.discardResult 21 .budget true) false none none)).state.inbox.discard ==
    some ⟨21, .size⟩

/-- 別の正規経路では実際に選択した batch を preflight 成功後に開始する。 -/
private def ready := (stepConductor selected
  (.inboxEvent (.sizeResult 21 true) false none none)).state
private def leased := (stepConductor ready
  (.inboxEvent (.start 21 31 .initial) false none none)).state
private def invoked := (stepConductor leased
  (.inboxEvent (.invoked 31) false none none)).state
private def completed := (stepConductor invoked
  (.inboxEvent (.result 31 .finished) false none none)).state
private def retryAck := stepConductor completed
  (.inboxEvent (.ackResult 21 false) false none none)
private def committedAck := stepConductor retryAck.state
  (.inboxEvent (.ackResult 21 true) false none none)

#guard (stepConductor ready
  (.inboxEvent (.sizeResult 21 false) false none none)).state.inbox == ready.inbox
#guard (stepConductor selected
  (.inboxEvent (.ackResult 21 true) false none none)).state.inbox == selected.inbox
#guard completed.inbox.batches.map (·.phase) == [.acknowledging]
#guard retryAck.inboxEffects.map (·.kind) == ["retryAck", "notify"]
#guard retryAck.state.inbox.gates == [⟨21, .ack⟩]
#guard committedAck.state.inbox.gates.isEmpty && committedAck.state.inbox.batches.isEmpty
#guard committedAck.state.inbox.items.map (·.id) == [9]

end ConductorTransitionContract.GateTraceChecks
