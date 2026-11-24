# Agent lifecycle, reassessment and retirement

A governed agent has one of five lifecycle states: `proposed`, `approved`, `active`, `suspended` or `retired`.
AMC records every move as a signed ledger audit row (`LIFECYCLE_TRANSITION`) and keeps a materialized
`agent_lifecycle_state` table that admission reads. The table can be rebuilt from the rows alone. A signed row
proves AMC recorded the move unchanged; it is not proof that the agent is fit to run. This is evidence of
conformity planning, never a compliance claim.

The older stage commands (`amc lifecycle status`, `amc lifecycle advance`) keep working. Their stage trail is the
caller's word (controls, actor and note are typed in, and the file is unsigned), so every result they return is
labelled `claimKind: "self_reported"`. They do not change governed state.

## States and transitions

| From | To | Needs |
| --- | --- | --- |
| no record | proposed | an OWNER |
| proposed | approved | an OWNER and a bound approval |
| approved | active | an OWNER; the active plan must still be the one approved |
| active | suspended | an OWNER, a reassessment trigger, or a kill switch (P2-26) |
| suspended | active | an OWNER and a bound approval |
| any state except retired | retired | an OWNER (see Retirement) |
| active, migrated, no approval | active | an OWNER and a bound approval |

A retired agent is final. Each row carries `{ agentId, from, to, reason, manifestDigest, planDigest, approvalId, actor }`.

- **Actor.** The actor is the signed-in user of an `amc approvals login` token (CLI `--session-token-file`) or the
  Studio sign-in, resolved live in the signed `users.yaml`. No flag or request body names the actor. An automatic
  suspension names AMC itself (`via: "amc"`).
