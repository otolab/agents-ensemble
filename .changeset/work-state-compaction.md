---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
"@agents-ensemble/operator-agent": minor
---

Pi conductor と operator-agent の compaction を、直近の履歴を保持する3段階の work-state 更新に変更します。旧 `chunkTokens` は互換性のため受理しますが適用されないため、設定から削除してください。`enabled: false` は Pi 標準の compaction を使います。段ごとの推定・provider usage を診断表示します。
