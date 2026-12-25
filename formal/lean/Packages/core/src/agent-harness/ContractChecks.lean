import «core».src.«agent-harness».Contract

/-! # 共通骨格の局所検査

固定した入力・ID・順序の例であり、全 trace や runtime、実 ID、外部 effect の実行、
上層との refinement は検証しない。 -/

namespace AgentHarnessContract.Checks
open AgentHarnessContract

/-- 統合入口の成功後の状態を取り出す。 -/
def advance (s : HarnessState) (e : HarnessEvent) : Option HarnessState := do
  let t ← (stepHarness s e).toOption
  some t.state

/-- 指定した外部入力を受理・選択・提示し model 受付まで進む。 -/
def startModel (s : HarnessState) (value : Nat) : Option HarnessState := do
  let a ← advance s (.agent (.accept (.external value)))
  let b ← advance a (.agent (.select (.external value)))
  let c ← advance b (.agent .present)
  let d ← (stepHarness c (.agent .requestModel)).toOption
  if d.effects != [.sendModel (.external value)] then none else
    advance d.state (.agent .modelAccepted)

/-- 選択は受理順ではなく呼出側の政策による。 -/
def selectedByPolicy : Option HarnessState := do
  let a ← advance (initialHarness 1) (.agent (.accept (.external 10)))
  let b ← advance a (.agent (.accept (.external 20)))
  advance b (.agent (.select (.external 20)))

#guard (do
  let s ← selectedByPolicy
  some (s.agent.pending, s.agent.phase)) == some ([.external 10], .selected (.external 20))
#guard (match stepHarness (initialHarness 1) (.agent (.select (.external 10))) with
  | .error (.agent .notPending) => true | _ => false)

/-- model 受付後に一回だけ新規試行を開始する。 -/
def firstAttempt : Option HarnessTransition := do
  let running ← startModel (initialHarness 1) 7
  (stepHarness running (.requestTool 11 2 42)).toOption

#guard (do
  let t ← firstAttempt
  some (t.state.nextSerial, t.state.agent.outstanding, t.state.agent.usedCalls, t.state.attempts.records, t.effects)) ==
  some (1, [(11, ⟨1, 0⟩)], [11], [⟨⟨1, 0⟩, ⟨1, 11, 2, 42⟩, .waiting⟩],
    [.sendTool ⟨⟨1, 0⟩, ⟨1, 11, 2, 42⟩⟩])

/-- 拒否は新状態も effect も返さず、元状態で続けると同じ次 ID を使う。 -/
def rejectionIsAtomic : Option Bool := do
  let t ← firstAttempt
  let s := t.state
  let duplicate := stepHarness s (.requestTool 11 2 42)
  let next ← (stepHarness s (.requestTool 12 2 42)).toOption
  some ((match duplicate with | .error (.agent .duplicateCall) => true | _ => false) &&
    next.effects == [.sendTool ⟨⟨1, 1⟩, ⟨1, 12, 2, 42⟩⟩] &&
    next.state.nextSerial == 2 && next.state.attempts.records.length == 2)

#guard rejectionIsAtomic == some true

/-- 初回結果の返却後も同 model の同 call は拒否し、別 call は同内容でも受ける。 -/
def returnedCallRejected (outcome : Outcome) : Option Bool := do
  let first ← firstAttempt
  let returned ← (stepHarness first.state (.observe ⟨1, 0⟩ outcome)).toOption
  let before := returned.state
  let duplicate := stepHarness before (.requestTool 11 2 42)
  let next ← (stepHarness before (.requestTool 12 2 42)).toOption
  let report := Input.toolResult ⟨1, 11, ⟨1, 0⟩, outcome⟩
  some (returned.effects == [] && before.agent.phase == .running (.external 7) &&
    before.agent.context.contains (.input report) && before.agent.outstanding == [] &&
    before.agent.usedCalls == [11] && before.nextSerial == 1 &&
    before.attempts.records == [⟨⟨1, 0⟩, ⟨1, 11, 2, 42⟩, .observed outcome⟩] &&
    (match duplicate with | .error (.agent .duplicateCall) => true | _ => false) &&
    next.effects == [.sendTool ⟨⟨1, 1⟩, ⟨1, 12, 2, 42⟩⟩] &&
    next.state.agent.outstanding == [(12, ⟨1, 1⟩)] &&
    next.state.agent.usedCalls == [11, 12] && next.state.nextSerial == 2 &&
    next.state.attempts.records == before.attempts.records ++ [⟨⟨1, 1⟩, ⟨1, 12, 2, 42⟩, .waiting⟩])

#guard returnedCallRejected .unknown == some true
#guard returnedCallRejected .accepted == some true
#guard returnedCallRejected .failed == some true