- **Time.** Every time is AMC's clock at the write. A caller cannot supply a timestamp.
- **Bound approvals.** A move that needs one raises a P2-24 approval (SECURITY class, the policy's quorum) for
  exactly `{ agentId, to, manifestDigest, planDigest }`. The plan digest is the active plan's digest, or `none`
  when no plan is active. Only decisions bound to the request digest count. The requester's own decision never
  counts, and the approval is spent by the move. An approval bound to one manifest cannot approve another.

## The version manifest

`src/lifecycle/versionManifest.ts` pins what an agent runs:

```ts
type ChangeKind = "model" | "prompt" | "tool" | "policy" | "deployment" | "corpus";
interface AgentVersionManifest {
  v: 1; agentId: string; deploymentId: string;
  model: { providerId: string; model: string; providerReportedVersion: string | null };
  systemPromptSha256: string; toolsDigest: string | null; policyDigest: string;
  compiledPlanDigest: string; harnessVersion: string; compositionDigest: string;
  corpusDigests: string[];
}
manifestDigest(m)          // "sha256:" + sha256(canonicalize(m))
diffManifests(bound, now)  // the ChangeKinds that moved
```

A null, empty or missing component in the current manifest counts as changed (fail closed). The exception is
`providerReportedVersion`: providers often serve several versions behind one model name, and no provider reports a
version to the native runtime yet, so the model is reported as unpinned (`unpinned: ["model"]` on a reassessment)
rather than suspending every session. The native runtime pins no corpus yet, so `corpusDigests` is empty.

At each native session open AMC builds the manifest from what the session resolved, never from a caller's declared
pins:

- the route's provider and model, and the system prompt;
- `toolsDigest`: the tool schemas the composed tool surface offers the model (so added capabilities and the tool mode
  count), together with the verified signed tools config. A surface that cannot list its tools, for example a declared
  tools pin that no longer matches, or a config that does not verify, gives `null`, which counts as changed;
- `policyDigest` and `compiledPlanDigest`: from the verified active plan (`none` without one);
- the session's harness version and composition digest, as its open row records them.

The triggers run after the tools are composed and before the first turn. For a governed agent AMC records the manifest
when it changed (`LIFECYCLE_MANIFEST_OBSERVED`). An approval binds the observed manifest by default, or a
manifest file (`--manifest <file>`, API `manifest`).

## Workspace update policy

A native session checks the signed workspace update policy before its first turn. Sub-agent sessions use the parent session's version and pass the same admission check. AMC compares the manifest digest from the resolved run with an exact approval or suite result. Skill, hook and MCP configuration are tracked by the broader harness record. If such a change alters a manifest part such as the offered tool schemas, that part changes the version digest. The update decision links the session's harness digest when available. Use `amc harness diff <approved-session> <candidate-session>` to see changes in those components. Existing lifecycle and runtime controls still apply.

An owner can write a policy in the workspace, then sign and install it with a token from `amc approvals login`. For example, save this file as `update-policy.yaml`.

```yaml
schema: amc.a4-update-policy/v2
channel: stable
versionPin: null
approvalRequired: true
windows: null
autoRollbackOn: []
enforcement: block
```

```bash
amc lifecycle update-policy --file update-policy.yaml --session-token-file owner.token
amc lifecycle update-status --agent a1 --json
```

Choose one enforcement outcome.

| Outcome | What AMC does at session start |
| --- | --- |
| `block` | Refuses until this exact version has a current signed grant. |
| `require-suite` | Refuses until the named suite has a verified passing result for this exact version. Available when the suite runs with the deployed agent's composition. |
| `notify` | Starts the session and records a signed notice if AMC finds no current approval for this version. |

With `require-suite`, add `suite` with these fields.

- `id` names the suite.
- `sha256` is the `suiteSha256` from the results JSON. It pins the suite YAML.
- `result` is the workspace-relative results JSON path.
- `resultSha256` is the digest of the exact results bytes printed by the suite run. It also pins the recorded fixture digests.

Collect the result while a signed `notify` policy is in effect.

```bash
amc eval suite run suite.yaml --agent a1 --provider "$provider" --model "$model" --out results.json
```

Set `provider` and `model` to the deployed route, select the deployed tool mode in the suite, and give each task the deployed `systemPrompt` when qualifying a single version. The eval default prompt includes the attempt's temporary path. All attempts must pass, and each sealed attempt must record exactly the version the deployed native session will use. An eval-only composition, including a different route, system prompt or set of offered tools, cannot qualify the deployed version. If the eval runner cannot reproduce the deployment's composition, its results cannot authorize it. Check the trial version digests before installing `require-suite`.

To request human approval, start the version you want to run. A sealed start attempt can supply the signed version observation, including an attempt the policy refused. Name the exact digest or session ID when raising the request. If a resumed session recorded more than one version, use the digest.

```bash
amc lifecycle update-status --agent a1 --request <version-digest-or-session-id> --session-token-file owner.token --json
amc approvals show --agent a1 <approval-id>
```

The signed request shows the candidate digest, its observation session and time, and the changed parts since the last approved version, if one exists. When both harness records verify, it also shows the harness diff. The `SECURITY` approval rule names the required reviewers. Each uses their own token with `amc approvals approve --mode execute` and the request's `--expect-request-digest` before the request expires. Once quorum grants the version, the grant survives request expiry. It stays current until a different version is granted, the installed policy changes, or an owner revokes it with `amc lifecycle update-status --agent a1 --revoke --session-token-file owner.token`. Start the same version again after quorum grants it. See [Approvals](APPROVALS.md) for the reviewer options.

AMC reads `.amc/update-policy.yaml` and `.amc/update-policy.yaml.sig` and checks them against the latest signed install record. When an owner installs, changes or removes a policy, AMC also records the revision in `state/high-water.json` under AMC home. Set `AMC_HOME` outside the workspace when overriding the default. If the local record shows an installed policy, AMC refuses admission when files are missing or the ledger has no signed install at least as recent as the local record. Mismatched policy bytes and earlier signed pairs also cause refusal.

Restore the latest signed ledger and matching policy files from a trusted backup. For an intentional removal, run `amc lifecycle update-policy --remove --session-token-file owner.token`. An owner can sign the removal after ledger loss if the workspace signing keys and owner authentication records survive. If the entire `.amc` directory was lost, restore that authority from a trusted backup first.

The machine-local record is tied to the workspace path. After a move to a new path or machine, the surviving signed ledger governs until an owner records a policy change at the new location. For policies installed before this check was added, an owner can reinstall the YAML to start recording revisions locally.

AMC also records each agent's latest native version grant or revocation in AMC home. If the surviving ledger cannot verify that revision or a later one, admission refuses. Restore the signed ledger, have a person approve the exact version again through the review flow, or have an owner record a revocation. On a path or machine without a local approval record, the surviving signed ledger governs.

A v1 `A4_PACKAGE` policy has no enforcement on its own. An owner can adopt it through `update-policy --file` with its matching `<file>.sig`. AMC converts it to v2, re-signs it as a workspace policy and records the install. In v2, `enforcement` selects the outcome. Channel, pin, windows and rollback fields are recorded descriptions.

To upgrade an existing signed v2 pair, install its YAML explicitly with `update-policy --file` to record its policy revision. Request fresh grants under that revision for versions previously approved through a lifecycle transition or an earlier update request.

A process running as the same user outside the sandbox can rewrite both `.amc` and AMC home. A proposed organisation-floor field such as `floor.updates.requirePolicy: true` would require a verified active policy before admitting any session. Local owners would remain subject to that requirement.

`amc lifecycle update-status` reports the latest verified observation, its session and time. Observe another start attempt to assess a changed configuration. `amc session show` displays decision rows with their signatures marked unchecked. `amc agent-loop verify` shows decisions after verification. To review a period across sessions, see the [Post-market monitoring report](POST_MARKET_MONITORING.md).

Scoped update decision verification is available for SQLite and JSONL workspaces. PostgreSQL version observations are unavailable through this reader.

## Reassessment triggers

Triggers run at native session open, before the first turn. The scheduled trigger also runs at the authorization
stage.

- **invalidated_by.** AMC diffs the current manifest against the one the active approval bound. Each change kind maps
  to the catalog trigger (`model` to `model_version`, and so on). The active plan's applicable controls whose
  `invalidatedBy` names a trigger are invalidated. If any of them is mandatory, the agent is suspended with reason
  `reassessment_required`, unless a P2-26 change envelope covers the change. A covered change, or one that
  invalidates no mandatory control, is recorded as `passed` and the agent stays active.
- **scheduled.** An approval carries `reviewDueTs` from the plan's manual-duty cadences: the shortest periodic cadence
  (daily, weekly, monthly, quarterly or annually) of a mandatory control. Once past, the agent is suspended with
  `review_expired`. When only optional controls set a cadence, the review is advisory, and AMC records an open
  warning instead. Event-driven cadences ("on every release") set no date.
- **manual and incident.** An OWNER suspends with `amc lifecycle transition --to suspended`. P2-26's kill switch
  calls `suspendAgent(workspace, { agentId, reason: "incident" })` for an agent-scoped `stop_all` kill of a governed,
  active agent. The kill's release does not resume the agent, and resuming it does not lift the kill.
- **change envelope.** A session whose manifest falls outside the agent's P2-26 change envelope records an open
  `invalidated_by` reassessment citing the envelope; in a regulated workspace the session is refused and the agent is
  suspended with `reassessment_required` (see docs/REGULATORY_RUNTIME.md).

A reassessment is a ledger row (`LIFECYCLE_REASSESSMENT`) shaped
`{ reassessmentId, agentId, trigger, changed, invalidatedControls, requiredTests, status, createdTs, closedTs }`.
`status` is `open`, `passed` or `failed`, and `requiredTests` come from the plan's evidence plan. Resuming an agent
closes its open reassessments as `passed`. Retiring it closes them as `failed`. `lifecycleInvalidations()` returns each
change as `{ trigger, at, ref }`, the input P1-11's evidence admission takes to mark evidence recorded before the change
as invalidated.

## Admission

Every call reads the agent's row: calls bound at P1-02's authorization stage, and the tool pipeline's and ToolHub's
unbound reads and low-impact writes. Who is held depends on the state:

- A **suspended** or **retired** agent is denied every action class, reads included, in every workspace, whether or not
  the plan enforces lifecycle. A suspension or retirement is a deliberate act by a person or an incident.
- An agent **not yet active** (proposed, approved, or migrated without approval) is denied consequential actions only.
  These are every class except `READ_ONLY` and `WRITE_LOW`. Its reads follow the plan's visible-tool allowlist.

A denial carries the message `agent {id} is {state} ({reason})` and is the call's receipt (`agent_not_active`; ToolHub
audits it as `AGENT_NOT_ACTIVE`). A row that does not match the agent's newest signed lifecycle row refuses. The
scheduled-review check runs on every call.

