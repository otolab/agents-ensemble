/-! # 具体実行から Flow への汎用射影

`Bridges/ConcreteTrace.lean` の `Model`、`Run`、`projectedStep`、
`run_projects` など、任意の具体状態・遷移と Flow 観測を用いた枠組みの受け皿。
コード対応下部を Model の値として与えて利用できるが、特定下部の置換証明ではない。
逆向きに連続した具体実行を持ち上げる保証もない。一般 Flow 進行性質は別。
射影群は現在も元 module に残る。移設は公開名・import・利用先の確認と
conductor の後続判断を要し、[配置表](../PLACEMENT.md)に経緯を記す。
-/
