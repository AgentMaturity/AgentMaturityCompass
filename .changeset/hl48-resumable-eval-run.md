---
"agent-maturity-compass": minor
---

`amc eval suite run` can be resumed. Each run is kept under `.amc/eval/runs/<key>/`, keyed by what decides its attempts (including the judge calibration in force), and each attempt is written there when it settles, bound by a sealed `EVAL_ATTEMPT_SETTLED` row that names the key. When an attempt ends on a provider-side failure such as a `QUOTA` reply, the run stops, prints the failure and the command that resumes it, writes no results file and no run row, and exits 3. Running the same command again reuses the run id and that key's settled attempts and runs the rest. Running a completed run again keeps the finished folder aside, says where, and starts a new run; the new `--fresh` option does the same with an unfinished run. A second run of a key that is running is refused with the holder's process id. `amc evolve` does not resume.
