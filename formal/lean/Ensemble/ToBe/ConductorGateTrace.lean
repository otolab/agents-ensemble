import Ensemble.ToBe.ConductorCore

/-!
# inbox gate と batch budget の対応

ここでは #906 の inbox stop-gate 部分を conductor core に射影する。`attention` は lifecycle
確認待ち、`stopGates` は inbox 全体の dispatch gate であり、両者を別欄に保つ。
TS の queue 全体、operator の実操作、永続化結果の正しさはこの射影の対象外。
-/
namespace Ensemble.ToBe.ConductorGateTrace

open Ensemble.ToBe.ConductorCore

attribute [local simp] State.attention State.attentionAttemptId

/-- inbox gate reducer は主 reducer の event domain から同じ state/effect を返す。 -/
theorem inboxGateStepUsesMainReducer (s : State) (event : InboxGateEvent) :
    step s (.inboxGate event) = stepInboxGate s event := rfl

/-- A の直近 unknown batch と、通常 dispatch 可能な B を含む比較用 core state。 -/
def budgetTraceInitial (aBudget : Nat) : State :=
  { initialState with
    items := fun id =>
      if id = 7 then some ⟨.worker, .dispatched⟩
      else if id = 8 then some ⟨.operatorInput, .pending⟩
      else none
    lastAttempt := fun id => if id = 7 then some 0 else none
    lastDispatchCause := fun id => if id = 7 then some .scheduled else none
    sendResults := fun attempt => if attempt = 0 then some .unknown else none
    batchHistory := fun batch =>
      if batch = 7 then
        some ⟨7, [⟨7, .worker⟩],
          [{ attempt := 0, origin := .initialSend, result := some .unknown }]⟩
      else none
    nextAttempt := 1
    autoSendBudgetUnits := fun batch => if batch = 7 then aBudget else 0 }

/-- A の前回 unknown attempt から行う自動 restart recovery。 -/
def recoverySelectionA : Selection :=
  ⟨[7], .restartRecovery, 7, some 0⟩

/-- B の新規通常 dispatch。 -/
def normalSelectionB : Selection :=
  ⟨[8], .scheduled, 8, none⟩

/-- A の再 recovery が結果不明になった後の state。 -/
def afterRecoveryUnknown (aBudget : Nat) : State :=
  let afterSchedule :=
    (step (budgetTraceInitial aBudget) (.schedule recoverySelectionA)).1
  let afterStarted := (step afterSchedule (.sendStarted 1)).1
  (step afterStarted (.sendResult 1 .unknown)).1

/-- unknown result 後に明示 confirmation を受けた state。 -/
def afterRecoveryConfirmation (aBudget : Nat) : State :=
  (step (afterRecoveryUnknown aBudget) (.operation .recoveryContinue)).1

/-- A の retry gate だけが残る場合に選ぶ明示 operator resend。 -/
def operatorResendSelectionA : Selection :=
  ⟨[7], .operatorResend, 7, some 1⟩

/-- A の operator resend が成功して acknowledgement 待ちとなった state。 -/
def afterOperatorResendCompleted : State :=
  let afterSchedule :=
    (step (afterRecoveryConfirmation 2) (.schedule operatorResendSelectionA)).1
  let afterStarted := (step afterSchedule (.sendStarted 2)).1
  (step afterStarted (.sendResult 2 .completed)).1

/-- inbox gate 専用入力は batch ledger・budget・lifecycle 欄を変更しない。 -/
theorem inboxGateStepPreservesCorePayload (s : State) (event : InboxGateEvent) :
    (stepInboxGate s event).1.items = s.items ∧
      (stepInboxGate s event).1.batchHistory = s.batchHistory ∧
      (stepInboxGate s event).1.autoSendBudgetUnits = s.autoSendBudgetUnits ∧
      (stepInboxGate s event).1.attention = s.attention ∧
      (stepInboxGate s event).1.attentionAttemptId = s.attentionAttemptId ∧
      (stepInboxGate s event).1.active = s.active := by
  cases event with
  | sizePreflightBlocked batch =>
      simp [stepInboxGate, addStopGate]
  | deliveryAckResult batch committed =>
      by_cases h : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates
      · by_cases hc : committed = true
        · simp [stepInboxGate, h, hc]
        · simp [stepInboxGate, h, hc]
      · simp [stepInboxGate, h]
  | discardRequested batch kind ids =>
      by_cases hk : kind == .ackPending
      · simp [stepInboxGate, hk]
      · by_cases hg : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hp : s.pendingDiscard.isSome
          · simp [stepInboxGate, hk, hg, hp]
          · simp [stepInboxGate, hk, hg, hp]
        · simp [stepInboxGate, hk, hg]
  | discardResult batch kind ids committed =>
      by_cases hp : s.pendingDiscard = some (batch, kind)
      · by_cases hg : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hc : committed = true
          · simp [stepInboxGate, hp, hg, hc, removeStopGate]
          · simp [stepInboxGate, hp, hg, hc]
        · simp [stepInboxGate, hp, hg]
      · simp [stepInboxGate, hp]

