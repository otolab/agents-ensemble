/-! # 二主体の限定実行モデル

`Bridges/Composition.lean` の `System`・`Event`・`step`・`run` と
`CompositionChecks.lean` の局所定理・fixture を一体で整理する受け皿。
conductor と operator のコード対応状態を併せて扱い、配送・watch 到着と
非同期結果は外部入力。TS 全体の原子性や自動 handoff は仮定しない。
Flow 観測・一般定理との境界と既存依存を後続で確認し、意味を保って整理する。
-/
