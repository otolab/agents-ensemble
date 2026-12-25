/-! # Agent と harness の共通骨格（#1207）

新規設計の暫定下層であり、対応する TypeScript export はない。実装との一致は
未検証。配置は今回の責務を示す仮の path で、将来の TS 配置や公開 API を決めない。

`HarnessState` は寿命の異なる Agent 進行と process 内試行記録、抽象 allocator を
持ち、`stepHarness` が新規 tool 要求と初回結果の相関・取込みを同期的につなぐ。
入力選択は呼出側の政策が指定する。進行状態は一 model 呼出を観測する slice であり、
Agent 全体の同時呼出数や provider 全履歴は定めない。別 Agent の文脈は外側が保持する。

CallId は一 model 内の tool 呼出の識別子である。新規要求は phase / 使用済み call を
検査し、抽象 ID の割当・waiting 記録・未返却の (call, attempt) 対応・使用済み call の
登録・ID 付き送信要求を一遷移で返す。拒否には新状態も effect もない。
ID は owner と単調な連番の組で、一つの owner の初期 harness から遷移で生成する。
同一 process の各 owner に一つの allocator を対応させる責務、実 ID への対応、再起動後の
衝突回避は外側に残る。任意に構築した不正状態の正規化はしない。モデルの同期遷移は
実 I/O や保存との atomicity、結果到着や処理完了を保証しない。

初回結果は ID と観測だけを受け、記録から owner / call を取り出す。元の未返却対応が
現 model にあればその context へ、なければ同 Agent の後続入力へ取り込む。結果返却は
未返却対応だけを消し、使用済み call は model 終了まで残る。同 model では返却後も同じ
call を再使用できない。model 終了は未返却対応と使用済み call を消すが試行記録と
allocator を消さない。次の model は同じ番号を使えるが、古い attempt と混同しない。
不明既報後の遅延確定は元試行の記録のみを更新し、追加提示しない意識的な判断である。
結果や根拠の真正性、実 ID との相関、遅延結果の到着・回収は外側に残る。

新規要求と既存 ID の再送判定は別入口。waiting・unknown・failed・accepted・missing
を区別し、判定は送信しない。確実な送信前失敗の retry 実行は未モデル化であり禁止や
全 tool API の完成を意味しない。外側が実操作を正しく分類する必要があり、内容比較で
新規要求を拒否しない。重複・矛盾した根拠は拒否し、その診断・保持は未決。外部試行 ID
は model send lease ではない。保存・通知、watch 取込みと ack、停止後の復元は対象外。
-/

namespace AgentHarnessContract

/-- Agent、試行、tool 呼出の抽象 ID はそれぞれ異なる役割を持つ。 -/
abbrev AgentId := Nat
/-- 一 owner の allocator による process 内の抽象試行 ID。 -/
structure AttemptId where
  owner : AgentId
  serial : Nat
  deriving Repr, DecidableEq, BEq
/-- 一 model 内の tool 呼出を識別する。別 model では同じ番号を再使用できる。 -/
abbrev CallId := Nat

/-- 外部送信の結果。受付成功は後続処理の完了を意味しない。 -/
inductive Outcome where
  | accepted | failed | unknown
  deriving Repr, DecidableEq, BEq

/-- 元の試行と tool 呼出を付けて Agent に渡す結果。 -/
structure ToolReport where
  owner : AgentId
  call : CallId
  attempt : AttemptId
  outcome : Outcome
  deriving Repr, DecidableEq, BEq

/-- Agent に明示的に受理される入力。内容は抽象値。 -/
inductive Input where
  | external (value : Nat)
  | toolResult (report : ToolReport)
  deriving Repr, DecidableEq, BEq

/-- 一つの tool 呼出。call は内容や元の書き込み ID とは別の識別子。 -/
structure ToolRequest where
  owner : AgentId
  call : CallId
  target : Nat
  body : Nat
  deriving Repr, DecidableEq, BEq

/-- 入力の選択、提示、model send 要求と受付は別の段階。 -/
inductive Phase where
  | idle
  | selected (input : Input)
  | presented (input : Input)
  | requested (input : Input)
  | running (input : Input)
  deriving Repr, DecidableEq, BEq

/-- model の結果。内容は抽象値であり、実際の応答や意味理解を保証しない。 -/
inductive ModelResult where
  | completed (value : Nat) | failed | unknown
  deriving Repr, DecidableEq, BEq

/-- 提示した入力と処理した model 結果。provider の全履歴ではない。 -/
inductive ContextItem where
  | input (input : Input)
  | modelResult (result : ModelResult)
  deriving Repr, DecidableEq, BEq

/-- 一 Agent の進行、未返却対応、現 model の使用済み call。provider 全履歴ではない。 -/
structure AgentState where
  owner : AgentId
  pending : List Input := []
  context : List ContextItem := []
  phase : Phase := .idle
  outstanding : List (CallId × AttemptId) := []
  usedCalls : List CallId := []
  deriving Repr, DecidableEq, BEq

/-- 呼出側が実行し、結果を別イベントで戻す要求。 -/
inductive AgentEffect where
  | sendModel (input : Input)
  deriving Repr, DecidableEq, BEq

