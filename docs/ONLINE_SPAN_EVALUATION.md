# Evaluate a sample of received spans

Use a tracked workspace operator session and a project with strict span projection enabled. AMC reads verified span metadata from its local ledger. Choose a specific project, agent, traffic class and half-open observation-time window. The evaluator can test declared span success, a maximum measured duration, or a maximum reported token count. Declared success measures the span's execution status. It provides no judgment on answer correctness.

Save a task definition to `task.json`. The example selects up to 40 synthetic spans whose start time falls inside one UTC day. Replace the project, agent and timestamps with those of the local fixture. Select `unclassified` for other admitted traffic. The projection does not establish that unclassified traffic is production traffic.

```json
{
  "schema": "amc.online-evaluation/v1",
  "runKey": "support-window-01",
  "mode": "window",
  "query": {
    "projectId": "support",
    "agentId": "support-agent",
    "fromMs": 1796256000000,
    "untilMs": 1796342400000
  },
  "trafficClass": "synthetic_example",
  "seed": "support-week-01",
  "samplePermille": 250,
  "cap": 40,
  "evaluator": { "metric": "duration-ms", "maximum": 2500 }
}
```

```sh
amc eval online preview --spec task.json --session session-file
amc eval online create --spec task.json --session session-file
amc eval online run <job-id> --batch 10 --session session-file
amc eval online pause <job-id> --session session-file
amc eval online resume <job-id> --session session-file
amc eval online status <job-id> --session session-file
amc eval online cancel <job-id> --session session-file
```

**Selection.** Add a kind, status, trace ID or lease ID to the query when needed. A preview writes zero job records. Creation captures a stable ledger population using the projection cursor. Each admitted event receives a stable rank from the seed and event ID. The sampling rate selects ranks and the cap limits the resulting set. A value of 250 per thousand selects one quarter in expectation. A cap of zero runs no evaluations. Queries exceeding the bounded scan request a narrower scope. A new backfill task can capture late receipts. The original task retains its frozen population.

**Execution and restart.** Use the returned job ID to run a bounded batch. A process can exit between batches. A new process reads the signed job, rechecks the operator session and source receipts, and continues after the last published outcome. Repeating a completed batch against a finished job returns the retained result. An interruption before a batch publishes can repeat local computation. Each target has one durable outcome key per job. A workspace owner can operate another workspace operator's job. An operator is limited to their own jobs. A cancelled or completed job is terminal. The commands support an external scheduler invoking `run` periodically with a valid session. Creation alone leaves the job queued.

**Reading outcomes.** Status reports eligible, selected before cap, sampled, processed, pending, passed, failed, unavailable, refused and invalid counts. Coverage is scored divided by eligible, or null for an empty eligible population. Missing measurements are unavailable. Inconsistent observations such as an end time before the start time are invalid. A source that no longer resolves to the original verified event is refused. Each outcome identifies the event, observation time and grading time. Inputs, outputs, credentials and provider execution are outside this local metadata evaluator. Its provider spend is zero.

**Offline parity.** Save a rule such as `{"metric":"reported-tokens","maximum":100}` to `evaluator.json`. Supply an observation with exactly `status`, `observedMs`, `endMs` and `reportedTotalTokens`. Valid statuses are `ok`, `error` and `unset`. The three measurements accept nonnegative integers or null.

```sh
amc eval online grade --evaluator evaluator.json --observation observation.json
```

Offline and queued scoring on the same build record the same definition digest. The digest covers the field mapping, threshold, score bounds and evaluator implementation bytes. A pending job refuses execution when the evaluator build or projection policy changes. Preserve its old build to finish it, or create a new task and retain both job identifiers.

A named operator needs a current read grant for the exact project and agent before previewing, running or opening an online job. Workspace owners can inspect all of their workspace's scopes. Revoking the grant blocks later reads and signed updates, including when the same operator originally created the job.

## Run recurring windows locally

