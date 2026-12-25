/-! # OS・FS の外部モック（骨組み）

保存した記録は場が止まった後も読め、更新は前か後のどちらかとして残り、
中途半端には残らないと仮定する。停止・再開・記録の読取はこの仮定に頼る。
以下に状態型を引数とする限定外形とその Mock への接続を置く。実物との対応は未証明。 -/
namespace External.Storage

/-- 保存の振る舞いと、それに求める仮定の置き場。 -/
structure Mock where
  /-- 記録の保存・更新・読取に関わる OS・FS の振る舞いの型。 -/
  Behavior : Type
  /--
  保存済み記録の停止後の可読性と、更新が前か後のどちらかで残り、中途半端には残らない
  という ADR の仮定を置くための述語。個々の Mock の採用条件は別途与える。
  -/
  assumptions : Behavior → Prop

/-- 完了した同期更新の結果。未完了の操作は結果値として表さない。 -/
inductive WriteResult where
  | success | failure
  deriving DecidableEq, Repr

/--
状態全体の同期更新と読取りの外形。`World` は外部側の抽象状態であり、保存形式や
実装を指定しない。`stop` は他の更新を含まない停止一段。`stopDuringWrite` は別に、
一回の更新途中に停止したときの更新前と停止後を結ぶ。どちらも実行の必達は要求しない。
-/
structure IO (State World : Type) where
  /-- この時点の確定済み抽象状態。 -/
  committed : World → State
  /-- 対象状態を指定した、完了済みの同期更新。 -/
  write : World → State → WriteResult → World → Prop
  /-- 完了した読取りの結果。停止後の読取りにも用いる。 -/
  read : World → State → Prop
  /-- 他の更新を含まない停止一段。 -/
  stop : World → World → Prop
  /-- 一回の指定更新の途中で停止し、他の更新を含まず保存状態を観測する関係。 -/
  stopDuringWrite : World → State → World → Prop

/--
#1314 で合意された理想保存 IO への要求。成功は指定した状態の確定、既知失敗は確定状態の不変を意味する。
確定状態の読取りを関係として提供し、完了した読取りは確定状態を返す。他の更新を
含まない停止はその状態を保つ。更新途中の停止後は更新前か指定更新後のいずれか。
これは理想 IO への要求であり、実媒体の適合、期限内の完了や実物の回収必達は示さない。
どちらになるか、利用側がその結果を知ること、位置の単調性も要求しない。
-/
structure Laws {State World : Type} (io : IO State World) : Prop where
  /-- 成功した更新は、指定した状態を確定する。 -/
  success : ∀ {before desired after}, io.write before desired .success after →
    io.committed after = desired
  /-- 既知の失敗は、更新前の確定状態を保つ。 -/
  failure : ∀ {before desired after}, io.write before desired .failure after →
    io.committed after = io.committed before
  /-- 確定状態を返す読取りが関係として提供される。時間的な完了は述べない。 -/
  readable : ∀ world, io.read world (io.committed world)
  /-- 完了した読取りはその時点の確定状態を返す。 -/
  read : ∀ {world value}, io.read world value → value = io.committed world
  /-- 他の更新を含まない停止は確定状態を保つ。 -/
  stop : ∀ {before after}, io.stop before after → io.committed after = io.committed before
  /-- 一回の更新途中に停止した状態は、更新前か指定した更新後のいずれか。 -/
  interrupted : ∀ {before desired after}, io.stopDuringWrite before desired after →
    io.committed after = io.committed before ∨ io.committed after = desired

/-- 完了した同期更新の確定状態は更新前か指定した更新後のいずれか。 -/
theorem completedWriteBeforeOrAfter {State World : Type} (io : IO State World) (laws : Laws io)
    {before desired result after} (h : io.write before desired result after) :
    io.committed after = io.committed before ∨ io.committed after = desired := by
  cases result with
  | success => exact Or.inr (laws.success h)
  | failure => exact Or.inl (laws.failure h)

/-- 具体外形を既存 Mock に載せる。これ自体は振る舞いの採用・条件充足ではない。 -/
def toMock (State World : Type) : Mock where
  Behavior := IO State World
  assumptions := Laws

/-- 条件を満たす単純な例。読取りと停止は状態を保ち、書込みは結果どおりに作用する。 -/
def exampleIO (State : Type) : IO State State where
  committed := id
  write before desired result after :=
    match result with
    | .success => after = desired
    | .failure => after = before
  read world value := value = world
  stop before after := after = before
  stopDuringWrite before desired after := after = before ∨ after = desired

/-- 上記の例は条件を同時に満たす。 -/
theorem exampleLaws (State : Type) : Laws (exampleIO State) := by
  constructor
  · intros; assumption
  · intros; assumption
  · intro; rfl
  · intros; assumption
  · intros; assumption
  · intros; assumption

/-- 更新途中の停止後には、前と後のどちらも許される例。 -/
example : (exampleIO Nat).stopDuringWrite 0 1 0 ∧
    (exampleIO Nat).stopDuringWrite 0 1 1 := ⟨Or.inl rfl, Or.inr rfl⟩

/-- どの状態でも読取りを提供しない例。 -/
def noReadIO : IO Nat Nat := { exampleIO Nat with read := fun _ _ => False }

/-- 読取り関係が空の振る舞いは、提供条件を満たさない。 -/
example : ¬ Laws noReadIO := by
  intro laws
  exact laws.readable 0

/-- 書込みを提供しない振る舞い。空の書込み関係は法則そのものでは排除しない。 -/
def noWriteIO : IO Nat Nat := { exampleIO Nat with write := fun _ _ _ _ => False }

/-- 成功必達を外部条件に追加していないことの検査。別途、非空の Thread 操作例を置く。 -/
example : Laws noWriteIO := by
  constructor
  · intros _ _ _ impossible; contradiction
  · intros _ _ _ impossible; contradiction
  · intro; rfl
  · intros; assumption
  · intros; assumption
  · intros; assumption

end External.Storage