/-- Agent の入力と model／tool 実行の境界。 -/
inductive AgentEvent where
  | accept (input : Input)
  | select (input : Input)
  | present
  | requestModel
  | modelAccepted
  | modelRejected
  | requestTool (call : CallId) (attempt : AttemptId)
  | receiveTool (report : ToolReport)
  | modelFinished (result : ModelResult)
  deriving Repr, DecidableEq, BEq

/-- Agent の不正な段階、候補、結果の宛先、tool 呼出の不一致を拒否する。 -/
inductive AgentError where
  | wrongPhase | notPending | wrongOwner | duplicateCall | unknownCall
  deriving Repr, DecidableEq, BEq

/-- 同期遷移の結果。effect は外部の実行成功を意味しない。 -/
structure AgentTransition where
  state : AgentState
  effects : List AgentEffect
  deriving Repr, DecidableEq, BEq

/-- Agent への受理・選択・提示と model／tool の要求・結果を一段ずつ進める。 -/
def stepAgent (s : AgentState) (e : AgentEvent) : Except AgentError AgentTransition :=
  match e with
  | .accept input =>
      match input with
      | .toolResult report =>
          if report.owner != s.owner then .error .wrongOwner
          else .ok ⟨{ s with pending := s.pending ++ [input] }, []⟩
      | .external _ => .ok ⟨{ s with pending := s.pending ++ [input] }, []⟩
  | .select input =>
      match s.phase with
      | .idle =>
          if s.pending.contains input then
            .ok ⟨{ s with pending := s.pending.erase input, phase := .selected input }, []⟩
          else .error .notPending
      | _ => .error .wrongPhase
  | .present =>
      match s.phase with
      | .selected input => .ok ⟨{ s with context := s.context ++ [.input input], phase := .presented input }, []⟩
      | _ => .error .wrongPhase
  | .requestModel =>
      match s.phase with
      | .presented input => .ok ⟨{ s with phase := .requested input }, [.sendModel input]⟩
      | _ => .error .wrongPhase
  | .modelAccepted =>
      match s.phase with
      | .requested input => .ok ⟨{ s with phase := .running input }, []⟩
      | _ => .error .wrongPhase
  | .modelRejected =>
      match s.phase with
      | .requested _ => .ok ⟨{ s with phase := .idle, context := s.context ++ [.modelResult .failed] }, []⟩
      | _ => .error .wrongPhase
  | .requestTool call attempt =>
      match s.phase with
      | .running _ =>
          if s.usedCalls.contains call then .error .duplicateCall
          else .ok ⟨{ s with outstanding := s.outstanding ++ [(call, attempt)], usedCalls := s.usedCalls ++ [call] }, []⟩
      | _ => .error .wrongPhase
  | .receiveTool report =>
      match s.phase with
      | .running _ =>
          if report.owner != s.owner then .error .wrongOwner
          else if !s.outstanding.contains (report.call, report.attempt) then .error .unknownCall
          else .ok ⟨{ s with outstanding := s.outstanding.erase (report.call, report.attempt), context := s.context ++ [.input (.toolResult report)] }, []⟩
      | _ => .error .wrongPhase
  | .modelFinished result =>
      match s.phase with
      | .running _ => .ok ⟨{ s with phase := .idle, outstanding := [], usedCalls := [], context := s.context ++ [.modelResult result] }, []⟩
      | _ => .error .wrongPhase

/-- 応答を待つ状態と、観測された三つの結果を区別する。 -/
inductive AttemptStatus where
  | waiting | observed (outcome : Outcome)
  deriving Repr, DecidableEq, BEq

/-- 送信先・内容と元の呼出を保持する一試行。 -/
structure Attempt where
  id : AttemptId
  request : ToolRequest
  status : AttemptStatus
  deriving Repr, DecidableEq, BEq

/-- 保持中の試行。process をまたぐ復元を表さない。 -/
structure AttemptState where
  records : List Attempt := []
  deriving Repr, DecidableEq, BEq

/-- 外部実行層へ出す一回の送信要求。 -/
structure SendEffect where
  attempt : AttemptId
  request : ToolRequest
  deriving Repr, DecidableEq, BEq

/-- 重複した ID、未知の ID、不適切な結果遷移を区別する。 -/
inductive AttemptError where
  | duplicateId | unknownId | incompatibleResult
  deriving Repr, DecidableEq, BEq

/-- 統合入口で割り当てた ID の試行を記録する補助関数。call 番号は世代を跨ぎ得る。 -/
def beginAttempt (s : AttemptState) (id : AttemptId) (request : ToolRequest) : Except AttemptError (AttemptState × SendEffect) :=
  if s.records.any (fun a => a.id == id) then .error .duplicateId
  else .ok (⟨s.records ++ [⟨id, request, .waiting⟩]⟩, ⟨id, request⟩)

/-- 初回結果は Agent に返す。遅延確定は記録のみ更新し report を返さない。 -/
structure Observation where
  state : AttemptState
  report : Option ToolReport
  deriving Repr, DecidableEq, BEq

