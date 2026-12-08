---
"@agents-ensemble/core": patch
---

Add scoped `get_permission_input` retrieval for pending permission requests carrying supported request metadata, and keep that metadata out of the automatic pending presentation. Update both Pi adapter aliases to `@otolab/pi-acp@0.0.35-otolab.3`, which can convert compatible frames to metadata. Pin the builtin sender to the published `@otolab/pi-permission-system@46.1.1-otolab.0` through the existing dependency alias. Retrieval remains unavailable for unsupported requests, non-lossless inputs, or unbound sessions.
