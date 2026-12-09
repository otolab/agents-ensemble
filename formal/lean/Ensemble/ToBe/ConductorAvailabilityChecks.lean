import Ensemble.ToBe.ConductorRestore

/-!
# 移行中の availability の局所検査

旧 state は正規 state の availability・hold flag・attention を使用する。他の正規欄と
旧欄の整合や旧 reducer の受理を正規 reducer に統合済みであることは主張しない。
-/
namespace Ensemble.ToBe.ConductorAvailabilityChecks

open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

/-- 局所更新は availability 以外を変更せず、none は値を保持する。 -/
theorem updateOnlyAvailability {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorTransitionContract.ConductorState Payload serializable Id) (value : Option Bool) :
    ConductorTransitionContract.updateAgentAvailability s value =
      { s with agentAvailable := value.getD s.agentAvailable } := rfl

@[simp] theorem markDispatchedPreservesCanonical (s : State) (ids : List EventId)
    (attempt : AttemptId) : (markDispatched s ids attempt).canonical = s.canonical := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [markDispatched]
      rw [ih]

@[simp] theorem recordDispatchCausePreservesCanonical (s : State) (ids : List EventId)
    (cause : DispatchCause) : (recordDispatchCause s ids cause).canonical = s.canonical := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [recordDispatchCause]
      rw [ih]

@[simp] theorem recordBatchStartPreservesCanonical (s : State) (selection : Selection)
    (attempt : AttemptId) : (recordBatchStart s selection attempt).canonical = s.canonical := by
  cases hCause : selection.cause <;>
    simp [recordBatchStart, hCause, markDispatchedPreservesCanonical,
      recordDispatchCausePreservesCanonical]
  all_goals split <;> simp_all

@[simp] theorem recordBatchResultPreservesCanonical (s : State) (batch attempt : Nat)
    (result : Ensemble.Vocabulary.SendResult) :
    (recordBatchResult s batch attempt result).canonical = s.canonical := by
  cases h : s.batchHistory batch <;> simp [recordBatchResult, h]

/-- 旧の二つの restore 候補は availability を再初期化せず snapshot の正規欄を保持する。 -/
theorem restoreCandidatesPreserveAvailability (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).core.available =
        snapshot.core.available ∧
      (restoreSelectedUnknown snapshot).core.available = snapshot.core.available := by
  simp [restoreSelectedUnknownBeforeStart, restoreSelectedUnknown]

/-- 旧分岐条件のまま、明示 reconnect は一致時だけ availability を書き換える。 -/
theorem reconnectAvailability (s : State) (attempt : AttemptId) (success : Bool) :
    (step s (.reconnectResult attempt success)).1.available =
      match s.active with
      | some (.reconnect id) => if id = attempt then success else s.available
      | _ => s.available := by
  cases hActive : s.active with
  | none => simp [step, hActive]
  | some active =>
      cases active with
      | send id selection started => simp [step, hActive]
      | reconnect id => by_cases h : id = attempt <;> simp [step, hActive, h]

/-- callback は lease / attempt との相関なしに入力値を反映する。 -/
theorem automaticAvailability (s : State) (attempt : AttemptId) (success : Bool) :
    (step s (.automaticReconnectAvailability attempt success)).1.available = success := by
  simp [step]

@[simp] theorem recoveryConfirmPreservesCanonicalExceptAttention (s : State) (expected : Option AttemptId) :
    { (stepRecoveryConfirm s expected).1.canonical with
      attentionAttempt := s.canonical.attentionAttempt } = s.canonical := by
  by_cases hActive : s.active.isSome
  · simp [stepRecoveryConfirm, hActive]
  · cases hAttention : s.attentionAttemptId with
    | none => simp [stepRecoveryConfirm, hActive, hAttention]
    | some id =>
        by_cases hMatch : expected.isNone || expected == some id <;>
          simp [stepRecoveryConfirm, hActive, hAttention, hMatch]