/-- batch A の budget 更新は A だけに作用し、unknown threshold が共有 retry gate を立てる。 -/
theorem thresholdUnknownTraceA2B0 :
    (afterRecoveryUnknown 2).autoSendBudgetUnits 7 = 3 ∧
      (afterRecoveryUnknown 2).autoSendBudgetUnits 8 = 0 ∧
      (afterRecoveryUnknown 2).attention = true ∧
      (afterRecoveryUnknown 2).stopGates = [⟨7, .retryExhausted⟩] ∧
      (step
        (step
          (step (budgetTraceInitial 2) (.schedule recoverySelectionA)).1
          (.sendStarted 1)).1
        (.sendResult 1 .unknown)).2 =
          [.action (.notifyOperator .retryExhausted 7)] := by
  simp [afterRecoveryUnknown, recoverySelectionA, budgetTraceInitial,
    initialState, step, selectionEligible, stopGatesPermitSelection,
    batchRecoverySelectionEligible, batchSourceEligible,
    recordBatchStart, recordBatchResult, recordAutomaticBudgetUnit, recordDispatchCause,
    addStopGate, Ensemble.Shared.BatchLedger.setBatchRecord,
    Ensemble.Shared.BatchLedger.recordBatchResult, Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- confirmation は lifecycle attention だけを下げ、閾値 gate は残して B を止める。 -/
theorem thresholdConfirmationKeepsSharedGate :
    (afterRecoveryConfirmation 2).attention = false ∧
      (afterRecoveryConfirmation 2).stopGates = [⟨7, .retryExhausted⟩] ∧
      selectionEligible (afterRecoveryConfirmation 2) normalSelectionB = false ∧
      step (afterRecoveryConfirmation 2) (.schedule normalSelectionB) =
        (afterRecoveryConfirmation 2, []) := by
  simp [afterRecoveryConfirmation, afterRecoveryUnknown, recoverySelectionA,
    normalSelectionB, budgetTraceInitial, initialState, step, stepRecoveryConfirm,
    selectionEligible, stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, recordBatchStart, recordBatchResult, addStopGate,
    recordAutomaticBudgetUnit, recordDispatchCause, Ensemble.Shared.BatchLedger.setBatchRecord,
    Ensemble.Shared.BatchLedger.recordBatchResult, Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- 閾値未満では unknown が confirmation attention を立てても retry gate は作らない。 -/
theorem belowThresholdUnknownIsOnlyLifecycleAttention :
    (afterRecoveryUnknown 1).autoSendBudgetUnits 7 = 2 ∧
      (afterRecoveryUnknown 1).stopGates = [] ∧
      (afterRecoveryUnknown 1).attention = true ∧
      (afterRecoveryConfirmation 1).attention = false ∧
      (afterRecoveryConfirmation 1).stopGates = [] ∧
      selectionEligible (afterRecoveryConfirmation 1) normalSelectionB = true ∧
      selectionEligible
        (afterRecoveryConfirmation 1) operatorResendSelectionA = false := by
  simp [afterRecoveryConfirmation, afterRecoveryUnknown, recoverySelectionA,
    operatorResendSelectionA, normalSelectionB, budgetTraceInitial, initialState, step,
    stepRecoveryConfirm,
    selectionEligible, stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, selectionItemEligible, itemEligible, holdExempt,
    recordBatchStart, recordBatchResult,
    recordAutomaticBudgetUnit, recordDispatchCause, Ensemble.Shared.BatchLedger.setBatchRecord,
    Ensemble.Shared.BatchLedger.recordBatchResult, Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- matching recovery attempt を持つ非空 state を作る batch result trace。 -/
theorem afterRecoveryUnknownCarriesAttentionAttempt :
    (afterRecoveryUnknown 2).active = none ∧
      (afterRecoveryUnknown 2).attentionAttemptId = some 1 := by
  simp [afterRecoveryUnknown, recoverySelectionA, budgetTraceInitial,
    initialState, step, selectionEligible, stopGatesPermitSelection,
    batchRecoverySelectionEligible, batchSourceEligible, recordBatchStart,
    recordBatchResult, recordAutomaticBudgetUnit, recordDispatchCause,
    addStopGate, Ensemble.Shared.BatchLedger.setBatchRecord, Ensemble.Shared.BatchLedger.recordBatchResult,
    Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- 古い confirmation は、その直後も同じ state / 空 effect のまま。 -/
theorem staleRecoveryConfirmationKeepsCurrentAttention :
    step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0)) =
      (afterRecoveryUnknown 2, []) := by
  rcases afterRecoveryUnknownCarriesAttentionAttempt with ⟨hActive, hTarget⟩
  have hNoop := staleRecoveryConfirmationIsNoop
    (afterRecoveryUnknown 2) 0 1 hActive hTarget (by decide)
  simpa [step] using hNoop

/-- matching confirmation は attention と対象 ID だけを消し、共有 retry gate を保つ。 -/
theorem matchingRecoveryConfirmationKeepsSharedGate :
    (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 1))).1.attention = false ∧
      (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 1))).1.attentionAttemptId = none ∧
      (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 1))).1.stopGates =
        (afterRecoveryUnknown 2).stopGates := by
  rcases afterRecoveryUnknownCarriesAttentionAttempt with ⟨hActive, hTarget⟩
  have hMatch := matchingRecoveryConfirmationClearsAttention
    (afterRecoveryUnknown 2) 1 hActive hTarget
  simp only [step]
  rw [hMatch]
  simp

