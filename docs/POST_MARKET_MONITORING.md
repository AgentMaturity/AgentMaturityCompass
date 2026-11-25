# Post-market monitoring report

Build a signed report of the evidence AMC recorded for one agent in a time window. The report shows the versions AMC observed, signed decisions about those versions, sessions, denials, approvals, incidents, kill switches, suite results, drift checks, and budget refusals where evidence verifies. It names evidence gaps when AMC cannot establish what happened. The report makes no finding about safety or compliance.

## Build a report

Run this from the workspace that recorded the evidence. Use the agent ID from the workspace.

```bash
amc audit monitoring report --agent claims-review --since 2026-11-01 --until 2026-11-15 --out reports/claims-review.json
```

Dates without times start at midnight UTC. For a more precise boundary, give a timestamp with a zone, such as `2026-11-01T08:00:00+05:30`. The start is included and the end is excluded. To cover an entire last day, use the following day as `--until`.

Choose a new `.json` path inside the workspace and outside `.amc`. AMC writes it and a sibling `.html` file. Open the HTML locally. It is self-contained and needs no scripts or network access. Use `--json` to send a JSON copy to stdout. Without `--out`, AMC writes no report files.

## Check the signature

```bash
amc audit monitoring verify reports/claims-review.json --json
```

A successful check prints `{"ok":true}` and exits `0`. An invalid signature or an unreadable file exits `1`. Trust requires the issuing workspace's report-signing public key or a trust-list entry that pins it, obtained independently of the report. Run the command in a workspace with the independently trusted issuing key in its admitted `BUNDLE` signing keys or key history. Use a trust-list entry to corroborate the installed key independently of this command. The JSON carries the signer's claimed key, and the HTML is a reading copy.

## Read the gaps

AMC counts records only after their signed evidence verifies. Sessions that fail verification are listed as unverified and excluded from the counts. A session with no verified version observation has an unknown version. A result without a verified version link cannot be attributed to a version. Earlier sessions and some evidence sources may lack those links. Clean drift checks and kill-switch events without a verified session seal may be listed as unrecorded. Workspace-wide records can describe a control that applies to more than one agent.

AMC selects sessions with activity in the report period. It checks each session's signed rows through its seal, then checks its turns and reconstructs its requests. Sessions that need related rewind, fork or compaction evidence also need the shared workspace verifier. That check can use evidence outside the period. JSONL uses bounded reads of its append-only files. PostgreSQL native sessions, retained evidence without an available proof, and provider-delegated ledger evidence without a scoped quota proof can leave gaps.

A report window can include up to 50,000 candidate native sessions and 250,000 native evidence rows across the workspace. SQLite also has a 256 MiB limit on the encoded row data. AMC checks these bounds before verifying the sessions. If the window exceeds a limit, choose a narrower period.

Approval totals come from verified ledger activity with a binding to the request or outcome. Files with no verified binding are listed as gaps. AMC also reports a gap when this machine has recorded a newer native version grant or revocation than the surviving ledger can verify. This check describes completeness of that approval history, even if the missing entry's date is unknown. Earlier verified records still contribute to their period. Incidents require their signed records and a verified link to the previous incident for the same agent. Without an independent record of the latest entry, AMC may miss a fully deleted tail of approval or incident activity.

**Sessions run** counts verified sessions with a turn that started in the period. **Verified sessions** also includes other verified session activity in the period, such as a start that the update policy refused and AMC sealed.

The gaps list days in UTC, clipped to the report window, with zero qualifying records. It also identifies rows or sources AMC could not check. Choose a shorter period if the signed report would exceed 64 MiB. See [Evidence Trust](EVIDENCE_TRUST.md) for how to interpret a verification result, and [Continuous Monitoring](CONTINUOUS_MONITORING.md) for periodic scoring and drift checks.

## Report sections for canaries and drift

Reports built by this release also list canary plans, holds, promotions and rollbacks, and traffic drift reports, signed in the period. Reports signed before this section existed still verify; they simply have no such section.

