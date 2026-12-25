# Source register checks for 2026-12-16

See the [source notes](sources.md), [European provisions](eu.md) and [industry review](industry.md). These checks cover calendar events, the earlier register comparison, and the sources presented with A4 starters.

Compiled on 17 December from the saved 16 December UTC report at 6729d3878. The three source notes match that revision. The command uses a relative output path. The tests include a recovery case that intentionally makes the audit log unavailable.

## Local evidence

Vitest started at 2026-12-16T18:00:56.041Z. It reported 102 passes in 7 files, with 0 failures and 0 skips. This covers the named software checks only. A reviewer still needs to decide whether the sources apply to each planned use.

The receipt includes the hashes of the source notes. The full machine logs stay local. These SHA-256 values identify the original files.

- Vitest report `7d449ddc57294dbe15e22bb5f76ce6400afcff3f694f1019091d5bfe7c953351`
- Console log `737670123b8ce48ba2aab79320f670083f9622611dd6fa4afb5b6b79ed413a51`

## Repeat the check

Use the revision `6729d387828858a27db940f0f8bfb2fbfbc1b466` with v22.23.1 of Node.js and pnpm 10.33.0. Install the dependencies with the frozen lockfile, build AMC, then run this command. Choose a new output path for any report.

```sh
pnpm exec vitest run --maxWorkers=1 tests/a4/catalogRefresh.test.ts tests/regulatoryCalendar.test.ts tests/regulatoryCurrency.test.ts tests/regulatoryCurrencyRegister.test.ts tests/catalog/compiler/golden.test.ts tests/a4/firstTask.test.ts tests/a4/sourceReview.test.ts
```
