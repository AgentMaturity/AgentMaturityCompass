# Native signed schedules

Run `amc help native-schedule` for instructions or `amc native-schedule list` to inspect
the current workspace. The group also appears in `amc --help --all` and `amc commands`.

`amc native-schedule` manages the existing native goal scheduler. It is distinct
from assessment `amc loop schedule` and prompt/assurance scheduling. Registration,
imports, `list` and `inspect-file` start no timers or jobs. Existing goals stay with the
foreground runner. The optional Studio preview below only runs definitions with a signed `dispatch` section.

On 14 December 2026 the Studio runner completed two local six-hour tests. One
[scheduled workflow](checks/workflow-six-hours.json) produced 25 sealed sessions.
A [single task](checks/workflow-six-hour-task.json) released its worker, waited
six hours, then completed its second turn with a new worker in the same session.
Both used a scripted model on macOS arm64 with Node 22.23.1 and no connected client.
The records show when work ran and how it closed. No objective was supplied, so
task correctness remains `NOT_CHECKABLE`. These checks cover the two builds identified
in the reports. Validate your provider, operating system and deployment separately.

Do not treat the commands below as instructions to activate an existing production
workspace without its normal operator, signing, approval and deployment gates.

## Try one background workflow in Studio

Use a fresh local SQLite workspace with a signed owner, an independently saved monitor fingerprint and a confined worker. Read [the recovery notes](adr/024-durable-execution-on-the-ledger.md) before opening a workspace with this build. Studio starts a signed timer plan by itself while it runs. Keep Studio running. You can close the browser. `AMC_DETACHED_TASKS=1` is a separate switch: it adds the box **Keep working after I leave** to a chat, and work that an `event` starts needs it too.

