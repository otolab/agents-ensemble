/-! # Agent runtime の外部モック（骨組み）

Pi・Cursor SDK・ACP adapter の会話ターン、記録、resume に依存する。
send したターンは終わるか失敗として返る。成功したターンは記録に残る。
resume すると会話が戻り、戻らなければ失敗として分かる。
これは意思決定者の選択・応答への仮定ではなく、runtime に求める仮定である。
進行を含め、仮定の具体的な命題や遷移は今回形式化していない。実物の適合も未確認。
既存の Agent/Prompt と Ensemble/Agent/Pi との対応は未接続である。 -/
namespace External.Runtime

/-- 任意の runtime の振る舞いと、その仮定の置き場。仮定の内容は未形式化。 -/
structure Mock where
  /-- runtime の振る舞い。内容は未形式化。 -/
  Behavior : Type
  /-- 振る舞いに求める仮定の置き場。 -/
  assumptions : Behavior → Prop

end External.Runtime
