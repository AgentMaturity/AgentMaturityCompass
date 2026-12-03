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