/-- 残存する旧 event に限り、availability と hold の更新入力以外では
attention / gates / discard / started marker 以外を保つ。正規 inbox event はこの型に含まれない。 -/
theorem otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker (s : State) (event : Event)
    (hReconnect : ∀ attempt success, event ≠ .reconnectResult attempt success)
    (hAutomatic : ∀ attempt success, event ≠ .automaticReconnectAvailability attempt success)
    (hHold : ∀ enabled, event ≠ .operation (.setDispatchHold enabled)) :
    { (step s event).1.canonical with
      attentionAttempt := s.canonical.attentionAttempt
      unrepresentedStarted := s.canonical.unrepresentedStarted
      inbox := { (step s event).1.canonical.inbox with
        gates := s.canonical.inbox.gates
        discard := s.canonical.inbox.discard } } = s.canonical := by
  cases event with
  | reconnectResult attempt success => exact False.elim (hReconnect attempt success rfl)
  | automaticReconnectAvailability attempt success => exact False.elim (hAutomatic attempt success rfl)
  | operation op =>
      cases op with
      | reconnect =>
          by_cases h : !s.stopped && s.active.isNone <;> simp [step, h]
      | recoveryContinue =>
          have hi : (stepRecoveryConfirm s none).1.canonical.inbox = s.canonical.inbox :=
            congrArg (fun c => c.inbox) (recoveryConfirmPreservesCanonicalExceptAttention s none)
          have hm : (stepRecoveryConfirm s none).1.canonical.unrepresentedStarted =
              s.canonical.unrepresentedStarted :=
            congrArg (fun c => c.unrepresentedStarted) (recoveryConfirmPreservesCanonicalExceptAttention s none)
          simpa only [step, hi, hm] using recoveryConfirmPreservesCanonicalExceptAttention s none
      | setDispatchHold enabled => exact False.elim (hHold enabled rfl)
  | recoveryConfirm expected =>
      have hi : (stepRecoveryConfirm s expected).1.canonical.inbox = s.canonical.inbox :=
        congrArg (fun c => c.inbox) (recoveryConfirmPreservesCanonicalExceptAttention s expected)
      have hm : (stepRecoveryConfirm s expected).1.canonical.unrepresentedStarted =
          s.canonical.unrepresentedStarted :=
        congrArg (fun c => c.unrepresentedStarted) (recoveryConfirmPreservesCanonicalExceptAttention s expected)
      simpa only [step, hi, hm] using recoveryConfirmPreservesCanonicalExceptAttention s expected
  | schedule selection =>
      by_cases h : selectionEligible s selection <;> simp [step, h]
  | sendStarted attempt =>
      cases hActive : s.active with
      | none => simp [step, hActive]
      | some active =>
          cases active with
          | reconnect id => simp [step, hActive]
          | send id selection started =>
              cases started <;> by_cases h : id = attempt <;> simp [step, hActive, h]
  | discard id =>
      cases hActive : s.active with
      | none =>
          cases hItem : s.items id with
          | none => simp [step, hActive, hItem]
          | some item => cases hStatus : item.status <;> simp [step, hActive, hItem, hStatus]
      | some active =>
          cases active with
          | reconnect attempt =>
              cases hItem : s.items id with
              | none => simp [step, hActive, hItem]
              | some item => cases hStatus : item.status <;> simp [step, hActive, hItem, hStatus]
          | send attempt selection started =>
              by_cases hSelected : id ∈ selection.ids
              · simp [step, hActive, hSelected]
              · cases hItem : s.items id with
                | none => simp [step, hActive, hSelected, hItem]
                | some item =>
                    cases hStatus : item.status <;> simp [step, hActive, hSelected, hItem, hStatus]
  | tick time => simp [step]
  | shutdown => simp [step]

/-- hold 操作も availability を保持し、他の非 availability 入力と同じである。 -/
theorem otherEventsPreserveAvailability (s : State) (event : Event)
    (hReconnect : ∀ attempt success, event ≠ .reconnectResult attempt success)
    (hAutomatic : ∀ attempt success, event ≠ .automaticReconnectAvailability attempt success) :
    (step s event).1.available = s.available := by
  by_cases ht : event = .operation (.setDispatchHold true)
  · subst event; simp [step]
  by_cases hf : event = .operation (.setDispatchHold false)
  · subst event; simp [step]
  have hHold : ∀ enabled, event ≠ .operation (.setDispatchHold enabled) := by
    intro enabled
    cases enabled <;> assumption
  exact congrArg (fun canonical => canonical.agentAvailable)
    (otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker s event hReconnect hAutomatic hHold)