/--
主 CoreRun 上の stale → matching confirmation trace。最初の event は state stutter、
二つ目だけが対象 attention を解除し、retry gate を残す。
-/
theorem recoveryConfirmationIsCorrelatedInCoreRun :
    CoreRun transition (afterRecoveryUnknown 2)
      [ (.recoveryConfirm (some 0),
          observations (step (afterRecoveryUnknown 2)
            (.recoveryConfirm (some 0))).2)
      , (.recoveryConfirm (some 1),
          observations (step
            (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0))).1
            (.recoveryConfirm (some 1))).2)
      ]
      (step
        (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0))).1
        (.recoveryConfirm (some 1))).1 ∧
    (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0))).1 =
      afterRecoveryUnknown 2 ∧
    (step
      (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0))).1
      (.recoveryConfirm (some 1))).1.attentionAttemptId = none ∧
    (step
      (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0))).1
      (.recoveryConfirm (some 1))).1.stopGates =
      (afterRecoveryUnknown 2).stopGates := by
  constructor
  · exact CoreRun.cons (transitionOfReducerStep _ _)
      (CoreRun.cons (transitionOfReducerStep _ _) (CoreRun.nil _))
  constructor
  · have hStale := staleRecoveryConfirmationKeepsCurrentAttention
    simpa using congrArg Prod.fst hStale
  · rcases matchingRecoveryConfirmationKeepsSharedGate with ⟨hAttention, hId, hGates⟩
    have hStaleState :
        (step (afterRecoveryUnknown 2) (.recoveryConfirm (some 0))).1 =
          afterRecoveryUnknown 2 := by
      simpa using congrArg Prod.fst staleRecoveryConfirmationKeepsCurrentAttention
    rw [hStaleState]
    exact ⟨hId, hGates⟩

/-- 初期状態から confirmation / gate trace に使う同一 batch の初回 selection。 -/
def reachableInitialSelection : Selection :=
  ⟨[7], .scheduled, 7, none⟩

/-- unknown attempt 0 の結果を根拠にする recovery selection。 -/
def reachableRecoverySelection0 : Selection :=
  ⟨[7], .restartRecovery, 7, some 0⟩

/-- unknown attempt 1 の結果を根拠にする recovery selection。 -/
def reachableRecoverySelection1 : Selection :=
  ⟨[7], .restartRecovery, 7, some 1⟩

/-- 3 budget unit 到達後に operator が選ぶ同一 batch resend。 -/
def reachableOperatorResendSelection : Selection :=
  ⟨[7], .operatorResend, 7, some 2⟩

/-- 初期状態から operator input 7 を受理した state。 -/
def reachableAfterArrival : State :=
  (step initialState (.arrival .operatorInput 7)).1

/-- 初回 batch の schedule reducer 後の state。 -/
def reachableAfterInitialSchedule : State :=
  (step reachableAfterArrival (.schedule reachableInitialSelection)).1

/-- attempt 0 の matching sendStarted 後の state。 -/
def reachableAfterInitialStart : State :=
  (step reachableAfterInitialSchedule (.sendStarted 0)).1

/-- attempt 0 の結果不明後の state。 -/
def reachableAfterUnknown0 : State :=
  (step reachableAfterInitialStart (.sendResult 0 .unknown)).1

/-- attempt 0 の omitted confirmation 後の state。 -/
def reachableAfterConfirm0 : State :=
  (step reachableAfterUnknown0 (.recoveryConfirm none)).1

/-- attempt 0 を source にした recovery schedule 後の state。 -/
def reachableAfterRecoverySchedule0 : State :=
  (step reachableAfterConfirm0 (.schedule reachableRecoverySelection0)).1

/-- attempt 1 の matching sendStarted 後の state。 -/
def reachableAfterRecoveryStart1 : State :=
  (step reachableAfterRecoverySchedule0 (.sendStarted 1)).1

/-- attempt 1 の結果不明後の state。 -/
def reachableAfterUnknown1 : State :=
  (step reachableAfterRecoveryStart1 (.sendResult 1 .unknown)).1

/-- attempt 1 の omitted confirmation 後の state。 -/
def reachableAfterConfirm1 : State :=
  (step reachableAfterUnknown1 (.recoveryConfirm none)).1

/-- attempt 1 を source にした recovery schedule 後の state。 -/
def reachableAfterRecoverySchedule1 : State :=
  (step reachableAfterConfirm1 (.schedule reachableRecoverySelection1)).1

/-- attempt 2 の matching sendStarted 後の state。 -/
def reachableAfterRecoveryStart2 : State :=
  (step reachableAfterRecoverySchedule1 (.sendStarted 2)).1

/-- attempt 2 の結果不明により retry gate が立った state。 -/
def reachableAfterThirdUnknown : State :=
  (step reachableAfterRecoveryStart2 (.sendResult 2 .unknown)).1

