---
"@agents-ensemble/core": patch
"@agents-ensemble/cli": patch
"@agents-ensemble/operator-agent": patch
---

Pi の compaction で生成段が失敗しても、可能な途中結果と原文確認の案内を checkpoint に残して処理を完了します。不完全な checkpoint は活動ログで分かるようにします。
