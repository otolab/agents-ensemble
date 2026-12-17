/-! # OS・FS の外部モック（骨組み）

保存した記録は場が止まった後も読め、更新は前か後のどちらかとして残り、
中途半端には残らないと仮定する。停止・再開・記録の読取はこの仮定に頼る。
仮定の具体的な命題や、実物との対応は未記述である。 -/
namespace External.Storage

/-- 保存の振る舞いと、それに求める仮定の置き場。 -/
structure Mock where
  /-- OS・FS の振る舞い。内容は未形式化。 -/
  Behavior : Type
  /-- 保存に求める仮定の置き場。 -/
  assumptions : Behavior → Prop

end External.Storage
