import «core».src.conductor.«transition-core».formal.Send

/-! 固定入力の局所検査。runtime 到達性や一般 refinement ではない。 -/
namespace ConductorTransitionContract.HistoryChecks
open ConductorTransitionContract
abbrev S := ConductorState Unit (fun _ => True) Nat

def ready : S := { lease := none, agentStatus := .unknown, stops := [],
                   inbox := { items := [⟨5, false⟩] } }
def selected := stepConductor ready (.inboxEvent (.select 7 [5]) false none none)
def sized := stepConductor selected.state (.inboxEvent (.sizeResult 7 true) false none none)
def started := stepConductor sized.state (.inboxEvent (.start 7 11 .initial) false none none)
def unknown := stepConductor started.state (.inboxEvent (.result 11 .unknown) false none none)
#guard selected.state.history.selected == [(7, [5])]
#guard started.state.history.seen == [11]
#guard (started.state.history.attempts[0]?).any fun a =>
  a.leaseAccepted && !a.invocationObserved && a.members == .known [5] &&
    a.kinds == .unknown && a.source == .unknown
#guard started.state.history.results.isEmpty
#guard unknown.inboxEffects.isEmpty
#guard (unknown.state.history.attempts[0]?).any fun a => !a.invocationObserved
#guard unknown.state.history.results == [⟨11, some 0, .inbox .unknown⟩]
#guard unknown.state.lastResult == some (11, .unknown)

/- 不整合な人工履歴を与えても、異なる membership の要求と結果を結合しない。 -/
def inconsistent : S := { started.state with history := { started.state.history with
  attempts := [{ id := 11, batch := .known 7, members := .known [999],
                 origin := .known .initial, leaseAccepted := true }] } }
def partialResult := stepConductor inconsistent (.inboxEvent (.result 11 .unknown) false none none)
#guard partialResult.state.history.attempts.length == 2
#guard (partialResult.state.history.attempts[1]?).any fun a =>
  !a.leaseAccepted && !a.invocationObserved && a.members == .known [5]
#guard partialResult.state.history.results == [⟨11, some 1, .inbox .unknown⟩]

def blocked : S := { ready with agentStatus := .failed }
def rejectedOuter := stepConductor blocked (.inboxEvent (.select 7 [5]) false none none)
def rejectedInner := stepConductor ready (.inboxEvent (.start 7 11 .initial) false none none)
def rejectedLease := stepConductor started.state (.inboxEvent (.result 12 .unknown) false none none)
#guard rejectedOuter.state.history == blocked.history
#guard rejectedInner.state.history == ready.history
#guard rejectedLease.state.history == started.state.history
#guard (stepConductor { ready with shutdownMode := some .close }
  (.inboxEvent (.select 7 [5]) false none none)).state.history == ready.history
#guard (stepConductorWithBlocked ready true
  (.inboxEvent (.select 7 [5]) false none none)).state.history == ready.history
#guard (stepConductor { sized.state with lease := some (.reconnect 33) }
  (.inboxEvent (.start 7 11 .initial) false none none)).state.history == sized.state.history

def invoked := stepConductor started.state (.inboxEvent (.invoked 11) false none none)
def finished := stepConductor invoked.state (.inboxEvent (.result 11 .finished) false none none)
def acknowledged := stepConductor finished.state (.inboxEvent (.ackResult 7 true) false none none)
#guard (invoked.state.history.attempts[0]?).any (·.invocationObserved)
#guard finished.state.history.results == [⟨11, some 0, .inbox .finished⟩]
#guard finished.state.lastResult == some (11, .completed)
#guard finished.state.history.ackResults.isEmpty
#guard acknowledged.inboxEffects.isEmpty
#guard acknowledged.state.history.ackResults == [(7, [5], true)]
#guard (stepConductor finished.state (.inboxEvent (.ackResult 7 false) false none none)).state.history.ackResults == [(7, [5], false)]
#guard (stepConductor finished.state (.inboxEvent (.ackResult 99 true) false none none)).state.history == finished.state.history

