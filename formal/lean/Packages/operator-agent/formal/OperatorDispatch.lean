/-! # operator-agent の限定 dispatch 実行モデル

`Bridges/OperatorDispatch.lean` の `Queue`・`Runner` と
`OperatorDispatchChecks.lean`、`ObservedLoss.lean` の付随検査の受け皿。
TS の operator dispatch / conversation と局所 hold・selection・ack 下部に対応する。
時計・lock・永続化・全 callback 順序や runtime 全域適合は対象外。
後続でコード対応と既存検査を確認して整理する。旧喪失例の復活は意味しない。
-/