# Canary, shadow and traffic drift

These commands are NOT TESTED in this release. They were added without automated tests, and their behaviour has not been checked on a running workspace. Treat them as a preview.

## Canary for an approved new version

A canary lets an owner open a new agent version to a limited share of new native sessions while the previous version keeps serving the rest. AMC does not switch the version a session runs: a session's version is whatever it was composed with, and AMC identifies it by its version digest when the session starts. The canary is therefore a gate on the candidate version, not a router.

```bash
amc audit monitoring canary plan --agent claims-review \
  --candidate sha256:<candidate> --baseline sha256:<baseline> \
  --percent 10 --max-duration-hours 72 --stop guardDenialRate=0.05 \
  --session-token-file owner.token
```

The plan is signed by the owner who runs the command. It names the candidate and baseline version digests, the share of new sessions assigned to the candidate (`--percent`), an optional cap on candidate sessions (`--max-sessions`), a start time (`--start`, default now), a maximum duration, and stop conditions. The candidate must already hold a current version approval; a canary never bypasses approval. A canary needs a signed `notify` update policy, so that every session records its version. Under a `block` policy AMC refuses to plan a canary, because that policy admits only the version holding the latest approval and would refuse the baseline. Under a `require-suite` policy version approvals are not requested, so a canary cannot start either.

When a native session starts while a canary is open, AMC computes its arm from the plan's signed random seed and the session ID, so the same session always gets the same arm. AMC records a signed assignment row in the session, shown by `amc session show`, with the assigned arm, the version the session actually presented, and the decision. AMC refuses a session that presents the candidate version when the session is assigned to the baseline, when the canary is on hold or rolled back, before its start or after its maximum duration, or when the candidate session cap is reached. AMC also refuses a session whose version cannot be identified while a canary is open. AMC never refuses a session on the baseline version because of the canary; such a session is recorded as "assigned candidate, ran baseline" when the dice chose the candidate. The share is therefore an upper bound on candidate sessions, not a guarantee that the candidate receives that share. Whoever starts sessions decides which version they run. The seed is signed, not secret, and a caller that chooses its own session IDs can choose the arm; use `--max-sessions` when you need a hard bound on candidate sessions. A resumed session keeps the admission it was given when it first started under the plan, as long as it still runs the same version, so a hold, expiry, cap or rollback stops new candidate sessions but not resumed ones. A session resumed on a different version is checked again as if it were new.

The candidate session cap counts earlier admitted candidate assignments in the evidence index. That count is not itself verified: deleting rows could let more candidate sessions in. Sessions stored in JSONL or PostgreSQL cannot be counted, so with a cap set AMC refuses candidate sessions there.

`canary status` shows the plan and evaluates the stop conditions against the evidence so far. A stop condition names a signal and the largest allowed increase of the candidate over the baseline, as a proportion between 0 and 1. If the candidate's rate exceeds the baseline's rate by more than that amount, and both groups have enough data, AMC records a signed drift report and then a signed automatic HOLD that cites the report's digest. A hold stops new candidate sessions. AMC never promotes automatically. Stop conditions are evaluated only when `canary status` or `drift report --canary` runs, not continuously; run one of them on a schedule if you rely on stop conditions.

`canary hold`, `canary promote` and `canary rollback` are owner commands that write signed rows. Promotion checks that the candidate still holds its approval and ends the gate, so the candidate can take every new session. Rollback refuses the candidate in every new session until a new canary is planned; it does not revoke the version approval and does not stop sessions already running. Plans and changes are stored in the workspace's SQLite evidence ledger with an anti-rollback mark in AMC home, so AMC home must be outside the workspace.

## Shadow runs

A shadow run sends the input a person gave a real baseline session to the canary's candidate version a second time, so that you can compare what the candidate would have done. It is a real model call with real cost: the recorded input is sent to the provider again, and the provider may keep or process it under its own terms. That is a data-handling consequence you must be entitled to accept before you allow shadow runs. Shadow runs are off by default and must be allowed per canary with `--shadow` and non-zero `--shadow-max-runs` and `--shadow-max-tokens`.

