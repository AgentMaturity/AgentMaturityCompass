---
"agent-maturity-compass": patch
---

Align repository specification and licence statements under the MIT licence:

- Update `platform/python/pyproject.toml` from `Proprietary` to `MIT` so all first-party package manifests match `LICENSE` and `package.json`.
- Resolve the conflicting Apache-2.0 (`docs/AMC_STANDARD_RFC.md`) and CC-BY-4.0 (`docs/OPEN_RUBRIC_STANDARD.md`) licence statements and remove the superseded RFC footer claiming it is the authoritative specification.
- Align `spec/README.md`, `spec/CHANGELOG.md`, `spec/core/10-versioning.md`, `scripts/check-spec-sync.mjs`, and `catalog/LICENSE.md` on MIT.
- Add licence consistency assertions to `tests/spec/specWording.test.ts` and record licence checks in `docs/program/gaps.json` with its qualification receipt.
