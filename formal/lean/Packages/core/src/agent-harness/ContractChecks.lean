import «core».src.«agent-harness».Contract

/-! # 共通骨格の局所検査

有限例は指定された入力と段階に限る。runtime、外部 effect の実行、ID の発行や
上部との refinement は検証しない。 -/

namespace AgentHarnessContract.Checks
open AgentHarnessContract

/-- 受理順ではなく政策が二番目を選べる Agent の例。 -/
def selectedByPolicy : Option AgentState := do
  let a ← (stepAgent { owner := 1 } (.accept (.external 10))).toOption
  let b ← (stepAgent a.state (.accept (.external 20))).toOption
  let c ← (stepAgent b.state (.select (.external 20))).toOption
  some c.state

#guard selectedByPolicy == some ⟨1, [.external 10], [], .selected (.external 20), []⟩
#guard (match stepAgent { owner := 1 } (.select (.external 10)) with | .error .notPending => true | _ => false)
#guard (match stepAgent { owner := 1 } .requestModel with | .error .wrongPhase => true | _ => false)

/-- 外部要求の発行と不明結果の明示的受理から、新しい model 判断までの連続例。 -/
def unknownThenNewCall : Option (AgentState × AttemptState × ToolRequest) := do
  let a ← (stepAgent { owner := 1 } (.accept (.external 7))).toOption
  let b ← (stepAgent a.state (.select (.external 7))).toOption
  let c ← (stepAgent b.state .present).toOption
  let d ← (stepAgent c.state .requestModel).toOption
  if d.effects != [.sendModel (.external 7)] then none else do
    let e ← (stepAgent d.state .modelAccepted).toOption
    let f ← (stepAgent e.state (.requestTool 11 2 42)).toOption
    let some (.sendTool request) := f.effects.head? | none
    let (attempts, send) ← (beginAttempt {} 100 request).toOption
    if send != ⟨100, request⟩ then none else do
      let observed ← (observeAttempt attempts 100 .unknown).toOption
      let some report := observed.report | none
      let g ← (stepAgent f.state (.receiveTool report)).toOption
      let h ← (stepAgent g.state (.modelFinished (.completed 1))).toOption
      let queued ← (stepAgent h.state (.accept (.external 8))).toOption
      let i ← (stepAgent queued.state (.select (.external 8))).toOption
      let j ← (stepAgent i.state .present).toOption
      let k ← (stepAgent j.state .requestModel).toOption
      let l ← (stepAgent k.state .modelAccepted).toOption
      let m ← (stepAgent l.state (.requestTool 12 2 42)).toOption
      let some (.sendTool next) := m.effects.head? | none
      some (m.state, observed.state, next)

/-- model 終了後に初回不明を受け、後続入力として選択・提示する固定例。 -/
def firstUnknownAfterFinish : Option (AgentState × AgentState × AttemptState) := do
  let a ← (stepAgent { owner := 1 } (.accept (.external 7))).toOption
  let b ← (stepAgent a.state (.select (.external 7))).toOption
  let c ← (stepAgent b.state .present).toOption
  let d ← (stepAgent c.state .requestModel).toOption
  let e ← (stepAgent d.state .modelAccepted).toOption
  let f ← (stepAgent e.state (.requestTool 11 2 42)).toOption
  let some (.sendTool request) := f.effects.head? | none
  let (attempts, _) ← (beginAttempt {} 100 request).toOption
  let finished ← (stepAgent f.state (.modelFinished (.completed 1))).toOption
  let observed ← (observeAttempt attempts 100 .unknown).toOption
  let some report := observed.report | none
  if (match stepAgent finished.state (.receiveTool report) with
      | .error .wrongPhase => false | _ => true) then none else do
    let accepted ← (stepAgent finished.state (.accept (.toolResult report))).toOption
    let selected ← (stepAgent accepted.state (.select (.toolResult report))).toOption
    let presented ← (stepAgent selected.state .present).toOption
    some (accepted.state, presented.state, observed.state)

#guard (do
  let (accepted, presented, attempts) ← firstUnknownAfterFinish
  let result ← (observeAttempt attempts 100 .accepted).toOption
  some (accepted.pending, presented.context.contains (.input (.toolResult ⟨1, 11, 100, .unknown⟩)),
    result.report)) == some ([.toolResult ⟨1, 11, 100, .unknown⟩], true, none)

/-- 返却済み call の再要求は Agent 側で受理されても、保持済み試行側は拒否する。 -/
def reusedCallAfterReport : Option Bool := do
  let a ← (stepAgent { owner := 1 } (.accept (.external 7))).toOption
  let b ← (stepAgent a.state (.select (.external 7))).toOption
  let c ← (stepAgent b.state .present).toOption
  let d ← (stepAgent c.state .requestModel).toOption
  let e ← (stepAgent d.state .modelAccepted).toOption
  let first ← (stepAgent e.state (.requestTool 11 2 42)).toOption
  let some (.sendTool request) := first.effects.head? | none
  let (attempts, _) ← (beginAttempt {} 100 request).toOption
  let observed ← (observeAttempt attempts 100 .accepted).toOption
  let some report := observed.report | none
  let received ← (stepAgent first.state (.receiveTool report)).toOption
  let second ← (stepAgent received.state (.requestTool 11 2 42)).toOption
  let some (.sendTool repeated) := second.effects.head? | none
  some (repeated == request && second.state.outstanding == [11] &&
    match beginAttempt observed.state 101 repeated with | .error .duplicateCall => true | _ => false)

