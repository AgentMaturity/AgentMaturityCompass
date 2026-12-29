# Multi-Agent Trust

How AMC handles trust composition, propagation, and governance across fleets of agents operating on multiple devices and organizational boundaries.

---

## The Problem

A single agent's maturity score is straightforward: observe it, score it, sign the evidence. But real deployments involve dozens or hundreds of agents collaborating, delegating, and sharing context. Trust in a multi-agent system is not the average of individual scores — it is constrained by the weakest link in any delegation chain.

AMC addresses this through three mechanisms: trust composition, trust propagation, and governance topology.

---

## 1. Trust Composition

### Composite Trust Score

When agents collaborate on a task, the effective trust of the collaboration is computed as:

```
T_composite(task) = min(T(agent_i)) for all agent_i in delegation_chain(task)
```

This is the **weakest-link principle**: a chain of agents is only as trustworthy as its least mature member. An L4 orchestrator delegating to an L1 tool-calling agent produces an L1-effective trust for that task path.

### Fleet Trust Commands

```bash
amc fleet trust-init                          # Initialize trust composition graph
amc fleet trust-add-edge --from a1 --to a2 --purpose "review"  # Agent a1 delegates to a2
amc fleet trust-remove-edge <edgeId>          # The id is in the list of the next command
amc fleet trust-edges                         # List all delegation edges
amc fleet trust-report                        # Composite trust report
amc fleet trust-receipts                      # Verify cross-agent receipt chains
amc fleet dag                                 # Visualize delegation graph
amc fleet trust-mode --mode STRICT            # Set trust inheritance policy (STRICT, WEIGHTED or FLOOR)
```

`amc fleet trust-init` is for the start. When delegations are declared already, it leaves them as they are and says so.

### Trust Inheritance Modes

| Mode | Behavior |
|------|----------|
| `weakest-link` (default) | Composite trust = min score across chain |
| `weighted-delegation` | Composite trust = weighted by delegation scope (read-only delegations penalized less) |
| `isolated` | Each agent scored independently; no composition (useful for parallel, non-interacting agents) |

Set via:
```bash
amc fleet trust-mode --mode weakest-link
```

### Delegation Receipts

Every cross-agent delegation produces a signed receipt:

```json
{
  "receiptId": "rcpt_a1_a2_20260223T1400Z",
  "delegator": "orchestrator-agent",
  "delegate": "tool-agent",
  "action": "WRITE_LOW",
  "scope": ["file:write", "api:read"],
  "delegatorTrust": { "level": 4, "score": 82.3 },
  "delegateTrust": { "level": 2, "score": 41.7 },
  "effectiveTrust": { "level": 2, "score": 41.7 },
  "timestamp": "2026-02-23T14:00:00Z",
  "hash": "sha256:..."
}
```

Receipts are hash-chained into the transparency log. The full chain is verifiable:

```bash
amc receipts-chain rcpt_a1_a2_20260223T1400Z
```

---

## 2. Weakest-Link Trust Boundaries

### Why Weakest-Link?

Consider an orchestrator (L4, score 85) that delegates a database write to a tool agent (L2, score 38). If the tool agent is compromised or immature, the orchestrator's high score is irrelevant — the damage flows through the weakest point.

AMC enforces this structurally:

- **Governor checks** at delegation time compare the delegate's trust level against the action's required minimum level. If the delegate is below threshold, the delegation is blocked or requires human approval.
- **Handoff packets** carry the delegator's context (what, why, constraints) to the delegate, and the delegate's execution evidence flows back. Both directions are signed.
- **Contradiction detection** (`amc fleet contradictions`) identifies cases where agents in the same fleet produce conflicting evidence or policy decisions.

### Boundary Enforcement

```bash
# Ask whether an agent may carry out an action
amc governor check --agent tool-agent --action DEPLOY --risk high --mode execute
# "effectiveMode": "SIMULATE" when the agent does not meet the rule. Each condition names its reason.

# Handoff with context
amc fleet handoff --from orchestrator --to tool-agent --goal "Write the reviewed rows"
```

