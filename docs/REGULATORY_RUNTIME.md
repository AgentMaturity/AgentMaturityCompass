# Regulatory Runtime

P2-26 adds a regulatory runtime to AMC, in four stacked slices: live incident
clocks, a signed kill switch, change envelopes, and retention per regime with
a provider exit drill. Every regulatory duration, retention minimum and
mapping here is agent-drafted and **experimental** until the D-08 experts
approve it. AMC is designed to support the duties these instruments describe;
it claims no conformity with DORA, the CRA, SEC Rule 17a-4, the EU AI Act,
CERT-In directions or FDA PCCP guidance. AMC drafts notices; people file them.

## Slice A: incident clocks

### When clocks start

`startIncidentClocks({ workspace, db, incidentId, nowTs })` runs when an
incident opens: from `amc incident create`, from `POST /api/v1/incidents`, and
from the ledger's detectors. It records one signed row in
`incident_clock_runs` (ledger migration 15, append-only by trigger) with the
active compiled plan's digest and one decision per candidate clock. A later
plan never rewrites what applied when the incident opened.

Candidates are `clocksForStation` for the plan's stations. Facts come from the
deployment profile the plan pins, read only when the signed residency
registry names it and its canonical digest is the plan's `profile.sha256`.
Without that pin, jurisdictions and entity types are unknown.

| Fact | Outcome |
|---|---|
| The clock's jurisdiction is declared absent | No clock |
| The clock's entity type (for example `eu_financial_entity` for DORA) is declared absent | No clock |
| Jurisdiction or entity type unknown | `NEEDS_CLASSIFICATION` |
| The trigger is AWARENESS-derived, so the condition depends on the incident | `NEEDS_CLASSIFICATION` |
| The trigger is a determination a person records (for example `CLASSIFICATION_MAJOR`, `INCIDENT_DETERMINATION`) | `APPLICABLE`, `NOT_STARTED` until that trigger is recorded |

A US-wide declaration cannot decide a state clock: `US` alone leaves
`US-NY` clocks `NEEDS_CLASSIFICATION`. No active plan gives a
`not_evaluated` run, which the operator inbox lists.

`NEEDS_CLASSIFICATION` is never dropped and never treated as applicable. It
shows the deadline it would have, and a person resolves it with a signed
`REPORT_REQUIRED` or `NO_REPORT_REQUIRED` oversight record naming the clock
(`amc incident oversight`). An oversight chain that fails verification
classifies nothing.

AWARENESS is the incident's ledger creation time. Every later trigger is a
signed P1-17 clock event that a person records (`amc incident clocks
--trigger`); a trigger before the incident's creation is refused.

### Detectors

The ledger calls `runLedgerDetectors` after each audit row commits.
`autoDetectAndAssemble` opens one incident per trigger id among open
incidents for drift regressions, assurance failures, freezes, budget
overruns, P1-03 `outcome_unknown` actions (`ACTION_STATE`), P2-01 blocked
residency routes (`RESIDENCY_ROUTE_BLOCKED`) and P2-24 break-glass use
(`BREAK_GLASS_ACTION`).

If a detector fails, AMC keeps the triggering evidence, warns the process
and records an `INCIDENT_DETECTOR_FAILED` audit in its own session. The
audit names the agent and triggering event. The exception text stays out
of both the warning and the audit. If AMC cannot write the audit either,
the warning says so. In that case, preserve the warning and investigate
the triggering event directly.

`amc doctor` reports the latest unresolved failure in the workspace's
signed SQLite ledger. Check whether the incident and its clocks were
recorded. Investigate and correct the cause before closing the incident.
Use the **failure audit ID** from the doctor report for the link.

```sh
amc incident list --agent <agent-id>
amc incident create --agent <agent-id> --severity high --title "Review missed detection"
amc incident link <incident-id> --evidence <failure-audit-id>
amc incident show <incident-id> --clocks
amc incident close <incident-id> --resolution "<what you checked and fixed>"
amc doctor
```

Use an existing open incident for the same agent when appropriate and
skip the creation step. Doctor checks the workspace signatures on the
incident, the explicit link and the subsequent resolution. It reports
`INFO` once every recorded failure has a resolution. These records show
what the workspace signed. They do not establish who made the decision,
replay the missed event or prove the detector works again. The separate
unsigned store used by `AMC_NO_SIGN=1` is outside this check.

### Notice drafts

`buildNoticeDraft({ incident, clock, evidence })` writes JSON and markdown:
the deadline, the recipients from the clock's `notify`, a checklist from its
`requiredContent`, the evidence packet's missing items and the banner
"Draft for human review. AMC does not file notices." Nothing is sent.

Surfaces: `amc incident show <id> --clocks [--packet <dir>]`,
`GET /api/v1/incidents/:id/clocks` without `station`, and the operator inbox
(`NEEDS_CLASSIFICATION` as `not_evaluated`; `DUE_SOON` and `OVERDUE` as
`review_pending`, each with its due time).

