---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
---

Separate Pi setup, authentication, and model management. Setup offers cached and built-in providers, while `models select`, `remove`, and `sync` manage user model settings and the Pi store. `models sync` now refreshes the store instead of comparing or importing model definitions; models commands no longer write project resources.