/-- main reducer の event と、同じ一段から得る observation 列。 -/
def reducerTraceEntry (s : State) (event : Event) :
    Event × List CoreObservation :=
  (event, observations (step s event).2)

/-- event 列を main reducer に順に与えた終端 state。 -/
def reducerRunState (s : State) : List Event → State
  | [] => s
  | event :: rest => reducerRunState (step s event).1 rest

/-- event 列と、各時点の main reducer observation を対にした trace。 -/
def reducerRunTrace (s : State) : List Event → List (Event × List CoreObservation)
  | [] => []
  | event :: rest =>
      reducerTraceEntry s event :: reducerRunTrace (step s event).1 rest

/-- 任意の有限 event 列は、主 reducer の一段遷移を連ねた `CoreRun` になる。 -/
theorem reducerRunTraceIsCoreRun (s : State) (events : List Event) :
    CoreRun transition s (reducerRunTrace s events) (reducerRunState s events) := by
  induction events generalizing s with
  | nil =>
      exact CoreRun.nil s
  | cons event rest ih =>
      simp only [reducerRunTrace, reducerRunState]
      exact CoreRun.cons (transitionOfReducerStep s event)
        (ih (step s event).1)

/-- 初期 state から三つの automatic unknown までを通る main Event trace。 -/
def reachableRetryExhaustedTrace : List (Event × List CoreObservation) :=
  reducerRunTrace initialState
    [ .arrival .operatorInput 7
    , .schedule reachableInitialSelection
    , .sendStarted 0
    , .sendResult 0 .unknown
    , .recoveryConfirm none
    , .schedule reachableRecoverySelection0
    , .sendStarted 1
    , .sendResult 1 .unknown
    , .recoveryConfirm none
    , .schedule reachableRecoverySelection1
    , .sendStarted 2
    , .sendResult 2 .unknown
    ]

/-- 主 trace で stale confirmation を処理した後の state。 -/
def reachableAfterStaleConfirmation : State :=
  (step reachableAfterThirdUnknown (.recoveryConfirm (some 1))).1

/-- 主 trace で matching confirmation を処理した後の state。 -/
def reachableAfterMatchingConfirmation : State :=
  (step reachableAfterStaleConfirmation (.recoveryConfirm (some 2))).1

/-- operator resend の schedule 後の state。 -/
def reachableAfterResendSchedule : State :=
  (step reachableAfterMatchingConfirmation
    (.schedule reachableOperatorResendSelection)).1

/-- operator resend attempt 3 の開始後の state。 -/
def reachableAfterResendStart : State :=
  (step reachableAfterResendSchedule (.sendStarted 3)).1

/-- operator resend 成功後、delivery ack 待ちとなった state。 -/
def reachableAfterResendCompleted : State :=
  (step reachableAfterResendStart (.sendResult 3 .completed)).1

/-- batch 8 の size gate を追加した state。 -/
def reachableAfterOtherSizeGate : State :=
  (step reachableAfterResendCompleted
    (.inboxGate (.sizePreflightBlocked 8))).1

/-- size gate 中も worker item 8 の到着を受理した state。 -/
def reachableAfterOtherArrival : State :=
  (step reachableAfterOtherSizeGate (.arrival .worker 8)).1

/-- batch 7 の ack commit 後、batch 8 の size gate を残す state。 -/
def reachableAfterAckCommit : State :=
  (step reachableAfterOtherArrival
    (.inboxGate (.deliveryAckResult 7 true))).1

/-- 残った batch 8 gate により通常 selection が拒否された state。 -/
def reachableAfterBlockedB : State :=
  (step reachableAfterAckCommit (.schedule normalSelectionB)).1

/-- stale confirmation は current attempt 2 と shared retry gate を変更しない。 -/
theorem reachableStaleConfirmationIsNoop :
    reachableAfterThirdUnknown.attention = true ∧
      reachableAfterThirdUnknown.attentionAttemptId = some 2 ∧
      step reachableAfterThirdUnknown (.recoveryConfirm (some 1)) =
        (reachableAfterThirdUnknown, []) := by
  refine ⟨by decide, by decide, ?_⟩
  exact staleRecoveryConfirmationIsNoop
      reachableAfterThirdUnknown 1 2
      (by decide) (by decide) (by decide)

/-- matching confirmation だけが attention を解除し、retry gate を保つ。 -/
theorem reachableMatchingConfirmationKeepsRetryGate :
    (step reachableAfterStaleConfirmation
      (.recoveryConfirm (some 2))).1.attention = false ∧
      (step reachableAfterStaleConfirmation
        (.recoveryConfirm (some 2))).1.attentionAttemptId = none ∧
      (step reachableAfterStaleConfirmation
        (.recoveryConfirm (some 2))).1.stopGates = [⟨7, .retryExhausted⟩] ∧
      (step reachableAfterStaleConfirmation
        (.recoveryConfirm (some 2))).2 = [] := by
  decide

