---
"@agents-ensemble/core": patch
---

model judge のプロンプトと応答形式を変更。

- 判定規則・入力データ・出力 schema を 1 つの system メッセージにまとめ、user メッセージは JSON オブジェクトをそのまま出力させる固定の一文にした。操作の JSON はコードフェンスで囲む。
- 応答から `rationale` を外した。有効な応答は `{ risk_level, user_authorization, outcome }` で、`judgeModelOperation` の戻り値にも `rationale` は含まれない。
- 判断基準は「その tool 呼び出しの実行を許容できるか」であり、worker の作業の出来や手順の妥当性は評価しないことを明記した。
- `ensemble-model-judge/config.json` と `judgeModelOperation` の引数に `reasoning`（Pi の thinking level）を追加。省略時は指定しない。
