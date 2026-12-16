import Ensemble.WatchAck.Ack.Interface
import «operator-agent».src.watch.«ack-transition-core».Contract

/-! # ack 外形を既存同期コアで置き換える

対象は `stepAck` の初期状態からの入力と effect の局所対応。時計、通知、保存、
実行層の effect 実行と TS 全域同値は含まない。 -/
namespace Ensemble.WatchAck.AckReplacement
open Ack OperatorAckContract

/-- 下部の段階から上部の段階への対応。 -/
def project : OperatorAckContract.Phase → Ack.Phase
  | .idle => .idle | .attempting => .attempting | .waiting => .waiting
  | .acknowledged => .acknowledged | .stopped => .stopped | .exhausted => .exhausted

/-- 上部の入力を、同じ意味の下部入力に写す。 -/
def lowerInput : Ack.Input → OperatorAckContract.Event
  | .start => .start | .succeeded => .ackSucceeded | .failed => .ackFailed
  | .waited => .waitFinished | .stop => .waitStopped

/-- 下部 effect の時刻と retry 番号を落とした対応。 -/
def projectEffect : List OperatorAckContract.Effect → Ack.Effect
  | [.acknowledge] => .acknowledge
  | [.notifyAndWait _ _] => .wait
  | _ => .none

/-- 射影可能な effect の形。未知の effect を none に隠さない。 -/
def Supported : List OperatorAckContract.Effect → Prop
  | [] | [.acknowledge] | [.notifyAndWait _ _] => True
  | _ => False

/-- 上部の環境条件 R: 現在の段階に対して有効な結果を返す。 -/
def R (p : Ack.Phase) (i : Ack.Input) : Prop := Ack.Accepts p i

/-- 下部の環境条件 C: 要求された操作に対応する入力だけを返す。 -/
def C (s : OperatorAckContract.State) (i : Ack.Input) : Prop :=
  match s.phase, i with
  | .idle, .start | .attempting, .succeeded | .attempting, .failed
  | .waiting, .waited | .waiting, .stop => True
  | _, _ => False

/-- 内部状態の到達性。環境条件 C とは別に、初期状態からの有効な入力列を追う。 -/
inductive Reachable : OperatorAckContract.State → Prop where
  | initial : Reachable OperatorAckContract.initialState
  | next (s i) : Reachable s → C s i →
      Reachable (OperatorAckContract.step s (lowerInput i)).state

/-- 上部が許す環境は下部の条件に収まる（R ⇒ C）。 -/
theorem r_implies_c (s : OperatorAckContract.State) (i : Ack.Input) : R (project s.phase) i → C s i := by
  cases s with
  | mk phase attempts retries =>
    cases phase <;> cases i <;> simp [R, C, Ack.Accepts, project]

/-- 有効な入力は対応する下部遷移と、その effect を伴う上部の遷移を生む。 -/
theorem input_step (s : OperatorAckContract.State) (i : Ack.Input) (h : C s i) :
    let t := OperatorAckContract.step s (lowerInput i)
    Supported t.effects ∧ Ack.Step (project s.phase) i (project t.state.phase) (projectEffect t.effects) := by
  cases s with
  | mk phase attempts retries =>
    cases phase <;> cases i <;> simp [C] at h
    all_goals first
      | solve | (simp [OperatorAckContract.step, lowerInput, project, projectEffect, Supported]; constructor)
      | (by_cases hb : retries >= OperatorAckContract.maxRetries <;>
          simp [OperatorAckContract.step, lowerInput, project, projectEffect, Supported, hb] <;> constructor)

/-- 到達可能な下部状態に対して R の全入力が受理され、対応する効果を伴う。 -/
theorem reachable_input (s : OperatorAckContract.State) (i : Ack.Input)
    (_reachable : Reachable s) (h : R (project s.phase) i) :
    let t := OperatorAckContract.step s (lowerInput i)
    Supported t.effects ∧ Ack.Step (project s.phase) i (project t.state.phase) (projectEffect t.effects) :=
  input_step s i (r_implies_c s i h)
end Ensemble.WatchAck.AckReplacement
