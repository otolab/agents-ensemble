---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
"@agents-ensemble/operator-agent": patch
---

conductor の再接続後は保持した元の入力を再試行し、二重停止となっていた `/recovery continue` と関連 API を削除する。`/recovery list`・`show`・`clear` は引き続き利用できる。