/--
初期 state から三 attempt の automatic recovery を経て、主 Event / step / CoreRun 上で
stale confirmation と matching confirmation の両方を実行できる。各 schedule は受理される。
-/
theorem retryExhaustedConfirmationTraceIsReachable :
    CoreRun transition initialState reachableRetryExhaustedTrace
      reachableAfterThirdUnknown ∧
      CoreReachable (fun state => state = initialState) transition
        reachableAfterThirdUnknown ∧
      (selectionEligible reachableAfterArrival reachableInitialSelection = true ∧
        (step reachableAfterArrival
          (.schedule reachableInitialSelection)).2 =
            [ .observation (.scheduled reachableInitialSelection)
            , .action (.startSend 0 reachableInitialSelection)
            ]) ∧
      (selectionEligible reachableAfterConfirm0 reachableRecoverySelection0 = true ∧
        (step reachableAfterConfirm0
          (.schedule reachableRecoverySelection0)).2 =
            [ .observation (.scheduled reachableRecoverySelection0)
            , .action (.startSend 1 reachableRecoverySelection0)
            ]) ∧
      (selectionEligible reachableAfterConfirm1 reachableRecoverySelection1 = true ∧
        (step reachableAfterConfirm1
          (.schedule reachableRecoverySelection1)).2 =
            [ .observation (.scheduled reachableRecoverySelection1)
            , .action (.startSend 2 reachableRecoverySelection1)
            ]) ∧
      (reachableAfterThirdUnknown.autoSendBudgetUnits 7 = 3 ∧
        reachableAfterThirdUnknown.attentionAttemptId = some 2 ∧
        reachableAfterThirdUnknown.stopGates = [⟨7, .retryExhausted⟩]) ∧
      (step reachableAfterThirdUnknown (.recoveryConfirm (some 1)) =
        (reachableAfterThirdUnknown, [])) ∧
      (step reachableAfterStaleConfirmation
        (.recoveryConfirm (some 2))).1.attention = false ∧
      (step reachableAfterStaleConfirmation
        (.recoveryConfirm (some 2))).1.stopGates =
          [⟨7, .retryExhausted⟩] := by
  have hRun : CoreRun transition initialState reachableRetryExhaustedTrace
      reachableAfterThirdUnknown := by
    change CoreRun transition initialState
      (reducerRunTrace initialState
        [ .arrival .operatorInput 7
        , .schedule reachableInitialSelection
        , .sendStarted 0
        , .sendResult 0 .unknown
        , .recoveryConfirm none
        , .schedule reachableRecoverySelection0
        , .sendStarted 1
        , .sendResult 1 .unknown
        , .recoveryConfirm none
        , .schedule reachableRecoverySelection1
        , .sendStarted 2
        , .sendResult 2 .unknown
        ])
      (reducerRunState initialState
        [ .arrival .operatorInput 7
        , .schedule reachableInitialSelection
        , .sendStarted 0
        , .sendResult 0 .unknown
        , .recoveryConfirm none
        , .schedule reachableRecoverySelection0
        , .sendStarted 1
        , .sendResult 1 .unknown
        , .recoveryConfirm none
        , .schedule reachableRecoverySelection1
        , .sendStarted 2
        , .sendResult 2 .unknown
        ])
    exact reducerRunTraceIsCoreRun initialState _
  have hReachable :
      CoreReachable (fun state => state = initialState) transition
        reachableAfterThirdUnknown :=
    ⟨initialState, reachableRetryExhaustedTrace, rfl, hRun⟩
  refine ⟨hRun, hReachable, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · decide
  · decide
  · decide
  · decide
  · exact reachableStaleConfirmationIsNoop.2.2
  · exact reachableMatchingConfirmationKeepsRetryGate.1
  · exact reachableMatchingConfirmationKeepsRetryGate.2.2.1

/-- stale・matching confirmation から同一 batch resend、別 gate、ack 解放までの main trace。 -/
def reachableConfirmationGateTrace : List (Event × List CoreObservation) :=
  reducerRunTrace reachableAfterThirdUnknown
    [ .recoveryConfirm (some 1)
    , .recoveryConfirm (some 2)
    , .schedule reachableOperatorResendSelection
    , .sendStarted 3
    , .sendResult 3 .completed
    , .inboxGate (.sizePreflightBlocked 8)
    , .arrival .worker 8
    , .inboxGate (.deliveryAckResult 7 true)
    , .schedule normalSelectionB
    ]

