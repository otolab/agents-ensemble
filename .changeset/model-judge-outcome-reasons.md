---
"@agents-ensemble/core": patch
---

Update the model judge prompt to consider risk and authorization together, and pass deny rationales to the worker. The public judge result now includes a required `rationale`, accepts `unknown` risk, and no longer rejects a valid outcome based on risk alone.
