---
"@agents-ensemble/core": patch
"@agents-ensemble/operator-agent": patch
---

Pi の履歴抽出と work-state compaction のモデルを設定できるようにします。抽出ツールの `model` 引数を削除し、旧 `chunkedCompaction` 設定は `compaction` への移行を要求します。
