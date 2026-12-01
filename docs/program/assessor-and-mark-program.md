# G15a: Independent assessor and mark program

**DRAFT FOR OWNER/LEGAL APPROVAL — not approved policy.** This proposal does not
admit assessors, authorize marks, or announce a public registry. No mark assets
are approved. [G15](gaps.json) remains open.

## Current product boundary

- AMC produces evidence of conformity, not certification. Scores, industry-pack
  self-assessments, workspace-issued passports, and locally generated badges do
  not become independent findings because they are complete, high-scoring, or
  signed. The [self-assessment regression suite](../../tests/noCertificationFromSelfAssessment.test.ts)
  guards this boundary; [claim kinds](../CLAIM_KINDS.md) distinguish self-reported,
  observed, independently reviewed, and synthetic claims.
- [`amc certify` and `amc cert`](../CERTIFICATION.md) handle signed evidence,
  not assessor admission. The [trust-certificate envelope](../../src/cert/trustCertificate.ts)
  binds a sealed run and ledger information under an admitted artifact-seal key;
  an unsigned preview is not verifier-ready. A signature identifies a signer and
  protects integrity, not the truth, scope, or independence of the review.
- The [plugin registry](../REGISTRY.md) is not an assessor or attestation
  registry. This draft follows the [program truth rules](READY_TO_DEPLOY.md#truth-rules):
  missing evidence means not evaluated; payment never changes a result, trust
  tier, or verification. Verification and export stay free.

## Proposed assessor admission and independence

The owner would designate a program operator to record admissions, maintain the
roster and enforce lifecycle decisions. Legal would approve participation and
mark terms. A qualified assessor is a named person with an accountable legal
entity, demonstrated competence for the requested profiles and evidence review,
and authority limited to approved profiles and a recorded term. Before admission,
the operator would verify identity, references or equivalent work samples,
competence, conflict disclosures, training on the pinned review procedure, and
control of the dedicated signing key. Admission is not accreditation or
authorization to review every scope.

The assessor and its organization must be independent of the evidence producer
and the assessed party. No self-issuance, shared control, or engagement where the
assessor built, operated, supplied the evidence for, or remediated the work under
review. Ownership, employment, consulting, referral fees, other financial
interests, and close personal or business relationships must be disclosed.
The operator records a conflict decision before evidence access or assignment,
and rechecks it before issuance and on any change. An unresolved or
disqualifying conflict means recusal and reassignment; a conflicted program
decision-maker also recuses. A late disclosure triggers review of any affected
record and a hold on further issuance for that engagement.

No fees contingent on a favorable finding, paid trust tiers, or ability for a
buyer to override a reviewer, suppress an adverse finding, or purchase a mark.
The operator records who approved the admission, the scope and expiry of that
approval, and the rationale for any conflict decision for later audit.

## Proposed scope, review and pinning

1. **Agree scope before review.** Identify exactly one tenant, workspace,
   subject, deployment snapshot, profile and version, observation window and
   exclusions. Record the deployment and evidence snapshot by digest, plus the
   AMC/methodology and review procedure versions used. Describe uncovered
   controls and environments explicitly. The finding applies only to that
   snapshot and window, not to the whole organization, other deployments, or
   future behavior.
2. **Review independently.** Capture the in-scope controls, evidence sources,
   digests and findings in a private review packet. Verify run seals, custody,
   provenance and completeness against independently obtained pins. Match each
   cited item to the case scope, record the review decision and rationale, and
   recompute the result against the pinned profile; retain adverse findings.
   Follow the [scoped-attestation v2 specification](../../spec/core/08-scoped-attestations.md)
   and [acceptance rules](../../spec/ACCEPTANCE_RULES.md#scoped-attestation-v2).
   A positive outcome requires support for every covered control; an
   exclusion is not a pass. Do not promote a self-answer, synthetic example,
   missing, stale or untrusted evidence, or an unresolved scope to a positive
   finding. Regulatory content stays experimental until a named expert signs
   off; even then a scoped finding does not replace a legal determination.
3. **Pin authority separately.** Pin the program trust root through a channel
   independent of the reviewed artifact. Check that the trusted list admits
   the exact issuer and fingerprint for `independent-attestation`, and that the
   assessor's authority and key were active for the scope and issue time.
   The carried key is only a locator, not a pin. Workspace keys (including the
   auditor or artifact-seal key) are ineligible; no signing or verification
   fallback. G16 must qualify production signing and revocation authority
   before real issuance. Record trust-list version and key history; rotate
   through authenticated admission, never by accepting a replacement key from
   an artifact.
4. **Bind and recheck.** Bind the approved review and control results to the
   evidence digests, scope, issuer, issue time, expiry and subject sequence.
   Refuse tampering, mismatched scope, rollback, expiry, unknown authority or
   unavailable current status. A material change to the deployment, profile,
   or evidence calls for a new review, not an edit to the signed statement.
   Offline verification must say `valid as of T` only when its held lists
   support that result; it cannot establish current validity or mark rights.

## Proposed mark terms and assets

Only a current positive registry-issued attestation, after Gate G3 and separate
authorization to publish, could qualify for a mark. Legal would approve the
specific mark, trademark disposition, terms, permitted territories and media,
and the exact accompanying claim. The operator would assign the permission to
the named holder for that record and scope only; no transfer, sublicensing, or
reuse for other agents, versions or deployments.

An approved asset set would have a versioned source, digest, permitted variants,
minimum size/contrast, accessible text and approved placement. No approved asset
set exists in this draft. AMC project logos, example badges, score/compare
badges, passport badges and certificate graphics are not substitutes. A holder
would use only the issued, unmodified asset and keep the exact scoped claim,
expiry and canonical verification link beside it. No implication of blanket
endorsement, legal compliance, accreditation or guaranteed future performance.

Mark use would end when the permission or underlying record expires, is
suspended, is revoked, is superseded, or no longer covers the displayed
deployment. The holder would remove it from controlled channels and request
removal from downstream placements. The verification page, not an image or
cached copy, would be the reference for current standing.

## Proposed suspension, revocation and appeals

- **Intake and containment:** The operator would provide a private complaint
  channel, record reports and notify the holder or assessor securely. Credible
  evidence of conflict, compromised keys, material evidence defects, out-of-scope
  use, or mark misuse would trigger an investigation and, where current trust
  cannot be established, suspension and a stop on affected issuance and use.
- **Decision and publication:** A non-conflicted decision-maker would record
  scope, reason, evidence, effective time, and notice. Confirmed compromise,
  misrepresentation or invalid evidence would revoke affected keys, records or
  permissions as appropriate and prompt review of other records that relied on
  them. A signed registry status update would show that affected records are not
  current; it would not silently delete them or publish the private case file.
  Reinstatement after suspension requires a documented decision and fresh
  checks; a revoked record is not reactivated. Any replacement requires fresh
  authority and a new, linked record.
- **Appeal:** The notified party would have a private route to submit a written
  challenge and supporting evidence. A reviewer uninvolved in the original
  decision and free of conflicts would record the outcome and communicate it
  with reasons. Filing does not restore the mark or lift a hold. Changes to a
  decision would be reflected in signed status history, not by rewriting it.
  Legal and the owner must approve notice, response, appeal and removal deadlines
  before this process goes live.

## Proposed privacy rules

Use a restricted review packet and a separate, allowlisted public record. The
private packet would include identity checks, conflicts, review evidence and
appeals; restrict access to assigned reviewers and authorized operators, log
access, protect transfers and storage, and retain only as long as the approved
schedule and applicable holds permit. Resolve the legal basis, data residency,
access/correction process, retention and deletion before collecting real cases
under this program.

Publish only what is needed to identify and verify the scoped claim: a record
ID, approved public subject and issuer identifiers, the public scope and
exclusions, profile version, observation window, issuance and expiry, verification
metadata, and current status. Use non-sensitive identifiers; do not expose tenant
internals, raw evidence, prompts, logs, credentials, personal contacts or conflict
and appeal files. Only publish digest references that are safe to disclose. If
the scope cannot be made intelligible and verifiable without exposing private
data, do not publish it. Corrections and removals must preserve enough signed
status to prevent an old record from being mistaken for a current one.

## Proposed Gate G3 publication criteria

Passing tests, landing this draft, or having a spec or registry fixture is not
Gate G3. Require a recorded acceptance decision and the following receipts:

- **Policy and people:** Owner and legal sign the program, terms, asset and
  trademark disposition, privacy and lifecycle procedures. Named, qualified
  independent assessors have completed admission and conflict review.
- **Authority and evidence:** G16 production signing and revocation are
  qualified. The 15b issuance path demonstrates purpose-specific pins, verified
  findings and bound scope, and refusal of self-issuance, unpinned or inactive
  authority, mismatches and missing evidence.
- **Registry and verification:** The 15c public read-only index and verification
  page provide free access and export, signed and fresh status, an accessible
  canonical mark link, and clear unavailable, unknown, expired, suspended, and
  revoked states. Stale or unavailable status never looks like a current pass.
  Confirm the public payload is privacy-minimized.
- **Operational proof:** In an authorized qualification setting, record a real
  independent review and verification against pinned trust, plus witnessed
  lifecycle and mark verification (expiry, suspension/revocation and removal).
  Qualification does not issue real registry attestations or license marks.
  Capture the tested version, scope, dated sanitized receipts and approvers.
  Synthetic fixtures, local badges and an unexercised runbook do not count.

Only after a recorded Gate G3 decision **and separate owner authorization to
publish** may the program issue registry attestations or authorize mark use.
This draft grants neither. G15 remains open pending owner/legal approval and
real independent reviewers, plus registry and operational receipts from an
authorized post-G3 run.
