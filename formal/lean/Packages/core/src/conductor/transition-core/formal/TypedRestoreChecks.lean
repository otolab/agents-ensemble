import «core».src.conductor.«transition-core».formal.TypedRestore

/-! 確認済み unknown 部分入力の有限例。runtime の保存・検証・配線ではない。 -/
namespace ConductorTransitionContract.TypedRestoreChecks
open ConductorTransitionContract ConductorTransitionContract.TypedRestore

private def keyA : Key := ⟨.durable, 1⟩
private def keyB : Key := ⟨.normal, 2⟩
private def event (id : Nat) : Selection.Event Nat := { id := id, kind := .workerCompleted }
private def a : InboxEntry := {
  key := keyA, workflow := .issue, members := [10, 11], selectedMembers := some [event 10, event 11],
  exempt := false, lastAttempt := some (some 20), recovery := some true,
  generation := 1, units := 2, charges := [⟨keyA, 20, 1, false, false⟩] }
private def b : InboxEntry := {
  key := keyB, workflow := .issue, members := [12], selectedMembers := some [event 12],
  exempt := false, lastAttempt := some (some 21), recovery := some false,
  generation := 2, units := 1, charges := [] }
private def history : HistoryInput := {
  attempts := [{ id := 19, batch := .known keyA, members := .known [10, 11], origin := .known .initial },
    { id := 20, batch := .known keyA, members := .known [10, 11], origin := .known .recovery },
    { id := 21, batch := .known keyB, members := .known [12], origin := .known .explicit }],
  results := [⟨19, some 0, .inbox .failed⟩, ⟨20, some 1, .inbox .unknown⟩,
    ⟨21, some 2, .normal .unknown⟩], seen := [19, 20, 21, 17] }
private def hold : HoldInput := {
  enabled := true, queue := [{ id := 90, kind := .operatorInput }],
  held := [{ id := 92, kind := .worker }], autonomousTurns := 3, batchState := {} }
private def input : Input := {
  snapshot := 100, revision := 5, validated := true,
  items := some [⟨10, false⟩, ⟨11, false⟩], batches := some [a, b], gates := some [⟨keyB, .budget⟩],
  seenAttempts := some [19, 20, 21, 17], history := some history, hold := some hold,
  contents := some [⟨10, 1010⟩, ⟨11, 1011⟩, ⟨12, 1012⟩, ⟨90, 1090⟩, ⟨92, 1092⟩] }
private def initial : Coordinator := ⟨some ⟨[], 4, [(keyA, 1), (keyB, 2)]⟩, none⟩
private def restored := prepare initial input
#guard restored.installed.isSome
#guard !mayResume initial true && !mayResume restored false && mayResume restored true
#guard restored.installed.any fun o =>
  o.inbox.batches.map (·.id) == [keyA, keyB] && o.inbox.batches.map (·.items) == [[10, 11], [12]] &&
  o.inbox.batches.all (fun batch => batch.phase == .unknown && batch.attempt.isNone) &&
  o.inbox.batches.map (·.lastAttempt) == [some 20, some 21] &&
  o.inbox.batches.map (·.recovery) == [true, false] &&
  o.inbox.budget == [(keyA, 2), (keyB, 1)] && o.inbox.generations == [(keyA, 1), (keyB, 2)] &&
  o.inbox.charges == [⟨keyA, 20, 1, false, false⟩] && o.inbox.gates == [⟨keyB, .budget⟩] &&
  o.inbox.seenAttempts == [19, 20, 21, 17]
#guard restored.installed.any fun o =>
  o.history.attempts.map (·.id) == [19, 20, 21] && o.history.results.map (·.id) == [19, 20, 21] &&
  o.history.seen == [19, 20, 21, 17] && o.hold.enabled &&
  o.hold.queue.map (·.id) == [90] && o.hold.held.map (·.id) == [92] &&
  o.workflows == [(keyA, .issue), (keyB, .issue)] &&
  o.contents.map (·.reference) == [1010, 1011, 1012, 1090, 1092]
#guard (prepare restored input).freshness == restored.freshness
private def afterRestart : Coordinator := ⟨restored.freshness, none⟩
#guard (prepare afterRestart { input with revision := 6 }).installed.isNone
#guard (prepare initial { input with revision := 4 }).installed.isNone
#guard (prepare { initial with freshness := some ⟨[], 4, [(keyA, 2), (keyB, 2)]⟩ } input).installed.isNone
#guard (prepare { initial with freshness := none } input).installed.isNone
#guard (prepare initial { input with validated := false }).installed.isNone
#guard (prepare initial { input with history := none }).installed.isNone
#guard (prepare initial { input with seenAttempts := none }).installed.isNone
#guard (prepare initial { input with contents := none }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with selectedMembers := none }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with lastAttempt := none }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with recovery := none }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with units := 0 }, b] }).installed.isNone
#guard (prepare initial { input with batches := some [{ a with charges := [⟨keyB, 20, 1, false, false⟩] }, b] }).installed.isNone
/- lastAttempt の参照先だけについて inbox と history の member を照合する。 -/
#guard restored.installed.any fun o => o.history.attempts.any fun fact =>
  fact.id == 20 && fact.batch == .known keyA && fact.members == .known a.members
private def wrongLastMembers : HistoryInput := { history with attempts := history.attempts.map fun fact =>
  if fact.id == 20 then { fact with members := .known [999] } else fact }
private def unknownLastMembers : HistoryInput := { history with attempts := history.attempts.map fun fact =>
  if fact.id == 20 then { fact with members := .unknown } else fact }
private def differentEarlierMembers : HistoryInput := { history with attempts := history.attempts.map fun fact =>
  if fact.id == 19 then { fact with members := .known [999] } else fact }
#guard (prepare initial { input with history := some wrongLastMembers }).installed.isNone
#guard (prepare initial { input with history := some unknownLastMembers }).installed.isNone
#guard (prepare initial { input with history := some differentEarlierMembers }).installed.isSome
#guard (prepare initial { input with history := some { history with results := [⟨19, some 1, .inbox .failed⟩] } }).installed.isNone
/- 過去結果の種類から現在 phase を推測せず、validated は外側の確認として扱う。 -/
#guard (prepare initial { input with history := some { history with results :=
  [⟨19, some 0, .inbox .failed⟩, ⟨20, some 1, .inbox .finished⟩, ⟨21, some 2, .normal .unknown⟩] } }).installed.isSome
#guard (prepare initial { input with contents := some [] }).installed.isNone
#guard (prepare initial { input with items := some [⟨10, false⟩, ⟨11, false⟩, ⟨12, false⟩] }).installed.isNone
/- gate の部分入力は保持するが、ack phase の復元はモデル化しない。 -/
private def ackGateCandidate := prepare initial { input with gates := some [⟨keyA, .ack⟩] }
#guard ackGateCandidate.installed.any fun o => o.inbox.gates == [⟨keyA, .ack⟩]

/- some [] は未知ではない。全 owner が空と確認された範囲だけ組み立てる。 -/
private def emptyInput : Input := {
  snapshot := 101, revision := 6, validated := true, items := some [], batches := some [], gates := some [],
  seenAttempts := some [], history := some ⟨[], [], []⟩, hold := some ⟨false, [], [], 0, {}⟩,
  contents := some [] }
#guard (prepare initial emptyInput).installed.isSome
#guard (prepare initial { emptyInput with contents := none }).installed.isNone

end ConductorTransitionContract.TypedRestoreChecks
