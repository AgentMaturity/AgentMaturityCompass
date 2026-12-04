---
"agent-maturity-compass": minor
---

`amc eval suite run` can be resumed. Each run is kept under `.amc/eval/runs/<key>/`, keyed by what decides its attempts, and each attempt is written there when it settles, bound by a sealed `EVAL_ATTEMPT_SETTLED` row. When an attempt ends on a provider-side failure such as a `QUOTA` reply, the run stops, prints the failure and the command that resumes it, writes no results file and no run row, and exits 3. Running the same command again reuses the run id and the settled attempts and runs the rest. Running a completed run again is refused and names the new `--fresh` option, which keeps the old folder and starts over. `amc evolve` does not resume.