---

## 3. Cross-Device and Edge Trust Propagation

### The Edge Problem

Agents don't always run on the same machine. An orchestrator on a cloud server may delegate to an agent running on an edge device, a user's laptop, or a mobile phone. Trust must propagate across device boundaries without assuming network reliability or centralized coordination.

### AMC's Approach: Portable Trust Artifacts

AMC solves cross-device trust through **portable, offline-verifiable artifacts**:

| Artifact | Purpose | Verification |
|----------|---------|-------------|
| Agent Passport (`.amcpass`) | Carries agent's maturity posture | Offline signature + Merkle proof verification |
| Evidence Bundle (`.amcbundle`) | Carries signed evidence chain | Hash-chain integrity + signature verification |
| Federation Package (`.amcfed`) | Cross-org trust sharing | Peer public key verification |
| Lease Token | Short-lived gateway access | Cryptographic verification, TTL-bounded |

### Propagation Flow

```
Cloud Orchestrator                    Edge Agent
       |                                  |
       |-- issues lease + passport ------>|
       |                                  |-- verifies passport offline
       |                                  |-- executes within lease scope
       |<-- returns signed receipt -------|
       |-- verifies receipt + evidence    |
       |-- updates transparency log       |
```

Key properties:
- **No always-on connection required.** The edge agent can verify the orchestrator's passport and lease offline. Evidence is synced when connectivity returns.
- **Lease-bounded autonomy.** Edge agents operate within TTL-bounded, scope-limited leases. When the lease expires, the agent stops. No lease renewal without fresh trust verification.
- **Evidence flows back.** The edge agent's execution evidence is bundled, signed, and returned to the orchestrator's workspace for inclusion in the transparency log.

### Pairing for Remote Agents

```bash
# On the orchestrator's workspace
amc pair create --agent-name "edge-agent-01" --ttl-min 60

# On the edge device
amc pair redeem <pairingCode> --bridge-url <studio address> --out ./amc.token
amc connect --token-file ./amc.token --bridge-url <studio address>
```

The pairing flow establishes mutual trust anchors (public keys) and configures evidence sync.

---

## 4. Network-Wide Policy Updates vs. Individual Chains

### The Governance Propagation Problem

When a policy changes (e.g., "all agents must now require dual-control approval for DEPLOY actions"), how does that change reach every agent in the fleet?

### AMC's Two-Layer Model

**Layer 1: Fleet-Wide Policy (Centralized)**

The fleet policy is one record for the workspace. AMC keeps it in `.amc/fleet/governance-state.json` and adds it to the `guardrails.yaml` of each agent:

```bash
amc fleet policy apply --policy-id security-hardened --description "Minimum evidence for every agent" --min-integrity 0.6
```

Neither file has a signature, and no agent checks one before it accepts the policy. The policy says what the owner expects of the agents, and `amc fleet policy list` and `amc fleet report --format pdf` show it. It stops no action. The rules that stop an action stand in the signed files of the workspace, such as `.amc/action-policy.yaml`. When the signature of such a file does not match, AMC refuses the actions that it is there for.

If AMC cannot read an agent's settings or its `guardrails.yaml`, it leaves that file as it is and goes on with the other agents. The command then names the agent and the file and ends with exit code 1. Correct the file and apply the policy again. A folder under `.amc/agents` without a letter or digit in its name is not the folder of an agent. The command names it too and leaves it as it is.

`amc fleet health`, `amc fleet slo status` and `amc fleet report --format pdf` name each agent whose settings AMC cannot read. The environment of that agent is "not known", and no objective counts it.

**Layer 2: Per-Agent Evidence Chains (Decentralized)**

Inside one workspace the agents share one ledger; see the answer below.

Each agent maintains its own evidence chain (ledger, receipts, transparency log). A new fleet policy doesn't rewrite history: evidence that AMC recorded before stays in the ledger as it is.

