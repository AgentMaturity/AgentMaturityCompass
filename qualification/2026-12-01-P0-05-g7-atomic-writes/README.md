# G7 — atomic harness writes

This is evidence for strategic gap G7 in `docs/program/gaps.json`, not the October reconciliation's AMC-1503 test-quality group. The strategic record remains open until a merged SHA can be recorded. The tested source and exact commands are in [receipt.json](receipt.json).

## Before and after

Previously a native first write could publish the final filename before its contents were written or flushed. Windows ToolHub also wrote directly into an existing destination. The same three regression selectors were run against base `380e4bcdca03a1eb8d44d9f2d158db24ebeca64e` with only the new tests present:

- In-process create: `expected "fsyncSync" to be called 1 times, but got 0 times`.
- Pinned create: `ENOENT: no such file or directory, open '.amc-tmp-create'`.
- Simulated Windows ToolHub: the expected publication call was not made.

The writers now stage and flush the full file in its destination directory before checking and publishing. A first write cannot replace a name that appeared after the check, and an unsupported hard-link operation refuses the write without falling back to partial publication. Existing-file writes retain the original name and contents until rename. The simulated Windows test checks that ToolHub uses these publication operations, but executes Linux filesystem calls. It does not qualify a Windows filesystem or close the documented Windows folder-swap limitation.

For a mutation control, a separate worktree used the candidate and moved each create-only link ahead of the write and flush. The two selected native regressions failed with `expected true to be false` at the check for an absent destination; the candidate was not mutated.

| Run | Vitest result |
| --- | --- |
| Base, three regression selectors | 3 files failed; 3 tests failed, 40 deselected |
| Early-publication mutation, two native regression selectors | 2 files failed; 2 tests failed, 24 deselected |
| Candidate, focused harness and consumer suites | 18 files passed; 269 tests passed, 2 skipped |

## Existing shell and edit controls

The PR does not change shell admission, egress, or the edit planner. The focused suites exercise platform-gate and tool-composition behavior, Studio HTTP flag refusal, and literal dollar sequences in `fs.edit`. The real macOS containment run in the [October P1-05 receipt](../2026-10-16-P1-05/README.md) was bounded; no new real Windows, macOS, or Linux egress qualification is claimed here.
