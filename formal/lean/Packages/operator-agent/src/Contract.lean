import Lean

/-!
# listen なしの通常メッセージ一回送信（#1345）

[仮置き・境界] `packages/operator-agent/src/index.ts` の公開
`createSendOperatorMessageTool(...).execute(args)` の listen 省略/false だけ。
src 全体、同期純粋コアの切出し済み、#1338 外部契約への適合は表さない。
開始承認: https://github.com/otolab/agents-ensemble/issues/1345#issuecomment-7906473795

core 側で含むのは `packages/core/src/session/open-question-control.ts` の利用側
`sendOpenQuestionControlRequest` の connect / write / response / end / error の一部。
以下の tool 側の略記元は `packages/operator-agent/src/tools/open-question-control-tools.ts`、
API reference は `docs/live-open-question-control-api.md` を指す。
提供側 handler・実受付・配送・処理完了は含めない。session/socket 解決結果は環境入力で、
探索・重複解決・保存規則は未モデル化。connect、発行、peer 受信、受付確認を区別する。

未記述: listen:true、watch、fallback、再接続、OS event 全競合、timeout、write failure、
byte/UTF-8/分割行の制限、全 JSON-RPC schema、error.data、不正型の args、Unicode trim。
通常の ASCII 文字列 args と、検査で列挙した NDJSON response に限る仮置きである。
内部段階は静的対応。実行では test の client 開始計数と peer の受信・返却を照合し、
全 callback 順序を実測したとはしない。環境列は指定例の順序を与える仮説であり、
任意列の到達可能性は定義しない。モデルと TS は #guard とテストの並記で比べる。
-/
namespace OperatorUdsSendContract
open Lean

/-- [仮置き・表示] JSON は圧縮文字列で表示する。比較は Json の BEq で行う。 -/
local instance : Repr Json where
  reprPrec value _ := repr value.compress

/-- [仮置き・入力表現] 通常文字列 args。元: open-question-control-tools.ts /
createSendOperatorMessageTool。listen 省略/false だけを境界条件とする。 -/
structure Input where
  conductorAgentId : String := "agent-send"
  text : String := "hello"
  delivery : Option String := none
  deriving Repr

/-- [仮置き・環境入力] requireSession / requireSocketPath の解決結果だけ。
元: open-question-control-tools.ts。同一性の解決規則自体をモデル化しない。 -/
inductive Endpoint where
  | missingSession | missingSocket | socket
  deriving BEq, Repr

/-- [仮置き・返却表現] result は JSON 値のまま保持する。
元: createSendOperatorMessageTool、core の sendOpenQuestionControlRequest。
属性なしの generic Error を transport unknown に読み替えない。remote data は対象外。 -/
inductive Outcome where
  | returned (value : Json)
  | localError (field : String)
  | transport (outcome reason : String)
  | remote (code : Int)
  | invalidResponse
  deriving BEq, Repr

/-- [仮置き・内部状態] requestSent 相当は connectSeen であり、到達・受付の証拠ではない。
元: core / sendOpenQuestionControlRequest の requestSent と settle。
発行と受信の列は別で、段階列は静的対応を読むための補助である。 -/
structure State where
  request : Json := .null
  clientStarts : Nat := 0
  connectSeen : Bool := false
  issued : List Json := []
  received : List Json := []
  result : Option Outcome := none
  stages : List String := []
  deriving Repr

/-- [仮置き] ASCII 入力域での trim。元: open-question-control-tools.ts / requireString。
JS trim の Unicode 全域との同値性は仮定しない。 -/
def trim (s : String) : String := s.trimAscii.toString

/-- [設計] 省略 delivery は next。出典: API reference の operator.message.send と
createSendOperatorMessageTool の delivery description。 -/
def delivery (input : Input) : String := input.delivery.getD "next"

/-- [仮置き] 一回の wire 要求。元: createSendOperatorMessageTool の params と
core / sendOpenQuestionControlRequest の envelope（id=1）。ID の一般相関は未記述。 -/
def request (input : Input) : Json := Json.mkObj [
  ("jsonrpc", toJson ("2.0" : String)), ("id", toJson (1 : Nat)),
  ("method", toJson ("operator.message.send" : String)),
  ("params", Json.mkObj [("text", toJson (trim input.text)),
    ("delivery", toJson (delivery input))])]

