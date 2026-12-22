import Lean

/-! # fixture の ID 境界

種別ごとに名前を分けて表を参照し、Nat は下部モデルへ渡す時だけ取り出す。
表の単射性と JSON が TS の文字列を保持することは呼出側の前提である。
-/
namespace Bridges.Oracle.TraceIdentity
open Lean

/-- 一つの lifecycle owner 内の send / inbox send / reconnect の名前。 -/
structure Attempt where
  name : String
  deriving DecidableEq, Repr
/-- 一つの inbox 内の item の名前。 -/
structure Item where
  name : String
  deriving DecidableEq, Repr
/-- 一つの inbox 内の batch の名前。 -/
structure Batch where
  name : String
  deriving DecidableEq, Repr
/-- fixture の object 参照を表す番号。文字列 ID の表とは別。 -/
structure HoldRef where
  value : Nat
  deriving DecidableEq, Repr

/-- 共通表の lookup。表全体の単射性は外側で検査または仮定する。 -/
private def lookup (ids : Json) (name : String) : Except String Nat := do
  let n ← ids.getObjValAs? Nat name
  if n > 9007199254740991 then throw "ID exceeds safe integer" else pure n

/-- attempt の型を受け、モデルが使う Nat に変換する。 -/
def attempt (ids : Json) (id : Attempt) : Except String Nat := lookup ids id.name
/-- item の型を受け、モデルが使う Nat に変換する。 -/
def item (ids : Json) (id : Item) : Except String Nat := lookup ids id.name
/-- batch の型を受け、モデルが使う Nat に変換する。 -/
def batch (ids : Json) (id : Batch) : Except String Nat := lookup ids id.name
/-- 参照の型を Nat 契約へ渡す。object と参照番号の対応は caller が検査する。 -/
def hold (id : HoldRef) : Nat := id.value

/-- 単射な固定写像はその定義域上で等値と非等値を反映する。
実 fixture 表がこの仮定を満たすことや他の性質の移送は、この定理には含まない。 -/
theorem equality_iff_of_injective (f : String → Nat) (hf : Function.Injective f)
    (a b : String) : f a = f b ↔ a = b :=
  ⟨fun h => hf h, fun h => congrArg f h⟩

#guard (match attempt (Json.mkObj [("same", toJson (1 : Nat))]) ⟨"same"⟩ with | .ok 1 => true | _ => false)
#guard (match item (Json.mkObj [("same", toJson (1 : Nat))]) ⟨"same"⟩ with | .ok 1 => true | _ => false)
#guard (match batch (Json.mkObj [("same", toJson (1 : Nat))]) ⟨"same"⟩ with | .ok 1 => true | _ => false)
#guard (match attempt (Json.mkObj []) ⟨"missing"⟩ with | .error _ => true | _ => false)
#guard (match batch (Json.mkObj [("large", toJson (9007199254740992 : Nat))]) ⟨"large"⟩ with | .error _ => true | _ => false)

end Bridges.Oracle.TraceIdentity
