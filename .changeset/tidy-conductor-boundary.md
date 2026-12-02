---
'@agents-ensemble/core': minor
'@agents-ensemble/operator-agent': patch
---

conductor transition core の入出力を検証し、`undefined`、`-0` と object prototype などを保持する専用 wire codec を追加した。許容値は通常経路で元の参照と挙動を維持する。

互換性への影響: conductor dispatch payload の型が制限され、従来は型上通った `unknown` や関数等は利用前の絞り込みが必要になる。非有限数、循環、Proxy、accessor や特殊 prototype 等の表現不能な値は、暗黙に欠落・変換されず境界で拒否される。operator-agent は送信開始時の拒否で予約を解放し、未送信イベントを保持する。