For an agent not yet active, admission enforces only when the active plan carries `L0-CHG-01` (Pinned versions). AMC reads that from the
workspace's verified active plan on every decision, never from a caller's context. The tool pipeline, ToolHub's
dispatch and provider hook decisions therefore decide alike. If the agent could be held and the active
plan cannot be read or verified, the call is denied (fail closed). Without an enforcing plan, admission is advisory:
the call runs and AMC writes a `LIFECYCLE_ADMISSION_WARNING` row. This advisory mode applies only to agents not yet
active; it never applies to a suspended or retired agent.

A retired agent opens no native session. A suspended agent can still open one, but every tool call it makes is denied
while it stays suspended.

## Retirement

`amc lifecycle transition --to retired` (or the API) runs these steps in order:

1. It refuses while the agent has open `outcome_unknown` receipts, unless an OWNER records an acceptance note
   (`--accept-outcome-unknown <note>`).
2. It revokes every lease of the agent with one signed revocation-list row, `agent:<id>`, which `verifyLeaseToken`
   honours.
3. It rotates the agent's static Studio token to an unscoped one that nobody holds.
4. It cancels the agent's pending approvals.
5. It writes the final transition row, naming the ledger head hash, the retention segment ids and the agent's bundle
   ids.

Retirement never deletes evidence. Deletion after the retention period goes through P2-01's executor.
Revoking P2-25 delegation chains waits for P2-25.

