import «operator-agent».src.Contract

/-! #1345 の有限入力。#guard と TS テストの並記であり、自動差分基盤ではない。
TS の分類値を環境入力にしない。段階列と issued は静的対応のみ。
-/
namespace OperatorUdsSendContractChecks
open Lean OperatorUdsSendContract

/-- [仮置き・表示] JSON の表記だけを圧縮する。比較で区別は落とさない。 -/
local instance : Repr Json where
  reprPrec value _ := repr value.compress

/-- [仮置き] 比較前に固定した具体入力・peer の状況。
raw line は TS と同じ文字列。最初の5例の比較後に判断の異なる4例を追加した。
spaced-idle の TS listen:false と、他の listen 省略はこの境界では同じ入力とする。 -/
def cases : List (String × Input × Endpoint × List Event) := [
  ("normal", {}, .socket, [.connected, .peerReceived,
    .line "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"queued\":true,\"delivery\":\"next\"}}"]),
  ("blank", { text := "   " }, .socket, []),
  ("connect-fail", {}, .socket, [.connectionError "ENOENT"]),
  ("peer-end", {}, .socket, [.connected, .peerReceived, .ended]),
  ("remote-error", {}, .socket, [.connected, .peerReceived,
    .line "{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32000,\"message\":\"shutting down\"}}"]),
  ("spaced-idle", { text := " hello ", delivery := some "idle" }, .socket,
    [.connected, .peerReceived,
      .line "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"queued\":true,\"delivery\":\"idle\"}}"]),
  ("socket-missing", {}, .missingSocket, []),
  ("false-result", {}, .socket, [.connected, .peerReceived,
    .line "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"queued\":false,\"delivery\":\"next\"}}"]),
  ("wrong-id", {}, .socket, [.connected, .peerReceived,
    .line "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"queued\":true,\"delivery\":\"next\"}}"]) ]

/-- [仮置き・比較射影] client 開始、peer 受信内容、返却を保持する。
内部 issued/段階列・エラーの全文・text の空白整形はこの比較から落とす。
文字列 content は TS 側で JSON に戻して structuredContent と別途比較する。 -/
def snapshot (s : State) : Nat × List Json × Option Outcome :=
  (s.clientStarts, s.received, s.result)

/-- [仮置き・検査実行] 各入力を実装とは独立に下部で動かす。 -/
def predictions := cases.map fun (name, input, endpoint, events) =>
  (name, snapshot (run input endpoint events))

#eval predictions
#guard (predictions.map (·.1)) == ["normal", "blank", "connect-fail", "peer-end", "remote-error",
  "spaced-idle", "socket-missing", "false-result", "wrong-id"]
#guard confirmsQueue (.returned (Json.mkObj [("queued", toJson true)]))
#guard !confirmsQueue (.returned (Json.mkObj [("queued", toJson false)]))
#guard Outcome.transport "unknown" "other" != Outcome.transport "not_sent" "other"
#guard Outcome.invalidResponse != Outcome.transport "unknown" "other"
-- モデル内だけの段階確認。connect/write を peer受信や受付確認に読み替えない。
#guard (run {} .socket [.connected]).connectSeen
#guard (run {} .socket [.connected]).issued.length == 1
#guard (run {} .socket [.connected]).received.isEmpty
#guard (run {} .socket [.connected]).result.isNone

/-- [観測] TS peer が受信した next の要求 JSON。観測値を独立に並記し、
Contract.request を使って生成しない。JSON key 順序・wire byte 列は比較しない。 -/
def observedNext : Json := Json.mkObj [
  ("jsonrpc", toJson ("2.0" : String)), ("id", toJson (1 : Nat)),
  ("method", toJson ("operator.message.send" : String)),
  ("params", Json.mkObj [("text", toJson ("hello" : String)), ("delivery", toJson ("next" : String))])]

/-- [観測] spaced-idle で受信した trim 後の本文と idle。 -/
def observedIdle : Json := Json.mkObj [
  ("jsonrpc", toJson ("2.0" : String)), ("id", toJson (1 : Nat)),
  ("method", toJson ("operator.message.send" : String)),
  ("params", Json.mkObj [("text", toJson ("hello" : String)), ("delivery", toJson ("idle" : String))])]

/-- [観測] TS の独立実行の client 開始回数、peer 受信、返却。
実行: pnpm --filter @agents-ensemble/operator-agent exec vitest run test/uds-send-trial.test.ts。
属性の name/outcome/reason/rpcCode は TS の recorded に保持し、特に generic/remote の
outcome 欠落を unknown に変換していない。Lean は Outcome の異なる constructor で区別する。
内部 connect/write の順序、実受付・処理完了はこの観測にない。 -/
def observedTS : List (String × Nat × List Json × Option Outcome) := [
  ("normal", 1, [observedNext], some (.returned (Json.mkObj [
    ("queued", toJson true), ("delivery", toJson ("next" : String))]))),
  ("blank", 0, [], some (.localError "text")),
  ("connect-fail", 1, [], some (.transport "not_sent" "connection")),
  ("peer-end", 1, [observedNext], some (.transport "unknown" "other")),
  ("remote-error", 1, [observedNext], some (.remote (-32000))),
  ("spaced-idle", 1, [observedIdle], some (.returned (Json.mkObj [
    ("queued", toJson true), ("delivery", toJson ("idle" : String))]))),
  ("socket-missing", 0, [], some (.localError "socket")),
  ("false-result", 1, [observedNext], some (.returned (Json.mkObj [
    ("queued", toJson false), ("delivery", toJson ("next" : String))]))),
  ("wrong-id", 1, [observedNext], some .invalidResponse)]

-- 有限9例の並記の比較。一般同値・設計適合の証明ではない。
#guard predictions.length == 9
#guard predictions == observedTS

/-- [仮置き・設計の読み取り検査] returned と受付確認は同じではない。
固定した設計の confirmsQueue をモデル結果と TS 観測へ別々に渡す。
受付の実事実や処理完了は検査できない。 -/
def queueReadings (rows : List (String × Nat × List Json × Option Outcome)) :=
  rows.map fun (name, _, _, result) => (name, result.any confirmsQueue)

#eval queueReadings predictions
#eval queueReadings observedTS
#guard queueReadings predictions == [("normal", true), ("blank", false), ("connect-fail", false),
  ("peer-end", false), ("remote-error", false), ("spaced-idle", true),
  ("socket-missing", false), ("false-result", false), ("wrong-id", false)]
#guard queueReadings predictions == queueReadings observedTS

-- 値を変えれば局所比較が壊れる。落とした区別への感度は主張しない。
#guard observedNext != observedIdle
#guard observedNext != Json.mkObj [("method", toJson ("changed" : String))]
#guard (1, [observedNext], some (Outcome.transport "unknown" "other")) !=
  (1, [observedNext], some (Outcome.transport "not_sent" "other"))
#guard (1, [observedNext], some Outcome.invalidResponse) !=
  (1, [observedNext], some (Outcome.transport "unknown" "other"))
#guard (0, ([] : List Json), some (Outcome.localError "text")) !=
  (1, [], some (Outcome.localError "text"))
#guard Outcome.returned (Json.mkObj [("queued", toJson true)]) !=
  Outcome.returned (Json.mkObj [("queued", toJson false)])

end OperatorUdsSendContractChecks
