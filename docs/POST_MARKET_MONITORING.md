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

A successful check prints `{"ok":true}` and exits `0`. An invalid signature or an unreadable file exits `1`. AMC checks the signed JSON against the workspace keys. Run the check in a workspace whose keys you trust. The HTML is a reading copy of the JSON.

## Read the gaps

AMC counts records only after their signed evidence verifies. A session with no verified version observation has an unknown version. A result without a verified version link cannot be attributed to a version. Earlier sessions and some evidence sources may lack those links. Workspace-wide records can describe a control that applies to more than one agent.

**Sessions run** counts verified sessions with a turn that started in the period. **Verified sessions** also includes other verified session activity in the period, such as a start that the update policy refused and AMC sealed.

The gaps list days in UTC, clipped to the report window, with zero qualifying records. It also identifies rows or sources AMC could not check. Choose a shorter period if the signed report would exceed 64 MiB. See [Evidence Trust](EVIDENCE_TRUST.md) for how to interpret a verification result, and [Continuous Monitoring](CONTINUOUS_MONITORING.md) for periodic scoring and drift checks.
