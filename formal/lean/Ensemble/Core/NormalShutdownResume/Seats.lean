import Ensemble.NormalShutdownResume.Vocabulary

/-! # 一席の会話と発行の外形

選択された会話、現 process の局所状態、send の論理相関は一席に属する。
記録の読み書き自体は別部品であり、外から与えられる read 値は実記録との対応が別途必要。 -/
namespace Ensemble.Core.NormalShutdownResume.Seats

open Ensemble.NormalShutdownResume
open External.Runtime.AgentBoundary

/-- 論理席の選択、局所状態と未終結の発行観測。pending は永続材料ではない。 -/
structure State where
  place : Nat
  seat : Seat
  selected : Option Session
  localState : Local
  pending : Option Pending
  previous : Previous

/-- 選択・loaded・live・read は当該席に属する同じ選択と整合する。 -/
def Valid (s : State) : Prop :=
  (∀ key, s.selected = some key → key.place = s.place ∧ key.seat = s.seat) ∧
  (∀ key, s.localState.loaded = some key → key.seat = s.seat ∧ s.selected = some key) ∧
  (∀ h, s.localState.readHistory = some h → s.localState.loaded = some h.session) ∧
  (∀ h, s.localState.live = some h → h.session.seat = s.seat ∧ s.selected = some h.session)

/-- 選択が整合し、局所的な新規 send は未開始である。 -/
def Initial (s : State) : Prop := Valid s ∧ s.pending = none ∧ s.localState.activeSend = none

/-- 一席の send・返却・記録から受け取る読取値と復元の観測。 -/
inductive Event where
  | issue (ref input : Nat) (history : History)
  | failed (ref : Nat) (result : SendResult)
  | succeeded (ref : Nat) (history : History)
  | read (history : History)
  | resume (history : History)
  | resumeFailed
  | newConversation (history : History)
  | flushSucceeded | flushFailed
  | reconnect
  | targetResolved (ref : Nat)
  | forget
  deriving DecidableEq, Repr

/-- 席の局所一段。正常成功は出所に加え現 live と active send の対応を要する。 -/
inductive Step : State → Event → State → Prop where
  | issue (s : State) (ref input : Nat) (before : History)
      (empty : s.pending = none) (previous : s.previous ≠ .failed)
      (live : s.localState.live = some before) :
      Step s (.issue ref input before)
        { s with
          pending := some ⟨ref, before, input⟩
          localState := { s.localState with activeSend := some ref } }
  | failed (s : State) (pending : Pending) (result : SendResult)
      (found : s.pending = some pending) (notSuccess : result ≠ .succeeded) :
      Step s (.failed pending.ref result)
        { s with
          pending := none
          previous := .failed
          localState := { s.localState with activeSend := none } }
  | succeeded (s : State) (pending : Pending) (after : History)
      (observed : ConductorObservation) (response : Nat) (conductor : s.seat = .conductor)
      (found : s.pending = some pending) (call : observed.call = pending.ref)
      (active : s.localState.activeSend = some pending.ref)
      (live : s.localState.live = some pending.before)
      (session : after.session = pending.before.session) (branch : after.branch = pending.before.branch)
      (before : observed.attempt.before = pending.before.messages)
      (input : observed.attempt.input = pending.input)
      (settlement : after.messages = observed.attempt.atSettlement)
      (spec : PromptSpec observed.attempt) (resolved : observed.attempt.promise = .resolved)
      (provided : observed.attempt.provided = some (response, .stop)) :
      Step s (.succeeded pending.ref after)
        { s with
          pending := none
          previous := .succeeded
          localState := { s.localState with live := some after, activeSend := none } }
  | read (s : State) (h : History)
      (selection : s.selected = some h.session) (owner : h.session.seat = s.seat) :
      Step s (.read h) { s with localState := { s.localState with
        loaded := some h.session, readHistory := some h } }
  | resume (s : State) (h : History)
      (selection : s.selected = some h.session) (owner : h.session.seat = s.seat)
      (read : s.localState.readHistory = some h) :
      Step s (.resume h) { s with localState := { s.localState with live := some h, activeSend := none } }
  | resumeFailed (s : State) :
      Step s .resumeFailed { s with localState := s.localState.failedRestore }
  | newConversation (s : State) (old : Session) (h : History)
      (failed : s.localState.resumeFailed = true) (selected : s.selected = some old)
      (owner : h.session.seat = s.seat) (samePlace : h.session.place = s.place)
      (different : h.session ≠ old) :
      Step s (.newConversation h) { s with selected := some h.session, localState := { live := some h } }
  | flushSucceeded (s : State) :
      Step s .flushSucceeded { s with localState := { s.localState with saveResult := .succeeded } }
  | flushFailed (s : State) :
      Step s .flushFailed { s with localState := { s.localState with saveResult := .failed } }
  | reconnect (s : State) : Step s .reconnect { s with previous := .unknown }
  | targetResolved (s : State) (pending : Pending) (found : s.pending = some pending) :
      Step s (.targetResolved pending.ref)
        { s with pending := none, localState := { s.localState with activeSend := none } }
  | forget (s : State) : Step s .forget { s with localState := {} }

