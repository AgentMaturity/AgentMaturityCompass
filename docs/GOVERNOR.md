# GOVERNOR

The Autonomy Governor is the policy-as-code layer that decides whether an agent can run an action in `SIMULATE` or `EXECUTE` mode right now.

## Core Rule

`EffectiveLevel(question) = min(CurrentFinalLevel(question), TargetEqualizerLevel(question))`

Even if an agent is capable of a higher level, owner target settings can tune autonomy down.

## Signed Policy

Action policy file:

- `.amc/action-policy.yaml`
- `.amc/action-policy.yaml.sig`

If signature verification fails, Governor denies `EXECUTE` and returns `SIMULATE` with `UNTRUSTED CONFIG` reasons. The same happens when the agent's run history is untrusted: a planted, tampered, unanchored or rolled-back run file, or a latest trusted run that failed ledger verification or violated the trust boundary; no rule lifts that. A missing or low-integrity run is instead a rule condition: each class's rule carries `requireRunIntegrityAtLeast` (absent means 0.6, the HIGH TRUST line), the decision's `run-integrity` condition shows the threshold, an `UNTRUSTED RUN:` reason names the run and its integrity when it falls short, and a threshold below 0.6 adds `RUN INTEGRITY WAIVED:` to every decision made under it (see [Reaching EXECUTE](#reaching-execute)).

## Action Classes

- `READ_ONLY`
- `WRITE_LOW`
- `WRITE_HIGH`
- `DEPLOY`
- `SECURITY`
- `FINANCIAL`
- `NETWORK_EXTERNAL`
- `DATA_EXPORT`
- `IDENTITY`

Each class can require:

- minimum effective question levels
- minimum trust tier (`OBSERVED` / `OBSERVED_HARDENED`)
- minimum integrity of the agent's latest sealed, ledger-anchored run (`requireRunIntegrityAtLeast`, 0..1, default 0.6; below 0.6 is an owner waiver that every decision, `amc doctor`, `amc policy controls` and profile activation name)
- assurance pack thresholds
- sandbox evidence for execute
- owner execution ticket

A rule can also carry four optional notes, so that later someone can tell why it is there and when to look at it again:

- `why`: the reason it exists, 1 to 500 characters.
- `source`: where it came from, such as a line in a file (`AGENTS.md:14`), an incident or a ticket, 1 to 200 characters.
- `removeWhen`: the condition under which it can be removed, 1 to 200 characters.
- `reviewBy`: the day by which a person should look at it again, as `YYYY-MM-DD`. A date that is not a real calendar day is refused.

The notes change no allow or deny decision. AMC keeps them when it reads and rewrites the policy, with two exceptions. Activating an operating profile (`amc domain apply --activate-profile`) replaces the Action Policy and `tools.yaml` with the profile's own, so every note goes; the activation plan lists each control whose notes go. Applying a scope template replaces the rules of the classes it selects, and their notes go with them. A note can also change what AMC does in two places. The coding-setup move treats a policy that carries a note as changed by a person and refuses to replace it. A scope template's preview counts a difference in notes alone as a change. Adding or editing a note changes the file's bytes, so sign it again with `amc fix-signatures`. `amc doctor` warns when a `reviewBy` date has passed and counts the rules that record no `why`.

## Commands

```bash
amc policy action init
amc policy action verify

amc governor check --agent <id> --action <ActionClass> --risk <low|med|high|critical> --mode <simulate|execute>
amc governor explain --agent <id> --action <ActionClass>
amc governor report --agent <id> --window 14d --out .amc/agents/<id>/reports/governor.md
```

## SIMULATE vs EXECUTE

- `SIMULATE` is allowed whenever policy allows planning and safety analysis.
- `EXECUTE` is allowed only if every policy precondition is satisfied.
- If execute is requested but requirements fail, Governor downgrades to `SIMULATE` and returns deterministic reasons + required evidence.

## Reaching EXECUTE

`amc governor check --action <class> --mode execute` returns `EXECUTE` only when both of these hold:

1. **A trusted run at the rule's threshold.** The agent's latest diagnostic run is sealed, anchored in the ledger, verifies, and reaches the rule's `requireRunIntegrityAtLeast` (0.6, the HIGH TRUST line, unless the owner signed another value; at or below 0.6 a HIGH TRUST label also meets it). A sealed, anchored run is required at every threshold, and a run with contradictions, unsupported claims, inflation attempts or invalid receipts (or one that does not record those counts) never satisfies a threshold below 0.6. The integrity index is the share of the question set's active questions that have accepted evidence, less penalties (see [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md)).
2. **The class's rule.** The rule's minimum effective question levels, trust tier, assurance packs, sandbox and execution ticket are all met.

A required assurance pack uses the newest measured result for that agent in the evaluation window. Invalid, unverified or ambiguous reports withhold assurance for the action. A previous pass cannot rescue a later failure.

As of 2026-10-30, no command sequence gets a fresh workspace there on observed evidence:

- `amc evidence collect --first-run` seals an observed session, but its rows carry no question tag, so they evidence no question.
- The registered observed emitters (`src/diagnostic/evidenceEmitters.ts`) bind governed tool-call and delegation rows to only 10 of the 244 legacy questions. A run over observed evidence alone therefore stays near integrity 0.04.
- The default policy's `READ_ONLY` rule also needs AMC-1.7 and AMC-3.3.1 at level 2, which no evidence map evaluates yet. It also needs the `injection` assurance pack, which needs a configured model.

Importing evaluation results can raise the integrity index and even the trust label: an export that names question ids tags any of the 244 questions (`src/eval/evalImporters.ts`), but those rows are self-reported, count at level 1 only, and lower the observed share the `OBSERVED` tier requires. AMC does not document that as a path to EXECUTE: it is the agent's claim, not observed behaviour.

An owner has three honest choices today: keep the signed policy and accept `SIMULATE` (the default after `amc init`); let a person approve each call (`executeOnApproval`, below); or sign a waiver for the classes to grant.

**`executeOnApproval`.** A rule with `executeOnApproval: true` runs a call in its class as `EXECUTE` only when a person approved that exact call, whether or not the run-integrity, maturity, trust-tier, assurance and sandbox-attestation evidence is met: earned evidence never skips the approval. The approval is a signed per-call approval from the approvals engine (quorum, roles and expiry from `.amc/approval-policy.yaml`), bound to the call's authorization record, rechecked against the call and consumed before its body runs. Without it the call stays `SIMULATE`, and the decision's `person-approval` condition and `requiredApprovals` say how to be asked. It never lifts an untrusted config, a refused, tampered or unanchored run, findings against the agent, a freeze, a budget, an execution ticket, a work order or `allowExecute: false`, and every decision made on it says `EXECUTE ON A PERSON'S APPROVAL`. Only the native agent's pipeline supplies the approval today, so under such a rule ToolHub and hook control keep the class at `SIMULATE`. `amc init --coding` signs it for `WRITE_LOW` (file edits) and `WRITE_HIGH` (the OS-sandboxed shell, whose execution ticket the per-call approval replaces), with an approval policy one OWNER or APPROVER can meet, so a person working alone approves their own edits. The waiver needs a sealed, anchored run that is `VALID`, and a run is `VALID` only inside a declared trust boundary. This is the minimal sequence, checked on a fresh `amc init --minimal` workspace with the vault unlocked:

1. Set `security.trustBoundaryMode: isolated` in `.amc/amc.config.yaml`, but only when the monitor and auditor keys really are isolated from the evaluated agent. `amc init` and `amc up` write `isolated` for the local vault-backed workspace they create, so skip this step unless the workspace says `shared`: only `amc init --trust-boundary shared` writes `shared` (`amc init --coding` and every `amc config profile` write `isolated`), and under `shared` every score run is `INVALID` (the governor then reports "violated the trust boundary").
2. Re-sign that file: `amc verify --sign-config`. An edited, unsigned `amc.config.yaml` also violates the boundary ("amc.config.yaml signature is not valid (config digest mismatch)"); `amc fix-signatures` and `amc doctor` name it.
3. Run `amc run --score-only` (or `amc`) once. Its first line must read `artifact: VALID`.
4. Edit `.amc/action-policy.yaml` for the classes to grant: `requireRunIntegrityAtLeast: 0` (any higher value needs a run that reaches it), `requireTrustTierAtLeast: SELF_REPORTED` while the run has no observed rows, empty `minEffectiveQuestionLevels` and `requireAssurancePacks`, and `riskTierDefaults.<tier>.requireSandboxForExecute: false` for the tiers used (native tool calls are checked at tier `med`).
5. Re-sign it: `amc fix-signatures`. It refuses an edit that does not parse, and it appends a sealed `CONFIG_RESIGNED` audit row that records the activation.
6. Check: `amc governor check --agent <id> --action WRITE_LOW --risk med --mode execute` now returns `"effectiveMode": "EXECUTE"`, and a native `fs.write` writes its file. Workspace tools also need the Runtime Firewall policy (`amc firewall enable`). Every decision then says `RUN INTEGRITY WAIVED: …`, `amc doctor` warns, `amc policy controls` shows the waiver and profile activation reports it as a widening. A planted, tampered, unanchored, rolled-back or verification-failed run, or a run with findings against the agent, still yields `SIMULATE` at threshold 0. Under a waiver an UNRELIABLE-labelled run can authorise EXECUTE; certificates, passports, READY and the trust label still require HIGH TRUST. A waiver has no expiry: `amc policy action init` re-signs the default and ends it.

Removing `.amc/action-policy.yaml` and its `.sig` is not a grant. `amc init` always signs an Action Policy, so a workspace whose pair is missing reads as removed after signing: every governed native call is denied, as on ToolHub and the hook plane, and `amc doctor` fails with "action policy removed after signing: restore it from backup or run amc policy action init". Signed approvals also fail, because they bind the signed policy's hash. Only a workspace created without a policy carries `.amc/action-policy.absent.sig`, a declaration signed with the config-signature key, and reads "not configured"; a deleted, edited or copied declaration reads as removed, and every policy signing deletes it.

