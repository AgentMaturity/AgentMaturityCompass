# Trace evaluation sources and historical records

Revision 2026.12.04-r229 uses neutral source and evidence identifiers. The observability evidence option is `requireObservabilityEvaluationProof`. The metric gate is `observability_evaluation_coverage`, the claim boundary is `observability_evaluation_metric_validity`, and the row field is `observabilityEvaluationCoverage`. Historical signed records retain their original bytes and can be checked against their original digest and trust root. The archive preserves the source names, addresses, previous artifact paths and original bytes separately from the current presentation.

| Identifier | Archived source |
|---|---|
| OBS-001 | Public documentation entry point |
| OBS-002 | Workspace platform documentation |
| OBS-003 | Supplier homepage |
| OBS-004 | Agent observability article |
| OBS-005 | Monitoring metric selection |
| OBS-006 | Notifications and integrations |
| OBS-007 | Open-source product documentation |
| OBS-008 | Dataset and experiment workflow |
| OBS-009 | Evaluation overview |
| OBS-010 | Built-in evaluation tutorial |
| OBS-011 | Model monitoring overview |
| OBS-012 | Open-source product overview |
| OBS-013 | Public source repository |

## Check an existing score

Run `amc run --require-observability-evaluation-proof --json` for the selected local agent. Read the `observabilityEvaluationProof` verdict for coverage, sample size and missing evidence. A failed requirement returns a nonzero command status. The report retains the evidence references and row digest.

The signed metric claim identifies the agent, metric owner, surface, observation granularity, sample size and confidence interval. Each evidence link supplies a ledger event ID and payload SHA-256. The required records cover the source review, primary source, evaluation pack, trace export, evaluator task and configuration, held-out dataset, experiment, annotations, validation table and threshold policy. A Watch claim also needs its monitoring and alert policy. The experiment, annotations and validation table must agree on the completed case, result, trace and attempt. The trace export and held-out dataset must contain those observations.

## Verify a historic methodology export

```sh
amc methodology --inspect-manifest ./methodology.json --json
```

The command authenticates the release and reports the original manifest and assurance hashes alongside the current identifiers. Use a fresh path for `--out` to save the resulting view. Keep the original export for later verification.

## Read the separate archive

Obtain the catalog and its SHA-256 from the records custodian. The offline reader first checks the catalog digest. It can resolve an archived URL or verify the original bytes of an archived file. Run these commands from the checkout or the installed package directory. Each command reads local files.

```sh
node scripts/read-source-archive.mjs --catalog "$CATALOG" --expect "$CATALOG_SHA256" --source source:OBS-008
node scripts/read-source-archive.mjs --catalog "$CATALOG" --expect "$CATALOG_SHA256" --object "$ORIGINAL_FILE_SHA256"
```

The current source-review pages use neutral identifiers. Their verification counts describe historical runs, not the current release candidate's test results. Dated qualification evidence in `qualification/` and `AMC_OS/RESEARCH/` remains in its original form; neutral identifiers in the docs do not replace those records. Original object digests in the archive catalog identify the archived evidence used for historical verification. Replacing names in a signed input changes its hash. Verify the original evidence before applying a naming migration to a separate copy.
