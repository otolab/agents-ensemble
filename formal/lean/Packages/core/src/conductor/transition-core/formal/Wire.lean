import Lean.Data.Json

/-!
TypeScript 境界 codec の平坦な node table を JSON で表す。
Lean の JSON parser は孤立 surrogate を U+FFFD に置換するため、JavaScript の
文字列は Lean String ではなく UTF-16 code unit として表す。これは wire の
モデルであり、JavaScript object や参照同一性のモデルではない。
-/
namespace ConductorTransitionContract.Wire

open Lean

/-- JavaScript 文字列を構成する UTF-16 code unit。範囲は parser で検証する。 -/
abbrev CodeUnits := Array Nat

/-- 復元する plain object の prototype。 -/
inductive Prototype where
  | object
  | null
  deriving Repr, BEq, DecidableEq

/-- 値の種別と子 node の index を表す。 -/
inductive Node where
  | undefined
  | null
  | negativeZero
  | boolean (value : Bool)
  | string (value : CodeUnits)
  | number (value : JsonNumber)
  | array (items : Array Nat)
  | object (prototype : Prototype) (entries : Array (CodeUnits × Nat))
  deriving Inhabited, Repr, BEq, DecidableEq

/-- root index と平坦な node table。 -/
structure Table where
  root : Nat
  nodes : Array Node
  deriving Repr, BEq, DecidableEq

/-- 指定された field が過不足なく存在することを検査する。 -/
private def exactFields (json : Json) (names : List String) : Except String Unit := do
  let object ← json.getObj?
  if object.toList.length != names.length || !(names.all fun name => (object.get? name).isSome) then
    throw "wire fields"

/-- JSON object から名前付き field を取り出す。 -/
private def field (json : Json) (name : String) : Except String Json :=
  json.getObjVal? name

/-- code unit の整数列と各要素の範囲を検査する。 -/
private def unitsFromJson (json : Json) : Except String CodeUnits := do
  let units : Array Nat ← fromJson? json
  if units.any (· > 65535) then throw "wire string code unit"
  return units

/-- object の key と子 index の pair を読む。 -/
private def entryFromJson (json : Json) : Except String (CodeUnits × Nat) := do
  let values ← json.getArr?
  if values.size != 2 then throw "wire entry"
  let key ← unitsFromJson values[0]!
  let index ← values[1]!.getNat?
  return (key, index)

/-- node の tag、field、値の型を検査する。 -/
private def nodeFromJson (json : Json) : Except String Node := do
  let kind ← (← field json "kind").getStr?
  match kind with
  | "undefined" => exactFields json ["kind"] *> pure .undefined
  | "null" => exactFields json ["kind"] *> pure .null
  | "negativeZero" => exactFields json ["kind"] *> pure .negativeZero
  | "boolean" => do
      exactFields json ["kind", "value"]
      return .boolean (← (← field json "value").getBool?)
  | "string" => do
      exactFields json ["kind", "value"]
      return .string (← unitsFromJson (← field json "value"))
  | "number" => do
      exactFields json ["kind", "value"]
      let number ← (← field json "value").getNum?
      if number.toFloat.isInf || number.toFloat.isNaN then throw "wire number"
      return .number number
  | "array" => do
      exactFields json ["kind", "items"]
      return .array (← fromJson? (← field json "items"))
  | "object" => do
      exactFields json ["kind", "prototype", "entries"]
      let prototype ← (← field json "prototype").getStr?
      let prototype ← match prototype with
        | "object" => pure Prototype.object
        | "null" => pure Prototype.null
        | _ => throw "wire prototype"
      let entries ← (← field json "entries").getArr?
      let entries ← entries.mapM entryFromJson
      let keys := entries.map Prod.fst
      if keys.toList.eraseDups.length != keys.size then throw "duplicate wire key"
      return .object prototype entries
  | _ => throw "wire node kind"

/-- node を JSON object に変換する。 -/
private def nodeToJson : Node → Json
  | .undefined => Json.mkObj [("kind", .str "undefined")]
  | .null => Json.mkObj [("kind", .str "null")]
  | .negativeZero => Json.mkObj [("kind", .str "negativeZero")]
  | .boolean value => Json.mkObj [("kind", .str "boolean"), ("value", toJson value)]
  | .string value => Json.mkObj [("kind", .str "string"), ("value", toJson value)]
  | .number value => Json.mkObj [("kind", .str "number"), ("value", .num value)]
  | .array items => Json.mkObj [("kind", .str "array"), ("items", toJson items)]
  | .object prototype entries =>
      Json.mkObj [("kind", .str "object"),
        ("prototype", .str (if prototype == .object then "object" else "null")),
        ("entries", toJson entries)]

/-- table を version 付き JSON object に変換する。 -/
def toJson (table : Table) : Json :=
  Json.mkObj [("version", 1), ("root", Lean.toJson table.root),
    ("nodes", Json.arr (table.nodes.map nodeToJson))]

/-- 配列または object が参照する子 index を返す。 -/
private def children : Node → Array Nat
  | .array items => items
  | .object _ entries => entries.map Prod.snd
  | _ => #[]

/-- 燃料を消費して graph の循環と子 index を検査する。 -/
private def visit (nodes : Array Node) : Nat → Nat → List Nat → List Nat → Except String (List Nat)
  | 0, _, _, _ => .error "wire cycle"
  | fuel + 1, index, active, seen => do
      if index >= nodes.size then throw "wire node reference"
      if active.contains index then throw "wire cycle"
      if seen.contains index then return seen
      let nextActive := index :: active
      let mut nextSeen := index :: seen
      for child in children nodes[index]! do
        nextSeen ← visit nodes fuel child nextActive nextSeen
      return nextSeen

/-- JSON wire table の構造と graph を検査する。JS 側でも独立に検証する。 -/
def fromJson (json : Json) : Except String Table := do
  exactFields json ["version", "root", "nodes"]
  if (← (← field json "version").getNat?) != 1 then throw "wire version"
  let root ← (← field json "root").getNat?
  let rawNodes ← (← field json "nodes").getArr?
  let nodes ← rawNodes.mapM nodeFromJson
  let seen ← visit nodes (nodes.size + 1) root [] []
  if seen.length != nodes.size then throw "unreachable wire node"
  return { root, nodes }

end ConductorTransitionContract.Wire
