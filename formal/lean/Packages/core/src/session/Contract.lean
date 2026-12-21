/-!
# 通常メッセージの受付判断：公開 UDS 境界との限定比較（#1344）

[仮置き・設計境界] `packages/core/src/session/index.ts` が公開する
`startOpenQuestionControlServer` の operator.message.send 部分に対応する。
この Lean は入力判定と callback 要求・結果から応答候補を作る同期モデルである。
実測する境界は公開 UDS と代役 callback であり、同じ同期 TS export は存在しない。
同期コアの切出し・直接照合は未完で、方法論4章の最低ラインを満たさない。
今回の限定比較の承認:
https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906505291
実行前に固定した入力・仮置き・射影:
https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906523380
初回4例の比較結果と未裁定の問い:
https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906702491
結果待ち・peer 切断の追加2例（実行前）:
https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906727791
追加2例の比較結果・対応表・残る問い:
https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906772929

設計の出典は docs/live-open-question-control-api.md の operator.message.send 節、
ADR 0037、open-question-control.test.ts の delivery 省略に関する description。
実装由来の規則は各定義に別記する。上部を import・導出せず、中間も記述しない。

[未記述] JSON の parse/envelope 検査、callback 不在・例外、実 queue・logger・
配送・割込み・conductor・永続化、通信の実時間・server 側切断認識・byte 分割・サイズ制限、
Unicode 全域。本文は今回の短い ASCII 例だけを比較する。
callback true は代役の条件であり、実 queue 受理や API の受付保証の検証ではない。
応答候補の決定、socket 書込み、利用側受信は別段階である。追加の Attempt は結果待ち・
候補・受信を分けるが、socket 書込みの遷移は未記述である。結果適用による候補の生成は
仮置きであり、内部決定・書込みの時点を観測したとはしない。
peerOpen は観測側が受信できる条件で、server が切断を認識した時点ではない。

残る問い: null を省略と同一視するかは API 文書に根拠がなく、未裁定である。
callback false の -32602 は実装由来であり、入力不正と同じ code を使う意味の約束は
文書から埋まらない。callback true と実 queue 受理を結ぶ条件も、この代役との比較では
確認できない。どれも現行挙動や比較一致だけで設計に昇格させない。
-/
namespace SessionMessageContract

/-- [設計] API 文書 operator.message.send 節の delivery 三値。実際の配送動作は含めない。 -/
inductive Delivery where
  | idle | next | interrupt
  deriving BEq, Repr

/-- [仮置き・入力表現] params.delivery の省略、明示 null、三値を区別する。
元: open-question-control.ts / handleRequest の params.delivery 読取り。
不正な文字列・他の JSON 型は今回の比較入力に含めない。 -/
inductive DeliveryField where
  | omitted | explicitNull | value (delivery : Delivery)
  deriving BEq, Repr

/-- [仮置き・入力射影] 有効な envelope の id、text、delivery だけを保持する。
元: open-question-control.ts / handleRequest。照合する id は今回の自然数6個に限定する。
callback の結果は要求と独立した外部条件として後の段で渡す。 -/
structure Request where
  id : Nat
  text : String
  delivery : DeliveryField := .omitted
  deriving BEq, Repr

/-- [仮置き・出力表現] callback を呼ぶなら渡すべき引数。
元: OpenQuestionControlServerOptions.sendOperatorMessage と handleRequest。
呼出し要否・引数は観測から注入せず、モデル自身が予測する。 -/
structure CallbackInput where
  text : String
  delivery : Delivery
  deriving BEq, Repr

/-- [仮置き・段階] 要求を拒否するか、callback の結果を待つか。
元: handleRequest の検査と await options.sendOperatorMessage。 -/
inductive Decision where
  | reject (code : Int)
  | call (input : CallbackInput)
  deriving BEq, Repr

/-- [仮置き・具体化] ASCII whitespace の trim。API 文書は trim 後の非空を要求する。
元: handleRequest の params.text.trim()。今回の例は U+0020 だけであり、
String.trimAscii と JS trim の Unicode 全域での同値は主張しない。 -/
def trialText (text : String) : String := text.trimAscii.toString

/-- [仮置き] 省略だけを next とし、明示 null は不正とする。
省略時 next は API 文書の設計だが、null 拒否は未採用の仮説である。
元: handleRequest の params.delivery ?? 'next' は null も next にする。
差を設計上の問いとして残すため、この仮置きを現行実装へ合わせない。 -/
def trialDelivery : DeliveryField → Option Delivery
  | .omitted => some .next
  | .explicitNull => none
  | .value delivery => some delivery

