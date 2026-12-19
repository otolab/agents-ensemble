/-! # Flow の進行と公平性の性質

旧 Flow の理想状態・遷移に関する条件付きの進行性質を整理する受け皿。
既存の `Bridges/ConcreteTrace.lean` の `fair_eventually_dispatched`、
`scheduled_implies_hold_exempt`、`scheduled_implies_reconnect_resumes`、
`continuously_eligible_without_selection_not_fair` などが対応候補。
一般時相補題 `concrete_fair_eventually_dispatched` の共有先も後続で確認する。
具体モデルの射影、実 scheduler の公平性や runtime の進行保証はここに仮定しない。
既存の定義・定理と利用先を確認し、意味を保って整理する。
-/
