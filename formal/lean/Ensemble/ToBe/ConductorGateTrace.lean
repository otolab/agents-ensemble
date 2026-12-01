import Ensemble.ToBe.ConductorCore

/-!
# durable inbox の gate と batch budget の対応

ここでは #906 の inbox stop-gate 部分を conductor core に射影する。`attention` は lifecycle
確認待ち、`stopGates` は inbox 全体の dispatch gate であり、両者を別欄に保つ。
TS の queue 全体、operator の実操作、永続化結果の正しさはこの射影の対象外。
-/
namespace Ensemble.ToBe.ConductorGateTrace

open Ensemble.ToBe.ConductorCore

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
    addStopGate, Ensemble.Flow.setBatchRecord,
    Ensemble.Flow.recordBatchResult, Ensemble.Flow.updateBatchAttemptResult]

/-- confirmation は lifecycle attention だけを下げ、閾値 gate は残して B を止める。 -/
theorem thresholdConfirmationKeepsSharedGate :
    (afterRecoveryConfirmation 2).attention = false ∧
      (afterRecoveryConfirmation 2).stopGates = [⟨7, .retryExhausted⟩] ∧
      selectionEligible (afterRecoveryConfirmation 2) normalSelectionB = false ∧
      step (afterRecoveryConfirmation 2) (.schedule normalSelectionB) =
        (afterRecoveryConfirmation 2, []) := by
  simp [afterRecoveryConfirmation, afterRecoveryUnknown, recoverySelectionA,
    normalSelectionB, budgetTraceInitial, initialState, step,
    selectionEligible, stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, recordBatchStart, recordBatchResult, addStopGate,
    recordAutomaticBudgetUnit, recordDispatchCause, Ensemble.Flow.setBatchRecord,
    Ensemble.Flow.recordBatchResult, Ensemble.Flow.updateBatchAttemptResult]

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
    selectionEligible, stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, selectionItemEligible, itemEligible, holdExempt,
    recordBatchStart, recordBatchResult,
    recordAutomaticBudgetUnit, recordDispatchCause, Ensemble.Flow.setBatchRecord,
    Ensemble.Flow.recordBatchResult, Ensemble.Flow.updateBatchAttemptResult]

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
    budgetTraceInitial, initialState, step, selectionEligible,
    stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, recordBatchStart, recordBatchResult,
    recordAutomaticBudgetUnit, recordDispatchCause, addStopGate, Ensemble.Flow.setBatchRecord,
    Ensemble.Flow.setBatchMemberAttempts,
    Ensemble.Flow.recordBatchResult, Ensemble.Flow.updateBatchAttemptResult]

/-- ack commit 完了後は A の gate だけが消え、B の通常 dispatch が選択可能になる。 -/
theorem ackCommitReleasesSharedGateForB :
    selectionEligible
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 true)).1
      normalSelectionB = true := by
  simp [stepInboxGate, removeAcknowledgedBatchGates,
    afterOperatorResendCompleted, afterRecoveryConfirmation, normalSelectionB,
    afterRecoveryUnknown, recoverySelectionA, operatorResendSelectionA,
    budgetTraceInitial, initialState, step, selectionEligible,
    stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, selectionItemEligible, itemEligible, holdExempt,
    recordBatchStart, recordBatchResult, recordAutomaticBudgetUnit,
    recordDispatchCause, addStopGate, Ensemble.Flow.setBatchRecord,
    Ensemble.Flow.setBatchMemberAttempts, Ensemble.Flow.recordBatchResult,
    Ensemble.Flow.updateBatchAttemptResult]

/-- A の ack commit 後、B の通常 selection は schedule observation と start action を返す。 -/
theorem ackCommitThenSchedulesB :
    (step
      (stepInboxGate afterOperatorResendCompleted
        (.deliveryAckResult 7 true)).1
      (.schedule normalSelectionB)).2 =
        [ .observation (.scheduled normalSelectionB)
        , .action (.startSend 3 normalSelectionB)
        ] := by
  simp [step, stepInboxGate, removeAcknowledgedBatchGates,
    afterOperatorResendCompleted, afterRecoveryConfirmation,
    afterRecoveryUnknown, recoverySelectionA, operatorResendSelectionA,
    normalSelectionB, budgetTraceInitial, initialState, selectionEligible,
    stopGatesPermitSelection, batchRecoverySelectionEligible,
    batchSourceEligible, selectionItemEligible, itemEligible, holdExempt,
    recordBatchStart, recordBatchResult, recordAutomaticBudgetUnit,
    recordDispatchCause, addStopGate, Ensemble.Flow.setBatchRecord,
    Ensemble.Flow.setBatchMemberAttempts, Ensemble.Flow.recordBatchResult,
    Ensemble.Flow.updateBatchAttemptResult]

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

/-- B の size gate を discard commit で解除した後の core gate state。 -/
def afterSizeGateCommittedDiscard : State :=
  let afterSizeGate :=
    (stepInboxGate (afterRecoveryConfirmation 2)
      (.sizePreflightBlocked 8)).1
  let afterDiscardRequest :=
    (stepInboxGate afterSizeGate (.discardRequested 8 .sizeBlocked [8])).1
  (stepInboxGate afterDiscardRequest (.discardResult 8 .sizeBlocked [8] true)).1

/-- 別 batch の size gate は A の operator resend を止め、commit discard 後も A の retry gate を保つ。 -/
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
  simp [stepInboxGate, afterRecoveryConfirmation, afterRecoveryUnknown,
    afterSizeGateCommittedDiscard, recoverySelectionA, operatorResendSelectionA, budgetTraceInitial,
    initialState, step, selectionEligible, stopGatesPermitSelection,
    batchRecoverySelectionEligible, batchSourceEligible, recordBatchStart,
    recordBatchResult, recordAutomaticBudgetUnit, recordDispatchCause, addStopGate,
    removeStopGate, Ensemble.Flow.setBatchRecord, Ensemble.Flow.setBatchMemberAttempts,
    Ensemble.Flow.recordBatchResult, Ensemble.Flow.updateBatchAttemptResult]

end Ensemble.ToBe.ConductorGateTrace