/-- 旧 event は共有 budget ledger を変更しない。正規 event の受理保証ではない。 -/
theorem legacyStepPreservesBudget (s : State) (event : Event) :
    (step s event).1.canonical.inbox.budget = s.canonical.inbox.budget := by
  by_cases hr : ∃ attempt success, event = .reconnectResult attempt success
  · obtain ⟨attempt, success, rfl⟩ := hr
    cases hActive : s.active with
    | none => simp [step, hActive]
    | some active =>
        cases active with
        | send id selection started => simp [step, hActive]
        | reconnect id => by_cases h : id = attempt <;> simp [step, hActive, h]
  by_cases ha : ∃ attempt success, event = .automaticReconnectAvailability attempt success
  · obtain ⟨attempt, success, rfl⟩ := ha
    simp [step]
  by_cases hh : ∃ enabled, event = .operation (.setDispatchHold enabled)
  · obtain ⟨enabled, rfl⟩ := hh
    rfl
  have hReconnect : ∀ attempt success, event ≠ .reconnectResult attempt success := by
    intro attempt success heq
    exact hr ⟨attempt, success, heq⟩
  have hAutomatic : ∀ attempt success, event ≠ .automaticReconnectAvailability attempt success := by
    intro attempt success heq
    exact ha ⟨attempt, success, heq⟩
  have hHold : ∀ enabled, event ≠ .operation (.setDispatchHold enabled) := by
    intro enabled heq
    exact hh ⟨enabled, heq⟩
  exact congrArg (fun c => c.inbox.budget)
    (otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker s event hReconnect hAutomatic hHold)

/-- 旧 restore 両試作も live budget を更新せず、実入力による正規 restore とは別である。 -/
theorem legacyRestoreCandidatesPreserveBudget (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).core.canonical.inbox.budget =
        snapshot.core.canonical.inbox.budget ∧
      (restoreSelectedUnknown snapshot).core.canonical.inbox.budget =
        snapshot.core.canonical.inbox.budget := by
  simp [restoreSelectedUnknownBeforeStart, restoreSelectedUnknown]

/-- 旧 hold 入口は正規の純粋 setter のみを使い、旧 held を変更しない。 -/
theorem holdUsesCanonicalSetter (s : State) (enabled : Bool) :
    (step s (.operation (.setDispatchHold enabled))).1.canonical =
        { s.canonical with hold := ConductorTransitionContract.setHold s.canonical.hold enabled } ∧
      (step s (.operation (.setDispatchHold enabled))).1.held = s.held ∧
      (step s (.operation (.setDispatchHold enabled))).2 = [] := by
  simp [step]

/-- 同じ setter の state だけの等式。正規 event の action を旧 effect と同一視しない。 -/
theorem holdSetterStateAgrees (s : State) (enabled : Bool) :
    (step s (.operation (.setDispatchHold enabled))).1.canonical =
      (ConductorTransitionContract.stepConductor s.canonical (.holdSet enabled)).state := by
  rfl

/-- hold 操作以外は正規 hold 全体を変更しない。 -/
theorem otherEventsPreserveHold (s : State) (event : Event)
    (hHold : ∀ enabled, event ≠ .operation (.setDispatchHold enabled)) :
    (step s event).1.canonical.hold = s.canonical.hold := by
  by_cases hr : ∃ attempt success, event = .reconnectResult attempt success
  · obtain ⟨attempt, success, rfl⟩ := hr
    cases hActive : s.active with
    | none => simp [step, hActive]
    | some active =>
        cases active with
        | send id selection started => simp [step, hActive]
        | reconnect id => by_cases h : id = attempt <;> simp [step, hActive, h]
  by_cases ha : ∃ attempt success, event = .automaticReconnectAvailability attempt success
  · obtain ⟨attempt, success, rfl⟩ := ha
    simp [step]
  have hReconnect : ∀ attempt success, event ≠ .reconnectResult attempt success := by
    intro attempt success heq
    exact hr ⟨attempt, success, heq⟩
  have hAutomatic : ∀ attempt success, event ≠ .automaticReconnectAvailability attempt success := by
    intro attempt success heq
    exact ha ⟨attempt, success, heq⟩
  exact congrArg (fun canonical => canonical.hold)
    (otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker s event hReconnect hAutomatic hHold)

