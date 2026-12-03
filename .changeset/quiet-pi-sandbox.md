---
"@agents-ensemble/core": patch
---

Constrain builtin Pi worker tools with the bundled OS sandbox by default and reject legacy per-call sandbox bypass arguments. Existing Pi configuration files are preserved; builtin workers do not accept unconfined mode or custom runners.