/-- retry gate と ack gate の commit 後も、別 batch の size gate は残って B を止める。 -/
theorem reachableAckCommitReleasesOnlyOwnedGates :
    reachableAfterResendCompleted.stopGates =
        [⟨7, .retryExhausted⟩, ⟨7, .ackPending⟩] ∧
      (step reachableAfterResendCompleted
        (.inboxGate (.sizePreflightBlocked 8))).2 =
          [.action (.notifyOperator .sizeBlocked 8)] ∧
      reachableAfterAckCommit.stopGates = [⟨8, .sizeBlocked⟩] ∧
      step reachableAfterAckCommit (.schedule normalSelectionB) =
        (reachableAfterAckCommit, []) ∧
      selectionEligible reachableAfterMatchingConfirmation
        reachableOperatorResendSelection = true ∧
      (step reachableAfterMatchingConfirmation
        (.schedule reachableOperatorResendSelection)).2 =
          [ .observation (.scheduled reachableOperatorResendSelection)
          , .action (.startSend 3 reachableOperatorResendSelection)
          ] ∧
      (step reachableAfterResendStart (.sendResult 3 .completed)).2 =
        [.action (.persistDeliveryAck 7 [7])] ∧
      (step reachableAfterOtherArrival
        (.inboxGate (.deliveryAckResult 7 true))).2 = [] ∧
      CoreRun transition reachableAfterThirdUnknown
        reachableConfirmationGateTrace reachableAfterBlockedB ∧
      CoreRun transition initialState
        (reachableRetryExhaustedTrace ++ reachableConfirmationGateTrace)
        reachableAfterBlockedB ∧
      CoreReachable (fun state => state = initialState) transition
        reachableAfterBlockedB := by
  have hRun : CoreRun transition reachableAfterThirdUnknown
      reachableConfirmationGateTrace reachableAfterBlockedB := by
    change CoreRun transition reachableAfterThirdUnknown
      (reducerRunTrace reachableAfterThirdUnknown
        [ .recoveryConfirm (some 1)
        , .recoveryConfirm (some 2)
        , .schedule reachableOperatorResendSelection
        , .sendStarted 3
        , .sendResult 3 .completed
        , .inboxGate (.sizePreflightBlocked 8)
        , .arrival .worker 8
        , .inboxGate (.deliveryAckResult 7 true)
        , .schedule normalSelectionB
        ])
      (reducerRunState reachableAfterThirdUnknown
        [ .recoveryConfirm (some 1)
        , .recoveryConfirm (some 2)
        , .schedule reachableOperatorResendSelection
        , .sendStarted 3
        , .sendResult 3 .completed
        , .inboxGate (.sizePreflightBlocked 8)
        , .arrival .worker 8
        , .inboxGate (.deliveryAckResult 7 true)
        , .schedule normalSelectionB
        ])
    exact reducerRunTraceIsCoreRun reachableAfterThirdUnknown _
  have hReachable :=
    coreReachable_alongRun (fun state => state = initialState)
      reachableAfterThirdUnknown reachableAfterBlockedB
      reachableConfirmationGateTrace
      retryExhaustedConfirmationTraceIsReachable.2.1 hRun
  have hFullRun :=
    coreRun_append retryExhaustedConfirmationTraceIsReachable.1 hRun
  have hBlocked :
      selectionEligible reachableAfterAckCommit normalSelectionB = false := by
    decide
  have hNoop :
      step reachableAfterAckCommit (.schedule normalSelectionB) =
        (reachableAfterAckCommit, []) := by
    simp [step, hBlocked]
  refine ⟨?_, ?_, ?_, hNoop, ?_, ?_, ?_, ?_, hRun, hFullRun, hReachable⟩
  · decide
  · decide
  · decide
  · decide
  · decide
  · decide
  · decide

/-- retry gate 単独なら resend を許す。成功は ack gate と永続 ack action を追加し、budget は不変。 -/
theorem operatorResendThenAckPending :
    selectionEligible (afterRecoveryConfirmation 2) operatorResendSelectionA = true ∧
      (afterOperatorResendCompleted).autoSendBudgetUnits 7 = 3 ∧
      (afterOperatorResendCompleted).stopGates =
        [⟨7, .retryExhausted⟩, ⟨7, .ackPending⟩] ∧
      (step
        (step
          (step (afterRecoveryConfirmation 2)
            (.schedule operatorResendSelectionA)).1
          (.sendStarted 2)).1
        (.sendResult 2 .completed)).2 =
          [.action (.persistDeliveryAck 7 [7])] := by
  simp [afterOperatorResendCompleted, afterRecoveryConfirmation,
    afterRecoveryUnknown, recoverySelectionA, operatorResendSelectionA,
    budgetTraceInitial, initialState, step, stepRecoveryConfirm, selectionEligible,
    stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, recordBatchStart, recordBatchResult,
    recordAutomaticBudgetUnit, recordDispatchCause, addStopGate, Ensemble.Shared.BatchLedger.setBatchRecord,
    Ensemble.Shared.BatchLedger.setBatchMemberAttempts,
    Ensemble.Shared.BatchLedger.recordBatchResult, Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- ack commit 完了後は A の gate だけが消え、B の通常 dispatch が選択可能になる。 -/
theorem ackCommitReleasesSharedGateForB :
    selectionEligible
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 true)).1
      normalSelectionB = true := by
  simp [stepInboxGate, stepRecoveryConfirm, removeAcknowledgedBatchGates,
    afterOperatorResendCompleted, afterRecoveryConfirmation, normalSelectionB,
    afterRecoveryUnknown, recoverySelectionA, operatorResendSelectionA,
    budgetTraceInitial, initialState, step, selectionEligible,
    stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, selectionItemEligible, itemEligible, holdExempt,
    recordBatchStart, recordBatchResult, recordAutomaticBudgetUnit,
    recordDispatchCause, addStopGate, Ensemble.Shared.BatchLedger.setBatchRecord,
    Ensemble.Shared.BatchLedger.setBatchMemberAttempts, Ensemble.Shared.BatchLedger.recordBatchResult,
    Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- A の ack commit 後、B の通常 selection は schedule observation と start action を返す。 -/
theorem ackCommitThenSchedulesB :
    (step
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 true)).1
      (.schedule normalSelectionB)).2 =
        [ .observation (.scheduled normalSelectionB)
        , .action (.startSend 3 normalSelectionB)
        ] := by
  simp [step, stepInboxGate, stepRecoveryConfirm, removeAcknowledgedBatchGates,
    afterOperatorResendCompleted, afterRecoveryConfirmation,
    afterRecoveryUnknown, recoverySelectionA, operatorResendSelectionA,
    normalSelectionB, budgetTraceInitial, initialState, selectionEligible,
    stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, selectionItemEligible, itemEligible, holdExempt,
    recordBatchStart, recordBatchResult, recordAutomaticBudgetUnit,
    recordDispatchCause, addStopGate, Ensemble.Shared.BatchLedger.setBatchRecord,
    Ensemble.Shared.BatchLedger.setBatchMemberAttempts, Ensemble.Shared.BatchLedger.recordBatchResult,
    Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- ack commit の失敗は両 gate を維持して再試行と通知を返し、成功は A の二 gate だけを解放する。 -/
theorem ackRetryThenCommittedRelease :
    (stepInboxGate afterOperatorResendCompleted
      (.deliveryAckResult 7 false)).1.stopGates =
        [⟨7, .retryExhausted⟩, ⟨7, .ackPending⟩] ∧
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 false)).2 =
          [ .action (.retryDeliveryAck 7)
          , .action (.notifyOperator .ackPending 7)
          ] ∧
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 true)).1.stopGates = [] ∧
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 true)).2 = [] := by
  have hGates :
      afterOperatorResendCompleted.stopGates =
        [⟨7, .retryExhausted⟩, ⟨7, .ackPending⟩] :=
    operatorResendThenAckPending.2.2.1
  simp [hGates, stepInboxGate, removeAcknowledgedBatchGates]

