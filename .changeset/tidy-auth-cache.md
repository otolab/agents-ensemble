---
"@agents-ensemble/cli": patch
---

Pi の cached-auth で、指定した TTL をキャッシュ再利用の上限として扱い、未指定時は JWT の有効期限を基準にする。
