/-! # Pi 観測の対応

`Bridges/PiAgent.lean` の `project` は旧 Q0–Q2 観測条件用の View への
部分射影、`projectAttempt` は Pi の promise と外部入力から採用仕様用の
PromptAttempt を構築する。View は PromptSpec そのものではない。
観測・相関の供給や Pi の一般適合、自前上部を下部で置換する証明ではない。
後続で `PiAgentChecks` の観測例と採用仕様単独例の依存を確認して整理する。
-/