/-- [仮置き] 検査順とローカル失敗名。元: open-question-control-tools.ts /
createSendOperatorMessageTool、requireString、requireDelivery、requireSession、requireSocketPath。
入力 schema が拒否する全 JS 値を模倣しない。 -/
def beginSend (input : Input) (endpoint : Endpoint) : State := Id.run do
  let failure := if trim input.conductorAgentId == "" then some "conductorAgentId"
    else if trim input.text == "" then some "text"
    else if !["idle", "next", "interrupt"].contains (delivery input) then some "delivery"
    else if endpoint == .missingSession then some "session"
    else if endpoint == .missingSocket then some "socket"
    else none
  if let some field := failure then
    return { result := some (.localError field), stages := ["local-rejected"] }
  return { request := request input, clientStarts := 1, stages := ["validated", "client-started"] }

/-- [仮置き・環境の出来事] TS が分類した outcome は入力しない。
line は具体 response。peerReceived は peer が要求行を得た出来事で、受付ではない。
元: core client の onConnect/onData/onEnd/onError と比較用 peer の制御点。 -/
inductive Event where
  | connected | peerReceived | line (raw : String) | ended | connectionError (code : String)
  deriving Repr

/-- [仮置き] 返却を記録する。step の終結検査と組にして、一度返した後の変更を止める。
元: core / sendOpenQuestionControlRequest の settle。 -/
def finish (s : State) (value : Outcome) : State :=
  { s with result := some value, stages := s.stages ++ ["returned"] }

/-- [仮置き] 接続を見た後の要求発行を独立の段階として記録する。
元: core / sendOpenQuestionControlRequest の onConnect 内 socket.write。
この状態更新は peer の受信も server 受付も意味しない。 -/
def issueRequest (s : State) : State :=
  { s with issued := s.issued ++ [s.request], stages := s.stages ++ ["request-issued"] }

/-- [仮置き] 選んだ response の解釈。元: core / sendOpenQuestionControlRequest の onData。
result の内容検証は足さない。JSON parse の例外文面や error.data は未記述。 -/
def readResponse (raw : String) : Outcome :=
  match Json.parse raw with
  | .error _ => .invalidResponse
  | .ok value =>
    if (value.getObjValAs? String "jsonrpc").toOption != some "2.0" ||
        (value.getObjValAs? Nat "id").toOption != some 1 then .invalidResponse
    else match value.getObjVal? "error" with
      | .ok (.obj fields) =>
        .remote (((Json.obj fields).getObjValAs? Int "code").toOption.getD (-32603))
      | _ => match value.getObjVal? "result" with
        | .ok result => .returned result
        | .error _ => .invalidResponse

/-- [仮置き] callback 対応の同期遷移。元: core client の onConnect/onData/onEnd/onError。
connect の印と発行を別段階で記録する。peer 受信の記録は比較用の射影である。
end 前の接続有無から outcome を計算し、既分類 outcome は受け取らない。 -/
def step (s : State) (event : Event) : State :=
  if s.result.isSome || s.clientStarts == 0 then s else
  match event with
  | .connected => issueRequest { s with connectSeen := true, stages := s.stages ++ ["connected"] }
  | .peerReceived => { s with received := s.received ++ [s.request], stages := s.stages ++ ["peer-received"] }
  | .line raw => finish s (readResponse raw)
  | .ended => finish s (.transport (if s.connectSeen then "unknown" else "not_sent") "other")
  | .connectionError code => finish s (.transport
      (if s.connectSeen then "unknown" else "not_sent")
      (if !s.connectSeen && ["ENOENT", "ECONNREFUSED"].contains code then "connection" else "other"))

/-- [仮置き] 指定された一試行だけを実行する。元: client に retry loop がないこと。
環境イベントの可到達性・任意 scheduler の正しさは主張しない。 -/
def run (input : Input) (endpoint : Endpoint) (events : List Event) : State :=
  events.foldl step (beginSend input endpoint)

/-- [設計] queued:true から読むのは受付だけ。出典: API reference operator.message.send、
Retry 節、tool description の「Queued does not mean processed or answered」。
この意味付けは peer の忠実性・提供側の実受付を証明するものではない。
queued:false やエラーを未受付の証拠にしない。 -/
def confirmsQueue (outcome : Outcome) : Bool :=
  match outcome with
  | .returned value => (value.getObjValAs? Bool "queued").toOption == some true
  | _ => false

end OperatorUdsSendContract
