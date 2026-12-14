# Incident Response Readiness

This runbook defines AMC operator actions for trust, safety, or integrity incidents.

The kill switch stops only effects that pass through AMC. Isolate unmanaged tools and revoke their credentials separately.
Check the [control matrix](adapters/CONTROL_MATRIX.md) for the installed agent version and operating system before relying on a hook.

## Trigger Conditions

Start incident workflow immediately when any of the following occurs:

- readiness endpoint fails closed on trust-critical checks
- signature/proof verification failure on policy/bundle/cert/binder artifacts
- unexpected freeze events or repeated governance denials
- notary trust break (unreachable notary, fingerprint mismatch, attestation regression)

## Severity Bands

- **SEV-1**: active integrity compromise or untrusted promoted release
- **SEV-2**: trust degradation with production risk, but no confirmed compromise
- **SEV-3**: contained policy/evidence discrepancy requiring remediation

## First 15 Minutes

1. Contain: pause promotion + new high-risk execution paths.
2. Preserve: collect current signed evidence artifacts (do not mutate originals).
3. Verify: run offline verification commands for bundle/cert/bom/proof.
4. Triage: classify severity and start incident timeline.

## Evidence Collection Commands

```bash
# trust/readiness posture
amc notary status

# verify core attestation artifacts
amc bundle verify .amc/agents/<agentId>/bundles/latest.amcbundle --pubkey <recorded-auditor.pub> --expect-monitor <recorded-monitor-sha256>
amc assurance cert-verify .amc/assurance/certificates/latest.amccert --pubkey <recorded-auditor.pub>
amc bom verify --in ./amc-bom.json --sig ./amc-bom.json.sig --pubkey <recorded-auditor.pub>
amc transparency merkle verify-proof .amc/transparency/proofs/<entryHash>.amcproof --pubkey <recorded-auditor.pub>

# controlled external disclosure (if requested)
amc audit request list
amc audit binder verify ./exports/latest.amcaudit --pubkey <recorded-auditor.pub>
```

## Four containment playbooks

Start a private incident log. Record the UTC time, affected workspace IDs, suspected time window, on-call owner and evidence custodian. Apply a preservation hold before changing state. Keep sensitive logs and original receipts access-controlled. Record hashes, source, time and custodian for each copy. Never paste keys or customer prompts into a ticket. Treat a missing receipt as unknown. Check the downstream system for an effect before attempting it again.

### Unexpected command through Studio

1. The Studio owner restricts access to the bridge at the ingress or isolates Studio. Stop affected runs and revoke the suspect user’s active access and any newly issued grants.
2. The evidence custodian compares the authenticated session, request ID, command result, child-process logs, grants and downstream changes. Record any gaps. A successful HTTP response cannot prove that every command completed.
3. Restore reviewed permissions from a trusted copy. Test with disposable accounts. An agent token must be refused, a restricted user must remain within the permitted set and the host-routed bridge must be absent. Reopen only after reconciling effects with the service owner.

### Registry signing key or publishing token exposed

1. The publisher pauses distribution, blocks new publication and preserves the current index, signatures, hashes and access history. Quarantine anything published during the suspect window. Notify the people responsible for downstream pins through the approved incident channel.
2. Compare every proposed artifact with an independently retained copy. For a plugin or benchmark, rebuild a trusted index and use `amc plugin registry rotate-key --help` or `amc bench registry rotate-key --help` from a trusted machine. Re-signing an unchecked index can preserve a bad artifact. For a pack publisher, remove the compromised `AMC_PACK_PUBLISH_TOKEN` from the service configuration, restart read-only, then provision a fresh private token for authorized publishers.
3. Distribute the new public fingerprint independently. Verify the reviewed artifacts with `amc plugin registry verify` or `amc bench registry verify` and the newly pinned public key. Test that the old signer is outside the accepted trust set or that the retired publishing credential is refused. Retain the old public key for historical verification.

### Studio bootstrap token exposed

1. The workspace owner isolates the affected Studio listener. On a trusted terminal, select the affected workspace and run `amc studio rotate-admin-token`. Protect the new token and the terminal. If a supervisor supplies credentials directly, update its secret source and restart all affected instances.
2. Review bridge use, user and policy edits, active sessions, service credentials and grants created during the interval. Revoke affected sessions and any secondary credentials individually. Rotation alone cannot undo completed actions or invalidate a separately issued token.
3. Confirm on every instance that the previous token is rejected and that an owner can still sign in through the normal login flow. Confirm a bootstrap token cannot approve an action. Keep a named reviewer responsible for reopening access.

### Suspected access between tenants

1. The host operator isolates the affected tenants, pauses jobs and blocks shared access until the scope is known. Involve the privacy and incident leads. Keep each tenant’s evidence in a separate restricted location.
2. Compare the host account, membership timeline, signed workspace configuration, authenticated workspace ID and affected record IDs. Use `amc host membership revoke --help` to remove mistaken grants or `amc host user disable --help` to suspend the identity. Review active sessions and credentials in each affected workspace.
3. Test both directions using synthetic records and distinct low-privilege accounts. Each account must see only its own workspace. The affected hosts must refuse former access, including existing sessions. Confirm the same result after restart. Obtain sign-off from the incident lead and the affected data owners before reopening.

These steps follow the preparation, response and recovery approach in [NIST SP 800-61 Rev. 3](https://csrc.nist.gov/pubs/sp/800/61/r3/final), reviewed on 14 December 2026. They are operating guidance. A completed local check does not establish an organization’s incident readiness.

## Communications Discipline

- Use evidence IDs/hashes in status updates, not raw sensitive payloads.
- Separate facts (verified) from hypotheses (unverified).
- Track every decision with timestamp + owner.

## Recovery Exit Criteria

Do not close incident until all are true:

- [ ] root cause identified and documented
- [ ] all impacted attestations regenerated and reverified
- [ ] readiness/trust checks pass in target environment
- [ ] retrospective includes prevention actions and owners

## Drill Cadence

- Monthly: tabletop review of this runbook
- Quarterly: live drill with backup restore + attestation re-verification
- Post-incident: mandatory readiness-check run and checklist refresh

## Automation Check

Run the readiness checker:

```bash
npm run check:incident-readiness
```

Use `--strict` to fail on warning-level gaps:

```bash
node scripts/incident-readiness-check.mjs --strict
```
