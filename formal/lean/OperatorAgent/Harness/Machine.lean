import OperatorAgent.Harness.Vocabulary

/-! # 要求列中心の最小 Harness

#1312 issuecomment-7898933221 の初回。要求列は保持の正本で、Batch 包含・実発行知識・
引渡し根拠・終結は別。関数による記録は論理表現であり、全履歴保存を要求しない。
要求整理と Agent への send 直列実行を同じ遷移主体が管理する。ポートに選択者を置かない。

正常／取消等の previous 更新と属性・先行記録の投入条件は、モデルごとに固定する局所関係。
unknown はこの関係に委ねない。failed／hold 解除・進行中 Batch の変更・
一般 selector・複数押出し合成・復元は未記述。回復未記述は外形上の永久停止ではない。
-/
namespace OperatorAgent.Harness.Queue

/-- 一回の呼出し。作用出力時に作り、実発行・Batch 全体の根拠を別々に反映する。 -/
structure Call where
  batch : Batch
  issued : Bool := false
  handed : Bool := false
  ending : Option Ending := none
  operationOrigins : List Ref := []
  deriving DecidableEq, Repr

/-- 制御試行。元要求と対象は返却時にも変えない。 -/
structure ControlAttempt where
  request : Ref
  target : Ref
  kind : ControlKind
  returned : Bool := false
  deriving DecidableEq, Repr

/-- 要求・呼出し・制御・前回状態・停止理由を一主体で管理する。優先印も要求の管理情報。 -/
structure State where
  requests : List Request := []
  priority : List Ref := []
  calls : Ref → Option Call := fun _ => none
  controls : Ref → Option ControlAttempt := fun _ => none
  previous : Previous := .unknown
  stopped : Bool := false
  /-- 要求に従属する未出力予定印。対象/種類は要求が正本。 -/
  planned : List Ref := []

/-- 指定参照だけを更新する。論理 occurrence の対応を保存するための内部操作。 -/
def put (f : Ref → Option α) (ref : Ref) (value : α) : Ref → Option α :=
  fun other => if other = ref then some value else f other

/-- 作用出力済みで、直接返却も resume 判明もない呼出し。 -/
def Active (s : State) (ref : Ref) : Prop :=
  ∃ call, s.calls ref = some call ∧ call.ending = none

/-- 内容を持つ受付であること。control 要求を Batch に混ぜない。 -/
def IsMessage (r : Request) : Prop := ∃ message, r.body = .message message

/-- 受付の操作印と body/対象入力の整合。一般の意図解釈ではない。 -/
def WellFormed (s : State) (r : Request) : Prop :=
  match r.operation with
  | .unclassified => True
  | .ordinary => IsMessage r
  | .escape => ∃ target, r.body = .control target .cancel
  | .push input => (∃ target, r.body = .control target .interrupt) ∧
      ∃ message ∈ s.requests, message.ref = input ∧ IsMessage message

/-- 通常入力は受付と同時に有効な最優先印を付ける。消費される次 Batch 専用印ではない。 -/
def acceptPriority (s : State) (r : Request) : List Ref :=
  if r.operation = .ordinary then r.ref :: s.priority else s.priority

/-- 機械の固定パラメータ。実行途中に差し替えず、previous 全体の任意更新口にしない。 -/
structure Policy where
  /-- 未決の正常／取消等だけの局所更新関係。unknown の更新には使わない。 -/
  returned : SendResult → Previous → Previous → Prop
  /-- 属性・先行呼出し記録に関する局所投入条件。failed・停止・非重複はここへ隠さない。 -/
  eligible : (Ref → Option Call) → Request → Prop

/-- 保持されたメッセージが局所投入条件を満たす。受付順と選択順を混同しない。 -/
def Eligible (p : Policy) (s : State) (r : Request) : Prop :=
  r ∈ s.requests ∧ IsMessage r ∧ p.eligible s.calls r

/-- 優先化を後から行った入力を先に扱う内部候補。受付順や内容は変更しない。 -/
def Ahead (s : State) (high low : Ref) : Prop :=
  high ∈ s.priority ∧ (low ∉ s.priority ∨ s.priority.idxOf high < s.priority.idxOf low)

/-- 優先印を実際の選択制約にする。適格な優先入力を抜いて劣後入力だけを選ばない。 -/
def Selection (p : Policy) (s : State) (batch : Batch) : Prop :=
  batch ≠ [] ∧ batch.Nodup ∧
  (∀ r ∈ batch, Eligible p s r) ∧
  (∀ high low, high ∈ s.requests → low ∈ batch → Ahead s high.ref low.ref →
    Eligible p s high → high ∈ batch)

/-- send の主要必要条件。終結のみでは十分でも送信義務でもない。 -/
def CanSend (p : Policy) (s : State) (ref : Ref) (batch : Batch) : Prop :=
  s.calls ref = none ∧ s.previous ≠ .failed ∧ s.stopped = false ∧
  (∀ old, ¬ Active s old) ∧ Selection p s batch

/-- 発行判断に使う一操作の条件。対象終結を Policy.eligible に隠さない。 -/
def OperationReady (s : State) (r : Request) (batch : Batch) : Prop :=
  r ∈ s.requests ∧ WellFormed s r ∧
  match r.operation with
  | .ordinary => r ∈ batch
  | .push input => ∃ target call message,
      r.body = .control target .interrupt ∧ s.calls target = some call ∧ call.ending ≠ none ∧
      message ∈ s.requests ∧ message.ref = input ∧ IsMessage message ∧ message ∈ batch
  | _ => False

