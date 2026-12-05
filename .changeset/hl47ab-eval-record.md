---
"agent-maturity-compass": minor
---

Each eval suite attempt now records, in the results file and in its signed verdict row, `answer` (the row the final text came from and its signed digest), `inputs` (every file a grader reads, with its digest, mode and size, or absent or refused; the bytes are kept at `.amc/eval/inputs/<sha256>` with mode 0600; null when the attempt session did not seal), `turnStarted` and `failureCode`. Verification refuses a file whose value differs from the signed row. An attempt that ended on a provider-side failure (for example a `QUOTA` reply) is now `error` rather than `fail`, so it leaves the pass rate; one that ended on `REFUSAL` is `fail`. Results files written before this change keep verifying.

New command `amc eval suite verify <results...> [--all]`. It checks each results file's signed rows and digests and rebuilds every criterion, verdict, claim outcome, task score and summary number from what the attempts store, naming any field that differs. `--all` adds the results files AMC keeps and recounts every recorded run from its signed verdict rows; a run with no kept file is listed as not stored, not failed. Exit codes: 0 when everything re-derives, 1 on a difference or signature problem, 2 when there was nothing to verify. `amc verify all` has a new non-critical check `eval-results` with the same recount.

freeze-exception: SH-OBS — amc eval suite verify (HL-47 b)
