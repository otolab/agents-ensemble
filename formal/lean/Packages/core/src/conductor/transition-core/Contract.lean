import «core».src.conductor.«transition-core».formal.Send
import «core».src.conductor.«transition-core».formal.Hold
import «core».src.conductor.«transition-core».formal.Selection
import «core».src.conductor.«transition-core».formal.InboxBudget
import «core».src.conductor.«transition-core».formal.TypedRestore

/-!
# conductor transition core の下部契約

この入口は、現行 reducer の停止・解除の構造を一つの `ConductorState` / `stepConductor` に置く。
詳細な読み方、未接続の境界と TS の対応は `formal/lean/BRIDGE.md` を参照する。
共通 batch の相関付き取消と reconnect reset を正規遷移に接続する。

send 要求は shutdown・inbox gate・lease・三状態の送信資格・attention のすべてを見る。
`dispatchSchedule` は shutdown と inbox gate の後、queue / held の選択を行い、send 要求と
同じ gate ではない。旧 reconnect は availability のみを更新し、batch 相関付き明示成功は
対象 budget と batch recovery 停止を解除する。再送には別の batch send 要求が必要。
通常 batch の完了は当該 batch の budget gate だけを解除し、履歴と他の停止を保持する。
確認停止は attempt、復旧停止は batch を対象とし、hold は順序責務と独立して保持する。

send attempt と reconnect operation はそれぞれ同種の受理済み ID の再利用を拒否する。
実行層が ID を供給できることや、process を跨いだ一意性は保証しない。

`interruptBegin` は batch / attempt / 世代 / trigger の未決着相関のみを登録し、
`interruptConfirmed` は caller の因果確認と正規 lease を照合して batch を終える。
durable は ack 保存を要求し、保存確定まで gate と対象停止を保持する。normal の
照合済み取消は寿命終了として対象 budget gate を除く。通常 hold は独立に維持する。
agent 状態は受理された send / reconnect の結果と相関済み availability 報告を順に記録し、
取消は変えない。報告と正規結果の同一性、重複排除、相関供給は未接続。
確認の根拠自体、実 driver と保存は未接続。選択確定時に共通 batch へ membership を移し、
内容 table は共有する。queue / held の一般選択は caller が属性を渡す範囲に限る。
`TypedRestore` は unknown batch と各 owner の部分入力の組立候補であり、全 phase の復元は扱わない。
既存 `stepConductor` への commit、保存確認や dispatch 抑止を実装しない。
実装との機械的な同値性や上部 `Ensemble/Flow/` との trace refinement は示さない。

`Wire.lean` は TypeScript codec に対応する JSON node table をモデル化する。
この reducer の一般化された `BoundaryPayload` は引き続き呼び出し側の述語と証拠を
受け取り、opaque 値の受け渡しだけを扱う。具体的な wire table については
`WirePayload` が wire の往復条件を述語に使う。TypeScript の validator や codec との
全入力についての同値性、wire から JavaScript 値への復元、producer と module の
接続はこの Lean 契約では証明しない。`stepConductor` は inbox gate / budget、受理、
payload と notice を同じ state の lease・hold・lifecycle と接続する。候補構築は純粋 helper とし、
実行の受理は正規 step が判断する。永続化、実行層との接続と外部送信は対象外。
-/

namespace ConductorTransitionContract

/-- Operator batch occurrence の局所射影。位置は attempt 内のみで永続 ID ではない。 -/
inductive OperatorStartMember where
  | user (position : Nat)
  | report (position : Nat) (conductorId : Nat) (reportId : Option Nat)
  deriving DecidableEq, Repr

/-- normal / durable-inbox lease の区別を含む開始 marker 射影。 -/
structure OperatorMarkerState where
  /-- attempt と、durable inbox の lease かどうか。 -/
  lease : Option (AttemptId × Bool)
  /-- local marker の attempt。 -/
  started : Option AttemptId
  deriving DecidableEq, Repr

/-- owner と source は局所 fixture の `Nat`。TS string ID との変換は未定義。 -/
structure OperatorMarker where
  attempt : AttemptId
  source : Nat
  members : List OperatorStartMember
  deriving DecidableEq, Repr

/-- 開始 marker の state と、順序を保った一つの observation。 -/
structure OperatorMarkerTransition where
  state : OperatorMarkerState
  observations : List OperatorMarker
  deriving DecidableEq, Repr

/--
matching non-inbox lease だけを更新し、DTO をそのまま返す局所遷移。
同じ marker の再入力は observation を再生成する。実 `agent.send` の呼出し、
外部受理、例外、停止、永続化、Flow の `dispatched` との対応は扱わない。
-/
def stepOperatorMarker (state : OperatorMarkerState) (marker : OperatorMarker) :
    OperatorMarkerTransition :=
  match state.lease with
  | some (attempt, false) =>
      if attempt == marker.attempt then
        { state := { state with started := some marker.attempt }, observations := [marker] }
      else { state := state, observations := [] }
  | _ => { state := state, observations := [] }

end ConductorTransitionContract
