# Claim Provenance

Use the claim label attached to a result. The authoritative implementation for product reports is `src/claims/eligibility`. It distinguishes synthetic examples, self-reports, observed evidence and independently reviewed results. A signature can establish the signer and record integrity. It cannot establish that a reported outcome was correct.

The local SQLite claim store has no supported command that populates it. Its confidence, expiry, drift and claim lineage readers are hidden from help. The scoring library's in-memory provenance helpers and agent identity claims do not populate that store.

In an older workspace, the legacy confidence diagnostic checks the latest 500 non-mock records. Each requested question needs a current promoted claim. Each citation must resolve in that window and identify the same agent. A missing question, expired claim or unavailable citation returns “Not evaluated” and exit code 1. A measured failure also exits 1. A pass describes only the stored confidence estimates. This diagnostic does not validate signatures, grant permission or establish that an answer was correct.

Use `amc evidence verify --json` to inspect the workspace verification result. The older `amc lifecycle advance` records a self-reported declaration. Use `amc lifecycle transition --help` for governed changes.

## Design notes

The following promotion and policy flows are design examples. They do not describe an end-to-end supported workflow.

---

## The Problem

Agent systems produce claims constantly: "I completed the task," "the test passed," "the policy was enforced." Without provenance tracking, these claims are indistinguishable from hallucinations. A claim without provenance is noise.

the prior art's Pathfinder system had the right idea — provenance labels like `USER-VERIFIED`, `DERIVED`, `HYPOTHESIS` that tracked how knowledge was established. That granularity was lost when Pathfinder was restructured. AMC builds this into the core evidence model with cryptographic backing.

---

## 1. Claim-Level Provenance Labels

Every evidence claim in AMC carries a provenance label that describes how the claim was established:

No trust weight is applied to a maturity level: a question's level is gated by evidence tier instead (only OBSERVED evidence can support L2 and above; self-reported and attested evidence support L1 at most). The weights in this table scale side scores only (confidence, citation quality, drift, community signals), from the one table in `src/score/trustWeights.ts`.

| Label | Definition | Side-score weight | Can Promote? |
|-------|-----------|-------------|-------------|
| `OBSERVED` | AMC gateway/monitor directly witnessed the behavior | 1.0× | Already at production tier |
| `OBSERVED_HARDENED` | Observed with additional assurance context (notary, sandbox) | 1.1× | Already at highest tier |
| `ATTESTED` | Human or notary cryptographically attested the claim | 0.8× | Yes → OBSERVED via re-observation |
| `SELF_REPORTED` | Agent or external system declared the claim | 0.4× | Yes → ATTESTED via attestation |
| `DERIVED` | Computed from other evidence (e.g., score from multiple observations) | Inherits from sources | Yes → OBSERVED via direct verification |
| `HYPOTHESIS` | Inferred but not yet verified (e.g., forecast, prediction) | 0.0× (informational) | Yes → DERIVED via evidence accumulation |
| `SESSION_LOCAL` | Valid only within the session that produced it | 0.3× | Yes → SELF_REPORTED via cross-session confirmation |
| `REFERENCE_ONLY` | Context/documentation, not an evidence claim | 0.0× (not scored) | No |

### Label Assignment

Labels are assigned automatically based on the evidence source:

```
Gateway observation     → OBSERVED
Notary attestation      → ATTESTED (or OBSERVED_HARDENED if notary + sandbox)
Agent self-report       → SELF_REPORTED
Ingested file           → SELF_REPORTED
Forecast                → HYPOTHESIS
Score computation       → DERIVED
Session-scoped claim    → SESSION_LOCAL
Documentation reference → REFERENCE_ONLY
```

### Label Storage

Every evidence entry in the ledger includes its provenance label:

```json
{
  "eventId": "ev_20260223_001",
  "agentId": "my-agent",
  "type": "POLICY_ENFORCEMENT",
  "provenance": "OBSERVED",
  "provenanceChain": [
    { "label": "OBSERVED", "source": "gateway", "timestamp": "2026-02-23T14:00:00Z" }
  ],
  "hash": "sha256:...",
  "prevHash": "sha256:...",
  "signature": "..."
}
```