/-- model 終了後は同番号を fresh attempt で使用でき、元記録と allocator は保持する。 -/
def callReusedInNextModel (outcome : Outcome) : Option Bool := do
  let first ← firstAttempt
  let returned ← advance first.state (.observe ⟨1, 0⟩ outcome)
  let finished ← advance returned (.agent (.modelFinished (.completed 1)))
  let running ← startModel finished 8
  let next ← (stepHarness running (.requestTool 11 2 42)).toOption
  some (finished.agent.outstanding == [] && finished.agent.usedCalls == [] &&
    finished.attempts == returned.attempts && finished.nextSerial == returned.nextSerial &&
    next.effects == [.sendTool ⟨⟨1, 1⟩, ⟨1, 11, 2, 42⟩⟩] &&
    next.state.agent.outstanding == [(11, ⟨1, 1⟩)] && next.state.agent.usedCalls == [11] &&
    next.state.nextSerial == 2 && next.state.attempts.records ==
      returned.attempts.records ++ [⟨⟨1, 1⟩, ⟨1, 11, 2, 42⟩, .waiting⟩])

#guard callReusedInNextModel .unknown == some true
#guard callReusedInNextModel .accepted == some true
#guard callReusedInNextModel .failed == some true

/-- 不正に組み立てた allocator 衝突でも部分的な Agent 更新や送信を返さない。 -/
def allocatorCollisionRejected : Option Bool := do
  let first ← firstAttempt
  let invalid := { first.state with nextSerial := 0 }
  let rejected := stepHarness invalid (.requestTool 12 2 42)
  some ((match rejected with | .error (.attempt .duplicateId) => true | _ => false) &&
    invalid.agent.outstanding == [(11, ⟨1, 0⟩)] && invalid.nextSerial == 0 &&
    invalid.attempts.records.length == 1)

#guard allocatorCollisionRejected == some true
#guard (match stepHarness (initialHarness 1) (.requestTool 11 2 42) with
  | .error (.agent .wrongPhase) => true | _ => false)
#guard (match stepHarness (initialHarness 1) (.agent (.requestTool 11 ⟨1, 0⟩)) with
  | .error .internalEvent => true | _ => false)
#guard (match stepHarness (initialHarness 1) (.agent (.receiveTool ⟨1, 11, ⟨1, 0⟩, .unknown⟩)) with
  | .error .internalEvent => true | _ => false)
#guard (match stepHarness (initialHarness 1) (.agent (.accept (.toolResult ⟨1, 11, ⟨1, 0⟩, .unknown⟩))) with
  | .error .internalEvent => true | _ => false)

/-- 不明を実行中の元 call に取り込み、新判断で同内容の別試行を始める。 -/
def unknownThenNewCall : Option (HarnessState × HarnessState) := do
  let first ← firstAttempt
  let observed ← (stepHarness first.state (.observe ⟨1, 0⟩ .unknown)).toOption
  if observed.effects != [] then none else do
    let finished ← advance observed.state (.agent (.modelFinished (.completed 1)))
    let running ← startModel finished 8
    let next ← (stepHarness running (.requestTool 12 2 42)).toOption
    if next.effects != [.sendTool ⟨⟨1, 1⟩, ⟨1, 12, 2, 42⟩⟩] then none else
      some (observed.state, next.state)

#guard (do
  let (observed, next) ← unknownThenNewCall
  some (observed.agent.context.contains (.input (.toolResult ⟨1, 11, ⟨1, 0⟩, .unknown⟩)),
    observed.agent.outstanding, checkReplay observed.attempts ⟨1, 0⟩,
    next.attempts.records.length, next.nextSerial)) == some (true, [], .forbiddenUnknown, 2, 2)

/-- 不明既報後の遅延確定は元記録だけを更新し、Agent を変えない。 -/
def lateAfterUnknown : Option Bool := do
  let (_, before) ← unknownThenNewCall
  let t ← (stepHarness before (.observe ⟨1, 0⟩ .accepted)).toOption
  let old ← t.state.attempts.records.find? (fun a => a.id == ⟨1, 0⟩)
  let new ← t.state.attempts.records.find? (fun a => a.id == ⟨1, 1⟩)
  some (t.state.agent == before.agent && t.state.nextSerial == before.nextSerial && t.effects == [] &&
    old.status == .observed .accepted && new.status == .waiting)

#guard lateAfterUnknown == some true

/-- 元 model 終了後の初回不明は後続入力となり、選択・提示できる。 -/
def firstAfterFinish : Option Bool := do
  let first ← firstAttempt
  let finished ← advance first.state (.agent (.modelFinished (.completed 1)))
  let t ← (stepHarness finished (.observe ⟨1, 0⟩ .unknown)).toOption
  let input := Input.toolResult ⟨1, 11, ⟨1, 0⟩, .unknown⟩
  let selected ← advance t.state (.agent (.select input))
  let presented ← advance selected (.agent .present)
  some (t.effects == [] && t.state.agent.pending == [input] &&
    presented.agent.context.contains (.input input) && presented.attempts.records.length == 1)

#guard firstAfterFinish == some true