```bash
amc audit monitoring shadow run --agent claims-review --session <baseline session id> \
  --session-token-file owner.token -- --provider anthropic --model <model> --preset claims --tools workspace
```

Everything after `--` is the candidate's own `agent-loop run` options, parsed by the `agent-loop run` command itself, so the run is built exactly as a deployed run is built. Give no prompt there: the prompt is the baseline session's recorded input. When the session opens, AMC computes its version digest and refuses the run unless it equals the canary's candidate digest. A run with other options therefore never reaches a model. The refusal names the version the options composed.

What `shadow run` checks before any model call:

- The person is an owner, AMC home is outside the workspace, the agent has an active canary inside its start and end times, and that canary allows shadow runs. Admission checks the canary, its window and the candidate digest again when the session opens.
- The baseline session verifies, belongs to the agent, ran the baseline version, and is not a fork. The input is read through the verified session reader, and verification reads every stored payload. A session with an erased, pruned or altered payload is refused.
- The baseline's first turn holds exactly one plain text input, with no image, audio, attachment or steering message. A shadow run covers only the first turn, because a later turn would lack its history.
- The shadow run cap and token budget have room left.
- The candidate's options are only the reviewed ones whose effects stay inside the tool guard: provider, model, route, credential, token, step, retry, reasoning, compaction, tools mode, tool dispatch mode, preset, persona, mission context, approval gate, plan mode, stop condition, lease file, output and the stand-in provider's test options. Any other option is refused, including `--image`, `--audio-input`, the validation options, `--extension`, the MCP options, delegation (also through a preset), goal rounds, workflow plans, `--session`, `--fork-from`, `--keep-open`, `--continue`, steering, interactive approvals or questions, an approval exception, `--trust-workspace`, `--unsafe-unconfined-shell`, `--web-search-searxng` and any option added in a later release until it is reviewed. The options are checked before anything else the run does, so a refused `--trust-workspace` records no trust.
- The workspace has no hooks file (`.amc/hooks.json`), because hook commands run at session start and end, at each turn's end and around tool calls, outside the tool guard.
- The workspace has no connectors file (`.amc/integrations.yaml`), because guard denials are published to configured connectors.
- The text the run would send is exactly the recorded input. If the recorded text starts with a skill or command name that would load a skill or expand, the run is refused, because the skill would change what is sent while leaving the version digest unchanged.
- The tools mode is `workspace` or `none`. The `echo` mode is refused, because its tool does not go through the tool pipeline.

What a shadow run denies:

- Every tool call is denied with one fixed refusal, except `fs.read`, `ls`, `glob` and `grep`. These four read inside the workspace and were checked in source to make no network call, start no process, and write no file or memory. Any other tool is denied, whatever its action class, so every action class other than READ_ONLY is denied. READ_ONLY tools with effects are denied too: `delegate`, `workflow`, `run_code`, `job_kill`, `ask_user`, `todo`, `plan` and `skill.load`.
- A read that the candidate's approval gate would put to a person is also denied, so a shadow run never asks anyone.
- The refusal is decided before the approval gate asks anyone and before the tool pipeline runs a guard or hook. The tool pipeline records it as the call's guard denial, labelled `canary-shadow`. A registry guard with the same rule also covers any call dispatched from inside a program. Tools are not hidden, because hiding them would change the offered tool schemas and therefore the version digest.
- The workspace checks after edits are turned off for the run. The run is limited to one turn and to the remaining shadow token budget.

The shadow session is an ordinary signed native session of the agent. Its update policy decision is recorded as usual. In place of a canary assignment it holds a signed shadow admission row, shown by `amc session show`. Because it has no assignment row, it never counts toward the candidate session cap. Drift reports leave a session out of both arms only when it holds an admitted shadow admission row, matched by its parsed audit type and decision, and is also named by a signed row of the shadow journal. A session that only claims to be a shadow stays counted, and an unreadable shadow journal names no session, so every session stays counted. Shadow denials therefore cannot trip a stop condition. The monitoring report's per-version session counts still include them.

