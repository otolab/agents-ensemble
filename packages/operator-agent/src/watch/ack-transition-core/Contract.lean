/-!
# operator watch ack の局所契約

`index.ts` の `createAckState` / `stepAck` に対応する、1 回の ack 処理の
状態・試行数・次操作を記す。対応は初期状態から、実行層が要求した操作の
結果を返す列に限る。Lean の `Nat` と TypeScript の `number` は同じ値域ではなく、
任意の不正な state / event の実行時検証や全入力の同値性は対象外（境界型の C）。

実 Error、payload、参照、時計、timer、通知 callback、永続化・lock、
EOF / signal の解釈、送信と再送、実行層が effect を実行すること、プロセス停止や
再起動はモデル化しない。停止は待機から返された結果だけを表す。上部 Flow との
対応と未接続は `formal/lean/BRIDGE.md` に記す。
-/

namespace OperatorAckContract

/-- 1 回の ack 操作で許す retry 回数。初回の試行は含まない。 -/
def maxRetries : Nat := 3

/-- retry 通知後に実行層へ要求する待機時間。 -/
def retryDelayMs : Nat := 5000

/-- ack 操作の局所段階。terminal は他のイベントで再開しない。 -/
inductive Phase where
  /-- 開始前。 -/
  | idle
  /-- ack 結果待ち。 -/
  | attempting
  /-- retry の待機結果待ち。 -/
  | waiting
  /-- ack 成功。 -/
  | acknowledged
  /-- 待機が停止を返した。 -/
  | stopped
  /-- retry 上限に達した。 -/
  | exhausted
  deriving BEq, Repr

/-- 局所段階と、開始済みの ack 試行数・通知された retry 数。 -/
structure State where
  /-- 処理の段階。 -/
  phase : Phase
  /-- 開始済みの ack 試行数。 -/
  attempts : Nat
  /-- 要求された retry の数。 -/
  retries : Nat
  deriving BEq, Repr

/-- 実行層の操作結果と開始要求。失敗の実 Error は実行層が保持する。 -/
inductive Event where
  /-- 処理の開始。 -/
  | start
  /-- ack の成功。 -/
  | ackSucceeded
  /-- ack の失敗。 -/
  | ackFailed
  /-- 待機の完了。 -/
  | waitFinished
  /-- 待機が停止を返した。 -/
  | waitStopped
  deriving BEq, Repr

/-- 実行層への操作要求。通知と待機はこの順序で行う。 -/
inductive Effect where
  /-- 外部 ack を 1 回実行する。 -/
  | acknowledge
  /-- retry 番号を通知してから指定時間待つ。 -/
  | notifyAndWait (retry delayMs : Nat)
  deriving BEq, Repr

/-- 同期遷移が返す状態と操作要求。 -/
structure Transition where
  /-- 次の局所状態。 -/
  state : State
  /-- 実行層に渡す要求。 -/
  effects : List Effect
  deriving BEq, Repr

/-- 処理前は試行も retry もまだ行っていない。 -/
def initialState : State := ⟨.idle, 0, 0⟩

/--
状態とイベントから次状態と effect を返す。現在の段階に合わないイベントは無視する。
停止要求を検知する時点、callback の例外伝播と error の保持は実行層の責務。
-/
def step (state : State) (event : Event) : Transition :=
  match state.phase, event with
  | .idle, .start => ⟨⟨.attempting, 1, 0⟩, [.acknowledge]⟩
  | .attempting, .ackSucceeded => ⟨{ state with phase := .acknowledged }, []⟩
  | .attempting, .ackFailed =>
      if state.retries >= maxRetries then
        ⟨{ state with phase := .exhausted }, []⟩
      else
        let retries := state.retries + 1
        ⟨{ state with phase := .waiting, retries := retries },
          [.notifyAndWait retries retryDelayMs]⟩
  | .waiting, .waitStopped => ⟨{ state with phase := .stopped }, []⟩
  | .waiting, .waitFinished =>
      ⟨{ state with phase := .attempting, attempts := state.attempts + 1 }, [.acknowledge]⟩
  | _, _ => ⟨state, []⟩

end OperatorAckContract
