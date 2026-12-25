---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
---

Separate Pi setup, authentication, and model management. Setup offers cached and built-in providers, while `models select`, `remove`, and `sync` manage user model settings and the Pi store. `models sync` now manually triggers the usual Pi store refresh instead of comparing or importing model definitions, including settings API key and command credentials; refresh may also happen automatically and is not guaranteed to complete immediately. Models commands no longer write project resources.
