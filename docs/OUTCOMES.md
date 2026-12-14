# Outcomes

Use this report to review what AMC checked, what the agent did and which values people supplied.

## Read an outcome report

Run `amc outcomes report --agent default --window 7d --out checked-work.json` after setting up the agent’s signed contract. Use the monitor fingerprint recorded when the workspace was created. Choose a new name ending in `.json` or `.md`. The command prints paths to both the signed JSON and its Markdown summary. It stops if either file already exists.

If another program saves a file during export, AMC preserves that file and stops. If the JSON was already saved, AMC leaves it in place and reports that the pair is incomplete. Choose a new name and export again.

**Checked work** counts one separate checker decision per recorded run. Model requests and built-in samples have separate totals. An agent asking for more time can trigger the optional completion wording detector. That signal never decides whether the work passed.

Each decision lists its signed event ID. A file decision also links the approved read receipts. The journal lists the last recorded state for each action in this period. A successful read of the wrong file is one completed action and one failed comparison. Actions can include test runs. An operator’s resolution is self-reported. If AMC cannot verify a source, the report withholds the counts or refuses to sign.

If a file check from an earlier preview lacks read receipts, AMC lists its ID under `observedWork.unlinkedEventIds` and withholds counts for that agent and period. Other agents keep their own results. A manually resolved action keeps its journal state. It counts under `self_reported` instead of observed completions.

**Self-reported values** lists the source records behind manual entries, imports and webhook data. The value score can include those entries under the contract’s rules. A trusted contract confirms who signed the metric definitions. A signature on the report protects the record. Neither establishes business value, safety or regulatory compliance.

For integrations, use `observedWork.verdicts`, `observedWork.actions` and `reportedInputs`. Match `eventId` to the evidence ledger. Only `observedWork.status` equal to `checked` reports observed activity. The other states are `none` and `unavailable`. Older reports may omit these fields. Treat missing fields as unknown.

## Outcome Contracts

Per-agent contract:
- `.amc/agents/<agentId>/outcomes/contract.yaml`
- `.amc/agents/<agentId>/outcomes/contract.yaml.sig`

The contract defines:
- value metrics
- thresholds
- evidence/trust requirements
- reporting window defaults

Contracts are owner/auditor signed. If signature is invalid, reports are marked `UNTRUSTED CONFIG` and cannot claim green value status.

## Trust Tiers For Outcomes

- `OBSERVED`: strongest; emitted by AMC's own runtime (ToolHub)
- `ATTESTED`: needs a third-party signature from a key pinned for `independent-attestation`; no outcome writer records one today
- `SELF_REPORTED`: weakest; cannot support high-stakes claims. Operator sessions, `amc outcomes attest` and HMAC webhooks write this tier with `attestation.kind` `self_attested` or `external_report`, and scoring reads 1.x webhook, manual and imported rows stored as `OBSERVED` or `ATTESTED` as `SELF_REPORTED`

See [EVIDENCE_TRUST.md](EVIDENCE_TRUST.md) for how tiers derive from provenance.

Hard behavior:
- low observed coverage forces `UNKNOWN` metric status
- self-reported-only evidence cannot satisfy above level 2

## Ingesting Feedback/KPIs Without Secrets

Studio endpoints:
- `POST /feedback/ingest`
- `POST /outcomes/ingest`

Authentication:
- an owner or operator session, or the Studio admin token, or
- HMAC signature with a secret stored in vault

Studio rejects requests without credentials before reading the body. For a
webhook, it checks the signature against the size-limited body before parsing
JSON. The default body limit is 1 MiB and also applies to chunked requests.

Secrets are referenced by `secretRef` in config and resolved from vault; secrets are never stored in plaintext config files.

## Deterministic Value Computation

AMC does not use model-judging for outcomes.

Computation is deterministic over:
- signed contract
- verified outcome events
- relevant audited evidence (usage/audit signals)

Per-metric output includes:
- measured value
- sample size
- trust coverage
- status (`SATISFIED|PARTIAL|MISSING|UNKNOWN`)
- reasons and evidence refs
- "What would make this SATISFIED?" checklist

Aggregate output includes:
- `ValueScore` (0..100)
- category subscores: Emotional / Functional / Economic / Brand / Lifetime
- `EconomicSignificanceIndex` (0..100)
- `ValueRegressionRisk` (0..100)

## CLI

```bash
amc outcomes init --agent <agentId>
amc outcomes verify --agent <agentId>
amc outcomes report --agent <agentId> --window 14d --out .amc/agents/<agentId>/outcomes/reports/latest.json
amc outcomes report fleet --window 30d --out .amc/reports/fleet-outcomes.md
amc outcomes diff <reportA.json> <reportB.json>
amc outcomes attest --agent <agentId> --metric <metricId> --value <value> --reason "..."
```

Choose a new output name for each CLI export. The single-agent command creates a JSON report and its Markdown companion. The fleet command creates one file in the requested format. Both commands refuse to replace existing files.