/-- restore は実在の正規 hold を保持し、旧 held との同期を作らない。 -/
theorem restoreCandidatesPreserveHold (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).core.canonical.hold =
        snapshot.core.canonical.hold ∧
      (restoreSelectedUnknown snapshot).core.canonical.hold = snapshot.core.canonical.hold := by
  simp [restoreSelectedUnknownBeforeStart, restoreSelectedUnknown]

/-- 開始未観測の再 restore でも、同じ正規 hold を保持する。 -/
theorem restoreBeforeStartAgainPreservesHold (bridge : SelectedUnknownBeforeStartBridge) :
    (restoreSelectedUnknownBeforeStartAgain bridge).core.canonical.hold =
      bridge.core.canonical.hold := by
  simp [restoreSelectedUnknownBeforeStartAgain, snapshotSelectedUnknownBeforeStartBridge,
    restoreSelectedUnknownBeforeStart]

/-- 旧明示 reconnect の成功・失敗は正規 state 全体に局所更新を適用するだけ。 -/
theorem reconnectUsesCanonicalUpdate (s : State) (attempt : AttemptId) (success : Bool)
    (hLease : s.active = some (.reconnect attempt)) :
    (step s (.reconnectResult attempt success)).1.canonical =
      ConductorTransitionContract.updateAgentAvailability s.canonical (some success) := by
  simp [step, hLease]

/-- callback はどの lease でも同じ局所更新を使う。lease の整合は仮定しない。 -/
theorem automaticUsesCanonicalUpdate (s : State) (attempt : AttemptId) (success : Bool) :
    (step s (.automaticReconnectAvailability attempt success)).1.canonical =
      ConductorTransitionContract.updateAgentAvailability s.canonical (some success) := by
  simp [step]

private def unavailable : State :=
  { initialState with canonical :=
      ConductorTransitionContract.updateAgentAvailability initialState.canonical (some false) }

private def reconnecting : State := (step initialState (.operation .reconnect)).1
private def started : State :=
  { initialState with
    activeMetadata := some (.send 9 mixedRecoverySelection)
    canonical := { initialState.canonical with unrepresentedStarted := some 9 } }
private def unstarted : State :=
  { initialState with
    activeMetadata := some (.send 9 mixedRecoverySelection)
    canonical := { initialState.canonical with unrepresentedStarted := none } }

/- inq-2 適用後の availability の有限観測。stale・未開始 callback も値を更新する。 -/
#guard [initialState.available, reconnecting.available,
  (step reconnecting (.reconnectResult 0 false)).1.available,
  (step reconnecting (.reconnectResult 1 false)).1.available,
  (step started (.automaticReconnectAvailability 9 false)).1.available,
  (step started (.automaticReconnectAvailability 8 false)).1.available,
  (step unstarted (.automaticReconnectAvailability 9 false)).1.available,
  (step unavailable .shutdown).1.available,
  (recordBatchStart unavailable mixedRecoverySelection 9).available,
  (recordBatchResult unavailable 7 9 .unknown).available,
  (markDispatched unavailable [7] 9).available] ==
  [true, true, false, true, false, false, false, false, false,
    false, false]

/- 初期化、reconnect 成功、各旧 event と helper の false 保持を検査する。 -/
#guard initialState.canonical.agentAvailable
#guard (step { reconnecting with canonical := unavailable.canonical }
  (.reconnectResult 0 true)).1.available
#guard !(step unavailable (.operation .recoveryContinue)).1.available
#guard !(step unavailable (.recoveryConfirm none)).1.available
#guard !(step unavailable (.operation (.setDispatchHold true))).1.available
#guard !(step unavailable (.schedule mixedRecoverySelection)).1.available
#guard !(step unavailable (.sendStarted 9)).1.available
#guard !(step unavailable (.reconnectResult 9 true)).1.available
#guard (step unavailable (.automaticReconnectAvailability 9 true)).1.available
#guard !(step reconnecting (.automaticReconnectAvailability 99 false)).1.available
#guard !(step { initialState with stopped := true }
  (.automaticReconnectAvailability 99 false)).1.available
