# D-04 / G6 — Spec and licence statement alignment

- **Gap:** G6 (`docs/program/gaps.json`)
- **Owner keys:** P1-01, P1-30, D-04
- **Branch:** `rtd/g6-spec-licence-alignment`
- **Commit:** `e82ea8d3aed1dca6ffb319b8357c98af5863e5dd`
- **Date:** 2026-12-01
- **Claim kind:** `observed`

## What changed

All first-party specification, catalog, documentation, and package-manifest licence statements are aligned on the repository licence (**MIT**, `LICENSE`, `package.json`), matching what ships:

- `platform/python/pyproject.toml`: changed `license = { text = "Proprietary" }` to `license = { text = "MIT" }`.
- `docs/AMC_STANDARD_RFC.md`: replaced the `UNRESOLVED` Apache-2.0 licence notice with MIT (noting the historical Apache-2.0 revision) and updated the footer so the superseded historical RFC no longer claims to be the authoritative specification.
- `docs/OPEN_RUBRIC_STANDARD.md`: replaced the CC-BY-4.0 / pending D-04 licence section with MIT (noting the historical CC-BY-4.0 revision and superseded status).
- `spec/README.md`, `spec/CHANGELOG.md`, `spec/core/10-versioning.md`, `scripts/check-spec-sync.mjs`, `catalog/LICENSE.md`: removed pending D-04 wording and stated MIT consistently across code, spec, schemas, and catalog.
- `tests/spec/specWording.test.ts` and `tests/publishedCountsAccuracy.test.ts`: added G6 consistency assertions across all first-party manifests, superseded RFC/rubric docs, Core Spec, and catalog licence statements.

## Verification (observed)

1. **Red run on `origin/main` (`380e4bcd`)**: 4 of 5 licence consistency assertions failed (`platform/python/pyproject.toml` Proprietary, `docs/AMC_STANDARD_RFC.md` UNRESOLVED, `spec/README.md` pending D-04, `docs/program/gaps.json` G6 open).
2. **Mutation check**: reverting `platform/python/pyproject.toml` to `Proprietary` caused `tests/spec/specWording.test.ts` to fail on the exact assertion; restoring `MIT` returned it to green.
3. **Repository checks**:
   - `npm run check:spec`: 16 spec files in sync with the code.
   - `npm run check:schemas`: 46 schemas current; 90 contract fixtures agree.
   - `npm run check:docs-drift`: 393 files scanned; truth claims and commands checked in 286 public files; 4 logged exceptions.
   - `npm run check:counts`: published source counts match the repository.
   - `npm run check:architecture-boundaries`: passed.
   - `npm run check:clean-source`: passed.
   - `npm run check:freeze`: passed.
   - `npm run check:catalog-currency`, `check:catalog-changelog`, `check:catalog-admission`: passed.
   - `npm run lint`, `npm run typecheck`, `npm run typecheck:tests`: passed.
   - Targeted Vitest suite (8 test files, 112 tests): passed.