/-- 該当 ID の記録だけを更新する。ID の一意性は beginAttempt と外側の前提に依存する。 -/
private def updateAttempt (s : AttemptState) (id : AttemptId) (outcome : Outcome) : AttemptState :=
  ⟨s.records.map fun a => if a.id == id then { a with status := .observed outcome } else a⟩

/-- 初回結果または不明後に受領した確定根拠を、元の試行だけに反映する。 -/
def observeAttempt (s : AttemptState) (id : AttemptId) (outcome : Outcome) : Except AttemptError Observation :=
  match s.records.find? (fun a => a.id == id) with
  | none => .error .unknownId
  | some a =>
      match a.status with
      | .waiting => .ok ⟨updateAttempt s id outcome, some ⟨a.request.owner, a.request.call, id, outcome⟩⟩
      | .observed .unknown =>
          match outcome with
          | .unknown => .error .incompatibleResult
          | _ => .ok ⟨updateAttempt s id outcome, none⟩
      | .observed _ => .error .incompatibleResult

/-- 再送判断の五つの区分。いずれも自ら送信を実行しない。 -/
inductive ReplayDecision where
  | waiting | forbiddenUnknown | policyRequired | alreadyAccepted | unknownId
  deriving Repr, DecidableEq, BEq

/-- 待機、不明、確実な失敗、受付済み、記録なしを区別する。 -/
def checkReplay (s : AttemptState) (id : AttemptId) : ReplayDecision :=
  match s.records.find? (fun a => a.id == id) with
  | none => .unknownId
  | some a =>
      match a.status with
      | .waiting => .waiting
      | .observed .unknown => .forbiddenUnknown
      | .observed .failed => .policyRequired
      | .observed .accepted => .alreadyAccepted

/-- 一 Agent の進行、別寿命の試行記録、owner 内の次の抽象 ID。 -/
structure HarnessState where
  agent : AgentState
  attempts : AttemptState := {}
  nextSerial : Nat := 0
  deriving Repr, DecidableEq, BEq

/-- 空の記録と allocator から一 Agent の harness を開始する。 -/
def initialHarness (owner : AgentId) : HarnessState :=
  { agent := { owner := owner } }

/-- 通常入口。tool report と新規試行 ID を外から直接注入しない。 -/
inductive HarnessEvent where
  | agent (event : AgentEvent)
  | requestTool (call : CallId) (target body : Nat)
  | observe (id : AttemptId) (outcome : Outcome)
  | replay (id : AttemptId)
  deriving Repr, DecidableEq, BEq

/-- 外部で実行する要求。送信の完了・保存を表さない。 -/
inductive HarnessEffect where
  | sendModel (input : Input)
  | sendTool (send : SendEffect)
  deriving Repr, DecidableEq, BEq

/-- 内部専用イベント、不正な Agent 遷移、試行の拒否を区別する。 -/
inductive HarnessError where
  | internalEvent | agent (error : AgentError) | attempt (error : AttemptError)
  deriving Repr, DecidableEq, BEq

/-- 成功した同期遷移。再送判定は effect ではなく値として返す。 -/
structure HarnessTransition where
  state : HarnessState
  effects : List HarnessEffect := []
  replay : Option ReplayDecision := none
  deriving Repr, DecidableEq, BEq

/-- Agent の補助 effect を統合入口の effect に変換する。 -/
private def liftAgentEffect : AgentEffect → HarnessEffect
  | .sendModel input => .sendModel input

/-- 要求・記録・対応付けと初回結果の取込みを一同期遷移として返す。 -/
def stepHarness (s : HarnessState) (e : HarnessEvent) : Except HarnessError HarnessTransition := do
  match e with
  | .agent event =>
      match event with
      | .requestTool _ _ | .receiveTool _ | .accept (.toolResult _) => .error .internalEvent
      | _ =>
          let t ← (stepAgent s.agent event).mapError HarnessError.agent
          .ok ⟨{ s with agent := t.state }, t.effects.map liftAgentEffect, none⟩
  | .requestTool call target body =>
      let id : AttemptId := ⟨s.agent.owner, s.nextSerial⟩
      let agent ← (stepAgent s.agent (.requestTool call id)).mapError HarnessError.agent
      let request : ToolRequest := ⟨s.agent.owner, call, target, body⟩
      let (attempts, send) ← (beginAttempt s.attempts id request).mapError HarnessError.attempt
      .ok ⟨{ agent := agent.state, attempts := attempts, nextSerial := s.nextSerial + 1 }, [.sendTool send], none⟩
  | .observe id outcome =>
      let observation ← (observeAttempt s.attempts id outcome).mapError HarnessError.attempt
      match observation.report with
      | none => .ok ⟨{ s with attempts := observation.state }, [], none⟩
      | some report =>
          let event : AgentEvent :=
            if s.agent.outstanding.contains (report.call, report.attempt) then .receiveTool report
            else .accept (.toolResult report)
          let agent ← (stepAgent s.agent event).mapError HarnessError.agent
          .ok ⟨{ s with agent := agent.state, attempts := observation.state }, [], none⟩
  | .replay id => .ok ⟨s, [], some (checkReplay s.attempts id)⟩

end AgentHarnessContract
