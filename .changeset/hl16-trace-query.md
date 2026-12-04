---
"agent-maturity-compass": minor
---

New `amc trace query <name>` answers four fixed questions over verified native session rows: `tool-errors-by-model`, `denials-by-guard`, `repeat-calls-by-tool` (a call with the same tool and arguments digest as an earlier failed call in the same session, which is AMC's definition of a retry) and `edit-refusals-by-kind`. Each bucket prints its n, and calls the rows cannot place go in a separate `not recorded` bucket. A store that does not verify gives no numbers and exit 2. Options: `--since`, `--agent`, `--include-eval` (case-execution sessions are left out by default, as in `amc usage`) and `--json` (`amc.trace-query/v1`).

freeze-exception: SH-OBS — `amc trace query <name>` is one new read-only command path over the verified session rows `amc usage` reads.
