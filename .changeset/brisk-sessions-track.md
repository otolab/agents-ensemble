---
"@agents-ensemble/core": patch
"@agents-ensemble/cli": patch
---

worker session の current ID と失敗履歴を分けて保存し、session show とログから旧 ID・失敗理由を追跡できるようにします。
