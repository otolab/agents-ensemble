---
"@agents-ensemble/core": patch
---

Report builtin Pi worker prompt failures, including their available diagnostics, instead of treating them as successful turns. Failed-round usage may be unrecorded; missing usage does not mean zero. See [#1362](https://github.com/otolab/agents-ensemble/issues/1362).