#guard (step { unstarted with canonical := unavailable.canonical }
  (.automaticReconnectAvailability 99 true)).1.available
#guard !(step unavailable (.discard 7)).1.available
#guard !(step unavailable (.tick 10)).1.available
#guard !(recordDispatchCause unavailable [7] .scheduled).available

/- 人工 pending seed から旧 selection と matching start で marker を更新する有限例。 -/
private def markerSelection : Selection := ⟨[17], .scheduled, 7, none⟩
private def markerSeed : State := { initialState with
  items := fun id => if id = 17 then some ⟨.worker, .pending⟩ else none }
private def markerScheduled := (step markerSeed (.schedule markerSelection)).1
private def markerStarted := (step markerScheduled (.sendStarted 0)).1
private def markerStaleSeed : State :=
  { markerSeed with canonical := { markerSeed.canonical with unrepresentedStarted := some 0 } }
private def markerStaleScheduled := (step markerStaleSeed (.schedule markerSelection)).1
#guard markerStaleSeed.canonical.unrepresentedStarted == some 0
#guard markerStaleScheduled.canonical.unrepresentedStarted.isNone
#guard match markerStaleScheduled.active with | some (.send 0 _ false) => true | _ => false
#guard markerScheduled.canonical.unrepresentedStarted.isNone
#guard markerScheduled.canonical.lease.isNone
#guard match markerScheduled.active with | some (.send 0 _ false) => true | _ => false
#guard match ({ markerScheduled with canonical :=
    { markerScheduled.canonical with unrepresentedStarted := some 1 } } : State).active with
  | some (.send 0 _ false) => true | _ => false
#guard markerStarted.canonical.unrepresentedStarted == some 0
#guard markerStarted.canonical.lease.isNone
#guard match markerStarted.active with | some (.send 0 _ true) => true | _ => false
#guard projectObservations (observations (step markerScheduled (.sendStarted 0)).2) == [.dispatched 17 0]
#guard (step markerScheduled (.sendStarted 1)).1.canonical.unrepresentedStarted.isNone
#guard (step markerStarted (.sendStarted 0)).2.isEmpty
#guard (ConductorTransitionContract.stepConductor markerScheduled.canonical
  (.inboxEvent (.invoked 0) false none none)).inboxEffects.isEmpty

/- 実際の正規 inbox lease / invoked を別途入力する。旧 metadata とは同期しない。
   両経路を合成した移行容器の例であり、runtime trace ではない。
   正規 `started` は invoked 99 を優先し、旧 active は局所 marker 0 のみを見る。 -/
private def markerPending : ConductorTransitionContract.InboxPending Nat Unit (fun _ => True) :=
  ⟨⟨41, ⟨(), True.intro⟩⟩, true⟩
private def markerAccepted := (ConductorTransitionContract.stepConductor initialState.canonical
  (.inboxAccept markerPending)).state
private def markerCommitted := (ConductorTransitionContract.stepConductor markerAccepted
  (.inboxAcceptResult 41 true)).state
private def markerSelected := (ConductorTransitionContract.stepConductor markerCommitted
  (.inboxEvent (.select 21 [41]) false none none)).state
private def markerReady := (ConductorTransitionContract.stepConductor markerSelected
  (.inboxEvent (.sizeResult 21 true) false none none)).state
private def markerLeased := (ConductorTransitionContract.stepConductor markerReady
  (.inboxEvent (.start 21 99 .initial) false none none)).state
private def markerInvoked := (ConductorTransitionContract.stepConductor markerLeased
  (.inboxEvent (.invoked 99) false none none)).state
private def markerContainer : State :=
  { markerScheduled with canonical := markerInvoked }
private def markerContainerStarted := (step markerContainer (.sendStarted 0)).1
#guard markerInvoked.started == some 99 && markerInvoked.unrepresentedStarted.isNone
#guard match markerContainer.active with | some (.send 0 _ false) => true | _ => false
#guard markerContainerStarted.canonical.unrepresentedStarted == some 0
#guard match markerContainerStarted.active with | some (.send 0 _ true) => true | _ => false
#guard markerContainerStarted.canonical.started == some 99
#guard markerContainerStarted.canonical.inbox == markerInvoked.inbox
#guard markerContainerStarted.autoSendBudgetUnits 7 == 0
#guard ConductorTransitionContract.InboxBudget.budgetLookup markerContainerStarted.canonical.inbox.budget 21 == 1

