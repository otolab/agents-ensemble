---
"@agents-ensemble/core": patch
---

Add scoped `get_permission_input` retrieval for pending permission requests carrying supported request metadata, and keep that metadata out of the automatic pending presentation. Update both Pi adapter aliases to `@otolab/pi-acp@0.0.35-otolab.3`, which can convert compatible frames to metadata. The fixed builtin Pi sender does not yet provide those frames, so normal worker input retrieval is not guaranteed.
