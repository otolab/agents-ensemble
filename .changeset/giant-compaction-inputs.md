---
"@agents-ensemble/core": patch
"@agents-ensemble/operator-agent": patch
---

Pi の要約入力で、tool result 一件の本文を既定2,000推定 tokens に制限する `toolResultTruncateTokens` を追加しました。さらにモデル窓を超える巨大な通常テキストを送信コピーだけで短縮し、省略と原文の回復方法を明示します。構造化引数や固定部分などで収まらない場合は送信前に停止し、候補のない空 checkpoint の採用を避けます。transcript の原文と Pi 標準への委譲は維持します。
