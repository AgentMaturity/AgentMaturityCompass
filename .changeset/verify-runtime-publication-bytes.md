---
"agent-maturity-compass": patch
---

Runtime state and event signatures now cover the exact stored JSON, including the signature path. Earlier records stay unchanged. Verify any existing files before relying on them. A record with no signing key is saved with a null signature path.

Runtime state and event readers and downloaded retention objects reject linked files. The retention index has a separate reader. Studio restricts event exports to the workspace. Value snapshots must match the requested scope.

Studio rechecks identity and workspace roles before showing a cached draft. Older saved phrase checks require confirmation. The supervised adapter records a failed final DSH check or process launch in the audit log. These events carry no maturity credit.
