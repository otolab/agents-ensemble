import «core».src.conductor.«transition-core».formal.Wire

namespace ConductorTransitionContract

/-- 呼び出し側が述語の証拠を渡す、不透明な境界値。 -/
structure BoundaryPayload (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- reducer が内容を解釈しない値。 -/
  value : Payload
  /-- 呼び出し側が選んだ述語の証拠。 -/
  serializabilityAssumption : isJsonSerializable value

/-- Lean の JSON decoder で往復できる wire table を有効とする。 -/
def WireValid (table : Wire.Table) : Prop :=
  match Wire.fromJson (Wire.toJson table) with
  | .ok decoded => decoded = table
  | .error _ => False

instance (table : Wire.Table) : Decidable (WireValid table) := by
  unfold WireValid
  split <;> infer_instance

/-- 具体的な JSON wire table に特化した payload。 -/
abbrev WirePayload := BoundaryPayload Wire.Table WireValid

/-- 既存 inbox と operator marker の局所 ID。TS の string との対応は未定義。 -/
abbrev AttemptId := Nat

end ConductorTransitionContract