Create a schedule definition from a window-mode task. The first query establishes the UTC anchor and interval. Each subsequent window begins at the previous end. A worker waits through the grace period, then samples spans whose observed start falls in the window and whose verified ledger receipt predates the end plus grace. A receipt exactly at that cutoff is excluded. A restarted worker uses the original cutoff for each overdue window. The normal backfill operation remains available for later arrivals.

```sh
node -e 'const fs=require("node:fs"); const firstWindow=JSON.parse(fs.readFileSync("task.json","utf8")); console.log(JSON.stringify({schema:"amc.online-evaluation.schedule/v1",firstWindow,graceMs:300000,maxWindows:7,batch:25,maxAttempts:3,retryDelayMs:30000}))' > schedule.json
amc eval online schedule preview --spec schedule.json --session operator.session
amc eval online schedule create --spec schedule.json --session operator.session
amc eval online schedule start <schedule-id> --session operator.session --max-ticks 120 --poll-ms 1000
amc eval online schedule status <schedule-id> --session operator.session
```

Preview reports the current eligible and sampled population for the first window and whether grace has elapsed. Creation records the signed definition. Start explicitly runs a bounded foreground worker that advances recurring windows automatically. A tick processes up to one batch of one due window. Start exits when its tick budget expires, the session loses access, the schedule reaches a stopped state or the process receives a shutdown signal. Start the same ID again to continue from its signed watermark. The worker reads the current local session at each tick. A renewed token for the same operator works. A child created by a schedule can be read by ID. Its owner pauses, resumes or cancels it through the schedule. After a worker exits between writes, the next control action recovers the same child and records any window it already completed. Each evaluation uses the same local metadata evaluator as a single run, with zero provider requests and zero provider spend.

The schedule creator can use `tick`, `pause`, `resume` and `cancel` with the same ID and session flag. A tracked workspace owner can inspect, pause or cancel another operator’s schedule. Starting, resuming and advancing require the creating operator. Revoked project access prevents further reads or work. Cancellation is terminal. If a child job cannot run, the signed state records its error category, time and next retry time. At the attempt limit the schedule stops with `retry-exhausted`. Correct the local cause, then resume. Each completed window receipt identifies its child job and counts eligible, sampled, scored, refused and invalid observations. Use `amc eval online status <child-id>` for individual outcomes.

For civil-time recurrences, add a `calendar` using the native daily or weekly schedule format, with an explicit IANA timezone, local hour and minute, UTC start, runtime timezone database version and the native gap/fold policies. The first window end must equal the first calendar occurrence after its start. Fixed windows may be one second through 31 days. Each schedule allows up to 1,000 windows, seven days of grace, ten attempts per window and 100 spans per batch. A single worker invocation allows up to 3,600 ticks.

## Supervise one schedule on an operator-managed host

Use the [foreground Supervisor configuration](../examples/online-evaluation-worker/supervisord.conf) from the installed AMC package or its matching source checkout. It runs one fixed schedule with the existing worker. Give a dedicated unprivileged OS account access to the selected workspace and its existing signing and protected checkpoint state. Issue a tracked local `OPERATOR` login with a current grant for exactly the schedule’s project and agent. That operator creates the schedule. Keep its mode-0600 session file and signing configuration under the service account’s control. The supervised command refuses to run as root on POSIX.

Set the following variables in that account’s private launch environment. This example starts Supervisor in the foreground and uses the existing AMC installation, workspace and schedule. It opens no service port. The worker uses local metadata and costs zero provider dollars.

```sh
export AMC_WORKER_CLI="$(command -v amc)"
export AMC_WORKER_OS_USER="$(id -un)"
export AMC_WORKER_WORKSPACE=/srv/amc/support
export AMC_WORKER_SCHEDULE="replace-with-the-created-schedule-id"
export AMC_WORKER_SESSION=/srv/amc-private/evaluation.session
export AMC_WORKER_STATE=/srv/amc-private/worker-state
export AMC_WORKER_TICKS=120 AMC_WORKER_POLL_MS=1000
install -d -m 0700 "$AMC_WORKER_STATE"
supervisord -n -c /absolute/path/to/examples/online-evaluation-worker/supervisord.conf
```

