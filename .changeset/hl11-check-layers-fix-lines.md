---
"agent-maturity-compass": minor
---

A check under `afterEdits.checks` in a signed `.amc/tools.yaml` can now say `layer: static`, `runtime` or `system` (no layer counts as `runtime`) and carry a `fix:` line. When a check fails, checks in later layers do not run in that check run and are recorded as not run with the reason `earlier-layer-failed`; the agent is told which ones. A list whose layers go backwards does not parse. The agent now gets each failed check's id, title, layer, exit code and the last 4096 bytes of its output (it used to be the first 4096 bytes), with the check's fix line outside the check output, labelled as coming from the signed check list. The same text is used by `--validate` repair. A turn whose checks passed after an earlier check run in the same turn failed records `repaired: true`, and `amc agent-loop verify` checks that value.
