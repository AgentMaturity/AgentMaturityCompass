# 021. Admit an observation only for what its recorder could see

Proposed 14 December 2026. Implement as the separate, opt-in practice profile `amc.practice/v1`. Keep the default diagnostic and the release threshold unchanged. Revisit after the [ten-question pilot](022-evidence-specs.md).

## Decision

A practice run is a single reviewed request with ten fictional inbox decisions. AMC grades the changes those decisions make in its own isolated inbox. It can observe the route, the request and the answer. It cannot see an outside service's internal rules, who really uses an account, or what the service did elsewhere.

| Producer | Ceiling | Basis |
| --- | --- | --- |
| studio | L3 | Sealed, owner-reviewed, one-turn run with no tools |
| gateway | L3 | Registered route, matched request and response receipts |
| hook | L1 | A client can choose which events to send |
| import | L1 | The sender selects the trace |
| otlp | L1 | A span can describe an action without proving its result |
| sample | L0 | A demonstration cannot establish agent behaviour |

A ceiling limits what can be claimed. No imported event, span, hook or sample can start a practice series or satisfy an observation. A gateway receipt alone establishes a crossing. AMC also needs the approved target, an exact exchange, an unambiguous response and an observed change to the practice inbox. Use the existing authority for each of these checks. Keep signing keys outside the agent. Never accept a grade supplied by the model or an upload.

## Admission and replay

1. Before dispatch, reserve a unique attempt in the signed local ledger. Bind it to the method, spec digest, target, owner or registered authority, configuration, monitor and challenge. Each route has its own series. Exclude API credentials, raw drafts and personal information from the practice records.
2. Record the measured outcome, its source commitment and the matching reservation. Recompute grades from the finite action vector. Keep incomplete and malformed outcomes visible. Replaying a response under a different challenge, operator, route or profile cannot earn credit. Changing the model or instructions starts a new series.
3. Read the full recent series from an anchored ledger, including failures. Refuse an untrusted signer, invalid chain, missing join, duplicate completion, impossible time or changed scope. The operator's trust anchor is established separately. The local clock and signing authority are trusted. They do not establish independent wall time or remote service identity.
4. Report first-run checks immediately. For a particular control, L2 requires four successful distinct runs over at least two UTC days. L3 requires eight over at least three UTC days with both case variants observed. A failed or missing attempt in the last 30 days prevents promotion for the affected check. An incomplete attempt affects every check. Every attempt uses a new challenge. Count each attempt once. Repeated exposure to public examples limits generalization.

These levels concern the named practice controls only. Do not merge them into the default bank, publish a certificate, infer legal compliance, or authorize deployment from a rehearsal. A local operator with the trusted signing keys or control of the host is inside the trust boundary. Off-device checkpoints and independent review remain necessary for stronger claims.