/-- [仮置き・同期の設計境界] callback が提供されている場合の入力判定。
元: handleRequest の sendMessage 分岐。非空判定・不正時 -32602 は API 文書が出典。
callback 要求を出すことと結果を受け取ることを分け、結果から呼出しを逆算しない。 -/
def prepare (request : Request) : Decision :=
  if (trialText request.text).isEmpty then .reject (-32602)
  else match trialDelivery request.delivery with
    | none => .reject (-32602)
    | some delivery => .call ⟨trialText request.text, delivery⟩

/-- [仮置き・予測する公開出力] 一要求での callback 要求の列。
元: handleRequest の sendMessage 分岐は callback を一箇所で呼ぶ。
呼ぶ要否と回数も比較対象であり、TS の開始イベントを入力にはしない。 -/
def callbackRequests : Decision → List CallbackInput
  | .reject _ => []
  | .call input => [input]

/-- [仮置き・応答候補] queued:true と error code を区別する。
元: handleRequest の successResponse / errorResponse。受信済みの意味は持たない。 -/
inductive Reply where
  | queued (delivery : Delivery)
  | error (code : Int)
  deriving BEq, Repr

/-- [仮置き・応答候補の決定] 外部条件である callback の Bool 結果を受け取る。
元: handleRequest の await、false → -32602、true → queued:true と delivery。
true は代役の結果であり実 queue 受理の証拠ではない。入力拒否では条件を消費しない。 -/
def complete (decision : Decision) (callbackResult : Bool) : Reply :=
  match decision with
  | .reject code => .error code
  | .call input => if callbackResult then .queued input.delivery else .error (-32602)

/-- [仮置き・比較射影] 応答の id と意味を保持する。JSON の key 順と error 本文は捨てる。
元: handleRequest の requestId と応答生成。書込み・受信の履歴は含めない。 -/
structure Response where
  id : Nat
  reply : Reply
  deriving BEq, Repr

/-- [仮置き・最小の計算] 判定段と外部結果段を評価して応答候補を得る。
元: handleRequest。socket 書込みや受信まで一遷移で起きるという主張ではない。 -/
def responseCandidate (request : Request) (callbackResult : Bool) : Response :=
  ⟨request.id, complete (prepare request) callbackResult⟩

/-- [仮置き・段階] callback 結果待ちと応答候補を区別する。
元: open-question-control.ts / handleRequest の await と応答生成。
候補状態は同期モデルの状態であり、TS 内部の決定時点の観測ではない。 -/
inductive Phase where
  | waiting (input : CallbackInput)
  | candidate (reply : Reply)
  deriving BEq, Repr

/-- [仮置き・状態] 一要求の結果待ち、観測側 peer の可用性、受信済みの応答。
元: startOpenQuestionControlServer の activeRequests と writeResponse、raw socket 試験。
peer の close は callback の取消しとは別で、server の切断認識時点とも区別する。 -/
structure Attempt where
  id : Nat
  phase : Phase
  peerOpen : Bool := true
  received : Option Response := none
  deriving BEq, Repr

/-- [仮置き・開始] 入力だけから状態と callback 要求列を予測する。
元: handleRequest の sendMessage 分岐。開始の実測イベントを入力にしない。 -/
def beginAttempt (request : Request) : Attempt × List CallbackInput :=
  let decision := prepare request
  let phase := match decision with
    | .reject code => Phase.candidate (.error code)
    | .call input => Phase.waiting input
  (⟨request.id, phase, true, none⟩, callbackRequests decision)

/-- [仮置き・外部イベント] 結果条件、観測側切断、応答受信を別々に渡す。
元: handleRequest の callback 結果と公開 UDS 試験の close/data。
receive は現実の到達を保証するイベントではなく、受信を扱う場合のモデル操作である。 -/
inductive Event where
  | callbackResult (result : Bool)
  | peerClosed
  | receive
  deriving BEq, Repr

/-- [仮置き・同期遷移] 結果待ち中に受信はできず、peer 不在でも結果適用はできる。
元: handleRequest の await、startOpenQuestionControlServer の activeRequests、writeResponse。
不可能と仮置きした順序は none とし、黙って no-op にしない。結果から候補への一段は
TS 内部の決定時点と直接照合していない。切断後の未受信を取消しの証拠にしない。 -/
def stepAttempt (state : Attempt) (event : Event) : Option Attempt :=
  match event with
  | .callbackResult result => match state.phase with
    | .waiting input => some { state with phase := .candidate (complete (.call input) result) }
    | .candidate _ => none
  | .peerClosed =>
    if state.peerOpen then some { state with peerOpen := false } else none
  | .receive => match state.phase with
    | .waiting _ => none
    | .candidate reply =>
      if state.peerOpen && state.received.isNone then
        some { state with received := some ⟨state.id, reply⟩ }
      else none

end SessionMessageContract
