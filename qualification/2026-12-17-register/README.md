# Source register checks for 2026-12-17

The [ISO source index](iso.md) records publication and withdrawal dates, drafts, the limits of the source check and the four affected pack versions. The comparison tests replay the previous register and check when a reviewer must approve a change.

This focused run used the recorded source revision. The runner checked for a clean working tree before and after the tests. The command uses a relative output path. This receipt was created after the test completed. The full desktop suite and production qualification have separate results.

## Local evidence

Vitest started at 2026-12-17T03:15:37.060Z. It reported 202 passes in 13 files, with 0 failures and 0 skips. This covers the named software checks only. A reviewer still needs to decide whether the sources apply to each planned use.

The receipt includes the hashes of the source notes. The full machine logs stay local. These SHA-256 values identify the original files.

- Vitest report `fd95c68311e209f3538f58f9508fa213ab3e8b0281b1d463b608d967252a7f28`
- Console log `7302dbd12d47629781d4822a2b92c2dd32e32c7a4ba98b00a8c2da1ac149c346`

## Repeat the check

Use the revision `3e20333dfabd86147eecb63c4f95c381126d5917` with v22.23.1 of Node.js and pnpm 10.33.0. Install the dependencies with the frozen lockfile, build AMC, then run this command. Choose a new output path for any report.

```sh
pnpm exec vitest run --maxWorkers=1 tests/a4/catalogRefresh.test.ts tests/a4/firstTask.test.ts tests/a4/sourceReview.test.ts tests/regulatoryCalendar.test.ts tests/regulatoryCurrency.test.ts tests/regulatoryCurrencyRegister.test.ts tests/industryPackRegulatoryRefresh.test.ts tests/industryPackSchema.test.ts tests/industryPacksSplitEquality.test.ts tests/assurance/industryPackManifest.test.ts tests/qualificationReceipts.test.ts tests/catalog/compiler/golden.test.ts tests/citations/lintCitations.test.ts
```
