import External.Runtime.AgentSession

/-! # 設定された理想AgentのTool対象部分（#1330）

提供・識別・引数と、元経路に戻る結果を表す語彙。既存AgentSessionを変更せず、
対応する有効なcallTool/toolResult段を併記する。任意の既存Agent/providerが
この設定に従うという新仮定ではない。Tool本体は部分関数の条件付きmockだけである。
-/
namespace External.Runtime.ToolProtocol

/-- Tool識別と引数。自然文の意味判定や実SDK schemaではない。 -/
structure Call where
  tool : Nat
  arguments : List Nat
  deriving DecidableEq, Repr

/-- 実行前に固定する提供一覧とraw行為の部分表現。結果からdecoderを選ばない。 -/
structure Configuration where
  offered : List Nat
  decode : Nat → Option Call

/-- 同じAgentのTool側設定のview。sessionの複製や第二Agentではない。
noneはまだ提供しておらず、some []とは異なる。 -/
structure AgentView where
  session : AgentSession.State
  tools : Option (List Nat)

/-- Harnessだけでなく理想Agent側に提供された構成を保持する。 -/
def provide (agent : AgentView) (tools : List Nat) : AgentView :=
  { agent with tools := some tools }

/-- Agentに同じ一覧を提供済みで、識別がその一覧に含まれる場合だけ型付き要求にする。
未対応raw行為の不在・失敗・普通応答を推論するものではない。 -/
def interpret (config : Configuration) (tools : Option (List Nat)) (raw : Nat) : Option Call := do
  let call ← config.decode raw
  if tools = some config.offered ∧ call.tool ∈ config.offered then some call else none

/-- 型付き解釈は同じAgent側の利用可能性と固定decoderの双方を必要とする。 -/
theorem interpreted {agent : AgentView} (meaning : interpret config agent.tools raw = some call) :
    agent.tools = some config.offered ∧ call.tool ∈ config.offered ∧ config.decode raw = some call := by
  unfold interpret at meaning
  cases decoded : config.decode raw with
  | none => simp [decoded] at meaning
  | some actual =>
    simp only [decoded] at meaning
    dsimp at meaning
    split at meaning
    · rename_i available
      cases Option.some.inj meaning
      exact ⟨available.1, available.2, rfl⟩
    · contradiction

/-- 設定された理想Agentの実呼出し対象部分。有効な旧ラベルを必須にする。
これに所属するraw行為が必ず生成されるとは要求しない。 -/
def Calling (config : Configuration) (before after : AgentView) (raw : Nat) (call : Call) : Prop :=
  interpret config before.tools raw = some call ∧ after.tools = before.tools ∧
    AgentSession.step before.session (.callTool raw) = some after.session

/-- 返す値はtoolResultであり、finishや最終応答へ読み替えない。 -/
def Returning (before after : AgentView) (value : Nat) : Prop :=
  after.tools = before.tools ∧ AgentSession.step before.session (.toolResult value) = some after.session

/-- 値に依存しない私的な受取経路。公開相関ID APIではなく、同値反復も区別する。
positionは当該Moduleの発行位置、promptは元Invocationの局所参照である。 -/
structure Route where
  owner : Nat
  selection : AgentSession.Selection
  prompt : Nat
  position : Nat
  deriving DecidableEq, Repr

/-- 元の受取経路へ渡す要求。routeだけでは実送出を証明せず、接続側の経路が必要。 -/
structure Request where
  route : Route
  call : Call
  deriving DecidableEq, Repr

/-- 環境の結果payload。独立した値であり、要求への添字付けだけで由来を捏造しない。 -/
structure Packet where
  source : Request
  value : Nat
  deriving DecidableEq, Repr

/-- 外部Toolの単一slot mock。workingは要求を実受領した段、readyは結果生成後。
この結果値が実操作の成功を意味するとは規定しない。 -/
inductive Slot where
  | empty | working (request : Request) | ready (packet : Packet)
  deriving DecidableEq, Repr

/-- 固定された部分Tool mockの段。必達・必終結・失敗政策は持たない。 -/
inductive Environment (body : Call → Option Nat) : Slot → Slot → Prop where
  | accept (request) : Environment body .empty (.working request)
  | produce (request value) (computed : body request.call = some value) :
      Environment body (.working request) (.ready ⟨request, value⟩)

/-- 生成結果はそのslotへ実際に渡された要求と固定bodyの結果から作られる。 -/
theorem produced_source (step : Environment body (.working request) (.ready packet)) :
    packet.source = request ∧ body request.call = some packet.value := by
  cases step with
  | produce request value computed => exact ⟨rfl, computed⟩

/-- 同値payloadでも別の受取経路からの結果とは同一にしない。 -/
theorem foreign_packet {first second : Packet} (different : first.source.route ≠ second.source.route) : first ≠ second := by
  intro same
  exact different (congrArg (fun packet : Packet => packet.source.route) same)

end External.Runtime.ToolProtocol
