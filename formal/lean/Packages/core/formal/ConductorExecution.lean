/-! # conductor の限定実行モデル

`Bridges/ConductorQueue.lean` の `Driver`・選択や
`Bridges/ConductorDispatchLifecycle.lean` の `Lifecycle`・決済と各 Checks の
コード対応部分を整理する受け皿。TS の conductor session / driver と局所遷移に対応する。
既存 transition-core の局所下部を利用するが、全 listener、永続化、非同期順序や
TS 全域同値を主張しない。後続で既存モデル・検査・実装対応を確認して整理する。
-/
