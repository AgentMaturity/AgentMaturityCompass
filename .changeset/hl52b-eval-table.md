---
"agent-maturity-compass": minor
---

`docs/EVAL_SUITES.md` has a generated "Published results" table. `node scripts/gen-eval-table.mjs --write` renders it from `docs/eval-results/MANIFEST.json` (a list of `{ file, resultsSha256, suite, recordedAt, amcCommit }` entries) and the results files it names; with no entries it reads "No recorded eval results are published yet.", which is what is committed. `npm run check:eval-table`, also a CI step beside the published-counts check, fails when a named file is missing, its sha256 differs from the manifest, it is not an `amc.eval-results/v1` file, the manifest has another shape, or the table differs. Text from a results file is escaped for a Markdown table cell. The check catches drift; it does not verify a results file, which only `amc eval suite verify` can do in the workspace that recorded it.