/-- 次の model が同じ call 番号を使っても、古い試行は現 call に混入しない。 -/
def oldResultDuringNewModel : Option Bool := do
  let first ← firstAttempt
  let finished ← advance first.state (.agent (.modelFinished (.completed 1)))
  let running ← startModel finished 8
  let second ← (stepHarness running (.requestTool 11 2 42)).toOption
  let old ← (stepHarness second.state (.observe ⟨1, 0⟩ .accepted)).toOption
  let oldInput := Input.toolResult ⟨1, 11, ⟨1, 0⟩, .accepted⟩
  let newInput := Input.toolResult ⟨1, 11, ⟨1, 1⟩, .failed⟩
  let new ← (stepHarness old.state (.observe ⟨1, 1⟩ .failed)).toOption
  some (old.effects == [] && old.state.agent.pending == [oldInput] &&
    !old.state.agent.context.contains (.input oldInput) &&
    old.state.agent.outstanding == [(11, ⟨1, 1⟩)] &&
    new.state.agent.context.contains (.input newInput) && new.state.agent.pending == [oldInput] &&
    new.state.agent.outstanding == [] && new.effects == [])

#guard oldResultDuringNewModel == some true

/-- 五つの再送判断は状態を変更せず、送信 effect も出さない。 -/
def replayDecisions : Option Bool := do
  let first ← firstAttempt
  let second ← advance first.state (.requestTool 12 2 42)
  let third ← advance second (.requestTool 13 2 42)
  let fourth ← advance third (.requestTool 14 2 42)
  let unknown ← advance fourth (.observe ⟨1, 1⟩ .unknown)
  let failed ← advance unknown (.observe ⟨1, 2⟩ .failed)
  let s ← advance failed (.observe ⟨1, 3⟩ .accepted)
  let waiting ← (stepHarness s (.replay ⟨1, 0⟩)).toOption
  let uncertain ← (stepHarness s (.replay ⟨1, 1⟩)).toOption
  let failure ← (stepHarness s (.replay ⟨1, 2⟩)).toOption
  let accepted ← (stepHarness s (.replay ⟨1, 3⟩)).toOption
  let missing ← (stepHarness s (.replay ⟨1, 99⟩)).toOption
  some ([waiting.replay, uncertain.replay, failure.replay, accepted.replay, missing.replay] ==
    [some .waiting, some .forbiddenUnknown, some .policyRequired, some .alreadyAccepted, some .unknownId] &&
    [waiting, uncertain, failure, accepted, missing].all (fun t => t.state == s && t.effects == []))

#guard replayDecisions == some true
#guard (do
  let first ← firstAttempt
  some (match stepHarness first.state (.observe ⟨1, 99⟩ .accepted) with
    | .error (.attempt .unknownId) => true | _ => false)) == some true
#guard (do
  let first ← firstAttempt
  let observed ← advance first.state (.observe ⟨1, 0⟩ .accepted)
  some (match stepHarness observed (.observe ⟨1, 0⟩ .failed) with
    | .error (.attempt .incompatibleResult) => true | _ => false)) == some true

/-- 別 owner の harness は別状態と別名前空間を持つ固定例。 -/
def independentAgents : Option Bool := do
  let a ← startModel (initialHarness 1) 7
  let b ← startModel (initialHarness 2) 7
  let first ← (stepHarness a (.requestTool 11 2 42)).toOption
  let second ← (stepHarness b (.requestTool 11 2 42)).toOption
  some (first.effects == [.sendTool ⟨⟨1, 0⟩, ⟨1, 11, 2, 42⟩⟩] &&
    second.effects == [.sendTool ⟨⟨2, 0⟩, ⟨2, 11, 2, 42⟩⟩] &&
    b.attempts.records == [] && b.nextSerial == 0)

#guard independentAgents == some true
#guard (do
  let first ← firstAttempt
  some (match stepHarness first.state (.observe ⟨2, 0⟩ .accepted) with
    | .error (.attempt .unknownId) => true | _ => false)) == some true

/-- 記録内で見つかった不明試行について、自動再送は禁止される。 -/
theorem unknownReplayForbidden (s : AttemptState) (id : AttemptId) (a : Attempt)
    (found : s.records.find? (fun item => item.id == id) = some a)
    (unknown : a.status = .observed .unknown) :
    checkReplay s id = .forbiddenUnknown := by
  simp [checkReplay, found, unknown]

/-- 存在しない ID の結果は局所関数で拒否される。 -/
theorem missingResultRejected (s : AttemptState) (id : AttemptId) (outcome : Outcome)
    (missing : s.records.find? (fun item => item.id == id) = none) :
    observeAttempt s id outcome = .error .unknownId := by
  simp [observeAttempt, missing]

/-- 統合入口の再送判断は状態も effect も変更しない。 -/
theorem replayNoSend (s : HarnessState) (id : AttemptId) :
    stepHarness s (.replay id) = .ok ⟨s, [], some (checkReplay s.attempts id)⟩ := by
  rfl

#print axioms unknownReplayForbidden
#print axioms missingResultRejected
#print axioms replayNoSend

end AgentHarnessContract.Checks
