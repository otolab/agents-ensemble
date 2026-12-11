import «core».src.conductor.«transition-core».formal.TypedRestore

/-! inq-5 の限定 interrupted snapshot を用いる有限例。runtime の保存・検証・配線ではない。 -/
namespace Ensemble.Bridges.TypedRestoreChecks
open ConductorTransitionContract ConductorTransitionContract.TypedRestore

private def keyA : Key := ⟨.durable, 1⟩
private def keyB : Key := ⟨.normal, 2⟩
private def event (id : Nat) : Selection.Event Nat := { id := id, kind := .workerCompleted }
private def a : InboxEntry := {
  key := keyA, workflow := .issue, members := [10, 11], selectedMembers := some [event 10, event 11],
  exempt := false, lastAttempt := some (some 19), recovery := some true,
  interrupted := ⟨20, .recovery, true, some 1⟩, generation := 1, units := 2,
  charges := [⟨keyA, 20, 1, true, true⟩] }
private def b : InboxEntry := {
  key := keyB, workflow := .issue, members := [12], selectedMembers := some [event 12],
  exempt := false, lastAttempt := some none, recovery := some false,
  interrupted := ⟨21, .explicit, true, some 2⟩, generation := 2, units := 1,
  charges := [] }
private def history : HistoryInput := {
  attempts := [{ id := 19, batch := .known keyA, members := .known [10, 11], origin := .known .initial },
    { id := 20, batch := .known keyA, members := .known [10, 11], origin := .known .recovery },
    { id := 21, batch := .known keyB, members := .known [12], origin := .known .explicit }],
  results := [⟨19, some 0, .inbox .failed⟩], interruptions := [(keyA, 20, 1), (keyB, 21, 2)],
  seen := [19, 20, 21, 17] }
private def hold : HoldInput := {
  enabled := true, queue := [{ id := 90, kind := .operatorInput }, { id := 91, kind := .operatorInput }],
  held := [{ id := 92, kind := .worker }], autonomousTurns := 3, batchState := {} }
private def order : OrderInput := {
  interruptOrder := [⟨keyA, 20, 1, 90, .parked, false⟩, ⟨keyB, 21, 2, 91, .parked, false⟩],
  heldBatches := [keyA], readyBatches := [keyB], barriers := [(keyA, 90), (keyB, 91)] }
private def input : Input := {
  snapshot := 100, revision := 5, validated := true,
  items := some [⟨10, false⟩, ⟨11, false⟩], batches := some [a, b], gates := some [⟨keyB, .budget⟩],
  seenAttempts := some [19, 20, 21, 17], history := some history, hold := some hold, order := some order,
  contents := some [⟨10, 1010⟩, ⟨11, 1011⟩, ⟨12, 1012⟩, ⟨90, 1090⟩, ⟨91, 1091⟩, ⟨92, 1092⟩] }
private def initial : Coordinator := ⟨some ⟨[], 4, [(keyA, 1), (keyB, 2)]⟩, none⟩
private def restored := prepare initial input
#guard restored.installed.isSome
#guard !mayResume initial true && !mayResume restored false && mayResume restored true
#guard restored.installed.any fun o =>
  o.inbox.batches.map (·.id) == [keyA, keyB] && o.inbox.batches.map (·.items) == [[10, 11], [12]] &&
  o.inbox.batches.all (fun batch => batch.phase == .interrupted && batch.attempt.isNone) &&
  o.inbox.batches.map (·.lastAttempt) == [some 19, none] && o.inbox.batches.map (·.recovery) == [true, false] &&
  o.inbox.budget == [(keyA, 2), (keyB, 1)] && o.inbox.generations == [(keyA, 1), (keyB, 2)] &&
  o.inbox.charges == [⟨keyA, 20, 1, true, true⟩] && o.inbox.gates == [⟨keyB, .budget⟩] &&
  o.inbox.seenAttempts == [19, 20, 21, 17]
#guard restored.installed.any fun o =>
  o.history.attempts.map (·.id) == [19, 20, 21] && o.history.results.map (·.id) == [19] &&
  o.history.interruptions == [(keyA, 20, 1), (keyB, 21, 2)] && o.history.seen == [19, 20, 21, 17] &&
  o.hold.enabled && o.hold.queue.map (·.id) == [90, 91] && o.hold.held.map (·.id) == [92] &&
  o.interruptOrder.map (·.batch) == [keyA, keyB] && o.heldBatches == [keyA] && o.readyBatches == [keyB] &&
  o.barriers == [(keyA, 90), (keyB, 91)] && o.workflows == [(keyA, .issue), (keyB, .issue)] &&
  o.contents.map (·.reference) == [1010, 1011, 1012, 1090, 1091, 1092]
#guard (prepare restored input).freshness == restored.freshness
private def afterRestart : Coordinator := ⟨restored.freshness, none⟩
#guard (prepare afterRestart { input with revision := 6 }).installed.isNone
#guard (prepare initial { input with revision := 4 }).installed.isNone
#guard (prepare { initial with freshness := some ⟨[], 4, [(keyA, 2), (keyB, 2)]⟩ } input).installed.isNone
#guard (prepare { initial with freshness := none } input).installed.isNone
#guard (prepare initial { input with validated := false }).installed.isNone
#guard (prepare initial { input with history := none }).installed.isNone
#guard (prepare initial { input with seenAttempts := none }).installed.isNone
#guard (prepare initial { input with order := none }).installed.isNone
#guard (prepare initial { input with contents := none }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with selectedMembers := none }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with lastAttempt := none }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with recovery := none }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with charges := [] }, b] }).installed.isNone
#guard (prepare initial { input with history := some { history with results := [⟨19, some 1, .inbox .failed⟩] } }).installed.isNone
#guard (prepare initial { input with contents := some [] }).installed.isNone
#guard (prepare initial { input with order := some { order with heldBatches := [keyA, keyB] } }).installed.isNone
#guard (prepare initial { input with items := some [⟨10, false⟩, ⟨11, false⟩, ⟨12, false⟩] }).installed.isNone
private def releasedHold := { hold with enabled := false }
private def releasedOrder := { order with heldBatches := [], readyBatches := [keyA, keyB] }
private def releasedInput := { input with hold := some releasedHold, order := some releasedOrder }
#guard (prepare initial releasedInput).installed.any fun o =>
  !o.hold.enabled && o.heldBatches.isEmpty && o.readyBatches == [keyA, keyB] &&
  o.barriers == [(keyA, 90), (keyB, 91)]
#guard (prepare initial { releasedInput with order := some { releasedOrder with readyBatches := [keyB, keyA] } }).installed.isNone

/- some [] は未知ではない。全 owner が空と確認された範囲だけ組み立てる。 -/
private def emptyInput : Input := {
  snapshot := 101, revision := 6, validated := true, items := some [], batches := some [], gates := some [],
  seenAttempts := some [], history := some ⟨[], [], [], []⟩, hold := some ⟨false, [], [], 0, {}⟩,
  order := some ⟨[], [], [], []⟩, contents := some [] }
#guard (prepare initial emptyInput).installed.isSome
#guard (prepare initial { emptyInput with contents := none }).installed.isNone

end Ensemble.Bridges.TypedRestoreChecks