### Chain Independence

Individual agent chains do NOT update together. Each chain is append-only and independently verifiable:

- Agent A's chain records Agent A's evidence
- Agent B's chain records Agent B's evidence
- Cross-agent interactions produce receipts in BOTH chains
- A new fleet policy adds no entry to a chain. AMC keeps the latest policy and the time of the change in `.amc/fleet/governance-state.json`

### Chain Influence

Chains influence each other only through:
1. **Delegation receipts** — when Agent A delegates to Agent B, both chains record the receipt
2. **Contradiction detection** — `amc fleet contradictions` scans across chains for conflicting claims
3. **Fleet scoring** — `amc fleet report` aggregates across chains using weakest-link composition

### Network Revert

Make a rollback pack of an agent's policy file before you change it:

```bash
amc rollback-create --agent agent-01 --reason "before the new policy"
```

The pack holds the policy file as it is now (`amc-policy.yml`, or the file named with `--policy-file`). AMC has no command that puts a pack back or returns a whole fleet to an earlier policy: apply the earlier policy again. Evidence recorded under the later policy stays in the ledger.

---

## 5. Centralized vs. Decentralized Governance

### AMC Supports Both Models

| Aspect | Centralized | Decentralized |
|--------|-------------|---------------|
| Policy authority | Single workspace owner | Federated peer consensus |
| Policy propagation | `amc fleet policy apply` | `amc federate export/import` |
| Evidence storage | Single `.amc/` workspace | Per-org workspaces with federation sync |
| Trust anchors | Owner's vault keys | Peer public keys in federation config |
| Scoring | Fleet report from single workspace | Cross-org benchmark comparison |
| Use case | Single team/org, <50 agents | Multi-org, regulated industries, >50 agents |

### Centralized Model (Single Workspace)

One AMC workspace manages all agents. The workspace owner controls policy, scoring, and evidence. This is the default and simplest model.

```bash
amc fleet init --org "Acme AI Ops"
amc agent add          # asks what it does, its name and its AI; run it once for each agent
amc fleet policy apply --policy-id enterprise-strict --description "Minimum evidence for every agent" --min-integrity 0.8
amc fleet report --window 30d
```

Trust is computed from a single, consistent evidence base. A policy change reaches the agents one after the other, and the command lists the ones it did not reach.

### Decentralized Model (Federation)

Multiple organizations each run their own AMC workspace. They share privacy-safe trust artifacts (benchmarks, certificates, Merkle roots) without exposing raw evidence.

```bash
# Org A
amc federate init --org "Org A"
amc federate peer add --peerId orgB --name "Org B" --pubkey orgB.pub
amc federate export --out orgA-latest.amcfed

# Org B
amc federate import orgA-latest.amcfed
amc bench compare --scope workspace --id workspace --against imported
```

In the decentralized model:
- Each org is sovereign over its own evidence and policy
- Trust between orgs is established through federation peer keys
- Shared artifacts are privacy-safe (no raw evidence, no PII, no secrets)
- Cross-org trust is verified through Merkle proof inclusion, not by trusting the other org's claims

### Hybrid Model

Most real deployments use a hybrid: centralized within an org (fleet mode), decentralized across orgs (federation). AMC supports this natively — fleet and federation are orthogonal features.

---

## 6. The "Blockchain of Trust" — Atomic Trust Units

### What AMC Records

Every trust-relevant event is an atomic unit in the transparency log:

| Event Type | What It Records |
|------------|----------------|
| `EVIDENCE_OBSERVED` | AMC gateway observed an agent action |
| `EVIDENCE_ATTESTED` | Human/notary attested a claim |
| `DELEGATION_ISSUED` | Agent A delegated to Agent B |
| `DELEGATION_COMPLETED` | Delegate returned results + evidence |
| `SCORE_COMPUTED` | Maturity score calculated from evidence |
| `APPROVAL_GRANTED` | Human approved an agent action |
| `APPROVAL_DENIED` | Human denied an agent action |
| `LEASE_ISSUED` | Short-lived access token created |
| `LEASE_REVOKED` | Access token revoked before expiry |

