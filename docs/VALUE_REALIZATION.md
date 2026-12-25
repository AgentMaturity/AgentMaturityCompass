# Value Realization Engine

The Value Realization Engine is AMC's evidence-bound layer for measuring business impact across five value dimensions:

- Emotional Value
- Functional Value
- Economic Value
- Brand Value
- Lifetime Value

It is deterministic and privacy-safe:

- No LLM scoring for value, ROI, or risk.
- No raw prompts or raw model I/O in value artifacts.
- No free-text value claims; only allowlisted numeric/categorical inputs.
- Every policy, contract, snapshot, and report is signed.

## What It Measures

Per scope (`WORKSPACE`, `NODE`, `AGENT`), AMC computes:

- KPI normalization and baseline deltas
- Five value dimensions (0..100)
- Composite `ValueScore` (weighted)
- `EconomicSignificance` and `EconomicSignificanceRisk`
- Deterministic attribution summaries using run and correlation IDs. An event that names several agents is shared between them. Each entry of the attribution carries `reasons`: why nobody could be named, or why a link is weak.

## What It Does Not Measure

- It does not infer narrative value from unstructured text.
- It does not trust agent self-claims as strong evidence.
- It does not produce strong numeric claims when gates fail.

## Evidence Gating And Honesty

Strong value claims require policy gates:

- integrity index threshold
- correlation ratio threshold
- observed-share threshold
- self-reported-share ceiling
- notary health check when trust mode requires it

If gates fail:

- status is `INSUFFICIENT_EVIDENCE`
- numeric value outputs are nulled
- reasons are explicit and signed

A gate input that nothing measured is `null` in `gates`, never 0: the integrity index when no diagnostic run is in the lookback or the latest one accepted no evidence, and the observed and self-reported shares when the window has no value event. A KPI with no events has a `null` trust mix. A minimum above 0 then fails with `integrityIndex not measured` or `observedShare not measured (no value events)`.

## Check the records

Run `amc value verify` inside the workspace. It checks the local policy, scheduler, workspace and agent contracts, and the latest workspace, node and agent snapshots. It checks the snapshot scope as well as the signature. A report refuses a previous snapshot for a different scope. The scheduler and workspace contract can be absent. A broken pair or linked file fails the check.

For each month of events, AMC recomputes the SHA-256 hash and compares it with the sidecar. A matching hash can catch accidental changes. Anyone able to replace both files can replace that hash too. This local check uses the workspace keys. It cannot establish the accuracy of business outcomes or prove that all events were recorded.

## Recurrence

Value snapshots/reports are refreshed on cadence and key events (diagnostic completion, prompt updates, plugin installs, approvals, release verification). This supports continuous recurrence with realtime unified clarity.
