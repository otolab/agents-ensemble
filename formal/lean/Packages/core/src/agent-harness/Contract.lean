/-! # Agent と harness の共通骨格（#1207）

新規設計の暫定下部であり、対応する TypeScript export はない。実装との一致は
未検証。配置は今回の責務を示す仮の path で、将来の TS 配置や公開 API を決めない。

Agent の進行と外部 tool 送信の試行は別の同期状態である。入力は外から取得し、
選択は呼出側の政策が候補を指定する。I/O、非同期実行、provider 履歴、スレッドの
保存・通知、watch の取込みと ack、停止後の復元は対象外。この進行状態は一つの
model 呼出を観測する slice であり、Agent 全体の同時呼出数を定めない。Agent ごとに
別の文脈を外側が保持し、二者の別 OS process は要求しない。
元の model の実行中は、その Agent が要求した未返却 call の初回 report を
`receiveTool` で明示的に渡せる。model 終了時には未返却 call が進行状態から消えるが、
試行記録は別に残る。終了後に初回結果（不明または確定）を受け取った場合は、
外側が既存の `accept (.toolResult report)` へ渡し、後続入力として受理できる。
実際の配送・結果と試行の相関は外側の責務であり、到着や処理完了は保証しない。

試行 ID と tool 呼出 ID は外側が供給する抽象値。実際の一意な発行、process を
またぐ衝突回避、実行層の ID と結果の正しい相関、保存上限や欠落は未接続。
空の記録から遷移だけで進む場合、保持中の ID と (owner, call) の再使用を拒否する。
新規 call の (owner, call) が保持中の試行と重複しないことは外側の前提。`requestTool`
の成功は `beginAttempt` の成功を意味せず、その拒否を Agent に返す経路は未モデル化。
任意に構築された不正な記録の正規化や、削除後・再起動後の一意性は証明しない。
`beginAttempt` は新しい tool 呼出用であり、確実な送信前失敗の retry の実行は
モデル化せず、その政策を禁止・決定しない。外部試行 ID は model send の lease ではない。

外側が実際の自動再送を正しく同一試行に分類することは未接続であり、新規 call を
装った再送を内容比較で検出しない。一度返した不明結果が後で確定したときは、
元の試行の記録だけを更新し、新たな送信や Agent への通知を起こさない。これは
上記の「model 終了後に初めて結果が届く」経路とは異なる、意識的な設計判断である。
矛盾・重複する根拠の診断や保持は未決で、
ここでは状態を変更せず呼出側に拒否を返す。遅延結果の到着や回収は保証しない。
-/

namespace AgentHarnessContract

/-- Agent、試行、tool 呼出の抽象 ID はそれぞれ異なる役割を持つ。 -/
abbrev AgentId := Nat
/-- 外部送信の一試行を識別する。 -/
abbrev AttemptId := Nat
/-- 一つの Agent による新しい tool 呼出を識別する。 -/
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

/-- 一 Agent の一つの進行と未返却 call。全呼出の同時数や provider の全履歴は定めない。 -/
structure AgentState where
  owner : AgentId
  pending : List Input := []
  context : List ContextItem := []
  phase : Phase := .idle
  outstanding : List CallId := []
  deriving Repr, DecidableEq, BEq

/-- 呼出側が実行し、結果を別イベントで戻す要求。 -/
inductive AgentEffect where
  | sendModel (input : Input)
  | sendTool (request : ToolRequest)
  deriving Repr, DecidableEq, BEq

/-- Agent の入力と model／tool 実行の境界。 -/
inductive AgentEvent where
  | accept (input : Input)
  | select (input : Input)
  | present
  | requestModel
  | modelAccepted
  | modelRejected
  | requestTool (call : CallId) (target body : Nat)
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
  | .requestTool call target body =>
      match s.phase with
      | .running _ =>
          if s.outstanding.contains call then .error .duplicateCall
          else .ok ⟨{ s with outstanding := s.outstanding ++ [call] }, [.sendTool ⟨s.owner, call, target, body⟩]⟩
      | _ => .error .wrongPhase
  | .receiveTool report =>
      match s.phase with
      | .running _ =>
          if report.owner != s.owner then .error .wrongOwner
          else if !s.outstanding.contains report.call then .error .unknownCall
          else .ok ⟨{ s with outstanding := s.outstanding.erase report.call, context := s.context ++ [.input (.toolResult report)] }, []⟩
      | _ => .error .wrongPhase
  | .modelFinished result =>
      match s.phase with
      | .running _ => .ok ⟨{ s with phase := .idle, outstanding := [], context := s.context ++ [.modelResult result] }, []⟩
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

/-- 重複した ID・呼出、未知の ID、不適切な結果遷移を区別する。 -/
inductive AttemptError where
  | duplicateId | duplicateCall | unknownId | incompatibleResult
  deriving Repr, DecidableEq, BEq

/-- 外部から ID を受け取り、新しい tool 呼出の試行を一つ記録し送信を要求する。 -/
def beginAttempt (s : AttemptState) (id : AttemptId) (request : ToolRequest) : Except AttemptError (AttemptState × SendEffect) :=
  if s.records.any (fun a => a.id == id) then .error .duplicateId
  else if s.records.any (fun a => a.request.owner == request.owner && a.request.call == request.call) then
    .error .duplicateCall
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

/-- 不明試行の自動再送を禁止し、それ以外の retry は政策の判断に残す。 -/
inductive ReplayDecision where
  | forbiddenUnknown | policyRequired | unknownId
  deriving Repr, DecidableEq, BEq

/-- 再送は実行せず、結果不明の試行と他の状態を区別して返す。 -/
def checkReplay (s : AttemptState) (id : AttemptId) : ReplayDecision :=
  match s.records.find? (fun a => a.id == id) with
  | none => .unknownId
  | some a =>
      match a.status with
      | .observed .unknown => .forbiddenUnknown
      | _ => .policyRequired

end AgentHarnessContract
