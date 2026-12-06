---
"@agents-ensemble/core": patch
---

builtin Pi worker の model judge が codemode の子操作を個別に判定し、過去の大きな tool result や nestedCalls によって後続操作を一律 defer しないようにします。
