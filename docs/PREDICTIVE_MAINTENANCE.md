# Predictive Maintenance

Predictive maintenance in AMC means detecting early reliability and value degradation signals before they become incidents.

## Inputs

AMC computes leading indicators from observed platform evidence, including:

- Integrity/correlation trend
- Assurance pack trend
- Approval backlog age
- Freeze activity
- ToolHub denial rate
- Policy/plugin integrity failures
- Budget exceed events
- Notary attestation freshness (when enabled)

## Risk Lens + Value Lens

Advisories are tied to both:

- Strategy-failure indices:
  - `EcosystemFocusRisk`
  - `ClarityPathRisk`
  - `EconomicSignificanceRisk`
  - `RiskAssuranceRisk`
  - `DigitalDualityRisk`
- Value dimensions:
  - Emotional
  - Functional
  - Economic
  - Brand
  - Lifetime
- User-autonomy preservation signals:
  - `AutonomyPreservationIndex`
  - `ConsentIntegrity`
  - `OptionalityPreservation`
  - `DependencyRisk`

## Advisory Behavior

AMC advisories are evidence-bound and deterministic:

- `INFO` / `WARN` / `CRITICAL`
- categories such as `DRIFT`, `ANOMALY`, `VALUE_REGRESSION`, `INTEGRITY`, `GOVERNANCE`, `NOTARY`, `AUTONOMY_PRESERVATION`
- explicit “why now” evidence refs (event hashes, run IDs)
- exact next steps mapped to real AMC commands and Transformation OS tasks

While a workspace has fewer observed runs (runs that accepted evidence, most of it observed) than the forecast policy's `evidenceGates.minObservedRuns` (default 4), every run in the look-back window is clean (signed, verified, inside the trust boundary, no invalid receipt), and every gate reason only says that evidence is missing, the forecast raises one `INFO` advisory, "Not enough evidence yet to forecast (n of m observed runs).", in place of the critical "Forecast blocked" and risk-index advisories. A run in the window that was refused, unsigned, unverified or tampered keeps the forecast `CRITICAL` at any evidence level, and the critical advisory stays until that run leaves the look-back window or enough observed runs exist. See [FORECASTING.md](FORECASTING.md#cold-start).

Advisories do not auto-apply changes and do not mark tasks done.

## Typical Flow

```bash
amc forecast refresh --scope agent --id <agentId>
amc advisory list --scope agent --id <agentId>
amc advisory show <advisoryId>
amc transform plan --agent <agentId> --to targets
```


Autonomy alerts are raised when autonomy-preservation metrics fall below thresholds (WARN < 65, CRITICAL < 40), or when disempowerment evidence is missing.
