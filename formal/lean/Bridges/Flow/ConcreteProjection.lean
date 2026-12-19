/-! # 具体実行から Flow への汎用射影

`Bridges/ConcreteTrace.lean` の `Model`、`Run`、`projectedStep`、
`run_projects` など、任意の具体状態・遷移と Flow 観測を用いた枠組みの受け皿。
コード対応下部を Model の値として与えて利用できるが、特定下部の置換証明ではない。
逆向きに連続した具体実行を持ち上げる保証もない。一般 Flow 進行性質は別。
後続で既存宣言・利用先と条件を確認し、意味を保って整理する。
-/
