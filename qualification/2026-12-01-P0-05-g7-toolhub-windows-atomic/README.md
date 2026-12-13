# G7 — Windows ToolHub atomic writes

This follow-up covers the Windows ToolHub writer left unchanged by [PR #88's qualification](../2026-12-01-P0-05-g7-atomic-writes/README.md). See [receipt.json](receipt.json) for the source commit and test commands.

- **Before:** With only the regression tests applied to base `8fe0b8b9c0006440399a715dd497d1bf76146e15`, all eight selected tests failed. The direct writer did not stage a create, copy a replacement DACL, or refuse injected staging failures: `8 failed | 16 skipped (24)`.
- **Mutation:** A separate worktree still read the target DACL but discarded the comparison with the staged DACL. The ACL-change regression failed with `expected function to throw an error, but it didn't`: `1 failed | 23 skipped (24)`.
- **Candidate:** Eight suites passed, `115 passed (115)`. The simulated Windows tests cover complete no-replace creation, late arrivals, unsupported hard links, failed flush or DACL staging, changed target identity or DACL, and an issued replacement rename whose outcome cannot be confirmed. A separate test checks that an approved DACL refusal completes in the real ToolHub journal and that the next approved write by the same agent succeeds.

The Windows branch was simulated on Linux with injected ACL and publication operations. It does not test PowerShell, NTFS, or real Windows sharing and permission behavior. A Windows-native qualification run is pending.

On Windows, a create inherits the destination directory's DACL. A replacement uses Windows PowerShell to create the staged file with the current target DACL, verifies that DACL before writing any bytes, and rechecks the target DACL and file identity before rename. The owner and system ACL are not copied. A DACL tightened between the recheck and the rename can still be lost. Windows path checks do not pin the directory, so a late folder swap can still redirect the operation. Known refusals before publication leave the destination intact; a replacement error from the rename call onward can be recorded as unknown.