### Hash-Chain Structure

Each entry in the transparency log includes:
- Content hash (SHA-256 of the event payload)
- Previous entry hash (creating the chain)
- Timestamp
- Agent ID
- Event type
- Signature (vault key or notary key)

```
Entry N:   hash(payload_N) + hash(Entry N-1) + sig
Entry N+1: hash(payload_N+1) + hash(Entry N) + sig
```

### Merkle Tree Overlay

The hash chain is indexed by a Merkle tree for efficient inclusion proofs:

```bash
amc transparency merkle prove --entry-hash <hash> --out proof.amcproof
amc transparency merkle verify-proof proof.amcproof --pubkey <recorded-auditor.pub>
```

This allows any party to verify that a specific trust event exists in the log without downloading the entire chain.

### Why This Is Not a Traditional Blockchain

AMC's transparency log is a **signed hash chain with Merkle proofs**, not a distributed consensus blockchain. Key differences:

| Property | AMC Transparency Log | Traditional Blockchain |
|----------|---------------------|----------------------|
| Consensus | Single authority (workspace owner/notary) | Distributed consensus (PoW/PoS) |
| Append-only | Yes | Yes |
| Tamper-evident | Yes (hash chain + signatures) | Yes (hash chain + consensus) |
| Offline-verifiable | Yes (Merkle proofs) | Partial (need chain state) |
| Performance | Thousands of entries/second | Limited by consensus |
| Trust model | Trust the signer (verifiable) | Trust the majority |

AMC chose signed hash chains over distributed consensus because:
1. Agent trust is inherently hierarchical (owner > agent), not peer-to-peer
2. Performance matters — agents produce thousands of events per session
3. Offline verification is critical for edge/cross-device scenarios
4. The signing authority (vault/notary) is already a trusted boundary in AMC's threat model

For deployments that require distributed consensus (e.g., multi-org scenarios where no single party is trusted), AMC's federation model provides cross-org verification through mutual Merkle root exchange — each org verifies the other's chain independently.

---

## Addressing Common Questions

### "What determines policy updates for the entire network?"

The person who runs `amc fleet policy apply` in the workspace. AMC writes the new policy into the record of the fleet and into the `guardrails.yaml` of each agent. The policy has no signature, AMC keeps no earlier version of it, and the agents do not check it. In federated deployments, each org controls its own policy; cross-org policy alignment is voluntary, not enforced.

### "Do chains update together or influence each other?"

Not above self-declared. Agents in different workspaces keep separate append-only ledgers. Inside one workspace, all agents write to the same append-only ledger, rows written for an agent carry that agent's label, and fleet-level scoring reads across agents.

From methodology `2026.12.13-r230`, a diagnostic level above L1 counts only the rows labelled with the agent being scored, outside the workspace `system` session, so rows labelled for Agent A do not raise Agent B's level above self-declared. The rule checks the agent label a row carries; it does not prove that label is true, because a process running as an agent records that agent's label. A delegated child records its rows under its root agent, so they count for the root. Rows that fail the rule can still support L1: for a named agent, rows from the workspace `system` session and audit rows that name no agent; for `default` with no rows of its own, the rows of other agents too, and under that fallback the other agents' rows also still count in its observed share, trust label and caps. Name the agent to score its own evidence.

### "What changes if AMC is centralized vs. decentralized?"

See Section 5 above. The core trust model (evidence-gated, signed, hash-chained) is identical in both modes. What changes is the policy authority (single owner vs. federated peers) and the evidence visibility (full access vs. privacy-safe exports).

### "Can the network revert to a previous state via the AMC blockchain?"

No command returns a fleet to an earlier policy: apply the earlier policy again (see "Network Revert" above). Evidence stays as it is, because the ledger is append-only.
