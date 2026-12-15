import Ensemble.Agent.Pi.Contract
import Ensemble.Flow.AgentBoundary

/-! # 外部接続モデルの有限例（#1210）

固定した有限入力の評価であり、Pi や adapter の全実行との一致は示さない。
-/
namespace Ensemble.Agent.Pi.Checks
open Ensemble.Agent.Pi

/-- 一つ目の send を受けた観測状態。 -/
def running : State := observe {} (.sendStart 1)

/-- 結果の有限例。本文・error・usage がいずれもない場合を選ぶ。 -/
def result (status : Status) : Result := ⟨1, status, .none, false, false, false⟩

#guard admit running == .busy
#guard (observe running (.sendStart 2)).active == some 1
#guard (observe running .admissionRejected).active == some 1
#guard (observe running .cancelRequest).active == some 1
#guard (observe (observe running .cancelRequest) (.sendResult (result .finished))).lastResult == some (result .finished)
#guard (observe (observe running .cancelRequest) (.sendResult (result .cancelled))).lastResult == some (result .cancelled)
#guard (observe running (.retry (.autoEnd false 1))).active == some 1
#guard (observe running (.compaction (.finish .overflow .failed false))).active == some 1
#guard responseSource false true == .sessionFallback
#guard responseSource false false == .none
#guard statusFromStopReason .aborted == .cancelled
#guard statusFromStopReason .other == .finished
#guard injectionPoint .steer == .afterTurnAndTools
#guard injectionPoint .followUp == .whenAgentWouldStop
#guard !shouldAppendHistory .finished false true false
#guard !shouldAppendHistory .finished true true true
#guard shouldAppendHistory .finished true true false
#guard isolatesCallback .retry && isolatesCallback .compactionEvent
#guard !isolatesCallback .contextCompaction && !isolatesCallback .tool && !isolatesCallback .output

/-- raw の書込み後も projection と custom history は別の観測が必要。 -/
def written : State := observe running (.rawWritten 7)
#guard written.raw == [7]
#guard written.projection == [] && written.customHistory == []

/-- finished はこのモデルでは今回の入力・応答の書込みを意味しない。 -/
def finishedWithoutWrites : State := observe running (.sendResult (result .finished))
#guard finishedWithoutWrites.lastResult == some (result .finished) && finishedWithoutWrites.raw == []

end Ensemble.Agent.Pi.Checks

namespace Ensemble.Flow.AgentBoundary.Checks

/-- 書込み観測がまだない send の具体的な view。 -/
def pending : View := ⟨some 1, false, false⟩

/-- 書込み観測のない finished を一つだけ許す例示 relation。現実への到達性を意味しない。 -/
inductive ExampleStep : Transition where
  | finishWithoutWrites : ExampleStep pending (.finish 1) ⟨none, false, false⟩

/-- 空の relation に頼らず、候補要求が破れる具体的な一段を示す。 -/
theorem finishRequirementNotAutomatic : ¬ FinishHasCurrentWrites ExampleStep := by
  intro h
  have h' := h pending 1 ⟨none, false, false⟩ ExampleStep.finishWithoutWrites
  simp [pending] at h'

/-- 書込み観測を一つずつ積む、上部の要求を説明するための具体的な経路。 -/
inductive SuccessfulStep : Transition where
  | start : SuccessfulStep ⟨none, false, false⟩ (.start 1) pending
  | input : SuccessfulStep pending (.inputWritten 1) ⟨some 1, true, false⟩
  | response : SuccessfulStep ⟨some 1, true, false⟩ (.responseWritten 1) ⟨some 1, true, true⟩
  | finish : SuccessfulStep ⟨some 1, true, true⟩ (.finish 1) ⟨none, true, true⟩

/-- 保存を伴う完了まで、同じ view をつないだ有限経路がモデル内にある。 -/
theorem successfulPath : ∃ a b c,
    SuccessfulStep ⟨none, false, false⟩ (.start 1) a ∧
    SuccessfulStep a (.inputWritten 1) b ∧
    SuccessfulStep b (.responseWritten 1) c ∧
    SuccessfulStep c (.finish 1) ⟨none, true, true⟩ := by
  exact ⟨pending, ⟨some 1, true, false⟩, ⟨some 1, true, true⟩,
    SuccessfulStep.start, SuccessfulStep.input, SuccessfulStep.response, SuccessfulStep.finish⟩

end Ensemble.Flow.AgentBoundary.Checks
