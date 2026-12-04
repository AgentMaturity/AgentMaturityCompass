---
"agent-maturity-compass": minor
---

Each eval suite attempt now records, in the results file and in its signed verdict row, `answer` (the row the final text came from and its signed digest), `inputs` (every file a grader reads, with its digest, mode and size, or absent or refused; the bytes are kept at `.amc/eval/inputs/<sha256>` with mode 0600; null when the attempt session did not seal), `turnStarted` and `failureCode`. Verification refuses a file whose value differs from the signed row. An attempt that ended on a provider-side failure (for example a `QUOTA` reply) is now `error` rather than `fail`, so it leaves the pass rate; one that ended on `REFUSAL` is `fail`. Results files written before this change keep verifying.
