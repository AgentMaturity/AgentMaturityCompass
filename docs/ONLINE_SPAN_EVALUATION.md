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
