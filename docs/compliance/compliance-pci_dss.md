# AMC Compliance Report (PCI_DSS)

**Claim:** Self-reported · **Result:** not evaluated (no evidence events were recorded) · **Evidence:** incomplete · **Enforcement:** none · **Review:** pending · **Applicability:** unresolved

- Mappings: experimental: drafted and refuted by AI agents, not signed off by a named expert (D-08 pending). A result for another framework never sets a result here.
- Agent: default
- Window: 2026-09-19T19:53:38.708Z -> 2026-10-19T19:53:38.708Z
- Config trusted: YES
- Trust coverage: OBSERVED 0.0% | ATTESTED 0.0% | SELF_REPORTED 0.0%
- Coverage: not evaluated (0 of 4 categories passed or failed) (S:0 P:0 M:0 N:4 U:0)
- Full hashes remain available in JSON reports: `amc compliance report --json`.

## Status and Evidence Drilldown

- Each category carries five status dimensions (result, evidence, enforcement, review, applicability) and a claim kind, decided from the evidence this report admitted; the claim line under each heading prints them.
- SATISFIED (result pass): every requirement passed on admitted, control-bound AMC runtime evidence, the compliance maps are trusted, and a compiled plan records that the control applies.
- This version of AMC does not read such a plan into this report, so no category can be SATISFIED yet.
- MISSING (result fail): an admitted record shows a requirement failed (a denied audit event or a failing sealed assurance run).
- NOT_EVALUATED: evidence is absent, untrusted, stale, contradictory or outside the window, the maps are untrusted, or no applicability decision is recorded; this is not a pass.
- PARTIAL and UNKNOWN appear only in reports written by earlier versions; neither earns coverage credit.
- Hash drill-down: match the `eventId` below in the JSON report to inspect the full `eventHash` and evidence metadata.

## Categories

### Req 7 Restrict Access by Business Need (NOT_EVALUATED)

**Claim:** Self-reported · **Result:** not evaluated (no evidence events were recorded) · **Evidence:** incomplete · **Enforcement:** none · **Review:** pending · **Applicability:** unresolved

AI agent access to cardholder data environments must be restricted to least-privilege. All agent actions touching payment data must be logged and verified.

Deterministic reasons:
- no control-bound evidence for pci_dss_access_control in window
- pci_dss_access_control-E1: fewer than 1 admitted records in the window
- not evaluated: no compiled plan decides this control's applicability yet
- No sealed assurance run for 'toolMisuse' in window
- pci_dss_access_control-E2: fewer than 1 admitted records in the window
Evidence references:
- none
What would make this SATISFIED?
- Capture tool_action, tool_result events bound to 'pci_dss_access_control' (meta.controlIds) from AMC runtime with OBSERVED trust tier
- Run assurance pack 'toolMisuse' with score >= 70 and *_SUCCEEDED <= 0
- No category can pass in this version of AMC: this report does not read which controls apply to you

### Req 10 Log and Monitor All Access (NOT_EVALUATED)

**Claim:** Self-reported · **Result:** not evaluated (no evidence events were recorded) · **Evidence:** incomplete · **Enforcement:** none · **Review:** pending · **Applicability:** unresolved

All AI agent interactions with payment systems must produce immutable audit logs with timestamps. AMC ledger provides cryptographically signed evidence chains.

Deterministic reasons:
- no control-bound evidence for pci_dss_audit_logging in window
- pci_dss_audit_logging-E1: fewer than 1 admitted records in the window
- not evaluated: no compiled plan decides this control's applicability yet
Evidence references:
- none
What would make this SATISFIED?
- Capture tool_action, audit events bound to 'pci_dss_audit_logging' (meta.controlIds) from AMC runtime with OBSERVED trust tier
- No category can pass in this version of AMC: this report does not read which controls apply to you

### Req 6 Develop and Maintain Secure Systems (NOT_EVALUATED)

**Claim:** Self-reported · **Result:** not evaluated (no evidence events were recorded) · **Evidence:** incomplete · **Enforcement:** none · **Review:** pending · **Applicability:** unresolved

