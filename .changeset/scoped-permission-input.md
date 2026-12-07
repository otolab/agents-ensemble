---
"@agents-ensemble/core": patch
---

Add scoped `get_permission_input` retrieval for pending permission requests carrying a supported input frame, and keep framed input out of the automatic pending presentation. The fixed builtin Pi permission-system does not yet send these frames; normal worker input retrieval is not guaranteed.