The CRA clock `eu-cra-early-warning-24h` was already in the table; it stays
`verified: false` with its recorded reason.

### Not in slice A

There is no Studio incident view to add a clocks panel to; the API route
serves the clocks for one when it lands. The provider-outage detector lands
with slice D.

## Slice B: kill switch

`src/runtime/killSwitch.ts` holds the signed `KillSwitchRecord`
(`killId`, `scope`, `mode`, `reason`, `incidentId`, `issuedBy`, `issuedTs`,
`signature`). Operation is in [the runbook](runbooks/kill-switch.md).

| Boundary | Check | Refusal |
|---|---|---|
| Tool pipeline, authorization stage (every class) | `killSwitchDenial` | `kill_switch_active`, `TOOL_CALL_DENIED` row |
| P1-02 recheck (journaled calls) | `recheckAuthorization` | `recheck_failed:kill_switch_active` receipt |
| Toolhub | `activeFreezeStatus` (the incident-freeze path) | `EXECUTE_FROZEN_ACTIVE` |
| Gateway, before model calls | lease verification, once the lease verifies | 403, `KILL_SWITCH_DENIED` (an unleased request gets its 401) |
| Gateway HTTP proxy and CONNECT | lease verification, once the lease verifies; host mapped to a configured upstream | 403, `KILL_SWITCH_DENIED` |
| `checkEgress` (native provider calls, MCP over HTTP, bridge, network tools) | `assertEgressNotKilled` | `KillSwitchDenied` |

- Attacker-writable workspace state cannot block activation: each kill and
  release is its own new file, so activation never reads, locks or rewrites
  an existing one. A record that cannot be read or verified counts as an
  active `stop_all` and raises an alert.
- Deleting the workspace copy lifts nothing while the mirror under the
  control checkpoint root (outside the workspace) holds the record. With the
  checkpoint root inside the workspace there is no mirror; AMC already
  refuses compiled plans in that configuration.
- Proxy egress to a host that is a configured upstream's is a model call to
  that provider; any other host is `NETWORK_EXTERNAL`, and while a provider
  kill is active a host that maps to no upstream is refused (fail closed).
  At `checkEgress`, AMC's own traffic is exempt: `agentId` `system` and the
  `callback` and `storage` channels. A native provider call names its
  provider; a provider call that names none is refused while a provider kill
  is active. Traffic of a shell command already dispatched (the native shell's
  own egress proxy) is not interrupted.
- Lifting needs a signed release by an OWNER naming the kill's incident.
  Break-glass is weighed after the kill check and never overrides it.
- An agent-scoped `stop_all` kill also suspends that agent in P2-23 lifecycle
  (`suspendAgent`, reason `incident`), after the kill is published; a failure
  there is alerted (`KILL_SWITCH_SUSPEND_FAILED`) and never undoes the kill.
  The release does not resume the agent and a lifecycle resume does not lift
  the kill: returning it to service takes both. Other kills suspend nothing:
  `stop_new_effects` keeps reads for reconciliation, which a suspension would
  refuse, and workspace, tool-class and provider kills name no agent. An
  ungoverned agent is not enrolled. A call refused by both is refused once,
  as `kill_switch_active`.
- `GET /api/v1/runtime/kill-switch` serves the status; the Studio banner
  (pages with the unified banner) shows an active switch in red.
- `scripts/drills/kill-switch-drill.mjs` writes the signed `amc.drill/1`
  receipt. The kind-cluster rehearsal of the manual fallback is pending.
- `KILL_SWITCH_ACTIVATED` opens an incident through the slice A detectors.

## Slice C: change envelopes

`src/runtime/changeEnvelope.ts` pins an agent's model, prompt, tool, policy
and corpus versions and pre-declares the changes allowed, each with the tests
that must pass first, in the style of a predetermined change control plan.
AMC claims no FDA or other conformity for it.

An envelope is a P2-24 bound record (kind `change-envelope`):
`requestChangeEnvelope` writes the draft under
`.amc/runtime/envelopes/pending/` and raises its approval;
`activateChangeEnvelope` signs it once the approval's quorum is met, the
requester's own decision never counting. `approvalId` is that approval.

| Rule | Admits |
|---|---|
| `pinned` | No change |
| `digest_in_set` | A live value (prompt, tool, policy or corpus digest, or `provider/model@version`) in `values` |
| `provider_version_in_set` | The same provider and model at a provider-reported version in `values` |

At native session open (`composeAgentSession` and the kernel runner),
`admitSessionAtOpen` runs P2-23's `admitNativeSession` with the envelopes as
its `ChangeEnvelopeLookup`, then `checkChangeEnvelopeAtOpen` compares the live
manifest with the agent's newest envelope. The envelope is read and its test
evidence weighed once per open, and both steps see the same manifest:

- Identical to the baseline: allowed.
- Every change admitted, with a passing result for each required test:
  allowed, citing the envelope (`CHANGE_ENVELOPE_APPLIED`). A result counts
  only when `recordEnvelopeTestResult` recorded it: attributed to the
  authenticated session user (refused for the envelope's requester or the
  agent), bound to the envelope id, its approval's request digest and the
  digest of the exact manifest tested, and signed with the artifact-seal key
  through the P2-08 async signer. Other ledger rows, unsigned or
  unverifiable rows, and rows that only mention the type are ignored.
- Anything else (a change outside it, missing or failing test evidence, an
  expired envelope, an envelope file that fails verification): in a
  regulated workspace (an active compiled plan, or a plan that cannot be
  read) the session is refused before its first turn (the manifest digests
  the composed tool surface, so the session row is opened and then closed);
  elsewhere it is a warning. Both record `AGENT_REASSESSMENT_REQUIRED`, which
  opens an incident. For an agent P2-23 governs, the same decision is also a
  lifecycle reassessment (`LIFECYCLE_REASSESSMENT`, `invalidated_by`, open,
  citing the envelope), once per manifest, envelope and approval, and a block
  suspends the agent (`reassessment_required`) so only an OWNER's resume lets
  it run again. An ungoverned agent is not enrolled in lifecycle.
- P2-23's own trigger (a change from the manifest the agent's approval bound
  that invalidates a mandatory control) counts the change as covered when the
  live manifest is the envelope's approved baseline or every change is inside
  it with passing tests; the reassessment then passes and cites the envelope.
- No envelope at all: nothing is compared.

The live manifest is P2-23's `AgentVersionManifest`, built once by
`nativeSessionManifest` (`src/lifecycle/versionManifest.ts`) from what the
session resolves, never the caller's pins: the tool digest covers the tool
mode, the verified signed `tools.yaml`, the schemas the composed seam offers
and every additional capability as declared (a tools config that does not
verify, or a seam that cannot list its schemas, gives no digest, which always
counts as changed), and the policy and plan digests are the active compiled
plan's (a plan that cannot be read refuses the session). An envelope pins
model, prompt, tool, policy (plan and policy digest together) and corpus; a
deployment change (deployment id, harness version, composition) is P2-23's
bound-manifest trigger, not an envelope's. A baseline must name the
envelope's agent.

A model with no provider-reported version is `unpinned`, a claim downgrade.
No provider reports a version before the first response, so a native session
is always unpinned at open (Not verified per provider: Gemini reports
`modelVersion` mid-stream; the others were not checked).


## Slice D: retention per regime and provider exit

### Retention floors

`src/ops/retention/regimeRetention.ts` builds `RegimeRetentionRule`s
(`regimeId`, `registerRef`, `minimumDays`, `maximumDays`, `appliesTo`,
`wormRequired`, `residency`, `verified: false`) from the active compiled
plan's applicable requirements:

| Rule | When | Floor |
|---|---|---|
| `eu-ai-act-art-26-6-deployer-logs` | L0-LOG-03 (logging and retention) with citation `eu-ai-act-art-26-6` in scope | logs, 183 days |
| `in-cert-in-logs-180d` | a requirement pulled in by `jurisdiction:IN` | logs, 180 days, residency IN (no register row yet) |
| `us-sec-17a-4-records` | a citation key starting `sec-17a-4` in scope (none in the catalog yet) | receipts, 2,190 days, WORM |

The effective minimum per record class is the largest applicable one.
Signing an ops policy (`amc ops` sign paths) and running retention (not a
dry run) are refused with `REGIME_RETENTION_REFUSED`, naming each knob and
regime, when `retention.prunePayloadsAfterDays`,
`retention.pruneGuardEventsAfterDays`, `retention.keepArchiveSegmentsDays` or
`maintenance.rotateLogsDays` would delete a class sooner than its floor. The
maintenance CLIs (`rotate-logs`, `prune-cache`) refuse under such a policy, and
log rotation itself never deletes a log younger than the logs floor, by age
or by size. The console and transform snapshot caches are UI caches, not
records, so no floor binds them. A plan
that cannot be read refuses too. Conflicting maximums are listed for a
reviewer. A rule that needs WORM leaves its control `not_evaluated` until a
WORM export target is configured (P2-09 has no configured-target registry
yet). Initialising the default ops policy is not refused; running or
re-signing it under a plan with floors is. Residency is named, and enforced
by P2-01's residency registry, not here.

### Provider exit

See [the provider-exit runbook](runbooks/provider-exit.md). The drill writes a
signed `amc.drill/1` receipt. The provider-outage detector (bursts in
`amc_gateway_failures_total`) is not built: nothing records that metric yet,
and the gateway has no line budget left for the call.