/-- 一席の局所操作はその席と場の識別子を変えない。 -/
theorem identity_step {s t : State} {event : Event} (step : Step s event t) :
    t.place = s.place ∧ t.seat = s.seat := by
  cases step <;> exact ⟨rfl, rfl⟩

/-- 発行が成立すると、対象の未終結はなく直前の状態が failed ではない。 -/
theorem issue_inversion {s t : State} {ref input : Nat} {history : History}
    (step : Step s (.issue ref input history) t) :
    s.pending = none ∧ s.previous ≠ .failed ∧ s.localState.live = some history ∧
      t.pending = some ⟨ref, history, input⟩ ∧ t.localState.activeSend = some ref := by
  cases step
  exact ⟨by assumption, by assumption, by assumption, rfl, rfl⟩

/-- 失敗または明示 unknown の返却は、同じ対象を終結し failed にする。 -/
theorem failed_inversion {s t : State} {ref : Nat} {result : SendResult}
    (step : Step s (.failed ref result) t) :
    ∃ pending, s.pending = some pending ∧ pending.ref = ref ∧ result ≠ .succeeded ∧
      t.pending = none ∧ t.previous = .failed := by
  cases step
  exact ⟨_, by assumption, rfl, by assumption, rfl, rfl⟩

/-- read は選択された席の会話に対する局所観測を作る。 -/
theorem read_inversion {s t : State} {h : History} (step : Step s (.read h) t) :
    s.selected = some h.session ∧ h.session.seat = s.seat ∧
      t.localState.loaded = some h.session ∧ t.localState.readHistory = some h := by
  cases step
  exact ⟨by assumption, by assumption, rfl, rfl⟩

/-- resume は実際に読取済みの同じ会話を live に反映する。 -/
theorem resume_inversion {s t : State} {h : History} (step : Step s (.resume h) t) :
    s.selected = some h.session ∧ h.session.seat = s.seat ∧
      s.localState.readHistory = some h ∧ t.localState.live = some h ∧
      t.localState.activeSend = none := by
  cases step
  exact ⟨by assumption, by assumption, by assumption, rfl, rfl⟩

/-- 任意の通常成功は現 send と live に相関し、既存 Agent 契約から追記を導く。 -/
theorem success_live {s t : State} {ref : Nat} {after : History}
    (step : Step s (.succeeded ref after) t) :
    ∃ pending response leading middle suffix,
      s.pending = some pending ∧ pending.ref = ref ∧
      s.localState.activeSend = some ref ∧ s.localState.live = some pending.before ∧
      t.localState.live = some after ∧ after.session = pending.before.session ∧
      after.branch = pending.before.branch ∧
      after.messages = pending.before.messages ++ leading ++ [pending.input] ++ middle ++ [response] ++ suffix := by
  cases step with
  | succeeded _ pending observed response conductor found call active live session branch before input settlement spec resolved provided =>
    obtain ⟨leading, middle, suffix, adds⟩ := spec.successAdds response resolved provided
    refine ⟨_, response, leading, middle, suffix, found, rfl, active, live, rfl, session, branch, ?_⟩
    rw [settlement, adds, before, input]

/-- conductor 専用の Agent 契約を worker ACP に適用しない。 -/
theorem worker_not_conductor_success {s t : State} {ref : Nat} {h : History} {name : Nat}
    (worker : s.seat = .worker name) : ¬ Step s (.succeeded ref h) t := by
  intro step
  cases step
  simp_all

/-- 未終結の send があれば新しい send は発行できない。 -/
theorem pending_blocks_issue {s t : State} {pending : Pending} {ref input : Nat} {history : History}
    (found : s.pending = some pending) : ¬ Step s (.issue ref input history) t := by
  intro step
  cases step
  simp_all

/-- 局所一段は選択・live・読取の整合を保つ。 -/
theorem valid_step {s t : State} {event : Event} (valid : Valid s) (step : Step s event t) : Valid t := by
  cases step <;> simp_all [Valid, Local.failedRestore]

end Ensemble.Core.NormalShutdownResume.Seats
