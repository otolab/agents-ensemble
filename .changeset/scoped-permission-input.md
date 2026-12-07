---
"@agents-ensemble/core": patch
---

Add scoped `get_permission_input` retrieval for pending permission requests carrying supported request metadata, and keep that metadata out of the automatic pending presentation. The fixed builtin Pi sender and adapter do not yet provide it; normal worker input retrieval is not guaranteed.
