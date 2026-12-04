---
"@agents-ensemble/core": minor
---

Connect the standalone model judge to builtin Pi worker permission checks. New Pi agent directories include the judge in the default authorizer chain; existing permission settings are preserved. Configure a provider and model in the Pi agent directory to enable model review. Registration conflicts block tool calls with an actionable error instead of silently bypassing the builtin judge.
