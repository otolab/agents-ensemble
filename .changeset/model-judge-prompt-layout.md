---
"@agents-ensemble/core": patch
---

model judge のプロンプトの構成を変更。判定規則・入力データ・出力 schema を 1 つの system メッセージにまとめ、user メッセージは JSON オブジェクトをそのまま出力させる固定の一文にした。操作の JSON はコードフェンスで囲み、危険度と承認度の各段階の定義は用語から指示へ移した。outcome の閾値と応答の形式は変わらない。