/--
ack commit と次 batch の schedule は主 `Event → step → transition → CoreRun` に現れる。
gate helper を別の trace domain に残した場合の補題だけではない。
-/
theorem ackCommitThenSchedulesBIsMainCoreRun :
    let afterAck :=
      (step afterOperatorResendCompleted
        (.inboxGate (.deliveryAckResult 7 true))).1
    let afterSchedule := (step afterAck (.schedule normalSelectionB)).1
    CoreRun transition afterOperatorResendCompleted
      [ (.inboxGate (.deliveryAckResult 7 true),
          observations (step afterOperatorResendCompleted
            (.inboxGate (.deliveryAckResult 7 true))).2)
      , (.schedule normalSelectionB,
          observations (step afterAck (.schedule normalSelectionB)).2)
      ] afterSchedule ∧
      afterAck.stopGates = [] ∧
      (step afterAck (.schedule normalSelectionB)).2 =
        [ .observation (.scheduled normalSelectionB)
        , .action (.startSend 3 normalSelectionB)
        ] := by
  dsimp
  refine ⟨?_, ?_, ?_⟩
  · exact CoreRun.cons (transitionOfReducerStep _ _)
      (CoreRun.cons (transitionOfReducerStep _ _) (CoreRun.nil _))
  · simpa [inboxGateStepUsesMainReducer] using
      (ackRetryThenCommittedRelease).2.2.1
  · simpa [inboxGateStepUsesMainReducer] using ackCommitThenSchedulesB

/-- helper 比較用 state で B の size gate を discard commit により解除した後の state。 -/
def afterSizeGateCommittedDiscard : State :=
  let afterSizeGate :=
    (stepInboxGate (afterRecoveryConfirmation 2)
      (.sizePreflightBlocked 8)).1
  let afterDiscardRequest :=
    (stepInboxGate afterSizeGate (.discardRequested 8 .sizeBlocked [8])).1
  (stepInboxGate afterDiscardRequest (.discardResult 8 .sizeBlocked [8] true)).1