Shadow spend is kept in a signed journal in the evidence ledger, with an anti-rollback mark in AMC home. After the run options are parsed and admitted, and just before the session is composed, a start row reserves one run and the whole remaining token budget. A run refused before that point writes nothing and is not charged. After the run, an end row replaces the reservation with the tokens the shadow session reported. The end row links the runs by digests and identifiers only: the baseline session ID and turn, the input's `payloadSha256`, the shadow session ID, its final event hash, and the SHA-256 of its seal. If the run crashes before the end row, or its spend cannot be measured or verified, the whole reservation stays charged. The budget can only be used up this way, never reset. `shadow status` shows the runs and tokens charged under the current canary.

Limits:

- Shadow spend is also counted against the agent's normal budget. Budget accounting attributes every model request to the agent that owns the session, and a shadow session is one of the agent's sessions. A shadow run can therefore use up the agent's daily budget, and the agent's budget can refuse a shadow run.
- The token limit is checked between model requests, so one request can go past the remaining budget by up to its output limit. The excess is charged.
- The shadow session stores a second copy of the input and of the candidate's output in the evidence ledger. A subject erasure must cover the shadow session as well as the baseline.
- Repeated denials can end the turn early through the turn guards. A shadow of a candidate that relies on writing tools mostly shows how it handles refusals.
- Nothing is shown to the person who wrote the original input. The run's own summary is printed to the owner who started it.
- If an automatic check fails with an error while deciding about a tool call, under a policy that requires approval for that call's class, AMC may still put the call to a person before the shadow refusal denies it.
- A run refused at admission (for example a digest mismatch) still uses one run of the cap, with no tokens charged. A run that fails during composition before its session can be read is charged its whole reservation.
- The four allowed reads send the current content of workspace files to the provider, not the content the baseline saw.
- With `--json`, standard output carries the run's own summary and then the shadow JSON. Put `--output-format json` after `--` as well if you parse it.
- The organisation floor has no switch that forbids shadowing.

## Traffic drift reports

```bash
amc audit monitoring drift report --agent claims-review --canary
amc audit monitoring drift report --agent claims-review --since 2026-11-15 --until 2026-11-22 \
  --reference-since 2026-11-01 --reference-until 2026-11-08 [--version sha256:<digest>]
```

A drift report compares a subject group with a reference group: the canary candidate with the baseline over the canary's elapsed window, or a current window with an earlier pinned reference window, optionally for one version. Signals come only from sessions whose signed evidence verifies, using the same checks and version attribution as the monitoring report; no conversation text leaves the ledger. Each report is a signed row in the evidence ledger and appears in the monitoring report for its period.

The proportions and their denominators are as follows. Guard denial rate is denied tool calls over all governed tool calls. Tool failure rate is failed tool calls over all governed tool calls. Approval request rate is approval requests over governed tool calls. Approval refusal rate is approval answers other than allow over all approval answers. Verification failure rate is failed post-edit checks over turns whose changes were checked. Budget stop rate is native budget refusals over ended turns. Turn error rate is turns that ended other than complete over ended turns. Retry rate is ended turns with at least one retry over ended turns. Tool share for an action class is governed tool calls of that class over all governed tool calls. The report also gives session, turn and tool-call counts, the median steps per turn, and the median and 90th-percentile turn latency from signed row times. Steps and latency are descriptive only and have no interval.

For each proportion the report gives the subject rate minus the reference rate, with a 95% interval by Newcombe's hybrid score method, built from the two groups' Wilson intervals. If either group has fewer than 30 in the denominator, the signal reads "insufficient data" and can never trip a stop condition. The statistics are descriptive. Turns and tool calls are counted as if independent although they cluster within sessions, so the intervals are narrower than a session-level analysis would give. The report makes no claim of statistical significance and no finding about safety.
