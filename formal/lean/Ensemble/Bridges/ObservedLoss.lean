import Ensemble.Bridges.ObservedHistory
import Ensemble.Bridges.ConcreteTrace

/-! # commit 後停止の観測履歴

固定した入力・設定と具体履歴に限る。TS の実行時再現や全遷移の忠実性は仮定しない。
-/
namespace Ensemble.Bridges.ObservedLoss
open Ensemble.Bridges

open Ensemble.Bridges.ObservedHistory
open Ensemble.Bridges.ConcreteTrace
open Ensemble.Flow

/-- 初期状態から固定した入力を受理した履歴。 -/
def accepted : History := accept {} { id := 7, user := true, bytes := 1 } .operatorInput

/-- 固定入力の batch を選択・commit した履歴。 -/
def selected : History := internal accepted (.operatorBeginCommit 10
  { maxWait := 0, idleAging := 10, maxUserBytes := 100 } 0 true false)

/-- 選択後に停止を要求した履歴。 -/
def requested : History := internal selected .operatorRequestStop

/-- commit 待機中の停止結果まで進めた履歴。 -/
def stopped : History := internal requested (.operatorCommitStopped "" "" true)

/-- 具体履歴の各段階を区別する限定遷移。 -/
def model : Model History where
  observe := fun h => observe h .operator
  step := fun a e obs b =>
    (a = ({} : History) ∧ e = .operation (.input 7) ∧ obs = [.accepted 7 .operatorInput] ∧ b = accepted) ∨
    (a = accepted ∧ e = .tick 0 ∧ obs = [] ∧ b = selected) ∨
    (a = selected ∧ e = .tick 0 ∧ obs = [] ∧ b = requested) ∨
    (a = requested ∧ e = .tick 0 ∧ obs = [] ∧ b = stopped)

/-- 限定モデルの初期履歴。 -/
def initial : History → Prop := fun h => h = {}

/-- 受理後から停止までの抽象イベント列。 -/
def trace : List (Ensemble.Flow.Event × List Observation) :=
  [(.tick 0, []), (.tick 0, []), (.tick 0, [])]

/-- 初期履歴から入力受理への具体遷移。 -/
theorem initial_to_accepted : ConcreteTrace.Run model {} [(.operation (.input 7), [.accepted 7 .operatorInput])] accepted := by
  apply ConcreteTrace.Run.cons
  · exact Or.inl ⟨rfl, rfl, rfl, rfl⟩
  · exact .nil _

/-- 受理から停止までの具体履歴。 -/
theorem accepted_to_stopped : ConcreteTrace.Run model accepted trace stopped := by
  apply ConcreteTrace.Run.cons
  · exact Or.inr (Or.inl ⟨rfl, rfl, rfl, rfl⟩)
  apply ConcreteTrace.Run.cons
  · exact Or.inr (Or.inr (Or.inl ⟨rfl, rfl, rfl, rfl⟩))
  apply ConcreteTrace.Run.cons
  · exact Or.inr (Or.inr (Or.inr ⟨rfl, rfl, rfl, rfl⟩))
  exact .nil _

/-- 入力は受理直後に保留状態である。 -/
theorem before_pending : Pending (observe accepted .operator) 7 .operatorInput := by
  unfold Pending
  decide +kernel

/-- この固定列では、停止後も入力が保留である。一般的な保持性の証明ではない。 -/
theorem after_pending : Pending (observe stopped .operator) 7 .operatorInput := by
  unfold Pending
  decide +kernel

/-- 固定値の4操作だけで反例の長さを探索する。 -/
inductive Choice where
  | input | select | stopRequest | stopCommit
  deriving BEq, DecidableEq

/-- 固定した一操作を具体履歴に適用する。 -/
def perform (h : History) : Choice → History
  | .input => accept h { id := 7, user := true, bytes := 1 } .operatorInput
  | .select => internal h (.operatorBeginCommit 10
      { maxWait := 0, idleAging := 10, maxUserBytes := 100 } 0 true false)
  | .stopRequest => internal h .operatorRequestStop
  | .stopCommit => internal h (.operatorCommitStopped "" "" true)

/-- 最小性探索に用いる固定操作。 -/
def choices : List Choice := [.input, .select, .stopRequest, .stopCommit]

/-- 固定操作から指定長以下の列を列挙する。 -/
def choicesUpTo : Nat → List (List Choice)
  | 0 => [[]]
  | n + 1 => let shorter := choicesUpTo n
    shorter ++ (shorter.filter (fun xs => xs.length == n)).flatMap
      (fun xs => choices.map (fun choice => xs ++ [choice]))

/-- 入力がモデルの dispatch 対象から外れたかを判定する。 -/
def missingFromDispatchInput (events : List Choice) : Bool :=
  let h := events.foldl perform ({} : History)
  h.items.any (fun item => item.logicalId == 7 && item.missingFromDispatch)

/-- selector が対象を選んだ印を残したまま、send 開始の dispatch 印がないか。 -/
def selectedWithoutDispatch (events : List Choice) : Bool :=
  let h := events.foldl perform ({} : History)
  h.concreteMarks.any (fun mark => mark == .selected .operator [7]) &&
    !(h.concreteMarks.any fun mark => match mark with
      | .dispatched .operator ids _ => ids.contains 7
      | _ => false)

#guard ((choicesUpTo 3).length == 85)
#guard ((choicesUpTo 3).all (fun events => !missingFromDispatchInput events))
#guard (!missingFromDispatchInput [.input, .select, .stopRequest, .stopCommit])

/- 固定操作 alphabet では受理前の選択は起きず、入力受理と次の選択で初めて選択印が残る。 -/
#guard ((choicesUpTo 1).length == 5)
#guard ((choicesUpTo 1).all (fun events => !selectedWithoutDispatch events))
#guard (selectedWithoutDispatch [.input, .select])


/-!
## commit 後・send 前に停止した入力の観測

旧固定列は暫定 user commit の rollback を欠き、入力が消失したと観測していた。
現行の停止経路では rollback され、`ObservedLoss.after_pending` が同じ固定入力の
保留を確認する。旧限定射影からの 3 反例は現行に対応しないため廃止した。
一般的な保持性や TS 全経路の到達性を証明するものではない。
-/


end Ensemble.Bridges.ObservedLoss
