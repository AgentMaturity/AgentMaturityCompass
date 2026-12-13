# G7 — atomic harness writes

This is evidence for strategic gap G7 in `docs/program/gaps.json`, not the October reconciliation's AMC-1503 test-quality group. The original tested source and exact commands are in [receipt.json](receipt.json); its Windows ToolHub experiment was dropped before PR #88 merged.

## Before and after

Previously a native first write could publish the final filename before its contents were written or flushed. On base `380e4bcdca03a1eb8d44d9f2d158db24ebeca64e` with only the new tests present, both retained native regression selectors failed:

- In-process create: `expected "fsyncSync" to be called 1 times, but got 0 times`.
- Pinned create: `ENOENT: no such file or directory, open '.amc-tmp-create'`.

The native harness and the shared pinned writer used by ToolHub on macOS and Linux stage and flush the full file in its destination directory before checking and publishing. A first write cannot replace a name that appeared after the check, and an unsupported hard-link operation refuses the write without falling back to partial publication. Existing-file writes retain the original name and contents until rename.

PR #88 left ToolHub's separate Windows writer writing directly to the destination. Review found that replacing the file with a sibling could lose the original file's ACL, and that an unclassified publication refusal could leave a journaled write with an unknown outcome. The receipt retains the original simulated experiment as history, not as proof for the final scope. See the [Windows ToolHub follow-up](../2026-12-01-P0-05-g7-toolhub-windows-atomic/README.md) for its separate evidence and limitations.

For a mutation control, a separate worktree used the candidate and moved each create-only link ahead of the write and flush. The two selected native regressions failed with `expected true to be false` at the check for an absent destination; the candidate was not mutated.

| Run | Vitest result |
| --- | --- |
| Base, original run including the dropped Windows simulation | 3 files failed; 3 tests failed, 40 deselected |
| Early-publication mutation, two native regression selectors | 2 files failed; 2 tests failed, 24 deselected |
| Original candidate, focused harness and consumer suites (including the dropped Windows simulation) | 18 files passed; 269 tests passed, 2 skipped |
| Review follow-up, same test files with Windows ToolHub restored to main | 18 files passed; 268 tests passed, 2 skipped |

## Existing shell and edit controls

The PR does not change shell admission, egress, or the edit planner. The focused suites exercise platform-gate and tool-composition behavior, Studio HTTP flag refusal, and literal dollar sequences in `fs.edit`. The real macOS containment run in the [October P1-05 receipt](../2026-10-16-P1-05/README.md) was bounded; no new real Windows, macOS, or Linux egress qualification is claimed here.
