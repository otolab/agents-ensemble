/-! # 対象と用意された環境の外部モック（骨組み）

対象（GitHub の Issue/PR または workspace）と、用意された設定・資格情報は、
場を作る時点で使えると仮定する。環境サブコマンド自体とは別である。
仮定の具体的な命題や、実物との対応は未記述である。 -/
namespace External.TargetAndEnvironment

/-- 対象・設定・資格情報と、それらへの仮定の置き場。 -/
structure Mock where
  /-- 外部の対象と環境。内容は未形式化。 -/
  Behavior : Type
  /-- 対象と環境に求める仮定の置き場。 -/
  assumptions : Behavior → Prop

end External.TargetAndEnvironment
