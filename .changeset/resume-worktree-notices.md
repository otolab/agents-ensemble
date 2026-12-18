---
"@agents-ensemble/core": patch
---

Resume now reuses a verified Issue worktree after a branch switch or detached HEAD, retaining its files and session history. Observed resume differences are retained and attached, within bounded input limits, to a normally selected conductor input. Recovery from missing or replaced worktrees and mismatched cwd identities remains a separate limitation.