The page **Schedules** does the same without a terminal. [Helpers and schedules](HELPERS.md#ask-an-ai-at-set-times) explains it. Studio starts no plan while the monitor key of the workspace is not pinned (**Confirm the key** on the page, or `amc trust pin-monitor`), while commands run without a fence, without signatures, or in a workspace that keeps one record at a time. The kill switch, a freeze of the agent and the limits of the day and the minute stop plans as they stop chats. A limit that is used up lets the plan wait; it does not count as a failed run.

For a first check, use the built-in scripted answer. It needs no subscription. Review the definition and the task record yourself. A signed record tells you what ran. It cannot establish that an answer is right.

1. Run `amc native-schedule list` in the workspace. Find your account under `eligibleOwners` and copy its `userId`. Keep the returned `configDigest` for the save.
2. Save this as `inventory.json`. Enter your ID and replace the sample expiry with a future Unix time in milliseconds. The example starts disabled. Choose `timer` for a periodic check or `event` to wait for a signal.

```json
{
  "id": "sample-inventory",
  "goal": "Name the two fictional items, grapes and lemons. Ask a person to check the count.",
  "runAs": "default",
  "maxRounds": 1,
  "enabled": false,
  "everyMs": 900000,
  "dispatch": {
    "kind": "timer",
    "ownerUserId": "REPLACE_WITH_OWNER_ID",
    "provider": "stub",
    "maxTokens": 128,
    "maxRuns": 2,
    "expiresTs": 1
  }
}
```

3. Run `amc native-schedule inspect-file inventory.json` and review the exact text. Use `amc native-schedule put inventory.json --expect-input-sha256 HASH --expect-digest DIGEST` with the returned file hash and the saved configuration digest. Review the new configuration. Use `amc native-schedule enable sample-inventory --expect-digest NEW_DIGEST` when ready.
4. As the named owner, open **Chat** and find the work in the chat list. Check each occurrence, its answer and the signed record. To stop future occurrences, get the current digest with `list` and run `amc native-schedule disable sample-inventory --expect-digest DIGEST`. An active occurrence must be stopped or finished separately.

### Limits and missed checks

Each occurrence normally makes one text turn with no tools, attachments, file checks or interactive login. [A timer that reads files](#a-timer-that-reads-files) is the one with tools. Changing from `stub` requires a supported operator connection and an explicit `model`. A provider may charge for requests, including a possible one-step recovery summary. Set provider and workspace spending limits before enabling a paid connection. Keep secrets and private data out of the saved task. Signed definitions retain their text on disk.

### A timer that reads files

A `timer` without `followUp` may read the files of the workspace. Put `"scope": ["READ_ONLY"]` beside `dispatch`, and these two fields inside it:

```json
"toolsDigest": "THE_64_CHARACTERS_OF_toolsPolicy.digestSha256",
"maxSteps": 24
```

`amc native-schedule list` prints `toolsPolicy.digestSha256`, the fingerprint of the signed tool list. `maxSteps` is a number from 2 to 64: the most requests to the AI for one answer. Any other scope is refused, and so is one of the two fields without the scope.

The task gets `fs.read`, `glob`, `grep` and `ls`, as far as the signed list has them, and nothing else. Its approval mode is `refuse`: AMC asks nobody, and a call that is more than reading is refused at once. When the signed list has another fingerprint, the timer does not start until an owner signs it again. New rules for commands alone do not count as a change here.

### One task with a later follow-up

For a single timer run with two questions, set `"maxRuns": 1` and add this field inside `dispatch` before signing the file.

```json
"followUp": {
  "afterMs": 21600000,
  "prompt": "Use the first inventory answer to list anything a person still needs to check."
}
```

The example waits six hours after the first answer. Allow time for both turns before expiry. The signed delay can be one minute to twelve hours. Studio releases the worker during the wait. The second prompt runs once in the same session, with no new outside information or tools. Each turn can use up to `maxTokens`. A change to the configuration before the second dispatch, lost authority, expiry or uncertainty about the first result stops the follow-up. Check the task record if that happens. Disabling a timer prevents a pending follow-up. It leaves a request already sent to the provider alone.

### Missed intervals

The timer can run immediately on first enable. After downtime Studio can claim **one** due occurrence. It skips the missed intervals, then waits at least `everyMs` from that claim. An event workflow never starts on the timer. Both require an interval of at least one minute. The signed definition allows 1 to 32 starts and a fixed expiry. A title edit or pause does not reset the counter. A changed goal, model, owner or limit creates a new definition. After three consecutive failed occurrences, investigate the signed results before authorizing a replacement. The clock file can delay a run. It cannot by itself authorize repeating one. An interrupted claim without a matching task needs owner investigation. Do not erase the clock file to force a retry.

### Signal a signed event

With `"kind": "event"` and the workflow enabled, run `amc native-schedule trigger-key sample-inventory --expect-digest DIGEST --out /private/path/new-key`. Choose a **new** file outside the workspace in a directory readable only by the event sender. The command prints the lease ID, expiry and path. Only the file contains the credential. Use the normal lease revocation command if the permission must end early.

The event sender makes an empty `POST /api/v1/triggers/sample-inventory` using only the `x-amc-lease` credential header. Never put it in a URL. Do not include a request body, URL parameters, session cookie or other credentials. A permission expires within 15 minutes. It is bound to one workflow revision, owner, agent, model and route. Repeating a valid delivery returns the original task ID. A 202 response confirms admission only. The sender receives no prompt or result. The operator can inspect the signed task in Studio.

### Local qualification

After building the checkout, run `node scripts/qualify-studio-workflow.mjs --smoke` to check two occurrences in a new disposable workspace. The `--six-hours` mode exercises one workflow with 25 scheduled turns. Use `--smoke-task` for one two-turn task or `--six-hour-task` for the same task with a six-hour pause and a new writer after release. The scripts keep a private local report and use scripted responses with no external provider. They check elapsed time, distinct signed records, no HTTP client activity, request reconstruction and server shutdown. They cannot qualify a provider or certify a regulated deployment.

## Review and manage foreground goals

Work in the intended existing AMC workspace as its operator. The normal workspace
signer is required for configuration changes; these commands do not create keys,
unlock credentials or repair an invalid signature automatically.

Create an operator JSON file, initially disabled:

```json
{
  "id": "daily-review",
  "runAs": "reviewer",
  "goal": "Review the permitted workspace material and report findings without making changes.",
  "maxRounds": 2,
  "everyMs": 86400000,
  "enabled": false,
  "scope": ["READ_ONLY"]
}
```

```sh
amc native-schedule inspect-file review.json
amc native-schedule list
amc native-schedule put review.json --expect-input-sha256 <reviewed-input-hash> --expect-digest <current-config-hash-or-absent>
```

`inspect-file` previews and hashes the exact JSON bytes. `list` verifies the signed
configuration and reports `configDigest`, due/claim/failure history and the current
`toolsPolicy.digestSha256` with signature/schema status. Review the actual tools
policy as well as its hash. `absent` is accepted only when creating the first
configuration. `put` validates the schema and signs through the existing workspace
policy; it does not start execution. The schedule ID must be unique; reserved IDs,
unknown fields, invalid scopes and unsafe numeric bounds are refused.

Subsequent operations require the current `configDigest` from `list`:

```sh
amc native-schedule enable daily-review --expect-digest <current-config-hash>
amc native-schedule disable daily-review --expect-digest <current-config-hash>
amc native-schedule remove daily-review --expect-digest <current-config-hash>
amc native-schedule reset-failures daily-review --expect-digest <current-config-hash>
```

Enable, disable and remove re-sign the reviewed configuration. Reset-failures
changes only operational suspension, retaining cadence and the last outcome; it
does not widen or re-sign policy. Replacement/removal/enable/reset refuse an active
or interrupted claim. Disable blocks future claims but does **not** pretend to
cancel work already executing. A changed configuration invalidates a running
owner's pin before its next child dispatch/pass. Stop and deliberately restart
with reviewed pins after any policy change. Removal retains run history so reusing
an ID does not create an immediate duplicate occurrence.

## Explicit due execution

After separately enabling the reviewed schedule, pass both policy pins and an
explicit governing root agent, provider and approval class:

```sh
amc native-schedule run-due --agent <root-agent> --provider <native-provider> --model <model> --credential <reference-name> --expect-digest <schedule-config-hash> --expect-tools-digest <tools-policy-hash> --approve-tools READ_ONLY --max-tokens 1024 --max-steps 8
```

Credential flags hold **references**, not secret values. The existing native
provider routing and credentials service are reused. `--provider stub` is a local
recording demonstration, not a real model/provider result; it can still request
tools and require actual approvals. It is not an approval bypass.

Every enabled schedule must explicitly declare a scope containing only the chosen
approval class. The existing approval seam selects one class, so a mixed/absent
scope is refused rather than misclassified under weaker approval rules. No
approval-exception flag, foreign runner, custom tool seam, inherited background
delegation or resumable session is accepted on this surface. Existing signed tool
allowlists, firewall/action/lease rules, native budget admission and root-agent
usage attribution remain in the existing native child path. Schedules grant no
independent budget or permission. Approval requests report the existing authenticated
decision instructions; signing a schedule is not a human tool approval.

For an explicitly owned foreground lifecycle, replace `run-due` with `watch` and
optionally add `--poll-ms 30000`. A pass settles before the next polling delay
begins. There are no overlapping passes within an owner. Ctrl-C or SIGTERM stops
new claims, requests cancellation and waits for actual active child work and
claim settlement. An abort request is **not** proof that an uncooperative executor
has exited. The owner remains active while waiting; it does not detach work or
claim a successful closure. Terminal failures stop the service and release its
timer/listeners; they are not silently retried in a hidden process.

## Time, duplicate protection and evidence

Each pass samples one non-negative safe-integer Unix-millisecond due cutoff.
Cadence advances at claim time, not completion. Never-run enabled schedules are
due; otherwise elapsed time must meet the interval. Clock rollback delays the
next occurrence. A long outage produces one catch-up occurrence, not a backlog.
In-flight claims block duplicates even after the interval elapses. Repeated
consecutive failures suspend admission at the store's existing limit; an explicit
reset is required. Mechanical `max-rounds` completion is not proof of goal quality.

Short exclusive local-file transactions coordinate claims and updates. Each claim
has a unique token; a wrong, duplicate or old completion cannot clear a newer
owner. This is local operational coordination, **not** distributed-consensus,
host-compromise protection or exactly-once external side effects. Do not delete
the state file to reset a schedule: losing local history can lose duplicate
protection. Malformed state fails closed instead of being replaced by empty history.

The actual parent session records claim and execution-settlement audit projections
binding the schedule/config digest, claim, goal hash and child session IDs. Child
work uses ordinary signed native sessions. The CLI reports parent/child IDs and
mechanical outcomes; use normal session inspection and `amc agent-loop verify
<session-id>` separately. The unsigned `schedule-state.json` is operational state,
not independent verification or proof of answer quality.

`list.interrupted` includes claims that may still be live; timestamps alone do not
prove death. A crash, legacy claim without a token, recorder refusal or state-close
failure remains visible and is not automatically stolen or retried. A leftover
`.amc/schedule-store.lock` is also never stolen by timeout or guessed PID. Stop
competing owners, preserve the records, and reconcile actual session/process
closure before any separately authorized recovery. This implementation supplies
no force-clear, automatic stale-owner takeover or cross-process pretend-cancel.

Library integrations closing occurrences must now pass the `claimId` returned by
`claimDueRun` to `completeRun(workspace, id, outcome, claimId)`. Public foreground
execution is wired through `runComposedTurn`'s explicit schedule pass and the
existing `runDueSchedules`/`runGoalRounds` chain, not a second scheduler.

## Bounded outcomes and schema version 2

New writes use `version: 2` in `schedules.yaml`. Legacy envelopes without a version
remain readable when their definitions satisfy the current limits. `maxRounds`
must be between 1 and 256, and `everyMs` must be at least 60,000. Larger round
ceilings and stored sub-minute schedules are refused; values are never clamped.
An optional `title` is limited to 120 characters.

Three consecutive identical answers after trimming and collapsing whitespace stop
at `blocked`. The result and settlement audit retain the answer hashes. A round
ceiling produces `outcome: exhausted` with `ok: false`, distinct from `failed` and
`completed`. Exhaustion increments `consecutiveExhausted`, rather than failure
count; `maxConsecutiveExhausted` defaults to 3. Either suspension requires the
existing explicit `reset-failures` operation. A completed occurrence resets both
counters. A model completion claim never establishes verified completion.

## Explicit calendar definitions

Supply exactly one of `everyMs` and `calendar`. Calendar expression version 1
supports `at`, `daily`, `weekly` and `days`; cron and RRULE strings are refused. For
example, replace `everyMs` with:

```json
{
  "calendar": {
    "version": 1,
    "kind": "daily",
    "timeZone": "America/New_York",
    "tzdbVersion": "<process.versions.tz from the executing Node runtime>",
    "startAt": "2026-11-01T00:00:00Z",
    "hour": 9,
    "minute": 30,
    "gap": "skip",
    "fold": "earlier",
    "missed": "skip"
  }
}
```

Use `node -p process.versions.tz` to obtain the actual timezone database version.
A plan with another version stays readable. It does not start, `list` marks it with
`timesChanged`, and it goes on when somebody signed it again under the version of the
executing runtime. Other plans are not affected. Timezone aliases, invalid
UTC instants, unknown policies, unsupported provenance, and clocks outside the
JavaScript Date range fail closed before a claim is consumed. `weekly`
also requires `weekday` from 0 (Sunday) to 6 (Saturday). `days` requires `weekdays`, a list of these
numbers in rising order, for example `[1, 2, 3, 4, 5]`. `at` requires an absolute
UTC `at` instant, no earlier than `startAt`, and no hour/minute fields.

`startAt` is inclusive. A local time in a DST gap is skipped; a fold has only its
earlier occurrence. A timer plan of Studio can use a calendar in place of `everyMs`, unless it has a
`followUp`. `list` reports `nextDueTs`. A late pass coalesces missed dates
into one occurrence, advances from the claim's current time, and never queues a
backlog. Clock rollback cannot repeat a claimed occurrence. Changing the timezone
requires the existing signed configuration CAS and is refused during an active
claim. An exhausted `at` schedule has no next occurrence. Review and re-sign the
calendar after a runtime timezone database update; no silent reinterpretation occurs.

## Durable objectives on existing schedules

A schedule can opt into a durable objective by adding:

```json
{
  "objective": {
    "version": 1,
    "ownerPrincipal": "<governing root agent ID>",
    "completionCheck": {
      "kind": "file-sha256",
      "path": "result.txt",
      "sha256": "<reviewed lowercase SHA-256 of the required exact bytes>"
    }
  }
}
```

The file check is mechanical evidence of the configured bytes, not independent
proof of goal quality. Missing, linked, unreadable, nonregular, changing, or
oversized files yield `unavailable`; wrong bytes yield `failed`; only the exact
hash yields `complete`. Files must be regular workspace files no larger than 1 MiB, using plain ASCII
name segments joined by `/`.
A failed check allows remaining bounded rounds; an unavailable check blocks the
objective. Repeated answers and exhaustion also block it.

First publish and inspect the signed schedule normally. Then use the same
reviewed JSON file and the existing `put` path to authorize objective creation:

```sh
amc native-schedule put review.json --expect-input-sha256 <reviewed-input-hash> --expect-digest <current-config-hash> --objective-action create --expect-objective-revision absent
```

`list.objectives` reports each signed record and revision. The same flags accept
`--objective-action edit`, `pause`, or `resume` with an exact positive
`--expect-objective-revision`. These actions operate on the objective and do not
replace the signed schedule. Their reviewed definition must match the current
signed schedule. Stale revisions and changed input bytes are refused.

Creation explicitly authorizes active status. Edit adopts the reviewed definition
and pauses it; only explicit resume activates it. Pause may revoke further rounds
while a child is settling. Edit/resume refuse active or interrupted claims.
Rounds are consumed durably before dispatch and remain consumed across occurrences,
restarts, edits, and resumes. An edit cannot discard used rounds, and no objective
can exceed 256 total rounds. A complete objective requires an explicit edit before
resume. Silence, a later polling pass, or a model reply cannot resume a goal.

The signed record binds owner, objective, scope, completion check, ceiling, revision,
claim, round, and child session. Authenticated revision history prevents replaying
an earlier signed active file. An unresolved round blocks new effects even after
schedule recovery; the operator must reconcile the old execution and explicitly
edit/resume. Removing unsigned claim state or calling a bare operational closer
cannot clear the signed round. Reconciliation requires the exact authenticated
parent settlement and sealed child closure, or a matching signed WP42 closure
with verified available/dead parent and child owners. Missing or live owners
refuse recovery. Injected runners without native closure evidence require
investigation. Recovery never assumes that interrupted work completed.

Scheduled native children can inspect their current round, ceiling, revision,
status, and stop reason through read-only `get_goal` when the signed tool policy
allows it. Outside scheduled context the tool reports unavailable. It cannot create
objectives, change schedules, resume work, or extend a ceiling.