## Migration

Existing agents have no lifecycle row. They read as `active`, reason `legacy_migration`, claim kind `self_reported`,
with nothing bound, so nothing stops running. `migrateLegacyAgents()` records that state as signed rows. Under an
enforcing plan, a migrated agent needs a bound approval (`--to active` with `--approval`) before its next
consequential action. An agent that was never migrated is not held, even under an enforcing plan: every activated
plan carries Layer 0, so holding it would stop every existing regulated workspace on upgrade. Migrating is the
operator's opt-in. Whether unmigrated agents should be held instead is an open decision.

## Surfaces

- `GET /api/v1/lifecycle/agents/{id}` returns the state, the transitions and the reassessments. Every human role can
  read it.
- `POST /api/v1/lifecycle/agents/{id}/transition` is OWNER only. Its body is
  `{ to, approvalId?, requestApproval?, manifest?, note?, acceptOutcomeUnknown? }`.
- `amc lifecycle transition --to <state> --session-token-file <file> [--request-approval | --approval <id>]` and
  `amc lifecycle reassessments` both print JSON.
- The Studio agent page shows a lifecycle panel (`agent?agent=<id>`).

A move that needs an approval runs in two steps:

```bash
amc lifecycle transition --agent a1 --to approved --request-approval --session-token-file owner.token
# approvers other than you decide it, bound to the printed digest (amc approvals approve ... --expect-request-digest <digest>)
amc lifecycle transition --agent a1 --to approved --approval apprreq_... --session-token-file owner.token
amc lifecycle transition --agent a1 --to active --session-token-file owner.token
```
