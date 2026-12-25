# Source register checks for 2026-12-15

The [US source notes](sources.md) and [European source notes](eu.md) describe the catalog changes. The history folder preserves two earlier manifests for comparison.

Compiled on 17 December from the saved 15 December UTC report. The run began while the EU source changes were in the working tree and ended after commit 211b7ce41. The source notes and the two historical manifests match that revision. This was a development check on the edited tree. It does not establish a clean checkout. The command here gives the equivalent file list and a relative output path.

## Local evidence

Vitest started at 2026-12-15T19:43:05.970Z. It reported 2221 passes in 57 files, with 0 failures and 0 skips. This covers the named software checks only. A reviewer still needs to decide whether the sources apply to each planned use.

The receipt includes the hashes of the source notes. The full machine logs stay local. These SHA-256 values identify the original files.

- Vitest report `b1dc6a00f35f0dd8dc329446fe52a60bdf7d11cc6f8213cf43fb8540727a98c2`
- Console log `9b272fc176a861b09deecd36cecd04d9610973b4a0861fd57835d02214429612`

## Repeat the check

Use the revision `211b7ce41315f18745fbcdb0aa87607734346808` with v22.23.1 of Node.js and pnpm 10.33.0. Install the dependencies with the frozen lockfile, build AMC, then run this command. Choose a new output path for any report.

```sh
pnpm exec vitest run --maxWorkers=1 tests/catalog/ tests/usRegister.test.ts tests/wealthOverlay.test.ts tests/compilerStationDefaults.test.ts tests/oscalExport.test.ts tests/regulatoryCalendar.test.ts tests/regulatoryCurrency.test.ts tests/regulatoryCurrencyRegister.test.ts
```
