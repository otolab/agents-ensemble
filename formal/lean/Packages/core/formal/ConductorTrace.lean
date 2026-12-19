/-! # conductor 下部の有限 trace 照合道具

`Bridges/Oracle/ConductorTrace.lean`、`InboxBudgetTrace.lean`、
`ComposedInboxExample.lean`、`TraceIdentity.lean` の付随先を示す受け皿。
下部モデルと TS の有限 fixture を照合し、未対応と後続 unmapped を区別する。
上部の置換証明や全 runtime 同値ではない。後続で executable、補助 module、
fixture と出力の互換を維持して整理する。四本を一本に統合する指定ではない。
-/