Use the workspace’s established vault and checkpoint configuration when launching the process. A private `AMC_VAULT_PASSPHRASE_FILE` can supply the existing vault credential. Each signed batch rechecks the creator’s login and current grant. Switch off unneeded provider credentials in the service environment. The example reserves a single worker process and rotates its private logs at 1 MiB.

With `--supervised`, reaching the tick budget prints a compact summary and exits 75. Supervisor treats that as a request for a new batch. Unexpected child termination also starts a new child. A restart reopens the same schedule and signed watermark. A paused, cancelled, completed or retry-exhausted schedule exits normally. Ordinary command and credential errors stop the child and appear in its private error log. Supervisor remains in the foreground to expose this stopped state to the host.

Send `SIGTERM` to the Supervisor process to stop its child and wait for the current tick. Start it again with the same configuration to continue a running schedule. To cancel the work itself, run `amc eval online schedule cancel "$AMC_WORKER_SCHEDULE" --session "$AMC_WORKER_SESSION"` in that workspace. To recover an expired login, issue a fresh private session for the same operator and restart the supervisor once access is restored. A paused or retry-exhausted schedule also requires the operator’s existing `resume` action. The worker does not restart a cancelled schedule. [Supervisor process and restart settings](https://supervisord.org/configuration.html)

Run this optional process qualification as an unprivileged user from a source checkout with Supervisor 4.x available. It creates a temporary signed workspace, starts the example in the foreground, exercises tick rollover, worker termination, service shutdown and relaunch, then checks that cancellation prevents another run and preserves the window receipt.

```sh
AMC_QUALIFICATION_SUPERVISORD="$(command -v supervisord)" npm run test:supervisord
```

To qualify receiver handoff between the two pinned revisions, run `npm run test:trace-transition` on a checkout with the matching lockfile and loopback TCP. [Receiver transition prerequisites](LOCAL_TRACE_RECOVERY.md#single-host-receiver-transition-disconnection-and-quota-saturation)

Both commands are opt-in local qualification checks. The default Vitest suite and current CI workflow do not run them.

## Verify results from an external scorer

Use a versioned evaluator contract with fields `schema` (`amc.external-trace-evaluator/v1`), `evaluator`, `revision`, `signingKeySha256`, `scoreField`, `dispositionField`, `direction`, numeric `minimum` and `maximum`, and `priceScope` (`externally-reported`). The signing-key digest is the SHA-256 of the scorer’s DER-encoded Ed25519 SPKI. The operator independently pins the contract digest and scorer public key.

```sh
amc eval online external-contract contract.json
amc eval online external-results --contract contract.json --expect-contract "$CONTRACT_DIGEST" --key scorer.pem --results results.json
amc eval online external-results --contract contract.json --expect-contract "$CONTRACT_DIGEST" --key scorer.pem --results results.json --job "$JOB_ID" --session "$SESSION_FILE"
```

The result envelope contains a payload and a base64 Ed25519 signature over its AMC canonical JSON bytes. The payload includes schema `amc.external-trace-results/v1`, contract digest `contractSha256`, `workspaceId`, `agentId`, `projectId`, and up to 1,000 rows. Every row identifies its source with `eventId`, `eventHash`, `payloadSha256`, `observedMs` and `leaseId`. Supply the scorer’s timestamp as `judgedAtMs`. In its `result` object, use the contract’s disposition and score field names. A scored result needs a finite in-range number. A refusal or unavailable label carries an absent or null score. An unsupported shape or invalid timestamp is counted as invalid. Duplicate or out-of-population source identities refuse the import.

Offline verification uses the signed, scorer-declared population. Supplying a job and a tracked session checks independently stored source receipts in the scoped frozen queue. A missing result for a selected live source counts as unavailable. A pruned or unverifiable source counts as refused. The report retains scorer identity, evidence digests, observation and judgment times, zero scores and all coverage counts. Importing makes zero provider calls. External fees remain unknown.
