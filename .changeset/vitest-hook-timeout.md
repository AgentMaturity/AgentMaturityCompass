---
"agent-maturity-compass": patch
---

Contributor tooling only, no runtime change: test setup and teardown hooks get the same 30-second limit as tests (Vitest's default is 10 seconds), so a `beforeEach` that initialises a workspace no longer fails a loaded CI shard with "Hook timed out in 10000ms".

The AMC GitHub Action pinned `pnpm/action-setup` to a commit SHA that does not exist, so every run of the Action (and the `amc-score` PR check) failed with "Unable to resolve action"; it now pins the real v4.2.0 commit.
