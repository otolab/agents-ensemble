# Bundled pi-sandbox

This directory contains the published `@yuru7/pi-sandbox` 0.5.0 `index.ts`, `src/`, and `resources/`, modified for builtin Ensemble Pi workers. The source and resources were compared against upstream commit `434d3831f86f355ccc6bd7d649db95f2213b9f01` (the 0.5.0 release commit). The MIT license at that commit is included in `LICENSE`.

Source: https://registry.npmjs.org/@yuru7/pi-sandbox/-/pi-sandbox-0.5.0.tgz

Integrity: `sha512-Y0K37a1PAT5mAiUwTx7ZsObulxNfarkwwG8sN476yoJFOzPdTQD/HOJd+iyQM1L3ziZE5QwFEyVXoo1bTu03YQ==`

Ensemble changes are documented here as they are applied. Dependencies are resolved from `@agents-ensemble/core`, not downloaded by the extension at runtime.

- Filter inherited shell environment variables after merging both environment sources; preserve the six one-time secret helper variables.
- Restrict persistent unsandboxed mode and custom runners.
- Check the effective writable roots against the Pi agent directory before tool calls and refuse overlapping directory grants.
- Do not register unconfined retry or directory-grant tools. Reject the legacy `sandbox_permissions` argument in schemas and runtime; ordinary calls stay in the effective sandbox mode.
- Do not classify a timed-out, cancelled or failed-to-spawn shell process as a sandbox denial.
