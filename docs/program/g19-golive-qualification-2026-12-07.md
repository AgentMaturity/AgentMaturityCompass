# G19 protected evidence ledger: go-live candidate qualification

Candidate: `c8df877fe8eb9d980d0aaf0797a1400bef86ab8d` (`rtd/golive-1205`). Comparison: `818670c2fd886cbb501c37599058ec4984ce2d71` (main, includes PR #98, merged as `b4bf98073`). Environment: Ubuntu 22.04.5 LTS, Linux x86_64, Node 22.23.5, pnpm 10.33.0.

**Verdict:** Targeted protected SQLite ledger and storage-seam qualification passed on Linux. Across the targeted runs, 1,141 distinct tests in 98 files passed at least once; this is not a single clean release-gate run. This is not full release clearance or grounds to close G19. The only changes from this qualification are manifest locator corrections; no runtime code changed.

## What the candidate changes

| Area | Change since main |
| --- | --- |
| Data keys and consumers | `dataKeys.ts` scopes offline-only reads with `AsyncLocalStorage`. The A4 diagnostic fallback and kill-switch release read use this scope to avoid external DEK unwrap. A4 permits specific existing signed local reads during storage refusal; writes stay refused, and Postgres mirror parity is not assumed. |
| Metadata and session verification | `ledgerCipher.ts` differentiates malformed outer metadata from a failed sealed-field authentication. `ledgerEventChecks.ts` and `sessionVerification.ts` preserve malformed outer bytes for per-event diagnostics. `sessionStoreVerification.ts` carries the same classification into stored-session verification; the reported throw there is a separate work item. |
| Ledger writes and schema | `ledger.ts` lets OTLP defer span export until its outer transaction commits and shares the incident link candidate type. `ledgerSchema.ts` defaults the downgrade guard to the latest migration; `legacyOptionalTables.ts` adds the lifecycle table's introduction version so verified legacy snapshots can distinguish a table that never existed from a missing table. Migration SQL and protected schema version 17 are unchanged. |
| Backup and manifests | `backupEngine.ts` moves input collection, copying, snapshot digest, package version and source-workspace admission to `backupInputs.ts`. The egress manifest follows the moved admission call and the other shifted backup calls; deletion executor entries follow three shifted backup effects. No `protectedBackup.ts`, backup schema, blob store or protected migration change. |
| Residency seam | `checkEgress.ts` adds synchronous refusal-audit re-entry suppression without changing the typed denial. Candidate A4 tests assert two admission lock checks and exercise the local diagnostic fallback. The audit-loop fix is a separate work item. |
| Tests | `protectedLedgerProfile` adds malformed/authentication distinctions, normalizes physical paths and keeps exact byte equality for held archives. `protectedBackupCopyRefusals` adds six tests for marker, store, stream, blob, payload and monitor trust rules. `ledgerIssuanceVerdict` inventories protected backup and historical experiment verdict consumers. `backupRestoreRefusal` normalizes physical paths; `asyncBackupCreate` updates platform and archive checks. Adjacent fixtures exercise the residency hold, deferred OTLP export, read-only lifecycle state, and committed kill-switch releases. |

## Manifest findings and changes

- `scripts/egress-call-sites.json`: the candidate import in `dataKeys.ts` moves the explicit-workspace admission call to line 99. The source check found 12 of 13 matching scoped entries before this correction and 13 of 13 after it.
- `scripts/deletion-executors.json`: refreshed four stale, already-deferred ledger locators (payload pruning and three verify-repair cleanup calls). These locators were already stale on main; the candidate also shifts the payload-pruning method. No executor, status or coverage claim was promoted. The source check resolves 9 of 9 scoped entries after correction, in addition to the backup inventory test.
- The source check matched each recorded path and line against its call or exact source snippet for `src/ledger/`, `src/storage/blobs/` and `src/ops/backup/`; it checked the `siteId` prefix against the path and line. This checks navigation, not call graph or legal-hold coverage. The existing deferred pruning and repair entries remain deferred.

## Linux checks

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Completed; pnpm kept the configured restrictions on build scripts for `@google/genai` and `protobufjs`. No dependency or lockfile change. |
| `pnpm run typecheck` and `pnpm run typecheck:tests` | Both exited 0. |
| `pnpm run build` | Exit 0; TypeScript, copied assets, kernel bundle, standalone API and verifier built. |
| `pnpm run check:qualification` | `Qualification receipts valid: 146 receipt(s) under qualification.` |
| `env -u AMC_PACKED_SMOKE_PROVIDER node scripts/packed-install-check.mjs --no-build` | Exit 0. An isolated tarball install ran the stub-provider flow, `amc session verify --json`, `amc agent-loop verify --json`, evidence and request reconstruction, and the SDK quickstart. Real-provider smoke was not configured. |
| `pnpm exec vitest run --maxWorkers=1 tests/boundedSessionPayload.test.ts tests/opsHardeningPack.test.ts` | 2 files, 18 passed. Together with the main selection, covers every test file changed in PR #98. |
| `pnpm exec vitest run --maxWorkers=1 tests/lifecycle/legacyMigration.test.ts tests/sessionSealWarning.test.ts tests/keys/asyncArtifactPolicy.test.ts tests/keys/highWaterParseReuse.test.ts tests/keys/asyncPluginInitialization.test.ts tests/releaseGateExecution.test.ts tests/releaseGateReceipt.test.ts` | 7 files, 86 passed. Includes the release gate's JSON receipt and required-check contracts. |
| Main ledger and storage-seam selection, below | 86 files, 1,032 passed; no failed or skipped tests. This includes the protected profile, backup deletion inventory, A4 audit re-entry, and stored-session verification authority tests. Some fixtures emitted `AmcSessionSealWarning`; no test failed. This does not reproduce the separate report of an uncaught stored-session verification error. |
| `pnpm exec vitest run --no-file-parallelism tests/performance/ledgerConcurrency.performance.test.ts tests/performance/sessionSpine.performance.test.ts tests/performance/sessionSubjectSearch.performance.test.ts` | Initial run alongside other suites: 1 passed, 2 failed, 2 opt-in skips. Ledger concurrency passed. Session spine measured 70.8 events/s (floor >100) and 144.7 events/s (floor >150). |
| `pnpm exec vitest run --no-file-parallelism tests/performance/sessionSpine.performance.test.ts` | With all other qualification jobs finished, both previously failing tests passed: `Tests  2 passed (2)`. No changes to code, tests or floors between runs. The failure did not reproduce in isolation; this does not prove a specific cause for the first result. |
| `AMC_SUBJECT_SEARCH_PERF=1 pnpm exec vitest run --no-file-parallelism tests/performance/sessionSubjectSearch.performance.test.ts` | Both opt-in tests passed, SQLite and JSONL, with 50,000 signed events each. This is subject-search coverage, not kill-switch latency evidence. |

The exact main selection (Bash):

```bash
printf '%s\n' tests/ledger*.test.ts tests/ledger/*.test.ts tests/backup*.test.ts \
  tests/protected{LedgerProfile,BackupCopyRefusals}.test.ts tests/residency/*.test.ts \
  tests/*Residency*.test.ts tests/residency*.test.ts \
  tests/{retentionSpill,cacheRetention,cacheRetentionSurface,dsarErasure,guardEventCutover,opsEvidenceRefusals,replayDataKeyRead,replayBlobKeyRead,blobKeyLifecycle,sessionVerificationStreaming,sessionStoreConformance,sessionStoreGuards,sessionStoreMarkerSelection,sessionStoreVerificationAuthority,jsonlSessionStore,postgresSessionEventStore,a4PostgresMirror,otlpReceiver,ledgerAndDiagnostic,metricValidationEvidence}.test.ts \
  tests/worm*.test.ts tests/storage/blob*.test.ts \
  tests/keys/{asyncBackupCreate,asyncRetentionPublication,asyncVerifyRepair,operationalSelectedReaders,providerLegacySealCutover,providerMalformedSessionCutover,retentionAsyncCli,retentionManagedBlobContainment,retentionProofSameRead}.test.ts \
  tests/{ops/regimeRetention,a4/adaptLockMismatch,a4/enterpriseData,lifecycle/governanceLifecycle}.test.ts \
  tests/runtime/killSwitch*.test.ts | sort -u > ~/amc-g19-suites.txt
xargs -a ~/amc-g19-suites.txt pnpm exec vitest run --maxWorkers=2
```

The manifest check after the locator corrections:

```bash
node -e 'const fs=require("node:fs"); const scope=/^src\/(ledger|ops\/backup|storage\/blobs)\//;
for (const file of ["scripts/egress-call-sites.json","scripts/deletion-executors.json"]) {
  const rows=require("./"+file).sites.filter(x=>scope.test(x.path)); let ok=0;
  for (const row of rows) {
    const line=fs.readFileSync(row.path,"utf8").split("\n")[row.line-1];
    const token=row.category==="payload-erasure-definition"?row.source:row.call;
    const exact=row.path==="src/ledger/verifyRepair.ts"?row.source:token;
    if(!line?.includes(exact)||!row.siteId.startsWith(`${row.path}:${row.line}:`)) {
      process.exitCode=1; console.log(`${file} ${row.siteId} stale`);
    } else ok++;
  }
  console.log(`${file}: ${ok}/${rows.length} ledger/blob/backup entries resolve`);
}'
```

## Scope limits

- The forwarded Mac full-suite and 39 build-test step counts were not rerun in full. The Codex result refers to a different SHA (`c363a9bf7`). The release gate's full-suite, broad coverage, persona QA and deployment checks are outside this targeted run. Nothing was published or deployed.
- The default `performance-floors` release step selects `tests/performance` and requires zero pending tests, but the unchanged subject-search suite skips two without `AMC_SUBJECT_SEARCH_PERF=1`. The initial Linux run observed both skips; `releaseGateExecution` independently verifies that a pending performance report is rejected. This is pre-existing on main and was not changed or waived for this qualification.
- This does not establish real Postgres replication/failover, remote-provider behavior or very-large provider-backed kill-switch read latency, real WORM service behavior or regulatory compliance, alternate authoritative store support, media erasure, or operator snapshots. Test doubles are not deployment evidence. ADR 018's protected-profile extension still needs its separately recorded owner approval. G19 remains open and no quality gate or budget was changed.
