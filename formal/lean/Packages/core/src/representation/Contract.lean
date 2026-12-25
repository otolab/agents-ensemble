/-!
# SessionLogEvent representation の登録と表示解決（#1349）

`packages/core/src/representation/` を対象単位とし、初回は独立・既定 registry の
登録状態から表示解決までを一体で扱う。境界と入力の固定記録:
https://github.com/otolab/agents-ensemble/issues/1349#issuecomment-7907367740

[仮置き・境界] warning と permission.pending の代表入力だけを表す。permission は
id・workerId・workerLabel・toolName・command に射影する。実イベントの残りの field、
JS object identity、型検査を通らない値は表さない。callback は外から与える応答で、
例外・再入・非同期や、呼出しごとに変わる結果は記述しない。既定 permission
formatter の実装は含まず、その応答を外部から与える。

未記述: 他のイベントと renderer、CLI の fallback と sink、SessionLogger の配送、
permission formatter の文字列生成・ACP 解釈、同ディレクトリの terminal escape。
全 representation export の保証や上層・中層との接続を表すものではない。
-/
namespace SessionLogRepresentationContract

/-- [仮置き・境界] 初回に比較する二つのイベント型。
元: packages/core/src/conductor/session/events/session-log-event.ts / SessionLogEvent。
残りの union は未記述である。 -/
inductive EventType where
  | warning
  | permissionPending
  deriving BEq, Repr

/-- [仮置き・射影] permission イベントのうち今回の入力と照合に使う欄。
元: session-log-event.ts / PermissionPendingLogEvent と
representation/session-log-representation.ts / 既定 permission renderer。
値の意味や formatter の動作をこの型で確定しない。 -/
structure PermissionPayload where
  id : String
  workerId : String
  workerLabel : String
  toolName : String
  command : String
  deriving BEq, Repr

/-- [仮置き・射影] 比較できるイベントとその payload。
元: session-log-event.ts / HarnessWarningEvent, PermissionPendingLogEvent。
各 callback が選んだ入力を受け取るか比較するために置く。 -/
inductive Event where
  | warning (message : String)
  | permissionPending (payload : PermissionPayload)
  deriving BEq, Repr

/-- [仮置き] イベントを登録の検索キーへ写す。
元: representation/session-log-representation.ts / DefaultSessionLogRepresentation.render。
実装の `event.type` に対応する。 -/
def eventType : Event → EventType
  | .warning _ => .warning
  | .permissionPending _ => .permissionPending

/-- [仮置き・境界] 比較用 callback の識別子。関数の同一性や内部状態は表さない。
元: session-log-representation.ts / SessionLogRenderer と登録用 Map。 -/
abbrev RendererId := String

/-- [仮置き・境界] callback が与えられたイベントに返す値。
元: session-log-representation.ts / SessionLogRenderer。実物は任意の JS 関数であり、
ここでは正常に戻る代表例のみを外部から与える。 -/
abbrev RendererResponse := RendererId → Event → Option String

/-- [仮置き] 一つの registry のイベント型ごとの登録状態。
元: session-log-representation.ts / DefaultSessionLogRepresentation.renderers。
存在しない登録と、登録された callback の `none` 応答は別に保持する。 -/
abbrev Registry := EventType → Option RendererId

/-- [仮置き] 新しい独立 registry は空。
元: session-log-representation.ts / createSessionLogRepresentation と Map 初期化。
複数の呼出しはそれぞれ別の値として扱う。 -/
def create : Registry := fun _ => none

/-- [仮置き] 指定型の登録を置き換え、他の型は保持する。
元: session-log-representation.ts / DefaultSessionLogRepresentation.register の Map.set。
再登録の結果と instance 間の独立性を比較するために置く。 -/
def register (registry : Registry) (eventType : EventType) (renderer : RendererId) : Registry :=
  fun key => if key == eventType then some renderer else registry key

/-- [仮置き] 既定 registry は空から permission renderer を一つ登録して始まる。
元: session-log-representation.ts / sessionLogRepresentation と module 末尾の登録。
renderer の内部と、他の instance はここで作らない。 -/
def defaultRegistry (permissionRenderer : RendererId) : Registry :=
  register create .permissionPending permissionRenderer

/-- [仮置き・観測射影] 正常に戻った表示結果と callback 呼出し。
元: session-log-representation.ts / DefaultSessionLogRepresentation.render。
`call` は TS の公開戻り値ではなく、比較用 callback で観測する記録である。 -/
structure Resolution where
  output : Option String
  call : Option (RendererId × Event)
  deriving BEq, Repr

/-- [設計] 未登録のイベントについては表示を返さない。
出典: session-log-representation.ts / SessionLogRepresentation の docstring、
session-log-representation.test.ts `returns undefined for an event without a registered renderer`。
CLI の fallback が実行されることはこの約束に含めない。 -/
def unregisteredPromise (registry : Registry) (event : Event) (output : Option String) : Prop :=
  registry (eventType event) = none → output = none

/-- [設計] 型に登録された renderer の応答で表示を解決する。
出典: SessionLogRepresentation の docstring と `registers a renderer by event type`。
正常に戻る callback のみを対象とし、登録や呼出しの回数はこの文面に補わない。 -/
def registeredPromise (registry : Registry) (respond : RendererResponse)
    (event : Event) (output : Option String) : Prop :=
  ∀ renderer, registry (eventType event) = some renderer → output = respond renderer event

/-- [仮置き] 型で検索し、登録済みなら同じイベントを callback に渡す。
未登録と callback の none は戻り値では同じだが、呼出し記録は異なる。
元: session-log-representation.ts / DefaultSessionLogRepresentation.render。
呼出し記録を公開 API の戻り値とみなさない。 -/
def render (registry : Registry) (respond : RendererResponse) (event : Event) : Resolution :=
  match registry (eventType event) with
  | none => ⟨none, none⟩
  | some renderer => ⟨respond renderer event, some (renderer, event)⟩

end SessionLogRepresentationContract
