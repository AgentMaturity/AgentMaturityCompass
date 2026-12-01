---
"agent-maturity-compass": patch
---

Contributor tooling only, no runtime change: test setup and teardown hooks get the same 30-second limit as tests (Vitest's default is 10 seconds), so a `beforeEach` that initialises a workspace no longer fails a loaded CI shard with "Hook timed out in 10000ms".