def empty : S := { lease := none, agentStatus := .unknown, stops := [] }
def restored := stepConductor empty (.inboxRestore [] [] [] false)
#guard restored.inboxEffects.isEmpty && restored.state.inbox == empty.inbox
#guard restored.state.history.restored.isSome
#guard (stepConductor empty (.inboxRestore []
  [(⟨7, [], 0, .unknown, true⟩, none), (⟨7, [], 0, .unknown, true⟩, none)] [] false)).state.history == empty.history

def oversized := stepConductor selected.state (.inboxEvent (.sizeResult 7 false) false none none)
def discardRequested := stepConductor oversized.state (.inboxEvent (.discard 7 .size) false none none)
def discardFailed := stepConductor discardRequested.state (.inboxEvent (.discardResult 7 .size false) false none none)
def discardRetry := stepConductor discardFailed.state (.inboxEvent (.discard 7 .size) false none none)
def discardDone := stepConductor discardRetry.state (.inboxEvent (.discardResult 7 .size true) false none none)
#guard discardRequested.state.history.discardRequests == [(7, [5], .size)]
#guard discardRequested.state.history.discardResults.isEmpty
#guard discardFailed.state.history.discardResults == [(7, [5], .size, false)]
#guard discardDone.state.history.discardResults == [(7, [5], .size, false), (7, [5], .size, true)]
#guard (stepConductor discardRequested.state (.inboxEvent (.discardResult 7 .budget true) false none none)).state.history == discardRequested.state.history

def transient := stepConductor started.state (.inboxEvent (.preTransient 11) false none none)
def reused := stepConductor transient.state (.inboxEvent (.start 7 11 .initial) false none none)
-- inbox では過去に受理した attempt ID を再利用せず、古い結果との混同を防ぐ。
#guard reused.state.history.seen == [11] && reused.state.history.attempts.length == 1
#guard reused.state.lease.isNone && reused.inboxEffects.isEmpty

def reconnect := stepConductor ready (.reconnectRequested 12)
def reconnectDone := stepConductor reconnect.state (.reconnectResult 12 true)
#guard reconnectDone.state.history.seen == [12]
#guard reconnectDone.state.history.reconnects == [{ id := 12, requestAccepted := true, result := .known true }]
#guard (stepConductor reconnect.state (.reconnectResult 13 true)).state.history == reconnect.state.history
#guard (stepConductor reconnect.state (.reconnectRequested 13)).state.history == reconnect.state.history
#guard (stepConductor { ready with shutdownMode := some .close } (.reconnectRequested 12)).state.history == ready.history
#guard (stepConductor reconnectDone.state (.reconnectRequested 12)).state.history.reconnects.length == 1
#guard (stepConductor reconnectDone.state (.reconnectRequested 12)).state.history.seen == [12]
#guard (stepConductor ready (.availabilityUpdated false)).state.history.availabilityUpdates.isEmpty

def normal := stepConductor ready (.sendRequested 44 ⟨(), True.intro⟩)
def normalEarly := stepConductor normal.state (.sendResult 44 .unknown false none none)
#guard (normal.state.history.attempts[0]?).any fun a => a.leaseAccepted && !a.invocationObserved && a.members == .unknown && a.source == .unknown
#guard normalEarly.state.history.results == [⟨44, some 0, .normal .unknown⟩]
#guard (normalEarly.state.history.attempts[0]?).any fun a => !a.invocationObserved
#guard normalEarly.state.lastResult == some (44, .unknown)
#guard (stepConductor normal.state (.sendResult 45 .unknown false none none)).state.history == normal.state.history

def normalAgain := stepConductor normalEarly.state (.sendRequested 44 ⟨(), True.intro⟩)
def normalAgainResult := stepConductor normalAgain.state (.sendResult 44 .failed false none none)
#guard normalAgainResult.state.history.seen == [44]
#guard normalAgainResult.state.history.results == [⟨44, some 0, .normal .unknown⟩]
#guard normalAgainResult.state.lastResult == some (44, .unknown)

end ConductorTransitionContract.HistoryChecks
