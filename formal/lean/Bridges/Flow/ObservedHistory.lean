/-! # 具体履歴と Flow 観測の限定対応

`Bridges/ObservedHistory.lean` の `History`、`Entry`、`observe` と
Release / Replay / Stopped の各 Checks を整理する受け皿。
具体実行と Flow 語彙を含む Entry、観測の限定対応が混在し、全遷移の写像ではない。
後続で `frozen_blocks_other_report` など一般 Flow 定理は上部に、コード対応部分は
下部に整理し、残る対応との依存を確認する。一体保持を含め分割方法は先取りしない。
-/
