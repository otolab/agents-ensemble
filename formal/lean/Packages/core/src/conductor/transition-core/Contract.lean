import «core».src.conductor.«transition-core».formal.Send
import «core».src.conductor.«transition-core».formal.Hold
import «core».src.conductor.«transition-core».formal.Selection
import «core».src.conductor.«transition-core».formal.InboxBudget

/-!
# conductor transition core の下部契約

この入口は、現行 reducer の停止・解除の構造を一つの `ConductorState` / `stepConductor` に置く。
詳細な読み方と TS の対応は `formal/lean/BRIDGE.md` の「現行の停止と解除 (#1119)」を参照する。

send 要求は shutdown・inbox gate・lease・availability・attention のすべてを見る。
`dispatchSchedule` は shutdown と inbox gate の後、queue / held の選択を行い、send 要求と
同じ gate ではない。reconnect 成功は availability を更新するが、attention、hold、inbox gate を
解除せず再送もしない。confirmation は attention を、hold 操作は hold を、ack / discard 等は
該当する inbox 状態をそれぞれ更新する。残る gate があるかどうかを別に読む。

interrupt の cancel・因果判定と実行順は driver 側にあり、ここに架空の interrupt 遷移や
中断 batch の保持を置かない。queue / held の一般選択は必要な event 属性を caller が渡す範囲に
限る。実装との機械的な同値性や、上部 `Ensemble/Flow/` との trace refinement は示さない。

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
