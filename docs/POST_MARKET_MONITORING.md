# Post-market monitoring report

Build a signed report of the evidence AMC recorded for one agent in a time window. The report shows the versions AMC observed, signed decisions about those versions, sessions, denials, approvals, incidents, kill switches, suite results, drift checks, and budget refusals where evidence verifies. It names evidence gaps when AMC cannot establish what happened. The report makes no finding about safety or compliance.

## Build a report

Run this from the workspace that recorded the evidence. Use the agent ID from the workspace.

```bash
amc audit monitoring report --agent claims-review --since 2026-11-01 --until 2026-11-15 --out reports/claims-review.json
```

Dates without times start at midnight UTC. For a more precise boundary, give a timestamp with a zone, such as `2026-11-01T08:00:00+05:30`. The start is included and the end is excluded. To cover an entire last day, use the following day as `--until`.

Choose a new `.json` path inside the workspace and outside `.amc`. AMC writes it and a sibling `.html` file. Open the HTML locally. It is self-contained and needs no scripts or network access. Use `--json` to send a JSON copy to stdout. Without `--out`, AMC writes no report files.

## Check the signature

```bash
amc audit monitoring verify reports/claims-review.json --json
```

A successful check prints `{"ok":true}` and exits `0`. An invalid signature or an unreadable file exits `1`. Trust requires the issuing workspace's report-signing public key or a trust-list entry that pins it, obtained independently of the report. Run the command in a workspace with the independently trusted issuing key in its admitted `BUNDLE` signing keys or key history. Use a trust-list entry to corroborate the installed key independently of this command. The JSON carries the signer's claimed key, and the HTML is a reading copy.

## Read the gaps

AMC counts records only after their signed evidence verifies. Sessions that fail verification are listed as unverified and excluded from the counts. A session with no verified version observation has an unknown version. A result without a verified version link cannot be attributed to a version. Earlier sessions and some evidence sources may lack those links. Clean drift checks and kill-switch events without a verified session seal may be listed as unrecorded. Workspace-wide records can describe a control that applies to more than one agent.

AMC selects sessions with activity in the report period. It checks each session's signed rows through its seal, then checks its turns and reconstructs its requests. Sessions that need related rewind, fork or compaction evidence also need the shared workspace verifier. That check can use evidence outside the period. JSONL uses bounded reads of its append-only files. PostgreSQL native sessions, retained evidence without an available proof, and provider-delegated ledger evidence without a scoped quota proof can leave gaps.

A report window can include up to 50,000 candidate native sessions and 250,000 native evidence rows across the workspace. SQLite also has a 256 MiB limit on the encoded row data. AMC checks these bounds before verifying the sessions. If the window exceeds a limit, choose a narrower period.

Approval totals come from verified ledger activity with a binding to the request or outcome. Files with no verified binding are listed as gaps. AMC also reports a gap when this machine has recorded a newer native version grant or revocation than the surviving ledger can verify. This check describes completeness of that approval history, even if the missing entry's date is unknown. Earlier verified records still contribute to their period. Incidents require their signed records and a verified link to the previous incident for the same agent. Without an independent record of the latest entry, AMC may miss a fully deleted tail of approval or incident activity.

**Sessions run** counts verified sessions with a turn that started in the period. **Verified sessions** also includes other verified session activity in the period, such as a start that the update policy refused and AMC sealed.

The gaps list days in UTC, clipped to the report window, with zero qualifying records. It also identifies rows or sources AMC could not check. Choose a shorter period if the signed report would exceed 64 MiB. See [Evidence Trust](EVIDENCE_TRUST.md) for how to interpret a verification result, and [Continuous Monitoring](CONTINUOUS_MONITORING.md) for periodic scoring and drift checks.