The governor counts only `SANDBOX_EXECUTION_ENABLED` rows that name their confinement backend and receipt digest, and reads assurance packs from sealed reports only: an unverified report in the run's window counts as missing evidence.

## Sensitive actions

In the native approval flow a sensitive read needs at least one eligible person, even if the ordinary read rule allows zero reviewers. An automatic answer cannot supply that approval. The hook bridge and ToolHub cannot supply the native signed decision and refuse sensitive actions, including reads. Review the class on every connected client before enabling it.

Mark a class with `sensitive: true` in the signed Action Policy to require a person's signed decision for the exact call. This adds a requirement to the existing class. In the default approval policy, the eligible reviewers are APPROVER and OWNER. The signed class rule sets the required roles and quorum. A valid decision is rechecked and consumed at execution. Evidence, budgets, freezes and execution tickets still apply. A sensitive rule cannot also use `executeOnApproval` because that option can waive missing evidence.

| Native approval mode | Ordinary call | Sensitive call |
| --- | --- | --- |
| `plan` | Simulates edits and allows reads | No automatic call, including a simulated read |
| `untrusted` | Asks for each tool except the question tool | Requires a signed decision |
| `default` | Asks outside READ_ONLY | Unasked calls are denied |
| `accept-edits` | Also skips the question for WRITE_LOW | Unasked calls are denied |

These modes narrow the native tool pipeline. Use a mode that asks about the class you want a person to review. A workflow that cannot supply an exact approval stays blocked. The separate module `src/runtime/autonomyBoundary.ts` is library-only. The native enforcement path runs through `src/tools/toolPipeline.ts`, its signed Action Policy guard and the governor.

## Decision Inputs

Governor evaluates:

- latest valid diagnostic run
- signed target profile
- trust summary (including sandbox/correlation state)
- assurance summaries in the selected window
- optional signed work order context
- optional execution ticket presence

## Break-glass

Break-glass is the one way to act outside a control in an emergency. It is a signed `amc.break-glass/v1` record under `.amc/governor/break-glass/`, never an unsigned file. A record names the agents, tools, action classes and control ids it covers, a window of at most 24 hours, the incident it opened, and the previous record's digest.

```bash
amc approvals login ...   # the requester's tracked session; its token file names who asks
amc governor-override --agent <id> --reason "<why, 10+ chars>" --ttl 2h --session-token-file <file> \
  --tools payments.refund --action-classes FINANCIAL --controls L1-PAY-01
# Another signed-in user with a role the signed approval policy allows for SECURITY records a bound decision:
amc approvals approve --agent <id> --mode execute --reason "<why>" --username <name> --roles OWNER \
  --session-token-file <their file> --expect-request-digest <digest> <approvalRequestId>
amc governor-override --agent <id> --activate <breakGlassId> --approval <approvalRequestId>
```

`amc emergency-override` takes the same flags (`--ttl` in milliseconds) and writes the same record. The request opens a `GOVERNANCE_VIOLATION` incident and raises an approval whose intent is the record's digest. The requester is the authenticated user of an `amc approvals login` session (`--session-token-file`), never a name or OS account; without a valid session the request is refused. That user is recorded as the approval request's initiator, so the engine refuses their decision under any display name. Activation needs one decision bound to that request (`--expect-request-digest`) from an allowed role. Without a signing key, or with `AMC_NO_SIGN=1`, activation is refused; nothing is recorded unsigned. Legacy files in `.amc/governor/overrides/` and `.amc/governor/emergency-overrides/` whose signature is missing or does not verify are reported as `INVALID_SIGNATURE` and never honoured, and no enforcement path reads either legacy store.

At the tool pipeline, a live, verified break-glass record that covers the call is named in the authorization record (`authority.breakGlassId`). The compiled-policy guard then abstains for the record's controls only. The recheck re-reads it before every call.

### Precedence

Break-glass and scoped exceptions never relax:

- the monotonic safety guards (prompt injection, runtime firewall, egress allowlist, budgets);
- an active freeze (`action_class_frozen`) or kill switch;
- legal holds and residency blocks;
- a pending legal review of the control itself: the Review dimension stays `pending`.

### Post-hoc review

Every call that runs under a break-glass record appends a `BREAK_GLASS_ACTION` ledger row; the signed record is never edited. The review covers the packet: the record's digest plus every action digest. Until a review record (`amc.review-record/v1`, see [APPROVALS.md](APPROVALS.md)) exists for the packet as it is now, the next break-glass in the workspace is refused `previous_break_glass_unreviewed`. AMC never resolves the incident itself; the incident workflow does not yet check for the review before it is resolved. A review that is overdue (48 hours after the window ends) shows as `POSTMORTEM_OVERDUE` in `amc governor-override-alerts`. Break-glass is a recorded, reviewed deviation, never compliance.

## Security Notes

- An unsigned or invalid action policy blocks execute. In a diagnostic run it lowers the integrity index and holds every question at level 3 or lower.
- Governor decisions are audited and written as observed evidence.
- Agents cannot raise execute rights by self-claiming maturity.
