---
"agent-maturity-compass": patch
---

Contributor tooling only: distribute historically slow Vitest files across the existing CI coverage shards without changing which tests run, and cancel obsolete CI runs when a pull request receives an update.

Pull requests run the full coverage suite on Node 22 and preserve the Node 24 shard check names without running their test steps. Main pushes and manual CI runs still run both versions.
