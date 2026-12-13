---
"agent-maturity-compass": patch
---

The AMC GitHub Action no longer fails in a repository whose `package.json` pins a different pnpm version. With `amc-version: local` or `suite-paths`, the "Set up pnpm" step stopped with "Multiple versions of pnpm specified" because it compared its own pnpm 10.33.0 with the caller's `packageManager` field. AMC builds from its own checkout, so the step now ignores the caller's manifest.