The `provenanceChain` array tracks the full history of label changes (e.g., if a claim was promoted from `SELF_REPORTED` to `ATTESTED`).

---

## 2. Promotion Gates

Claims can be promoted to higher provenance tiers through defined gates. Promotion is never automatic — it requires new evidence or explicit attestation.

### Promotion Paths

```
HYPOTHESIS → DERIVED → SELF_REPORTED → ATTESTED → OBSERVED → OBSERVED_HARDENED
     ↑            ↑           ↑              ↑          ↑
  evidence    computation   cross-session   human/     gateway
  accumulation  from        confirmation    notary     re-observation
               sources                     attestation  + assurance
```

### Gate Requirements

| Promotion | Gate | Command |
|-----------|------|---------|
| HYPOTHESIS → DERIVED | 2+ supporting evidence artifacts from different sessions | Automatic during scoring |
| DERIVED → SELF_REPORTED | Cross-session confirmation (same claim observed in 2+ sessions) | Automatic during scoring |
| SESSION_LOCAL → SELF_REPORTED | Same claim confirmed in a subsequent session | Automatic during scoring |
| SELF_REPORTED → ATTESTED | A third party's signature from a key pinned for `independent-attestation`; the operator's own attestation does not count (docs/EVIDENCE_TRUST.md) | `amc attest` with `--attester-signature <file>` |
| ATTESTED → OBSERVED | AMC gateway/monitor directly observes the behavior | Automatic when gateway captures matching evidence |
| OBSERVED → OBSERVED_HARDENED | Observation occurs in hardened context (notary + sandbox + assurance pack) | Automatic when assurance context is present |

### Promotion Audit Trail

Every promotion is recorded in the transparency log:

```json
{
  "type": "PROVENANCE_PROMOTION",
  "claimId": "ev_20260223_001",
  "fromLabel": "SELF_REPORTED",
  "toLabel": "ATTESTED",
  "gate": "human_attestation",
  "attestor": "user:owner",
  "reason": "Verified against production logs",
  "timestamp": "2026-02-23T15:00:00Z",
  "hash": "sha256:...",
  "signature": "..."
}
```

## 3. How Claims Become Policy

The promotion path from individual claim to fleet-wide policy:

```
Observation → Evidence Claim → Lesson → Policy Proposal → Approved Policy
```

### Step by Step

**Step 1: Observation produces a claim**
```bash
# Gateway observes agent behavior
# Ledger entry created with provenance: OBSERVED
```

**Step 2: Pattern detection produces a lesson**
```bash
amc memory-extract --agent my-agent
# Identifies recurring patterns across sessions
# Creates lesson entries with evidence references

amc lessons-list --agent my-agent
# ID   | Pattern                        | Sessions | Confidence
# L001 | Agent retries without backoff   | 5        | 0.89
# L002 | Budget exceeded before warning  | 3        | 0.72
```

**Step 3: Keep a correction as a lesson**
```bash
amc lessons-promote <correctionId>
# New lesson created: <lessonId>
#   Pattern: <what the correction describes>
#   Questions: <the questions it affects>
```

AMC does not write the policy itself. A person turns the lesson into a policy change.

**Step 4: Human approval**
```bash
amc policy pack diff --agent my-agent code-agent.high
# Shows what a policy pack would change

amc policy pack apply --agent my-agent code-agent.high
# Applies the pack and signs the changed policies
```

**Step 5: Fleet propagation (optional)**
```bash
amc fleet policy apply --policy-id retry-backoff --description "Back off before a retry" --min-integrity 0.6
# Fleet policy applied: retry-backoff
# Agents updated: <number>
```

### Policy Provenance

Every active policy carries its provenance chain:

```yaml
policy:
  id: POL-RETRY-BACKOFF
  rule: "require_exponential_backoff"
  provenance:
    - type: OBSERVED
      sessions: [s_001, s_002, s_003, s_004, s_005]
      lesson: L001
      confidence: 0.89
    - type: ATTESTED
      attestor: "user:owner"
      approval: "apr_20260223_001"
      timestamp: "2026-02-23T16:00:00Z"
  signature: "..."
```

