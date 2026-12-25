---
"agent-maturity-compass": patch
---

Coverage thresholds can now be checked as their own step. The four global coverage floors live in `scripts/quality/coverage-thresholds.json`, and `npm run check:coverage-totals` checks a coverage summary's totals against them. Setting `AMC_COVERAGE_THRESHOLDS=off` turns the floors off inside a vitest coverage run, so CI can merge its shard reports, report every failed test, and still check coverage as its own step; with the switch unset, `npm run test:coverage` and the release gate enforce the same floors as before. The release gate clears the switch for its own coverage run, so a value inherited from the calling environment cannot turn its floors off. Any value other than `off` or empty is refused.

`npm run check:coverage` and `npm run check:coverage-totals` now report a missing coverage summary in one sentence that names the file, instead of a stack trace.

Tests that come close to their time limit can now be listed. A run with the vitest reporter `scripts/lib/near-timeout-reporter.ts` writes every test that used 80 percent or more of its limit to `tmp/ci-coverage/near-timeout.json`, and `npm run report:near-timeout` prints the list and adds it to the GitHub job summary. The report never fails a build.
