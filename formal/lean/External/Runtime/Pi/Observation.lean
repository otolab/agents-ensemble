/-! # Pi の外部観測と仮定

外部 Pi AgentSession の観測を整理するモデルの受け皿。対応元は
`Ensemble/Agent/Pi/Contract.lean` の `State`、`observe` と関連定義。
観測されない事象・相関・選択 chain の忠実性を前提にせず、
自前 adapter のコード対応モデルや Agent の採用契約とは区別する。
後続で既存モデルと付随例の依存・利用先を確認し、意味を保って整理する。
-/