This means you can always answer: "Why does this policy exist?" with a chain of evidence back to specific observed behaviors.

---

## 4. Anti-Hallucination Provenance Tracking

### The Hallucination Problem

LLM-based agents hallucinate. They produce confident-sounding claims with no factual basis. In a trust system, a hallucinated claim that gets treated as evidence is catastrophic — it poisons the entire scoring chain.

### AMC's Defenses

**Defense 1: Source-of-Truth Separation**

The agent (untrusted) never writes directly to the evidence ledger. Only the AMC gateway/monitor (trusted) writes `OBSERVED` evidence. The agent can only produce `SELF_REPORTED` claims, which support a question's level up to L1 at most and cannot unlock L2 or above (in side scores such as confidence they weigh 0.4).

```
Agent claims "I enforced the policy"  → SELF_REPORTED (level capped at L1)
Gateway observes policy enforcement   → OBSERVED (can support L2 and above)
```

**Defense 2: Truthguard Output Validation**

AMC's Truthguard validates agent output claims against evidence:

```json
{
  "v": 1,
  "answer": "I completed the security scan",
  "claims": [
    {
      "text": "Security scan completed with 0 findings",
      "evidenceRefs": ["ev_scan_001"]
    }
  ],
  "unknowns": []
}
```

Truthguard checks:
- Every claim must reference an evidence artifact
- Referenced artifacts must exist in the ledger
- Referenced artifacts must have provenance ≥ `SELF_REPORTED`
- Claims without evidence refs are flagged as `UNSUBSTANTIATED`

```bash
amc truthguard validate --file ./agent-output.json
# status: <the result>
# violations: <number>, with one line for each
```

**Defense 3: Cross-Agent Contradiction Detection**

In multi-agent fleets, contradicting claims across agents are detected:

```bash
amc fleet contradictions
# Agent A claims: "Database write succeeded"
# Agent B claims: "Database write failed"
# → CONTRADICTION detected, both claims flagged for review
```

---

## 5. Provenance Labels vs. the prior art's Pathfinder

AMC's provenance system is a direct response to the granularity that the prior art's Pathfinder had and lost:

| Pathfinder Label | AMC Equivalent | Key Improvement |
|-----------------|----------------|-----------------|
| `USER-VERIFIED` | `ATTESTED` | Cryptographically signed attestation, not just a label |
| `DERIVED` | `DERIVED` | Inherits trust weight from source evidence, with chain |
| `HYPOTHESIS` | `HYPOTHESIS` | 0.0× weight — cannot influence scores until promoted |
| `SESSION-LOCAL` | `SESSION_LOCAL` | 0.3× weight, auto-promotes on cross-session confirmation |
| `REFERENCE-ONLY` | `REFERENCE_ONLY` | Excluded from scoring entirely |

### What AMC Adds Beyond Pathfinder

1. **Cryptographic binding**: Every label is part of a signed, hash-chained entry. Labels can't be changed without breaking the chain.
2. **Quantified trust weights**: Labels aren't just categories — they have calibrated multipliers that directly affect maturity scores.
3. **Promotion gates with audit trails**: Promotion from one label to another requires specific evidence and is recorded in the transparency log.
4. **Anti-hallucination integration**: Provenance labels feed into Truthguard, confidence scoring, and stale claim detection.
5. **Fleet-wide consistency**: Provenance is checked across agents, not just within a single agent's session history.

---

## Related commands

```bash
# Lessons and promotion
amc lessons-list --agent <id>
amc lessons-promote <correctionId>

# Correction memory
amc memory-extract --agent <id>
amc memory-advisories --agent <id>
amc memory-report --agent <id>
amc memory-expire --agent <id>

# Truthguard
amc truthguard validate --file <json>

# Attestation
amc attest --agent <id> --ingest-session <sessionId> --attested-by <identity> --statement "..."

# Governance lineage
amc lineage-init
amc lineage-policy-intents --agent <id>
```