/- 合成容器に明示した既存 count は正規 select で 0 に初期化される。以下は二入口を組み合わせた合成容器であり、
   lease の整合や runtime 到達性ではない。restore の明示 count と invoked の +1 を一度ずつ適用。 -/
private def sharedBudgetSeed : State := { markerStarted with canonical :=
  { markerStarted.canonical with inbox := { markerStarted.canonical.inbox with
    budget := ConductorTransitionContract.InboxBudget.budgetSet markerStarted.canonical.inbox.budget 7 1 } } }
private def sharedBudgetAccepted := (ConductorTransitionContract.stepConductor sharedBudgetSeed.canonical
  (.inboxAccept markerPending)).state
private def sharedBudgetCommitted := (ConductorTransitionContract.stepConductor sharedBudgetAccepted
  (.inboxAcceptResult 41 true)).state
private def sharedBudgetSelected := (ConductorTransitionContract.stepConductor sharedBudgetCommitted
  (.inboxEvent (.select 7 [41]) false none none)).state
private def sharedBudgetAfterSelect : State := { markerStarted with canonical := sharedBudgetSelected }
#guard sharedBudgetSeed.autoSendBudgetUnits 7 == 1 && sharedBudgetAfterSelect.autoSendBudgetUnits 7 == 0
#guard sharedBudgetSelected.inbox.batchUnits == [0]

private def sharedBudgetRestored := (ConductorTransitionContract.stepConductor markerStarted.canonical
  (.inboxRestore [markerPending] [(⟨7, [41], 2, .unknown, true⟩, none)] [] false)).state
private def sharedBudgetStarted := (ConductorTransitionContract.stepConductor sharedBudgetRestored
  (.inboxEvent (.start 7 99 .recovery) false none none)).state
private def sharedBudgetInvoked := (ConductorTransitionContract.stepConductor sharedBudgetStarted
  (.inboxEvent (.invoked 99) false none none)).state
private def sharedBudgetContainer : State := { markerStarted with canonical := sharedBudgetInvoked }
#guard sharedBudgetSeed.autoSendBudgetUnits 7 == 1 && sharedBudgetSeed.canonical.inbox.batches.isEmpty
#guard ConductorTransitionContract.InboxBudget.budgetLookup sharedBudgetRestored.inbox.budget 7 == 2
#guard sharedBudgetStarted.inbox.batchUnits == [2]
#guard sharedBudgetInvoked.inbox.batchUnits == [3] && sharedBudgetContainer.autoSendBudgetUnits 7 == 3
#guard (ConductorTransitionContract.stepConductor sharedBudgetInvoked
  (.inboxEvent (.invoked 99) false none none)).state.inbox.batchUnits == [3]

/- 旧 selector は正規の予算受理ではない。count 3 でも残る旧 schedule は独立閾値で拒否せず、
   旧 matching start も count を増やさない。正規 select / phase / gate の代替ではない。 -/
private def legacyHighBudget : State := { markerSeed with canonical :=
  { markerSeed.canonical with inbox := { markerSeed.canonical.inbox with
    budget := ConductorTransitionContract.InboxBudget.budgetSet markerSeed.canonical.inbox.budget 7 3 } } }
private def legacyHighScheduled := (step legacyHighBudget (.schedule markerSelection)).1
private def legacyHighStarted := (step legacyHighScheduled (.sendStarted 0)).1
#guard selectionEligible legacyHighBudget markerSelection
#guard legacyHighStarted.autoSendBudgetUnits 7 == 3
#guard legacyHighStarted.canonical.inbox.batches.isEmpty

/- snapshot count と live count が一致しない合成入力でも、旧候補は key 補正を適用しない。
   純粋候補の 9 は正規 restore 入力ではなく、正規受理を意味しない。 -/
