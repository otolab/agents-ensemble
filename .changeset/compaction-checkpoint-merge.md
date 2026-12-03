---
"@agents-ensemble/core": patch
---

When chunked compaction is enabled, improve Pi checkpoints by distilling earlier summaries and merging split-turn context into a single summary. When disabled, continue to use Pi's standard compaction.