#guard reusedCallAfterReport == some true

/-- 例で作った不明試行と、同内容の新しい tool 呼出。 -/
def unknownExample : Option (AttemptState × ToolRequest) := do
  let (_, attempts, request) ← unknownThenNewCall
  some (attempts, request)

#guard unknownThenNewCall.isSome
#guard (do
  let (agent, _, _) ← unknownThenNewCall
  some (agent.context.contains (.input (.toolResult ⟨1, 11, 100, .unknown⟩)))) == some true
#guard (match stepAgent { owner := 1, phase := .running (.external 7), outstanding := [11] }
    (.receiveTool ⟨1, 12, 100, .accepted⟩) with | .error .unknownCall => true | _ => false)
#guard (match stepAgent { owner := 1, phase := .running (.external 7), outstanding := [11] }
    (.requestTool 11 2 42) with | .error .duplicateCall => true | _ => false)
#guard (do
  let (attempts, request) ← unknownExample
  let (next, _) ← (beginAttempt attempts 101 request).toOption
  some (checkReplay attempts 100, next.records.length, request.target, request.body)) ==
    some (.forbiddenUnknown, 2, 2, 42)

/-- 同内容の二試行のうち、後者を不明とした状態。 -/
def twoAttempts : Option AttemptState := do
  let (attempts, request) ← unknownExample
  let (next, _) ← (beginAttempt attempts 101 request).toOption
  let observed ← (observeAttempt next 101 .unknown).toOption
  some observed.state

/-- 遅れた結果は元 ID だけに反映し、Agent への追加 report を出さない。 -/
def lateResult : Option Observation := do
  let attempts ← twoAttempts
  (observeAttempt attempts 100 .accepted).toOption

#guard (do
  let result ← lateResult
  let a ← result.state.records.find? (fun r => r.id == 100)
  let b ← result.state.records.find? (fun r => r.id == 101)
  some (a.status, b.status, result.report)) ==
    some (.observed .accepted, .observed .unknown, none)
#guard (do
  let attempts ← twoAttempts
  some (match observeAttempt attempts 999 .accepted with | .error .unknownId => true | _ => false)) == some true
#guard (do
  let attempts ← twoAttempts
  let original ← attempts.records.head?
  some (match beginAttempt attempts 102 original.request with | .error .duplicateCall => true | _ => false)) == some true
#guard (do
  let (attempts, request) ← unknownExample
  some (match beginAttempt attempts 100 request with | .error .duplicateId => true | _ => false)) == some true
#guard (do
  let attempts ← twoAttempts
  some (checkReplay attempts 101)) == some .forbiddenUnknown
#guard (do
  let (attempts, request) ← unknownExample
  let (next, _) ← (beginAttempt attempts 102 request).toOption
  let result ← (observeAttempt next 102 .failed).toOption
  some (result.report, checkReplay result.state 102)) ==
    some (some ⟨1, 12, 102, .failed⟩, .policyRequired)
#guard (do
  let (attempts, request) ← unknownExample
  let (next, _) ← (beginAttempt attempts 102 request).toOption
  let result ← (observeAttempt next 102 .accepted).toOption
  some result.report) == some (some ⟨1, 12, 102, .accepted⟩)
#guard (do
  let attempts ← twoAttempts
  let result ← (observeAttempt attempts 100 .accepted).toOption
  some (match observeAttempt result.state 100 .failed with | .error .incompatibleResult => true | _ => false)) == some true

/-- Agent ごとに独立した状態を持つ組。外部が個別に状態を所有する例。 -/
def independentAgents : Option (AgentState × AgentState) := do
  let operator : AgentState := { owner := 1 }
  let assistant : AgentState := { owner := 2 }
  let next ← (stepAgent operator (.accept (.external 7))).toOption
  some (next.state, assistant)

#guard independentAgents == some (⟨1, [.external 7], [], .idle, []⟩, ⟨2, [], [], .idle, []⟩)
#guard (match stepAgent { owner := 2 } (.accept (.toolResult ⟨1, 11, 100, .unknown⟩)) with | .error .wrongOwner => true | _ => false)

/-- 記録内で見つかった不明試行について、自動再送は禁止される。 -/
theorem unknownReplayForbidden (s : AttemptState) (id : AttemptId) (a : Attempt)
    (found : s.records.find? (fun item => item.id == id) = some a)
    (unknown : a.status = .observed .unknown) :
    checkReplay s id = .forbiddenUnknown := by
  simp [checkReplay, found, unknown]

/-- 存在しない ID の結果は拒否される。 -/
theorem missingResultRejected (s : AttemptState) (id : AttemptId) (outcome : Outcome)
    (missing : s.records.find? (fun item => item.id == id) = none) :
    observeAttempt s id outcome = .error .unknownId := by
  simp [observeAttempt, missing]

#print axioms unknownReplayForbidden
#print axioms missingResultRejected

end AgentHarnessContract.Checks