private def legacyBudgetSnapshot : DurableSnapshot := { selectedUnknownWitness with
  core := { selectedUnknownWitness.core with canonical := { selectedUnknownWitness.core.canonical with
    inbox := { selectedUnknownWitness.core.canonical.inbox with
      budget := ConductorTransitionContract.InboxBudget.budgetSet
        selectedUnknownWitness.core.canonical.inbox.budget 7 2 } } }
  automaticBudgetUnits := 8 }
private def legacyBudgetBefore := restoreSelectedUnknownBeforeStart legacyBudgetSnapshot rfl (by decide)
private def legacyBudgetVirtual := restoreSelectedUnknown legacyBudgetSnapshot
#guard (restoreRetryBudgetLedger legacyBudgetSnapshot).units == 9
#guard legacyBudgetBefore.core.autoSendBudgetUnits 7 == 2
#guard legacyBudgetVirtual.core.autoSendBudgetUnits 7 == 2
#guard legacyBudgetBefore.chargedUnknownAttempts == [] && legacyBudgetVirtual.chargedUnknownAttempts == []
#guard legacyBudgetVirtual.core.stopGates == []
/- inq14 保留の仮想 operator-resend gate は旧保証を維持し、正規実行とは扱わない。 -/
private def legacyOperatorSnapshot : DurableSnapshot := { legacyBudgetSnapshot with
  selection := { legacyBudgetSnapshot.selection with cause := .operatorResend } }
#guard (restoreSelectedUnknown legacyOperatorSnapshot).core.stopGates == [⟨7, .retryExhausted⟩]

/- 旧 item / held の人工 seed。解除しても held が残り、旧 selector はその ID を選ばない。 -/
private def holdEnabled : State := (step initialState (.operation (.setDispatchHold true))).1
private def heldSeed : State := { holdEnabled with
  held := [7]
  items := fun id => if id = 7 then some ⟨.worker, .pending⟩ else none }
private def holdReleased : State := (step heldSeed (.operation (.setDispatchHold false))).1
private def holdReenabled : State := (step holdReleased (.operation (.setDispatchHold true))).1
private def heldSelection : Selection := ⟨[7], .scheduled, 7, none⟩

#guard holdEnabled.dispatchHold && heldSeed.held == [7]
#guard !holdReleased.dispatchHold && holdReleased.held == [7]
#guard holdReleased.items 7 == some ⟨.worker, .pending⟩
#guard !itemEligible holdReleased 7 && !selectionEligible holdReleased heldSelection
#guard holdReenabled.dispatchHold && holdReenabled.held == [7]
#guard !itemEligible holdReenabled 7 && !selectionEligible holdReenabled heldSelection
#guard (step holdReleased (.schedule heldSelection)).2 == []
#guard (step holdReenabled (.schedule heldSelection)).2 == []
private def holdOperatorSeed : State := { holdEnabled with
  items := fun id => if id = 8 then some ⟨.operatorInput, .pending⟩ else none }
#guard holdOperatorSeed.held == []
#guard itemEligible holdOperatorSeed 8

/- 正規 hold は別の実入力から開始する。旧 held を正規 payload に変換しない。 -/
private def holdWorker : ConductorTransitionContract.HoldItem Nat := { id := 7, kind := .worker }
private def canonicalEnabled :=
  (ConductorTransitionContract.stepConductor initialState.canonical (.holdSet true)).state
private def canonicalBuffered :=
  (ConductorTransitionContract.stepConductor canonicalEnabled (.holdBuffer [holdWorker])).state
private def canonicalReleased :=
  (ConductorTransitionContract.stepConductor canonicalBuffered (.holdSet false)).state
private def canonicalReenabled :=
  (ConductorTransitionContract.stepConductor canonicalReleased (.holdSet true)).state
#guard canonicalReleased.hold.held == [holdWorker]
#guard match (ConductorTransitionContract.stepConductor canonicalReleased (.holdSelect 0 false)).actions with
  | [.heldSelected [7]] => true | _ => false
#guard canonicalReenabled.hold.held == [holdWorker]
#guard match (ConductorTransitionContract.stepConductor canonicalReenabled (.holdSelect 0 false)).actions with
  | [.selectionWithHeldSuppressed] => true | _ => false

end Ensemble.ToBe.ConductorAvailabilityChecks
