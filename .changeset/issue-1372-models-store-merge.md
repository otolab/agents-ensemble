---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
---

Pi conductor が user root の `models-store.json` を最下層に読み取り、user / project の `models.json` とモデルID単位でマージするようになりました。書かれた項目だけが上書きされ、残りは下位層から引き継がれます。`modelOverrides` も効くようになります。
