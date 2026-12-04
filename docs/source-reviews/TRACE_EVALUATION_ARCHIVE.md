# Trace evaluation sources and historical records

Revision 2026.12.04-r229 uses neutral source and evidence identifiers. Set `requireObservabilityEvaluationProof` for the trace evaluation gate. The metric gate is `observability_evaluation_coverage`, the claim boundary is `observability_evaluation_metric_validity`, and the row field is `observabilityEvaluationCoverage`. Historical signed records retain their original bytes and can be checked against their original digest and trust root. The archive preserves the source names, addresses, previous artifact paths and original bytes separately from the current presentation.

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

## Read the separate archive

Obtain the catalog and its SHA-256 from the records custodian. The offline reader first checks the catalog digest. It can resolve an archived URL or verify the original bytes of an archived file. Run these commands from the checkout or the installed package directory. Each command reads local files.

```sh
node scripts/read-source-archive.mjs --catalog "$CATALOG" --expect "$CATALOG_SHA256" --source source:OBS-008
node scripts/read-source-archive.mjs --catalog "$CATALOG" --expect "$CATALOG_SHA256" --object "$ORIGINAL_FILE_SHA256"
```

Archived source research and historical qualification outputs in the current tree are neutral reading copies. Original object digests in the catalog identify the evidence used for historical verification. Replacing names in a signed input changes its hash. Verify the original evidence before applying a naming migration to a separate copy.
