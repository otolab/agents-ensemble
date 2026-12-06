---
"@agents-ensemble/core": minor
---

Connect the standalone model judge to builtin Pi worker permission checks. New Pi agent directories include the judge in the default authorizer chain; existing permission settings are preserved. Configure a provider and model in the Pi agent directory to enable model review. Registration conflicts are escalated to the conductor as an actionable receipt request; acknowledgement does not mean the judge is connected or authorize an operation.
