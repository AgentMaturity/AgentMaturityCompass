# Monitoring and alerts

`metrics.enabled=true` makes Studio serve Prometheus metrics on port 9464 (`AMC_METRICS_BIND=0.0.0.0`, `AMC_METRICS_PORT`). Studio refuses that bind unless signed LAN mode is on, which is the chart default. The Service exposes the port inside the cluster only, and the NetworkPolicy admits it from `metrics.namespaceSelector` (default: the `monitoring` namespace). `metrics.serviceMonitor.enabled` and `metrics.prometheusRule.enabled` render Prometheus Operator objects and need its CRDs.

Thresholds are proposals for Sid to confirm.

| Alert | Expression (in `templates/prometheusrule.yaml`) | Proposed threshold | Runbook |
|---|---|---|---|
| `AMCStudioDown` | `up == 0` for the Studio scrape job | 5 minutes | [amc-service-down](../../runbooks/amc-service-down.md) |
| `AMCLedgerVolumeFilling` | `amc_db_size_bytes` | 8 GiB (80% of the 10 Gi volume) for 15 minutes | [BACKUP_RESTORE](BACKUP_RESTORE.md) |
| `AMCGatewayFailures` | `rate(amc_gateway_failures_total[5m])` | 0.1 per second for 10 minutes | [amc-service-down](../../runbooks/amc-service-down.md) |
| `AMCVerificationFailed` | `amc_last_verification_success`, `amc_last_verification_timestamp_seconds` | Failure, unknown or older than one hour | [Ledger verification](#ledger-verification) |
| `AMCUnknownOutcome` | `amc_open_outcome_unknown` | Any unresolved action or an unreadable journal | [Unknown outcomes](#unknown-outcomes) |
| `AMCBackupOverdue` | `amc_last_good_backup_age_seconds` | Missing or older than one hour | [Restore](BACKUP_RESTORE.md) |
| `AMCKeyProviderErrors` | `amc_key_provider_errors_total` | Increase over five minutes | [Provider outage](KEY_PROVIDER_OUTAGE.md) |
| `AMCSecurityEvent` | `amc_security_events_total` | Increase over five minutes | [Security events](#security-events) |

### Ledger verification

Enable `metrics.prometheusRule.recoveryJobs` only after both scheduled commands share a private `AMC_METRICS_STATE_DIR` with the server and see the same absolute workspace path. Internal ledger reads do not publish a verification result. Event counters count activity in the process serving the metrics endpoint. Check signed audit records for activity in separate workers or command processes.

Run `amc verify --json` with the independently recorded monitor pin every 30 minutes and inspect both chain and trust results. Stop promotion on failure and preserve the original ledger. Success records the verifier's local verdict. It does not establish external trust. The result and backup age use -1 for unknown. A timestamp of zero means no verification has been recorded.

For separate CLI jobs and Studio, point `AMC_METRICS_STATE_DIR` at the same private directory outside the workspace and use the same absolute workspace path. The chart places it on the state volume. Without it, measurements stay in process. Pass `--checkpoint-workspace` to `amc backup verify` even for a workspace without signed journals. Age is measured from the signed creation time. Rechecking an old backup does not make it young. These samples are operational hints only.

### Unknown outcomes

Check the action journal against the external system of record before retrying. Resolve each unknown through the existing operator reconciliation process. A value of -1 means that the journal could not be read. Check volume access first.

### Security events

Inspect Studio access logs for refused privileged requests and sign-in throttling. For a kill-switch change, check the signed record and reason. For a detector failure, run `amc doctor` and review the failure audit. The four fixed event labels exclude user names and command arguments. Error and event counters cover this Studio process and reset on restart.
