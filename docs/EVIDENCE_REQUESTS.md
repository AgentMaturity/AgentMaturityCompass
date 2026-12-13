# Evidence Requests

Evidence Requests provide controlled auditor-to-owner disclosure without exposing raw prompts, raw tool I/O, secrets, or PII.

## Workflow

1. Auditor creates a request for specific hashed artifacts/proofs/controls.
2. Owner starts approval flow (GOVERNANCE/SECURITY policy path).
3. Dual-control quorum is satisfied.
4. Owner/operator fulfills request by exporting a restricted `.amcaudit` binder.

Agents (lease-auth) are blocked from this workflow.

## Requested Item Types

- `CONTROL:<controlId>`
- `PROOF:<proofId>`
- `ARTIFACT_HASH:<id>@<sha256>`

## Commands

```bash
amc approvals login --username <auditor> --token-file ./auditor.session
amc audit request create --scope workspace --items control:ACCESS_CONTROL.SSO_SCIM --session-token-file ./auditor.session
amc audit request list
amc approvals login --username <owner> --token-file ./owner.session
amc audit request approve <requestId> --session-token-file ./owner.session --reason "approved"
amc audit request fulfill <requestId> --out ./request-export.amcaudit
```

`create` and `approve` take their user from the session token file that `amc approvals login` writes, and refuse to run
without one. The requester is the signed-in user, who must hold the AUDITOR role; the approver must hold the OWNER role
and is recorded as an authenticated decision. `--requester` and `--actor` are optional and, when given, must name the
signed-in user (id or username); any other name is refused and nothing is written. The requester can never approve
their own request, and the second approval comes from another signed-in reviewer (`amc approvals approve`).

## Security Properties

- requests are signed and transparently logged
- approval decisions are bound to intent hashes
- fulfillment is verified against executable approvals
- a fulfilled request lists only the approvals the quorum counted; an approval that did not count toward release is not named in it
- outputs remain privacy-safe and evidence-bound

This keeps audit disclosure deterministic, tamper-evident, and aligned with continuous recurrence operations.