/-- 個別操作の制御だけが予定印を要する。未分類の既存制御は分類し直さない。 -/
def ControlPlanned (s : State) (r : Request) : Prop :=
  r.operation = .unclassified ∨ r.ref ∈ s.planned

/-- 対象呼出しの一更新。同じ対象の Batch を再構成しない。 -/
def updateCall (s : State) (ref : Ref) (call : Call) : State :=
  { s with calls := put s.calls ref call }

/-- 対象終結と previous 反映を一状態更新で行う。 -/
def finish (s : State) (ref : Ref) (call : Call) (ending : Ending)
    (previous : Previous) : State :=
  { updateCall s ref { call with ending := some ending } with previous := previous }

/-- 初回の共用遷移。外向き作用のない行は空の作用列を返す。
観測は相関済み論理入力であり、生通知の異常分類・廃棄規則ではない。 -/
inductive Step (p : Policy) : State → Input → List Effect → State → Prop where
  | accept (s : State) (r : Request)
      (fresh : ∀ old ∈ s.requests, old.ref ≠ r.ref) (valid : WellFormed s r) :
      Step p s (.accept r) [.accepted r.ref]
        { s with requests := s.requests ++ [r], priority := acceptPriority s r }
  | prioritize (s : State) (r : Request) (held : r ∈ s.requests) (message : IsMessage r) :
      Step p s (.prioritize r.ref) []
        { s with priority := r.ref :: s.priority }
  | send (s : State) (ref : Ref) (batch : Batch) (ready : CanSend p s ref batch) :
      Step p s (.send ref batch) [.send ref batch]
        (updateCall s ref ⟨batch, false, false, none, []⟩)
  | sendFor (s : State) (r : Request) (ref : Ref) (batch : Batch)
      (ready : CanSend p s ref batch) (operation : OperationReady s r batch) :
      Step p s (.sendFor r.ref ref batch) [.send ref batch]
        (updateCall s ref ⟨batch, false, false, none, [r.ref]⟩)
  | planControl (s : State) (r : Request) (target : Ref) (kind : ControlKind)
      (held : r ∈ s.requests) (valid : WellFormed s r)
      (body : r.body = .control target kind) (classified : r.operation ≠ .unclassified)
      (absent : r.ref ∉ s.planned) (active : Active s target) :
      Step p s (.planControl r.ref) [] { s with planned := r.ref :: s.planned }
  | withdraw (s : State) (r : Request) (target : Ref) (kind : ControlKind) (call : Call)
      (held : r ∈ s.requests) (body : r.body = .control target kind)
      (planned : r.ref ∈ s.planned) (found : s.calls target = some call) (ended : call.ending ≠ none) :
      Step p s (.withdraw r.ref) [] { s with planned := s.planned.filter (· != r.ref) }
  | issued (s : State) (ref : Ref) (call : Call) (found : s.calls ref = some call) :
      Step p s (.issued ref) [] (updateCall s ref { call with issued := true })
  | handoff (s : State) (ref : Ref) (call : Call)
      (found : s.calls ref = some call) :
      Step p s (.handoff ref) []
        (updateCall s ref { call with issued := true, handed := true })
  | report (s : State) (ref : Ref) (call : Call) (request : Request)
      (found : s.calls ref = some call) (issued : call.issued = true)
      (handed : call.handed = true) (member : request ∈ call.batch) :
      Step p s (.report ref request.ref) [.report ref request.ref] s
  | unknown (s : State) (ref : Ref) (call : Call)
      (found : s.calls ref = some call) (unsettled : call.ending = none) :
      Step p s (.returned ref .unknown) [] (finish s ref call (.returned .unknown) .failed)
  | returned (s : State) (ref : Ref) (call : Call) (result : SendResult) (previous : Previous)
      (found : s.calls ref = some call) (unsettled : call.ending = none)
      (known : result ≠ .unknown) (localUpdate : p.returned result s.previous previous) :
      Step p s (.returned ref result) [] (finish s ref call (.returned result) previous)
  | resumed (s : State) (ref : Ref) (call : Call) (recorded : Recorded)
      (found : s.calls ref = some call) (unsettled : call.ending = none) :
      Step p s (.resumed ref recorded) [] (finish s ref call (.resumed recorded) s.previous)
  | control (s : State) (attempt : Ref) (r : Request) (target : Ref) (kind : ControlKind)
      (held : r ∈ s.requests) (body : r.body = .control target kind)
      (fresh : s.controls attempt = none) (unsettled : Active s target)
      (valid : WellFormed s r) (planned : ControlPlanned s r) :
      Step p s (.control attempt r.ref) [.control attempt r.ref target kind]
        { s with
          controls := put s.controls attempt ⟨r.ref, target, kind, false⟩
          planned := s.planned.filter (· != r.ref) }
  | controlReturned (s : State) (attempt : Ref) (c : ControlAttempt)
      (found : s.controls attempt = some c) (waiting : c.returned = false) :
      Step p s (.controlReturned attempt) []
        { s with controls := put s.controls attempt { c with returned := true } }
  | resumeFailed (s : State) :
      Step p s .resumeFailed [.notifyHuman] { s with stopped := true }

/-- 空の整合する開始点。任意 previous を許し、成功だけを初期値としない。 -/
def initial (previous : Previous) : State := { previous := previous }

/-- 同じ固定 Policy による有限の到達。復元・現実の callback 順は表さない。 -/
inductive Reachable (p : Policy) : State → Prop where
  | initial (previous : Previous) : Reachable p (initial previous)
  | next {s input effects t} : Reachable p s → Step p s input effects t → Reachable p t

end OperatorAgent.Harness.Queue
