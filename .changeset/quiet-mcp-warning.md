---
"@agents-ensemble/core": patch
"@agents-ensemble/operator-agent": patch
---

Pi backend の conductor と operator-agent が、選択した MCP server に接続できない場合も warning を出して動作を続けるようにしました。設定エラーは引き続き起動時に報告します。
