/-! # 上部・下部で使う共通の型

ID は元の抽象表現を保ち、別の名前空間との同一性を主張しない。
-/
namespace Ensemble.Vocabulary

/-- 受理された入力または通知の識別子。再送では同じ識別子を使う。 -/
abbrev EventId := Nat
/-- send の試行を区別する識別子。 -/
abbrev AttemptId := Nat
/-- 受理された項目の種類。stall は dispatch hold 対象外の通知。 -/
inductive ItemKind where
  | operatorInput | worker | watchReport | permissionStall
  deriving DecidableEq, BEq
/-- backend agent の直前の操作結果。次の操作の成功を保証しない。 -/
inductive AgentStatus where
  | succeeded | failed | unknown
  deriving DecidableEq, BEq, Repr

/-- send の終了結果。失敗と結果不明を分ける。 -/
inductive SendResult where
  | completed | failed | unknown
  deriving DecidableEq, Repr
/-- 一つの論理 batch を識別する抽象 ID。runtime の永続 ID との同一性は主張しない。 -/
abbrev BatchId := Nat
/-- batch の開始経路。caller が与える分類であり、外部事実は検証しない。 -/
inductive DispatchCause where
  | scheduled | restartRecovery | operatorResend
  deriving DecidableEq
/-- batch member の ID と付帯情報。Flow は ItemKind、種類を知らない下部は Unit を使う。 -/
structure BatchMember (Id : Type := Nat) (Kind : Type := ItemKind) where
  id : Id
  kind : Kind
  deriving DecidableEq
/-- attempt を開始した経路。後続の recovery / resend 可否を区別する。 -/
inductive BatchAttemptOrigin where
  | initialSend
  | processRestartRecovery
  | operatorResend
  deriving DecidableEq
/-- batch 内の一回の send-start と、その後に確定した結果。`none` は結果待ち。 -/
structure BatchAttempt (Id : Type := Nat) where
  attempt : Id
  origin : BatchAttemptOrigin
  result : Option SendResult
  deriving DecidableEq
/-- batch ID、初回に固定した ordered membership と attempt / result 履歴。 -/
structure BatchRecord (Id : Type := Nat) (Kind : Type := ItemKind) where
  id : Id
  members : List (BatchMember Id Kind)
  attempts : List (BatchAttempt Id)
  deriving DecidableEq
end Ensemble.Vocabulary