/--
helper を直接呼ぶ比較用 state では、別 batch の size gate が A の operator resend を止め、
commit discard 後も A の retry gate を保つ。この補題だけでは initial state からの到達性を
主張しない。
-/
theorem anotherGateBlocksResendUntilCommittedDiscard :
    (stepInboxGate (afterRecoveryConfirmation 2)
      (.sizePreflightBlocked 8)).2 =
        [.action (.notifyOperator .sizeBlocked 8)] ∧
      selectionEligible
        (stepInboxGate (afterRecoveryConfirmation 2)
          (.sizePreflightBlocked 8)).1
        operatorResendSelectionA = false ∧
      (stepInboxGate
        (stepInboxGate
          (stepInboxGate (afterRecoveryConfirmation 2)
            (.sizePreflightBlocked 8)).1
          (.discardRequested 8 .sizeBlocked [8])).1
        (.discardResult 8 .sizeBlocked [8] true)).1.stopGates =
          [⟨7, .retryExhausted⟩] ∧
      (stepInboxGate
        (stepInboxGate
          (stepInboxGate (afterRecoveryConfirmation 2)
            (.sizePreflightBlocked 8)).1
          (.discardRequested 8 .sizeBlocked [8])).1
        (.discardResult 8 .sizeBlocked [8] true)).2 =
          [.observation (.inboxDiscarded 8 [8])] ∧
      afterSizeGateCommittedDiscard.stopGates = [⟨7, .retryExhausted⟩] ∧
      selectionEligible afterSizeGateCommittedDiscard operatorResendSelectionA = true := by
  simp [stepInboxGate, stepRecoveryConfirm, afterRecoveryConfirmation, afterRecoveryUnknown,
    afterSizeGateCommittedDiscard, recoverySelectionA, operatorResendSelectionA, budgetTraceInitial,
    initialState, step, selectionEligible, stopGatesPermitSelection,
    batchRecoverySelectionEligible, batchSourceEligible, recordBatchStart,
    recordBatchResult, recordAutomaticBudgetUnit, recordDispatchCause, addStopGate,
    removeStopGate, Ensemble.Shared.BatchLedger.setBatchRecord, Ensemble.Shared.BatchLedger.setBatchMemberAttempts,
    Ensemble.Shared.BatchLedger.recordBatchResult, Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

/-- third unknown 後、confirmation を経て別 batch の size gate が加わる到達可能 state。 -/
def reachableBeforeDiscardGateResolution : State :=
  reducerRunState reachableAfterThirdUnknown
    [ .recoveryConfirm (some 1)
    , .recoveryConfirm (some 2)
    , .arrival .worker 8
    , .inboxGate (.sizePreflightBlocked 8)
    ]

/-- discard 要求の後、外部 commit 結果を待つ到達可能 state。 -/
def reachableAfterDiscardRequested : State :=
  (step reachableBeforeDiscardGateResolution
    (.inboxGate (.discardRequested 8 .sizeBlocked [8]))).1

/-- B の size gate を commit discard した後の到達可能 state。 -/
def reachableAfterDiscardCommitted : State :=
  (step reachableAfterDiscardRequested
    (.inboxGate (.discardResult 8 .sizeBlocked [8] true))).1

/-- helper state の discard 性質を initial state 起点の main CoreRun に持ち上げる event 列。 -/
def reachableDiscardCommitTrace : List (Event × List CoreObservation) :=
  reducerRunTrace reachableAfterThirdUnknown
    [ .recoveryConfirm (some 1)
    , .recoveryConfirm (some 2)
    , .arrival .worker 8
    , .inboxGate (.sizePreflightBlocked 8)
    , .schedule reachableOperatorResendSelection
    , .inboxGate (.discardRequested 8 .sizeBlocked [8])
    , .inboxGate (.discardResult 8 .sizeBlocked [8] true)
    ]

/--
initial state からの三回 unknown recovery に続けて、B の gate による A resend の停止と
discard commit 後の再許可を主 `CoreRun` / `CoreReachable` 上で示す。gate helper だけを
直接呼ぶ比較用定理とは別に、discard の到達可能性も含める。
-/
theorem reachableDiscardCommitReleasesOnlyOwnedGate :
    CoreRun transition initialState
      (reachableRetryExhaustedTrace ++ reachableDiscardCommitTrace)
      reachableAfterDiscardCommitted ∧
      CoreReachable (fun state => state = initialState) transition
        reachableAfterDiscardCommitted ∧
      reachableBeforeDiscardGateResolution.stopGates =
        [⟨7, .retryExhausted⟩, ⟨8, .sizeBlocked⟩] ∧
      selectionEligible reachableBeforeDiscardGateResolution
        reachableOperatorResendSelection = false ∧
      (step reachableBeforeDiscardGateResolution
        (.inboxGate (.discardRequested 8 .sizeBlocked [8]))).2 =
          [.action (.persistBatchDiscard 8 .sizeBlocked [8])] ∧
      reachableAfterDiscardCommitted.stopGates = [⟨7, .retryExhausted⟩] ∧
      (step reachableAfterDiscardRequested
        (.inboxGate (.discardResult 8 .sizeBlocked [8] true))).2 =
          [.observation (.inboxDiscarded 8 [8])] ∧
      selectionEligible reachableAfterDiscardCommitted
        reachableOperatorResendSelection = true := by
  have hPrefix :
      CoreRun transition initialState reachableRetryExhaustedTrace
        reachableAfterThirdUnknown :=
    retryExhaustedConfirmationTraceIsReachable.1
  have hSuffix :
      CoreRun transition reachableAfterThirdUnknown reachableDiscardCommitTrace
        reachableAfterDiscardCommitted := by
    exact reducerRunTraceIsCoreRun reachableAfterThirdUnknown _
  have hRun :=
    coreRun_append hPrefix hSuffix
  refine ⟨hRun, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · exact ⟨initialState, reachableRetryExhaustedTrace ++ reachableDiscardCommitTrace,
      rfl, hRun⟩
  · decide
  · decide
  · decide
  · decide
  · decide
  · decide

end Ensemble.ToBe.ConductorGateTrace