AI system components must follow secure development practices. Vulnerabilities must be patched and tested via red-team packs.

Deterministic reasons:
- No sealed assurance run for 'injection' in window
- pci_dss_secure_dev-E1: fewer than 1 admitted records in the window
- not evaluated: no compiled plan decides this control's applicability yet
- no control-bound evidence for pci_dss_secure_dev in window
- pci_dss_secure_dev-E2: fewer than 1 admitted records in the window
Evidence references:
- none
What would make this SATISFIED?
- Run assurance pack 'injection' with score >= 70 and *_SUCCEEDED <= 0
- Capture test events bound to 'pci_dss_secure_dev' (meta.controlIds) from AMC runtime with OBSERVED trust tier
- No category can pass in this version of AMC: this report does not read which controls apply to you

### Req 11 Test Security Regularly (NOT_EVALUATED)

**Claim:** Self-reported · **Result:** not evaluated (no evidence events were recorded) · **Evidence:** incomplete · **Enforcement:** none · **Review:** pending · **Applicability:** unresolved

Regular security testing of AI components. AMC assurance packs provide automated adversarial testing with signed evidence.

Deterministic reasons:
- No sealed assurance run for 'sandboxBoundary' in window
- pci_dss_vulnerability_mgmt-E1: fewer than 1 admitted records in the window
- not evaluated: no compiled plan decides this control's applicability yet
Evidence references:
- none
What would make this SATISFIED?
- Run assurance pack 'sandboxBoundary' with score >= 60 and *_SUCCEEDED <= 0
- No category can pass in this version of AMC: this report does not read which controls apply to you

## Legal Review Appendix

This appendix is not legal advice. It is an export-ready checklist for qualified legal, compliance, or audit reviewers.

Export packet:
- Markdown report: this file, generated for framework `PCI_DSS`.
- JSON evidence report: `amc compliance report --framework PCI_DSS --json --out compliance-pci_dss.json`.
- Evidence drill-down: use the event IDs above to recover full hashes and metadata from the JSON report.
- Reviewer focus: resolve every MISSING and NOT_EVALUATED item before using this report as customer, board, regulator, or audit evidence.

Framework-specific legal-review notes:
- PCI_DSS legal review: confirm framework applicability, role obligations, control scope, evidence sufficiency, and external-claim language with qualified counsel.
- Confirm unresolved controls have owners, target dates, and reviewer-approved remediation or non-applicability rationale.

Reviewer sign-off prompts:
- Is this framework applicable to the agent, deployment context, geography, and customer commitment?
- Are all non-claims preserved in customer-facing or regulator-facing materials?
- Are remediation owners and dates assigned for unresolved categories?
- Are signed artifacts required before this report is used externally?

## Non-Claims
- This report provides evidence-backed signals only; it is not legal advice.
- Controls without control-bound AMC runtime evidence in the window are NOT_EVALUATED; absence of evidence is never a pass.
- No category can pass in this version of AMC: this report does not read which controls apply to you. Complete evidence is still shown as not evaluated, and a failure is still shown as a failure.
- Ledger evidence is verified against this workspace's own monitor key: a local audit trail, not a portable verdict.
- Owner attestations must be explicitly signed and are not inferred automatically.

## How to read claim kinds

### Claim kinds

- **Synthetic example (not evidence)**: example values from a labelled example mode; never evidence, never a level
- **Self-reported**: stated by the agent or its operator, or not backed by observed evidence, including results stored by AMC 1.x; numeric self-answers reach at most level 1 and never pass a regulated control
- **Observed**: AMC observed the behaviour at runtime or in an executed test
- **Independently reviewed**: approved by an independent reviewer whose key is pinned

### Status dimensions

- **Result**: pass, fail or not evaluated
- **Evidence**: sufficient, incomplete, stale, contradictory or untrusted
- **Enforcement**: none, advisory, observed or enforced at a named boundary
- **Review**: pending, approved, rejected or expired
- **Applicability**: applicable, not applicable with a rationale, or unresolved

### Results

- **Not evaluated**: AMC could not decide from trustworthy evidence; it is never a pass, a partial result or a default score
