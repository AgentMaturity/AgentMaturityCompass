# Local trace intake and snapshot recovery

On 3 December 2026 a disposable local workspace retained all 100 distinct projected spans in a signed encrypted snapshot. It restored the same 100 receipt IDs, event hashes and payload digests into a fresh directory. One additional span submitted after the backup completed existed only in the live workspace. A query combining one restored agent with the other project returned zero rows. The fixture sends synthetic metadata to a loopback HTTP server and uses the production receiver, scope and signature checks, SQLite ledger, asynchronous backup publisher and restore implementation. [Reproducible test](../tests/qualification/otlpLocalRecovery.test.ts)

## Workload and timings

One local receiver and one serial HTTP client ran in the same Node 22.23.0 process on an Apple M3 Pro, ARM64, 12 logical CPUs, 18 GiB memory, macOS 27.2.1 and Darwin 27.2.0. Two agents with distinct project-bound observe leases each sent five batches of ten spans, then repeated their first batch. Both scopes used identical external trace and span IDs. One additional 121-span request exceeded the configured per-request cap and received HTTP 413. The elapsed intake interval excludes that deliberate refusal, snapshot work and later queries.

| Measure | Result |
|---|---|
| Successful traffic before snapshot | 12 requests, 120 submitted spans, 100 distinct signed retained source rows, 20 replayed spans |
| Known rejected traffic | 1 separately measured oversized request containing 121 spans |
| Ingest response latency | 12 requests. Nearest-rank p50 29.88 ms, p95 42.89 ms, p99 42.89 ms |
| Aggregate intake | 330.26 ms elapsed. 302.79 unique retained spans per second during this interval |
| Scoped verified query latency | Six reads of 50 rows each across two projects. Nearest-rank p50 38.17 ms, p95 48.51 ms, p99 48.51 ms |
| Snapshot | One signed encrypted backup, 278,171 bytes in 553.29 ms |
| Single restore | 313.74 ms to restore. 402.68 ms from restore start through verification and scoped readback |
| Recovery point | 100/100 pre-snapshot rows recovered. The one intentional post-snapshot write occurred 910 ms after the newest recovered receipt |

Each query freshly derived its projection from authoritative evidence. The RTO observation ends after both authorized sets and the out-of-scope read have been checked. The recovery point reports the latest live-versus-restored receipt time. Percentiles at these sample sizes describe this run. Sustained saturation, realistic production traffic, separate machines, large retention histories, legal holds, disk exhaustion, rolling upgrades and failover still require their own qualification.

## Repeat locally

Use the project’s Node 22 runtime and installed dependencies. The test creates fresh private temporary directories and ephemeral loopback ports, verifies the bundle under the source workspace’s explicitly pinned keys and removes its temporary keys and payloads afterward. Its report includes denominators and timing boundaries.

```sh
AMC_REPORT_LOCAL_QUALIFICATION=1 AMC_NO_AUTO_REBUILD=1 \
  node node_modules/vitest/vitest.mjs run --configLoader runner --no-cache \
  --silent=false --disableConsoleIntercept --reporter=verbose \
  tests/qualification/otlpLocalRecovery.test.ts
```

## Capacity failure, legal holds and source expiry

The local receiver now commits the evidence rows and their session seal in one SQLite transaction. A client that receives a retryable error can resend the original batch. A duplicate already present keeps its original ID. The exporter sees the newly recorded spans after commit. To reproduce the capacity check on a disposable database, run `tests/otlpReceiver.test.ts`. It uses SQLite’s actual page limit, receives HTTP 503, raises the limit and sends the same 24 records twice. A separate case forces a late seal failure and checks that the exporter received zero rows from the rejected request.

A local operator with an exact receipt can check it even after the ordinary span view expires:

```sh
amc trace span --availability --project "$PROJECT" --agent "$AGENT" --lease "$LEASE" --event "$RECEIPT"
```

The result includes the event and payload digests. `available` means the live projection can be read. `archived` means the signed archive has been verified and the live payload column still exists. `live-payload-pruned` means that column has been removed and AMC verified the retained proof. The latter two responses contain the archive manifest digest. They expose no original span fields. A wrong project or lease, an invalid archive proof or a damaged ledger makes the exact source unavailable. The signed archive and its verifier material have their own retention lifecycle.

The reviewed-decision test advances a synthetic workspace clock 21 days, issues a legal hold on one source session and runs the real retention writer. The held source is archived while a different session in the same workspace is pruned. Releasing the hold permits the next run to prune the held source. The same portable pass and keep-baseline packets still verify offline. This exercise covers a mapped tenant and a session-scoped hold on local SQLite. A production recovery target needs a deployment topology, retention schedule and authorized failure budget.

## Rebuild the scoped time index

From the workspace root, run the following command with an active local owner session and a limit covering the entire evidence ledger. Schedule maintenance when its single SQLite writer can be occupied.

```sh
amc trace metric rebuild-index --session-token-file "$SESSION_FILE" --max-ledger-rows 10000
```

The command constructs an optional index on the scoped receipt prefix and receipt time. It compares the count and SHA-256 of ordered receipt identities, timestamps and hashes against an unindexed table scan inside the same transaction. A budget refusal or verification failure rolls the transaction back. New evidence updates the index through SQLite. Existing workspaces can run the same metric queries before installing it. Each metric still opens and verifies the signed evidence. Run the local recovery test with the reporting flag above to capture both query plans, lookup timings, rebuild time and restored source counts.

## Repeat the matched SDK transport exercise

After building AMC, install the dependencies from the TypeScript example’s shrinkwrap. Install the Go version in the example module and the Collector core binary named in the onboarding guide. Run from the checkout with Node 22.

```sh
npm ci --prefix examples/otel-first-trace/typescript
AMC_QUAL_COLLECTOR=/absolute/path/to/otelcol node scripts/qualify-trace-sdk-pairs.mjs run /new/private/run-directory
node scripts/qualify-trace-sdk-pairs.mjs verify /new/private/run-directory "$EXPECTED_SIGNER_SHA256" "$EXPECTED_REPORT_SHA256"
```

Use a new directory for every run. Record the signer fingerprint and the exact report SHA-256 from the run output in a separate trusted location. Both pins are required to verify another operator’s results. The script builds the pinned Go example, checks the installed TypeScript versions and starts an ephemeral loopback Studio and Collector. It exercises the same synthetic tool error and zero input tokens through gRPC and HTTP/protobuf. Four counterbalanced blocks each include both SDKs and a repeated TypeScript no-change control. Every invocation exports its finished span twice. The expected result is one signed receipt per invocation. The report retains unavailable runs in the denominator and records executable hashes, dependency versions, scope and policy digest.

Verification opens the retained workspace, verifies each claimed source receipt under the supplied public-key fingerprint and recomputes the table. The timing is operator-recorded wall time from process launch through verified readback, including exporter startup. Unavailable entries describe a missing observation. There is no paid model request in this exercise.

## Single-host receiver transition, disconnection and quota saturation

The opt-in transition fixture starts real receiver source from Git revisions `489a8132e8059153ff9586d71afd126731e88425` and `08638d4ce62f0abdb66e64032e645b751fe24d37` in separate Node processes. Both revisions use the same dependency lock. It first records a span with the previous receiver, stops it, closes the source SQLite handles and copies the disposable workspace. The two versions then share the copy during handoff. A loopback proxy confirms a commit on the previous version and drops the acknowledgement to the client. An identical retry on the replacement returns one duplicate and preserves the event ID, hash and payload digest. After draining the old listener, a refused connection can be retried on the replacement.

In the measured run on 4 December 2026, the per-lease allowance was two requests per rolling minute across both processes. The encrypted snapshot includes the first two of four competing requests. Both refused requests returned HTTP 429 with a retry delay. The fixture waited for that real delay, replayed both original payloads and verified their receipts. The source workspace kept its single original row. All restored receipt tuples matched the signed source through the cutoff.

| Measurement | Single-host observation |
|---|---|
| Concurrent intake during handoff | Four exports of four spans, 16/16 retained in 130.70 ms, 122.42 distinct spans/s during this burst |
| Shared quota | Four one-span requests in 41.49 ms, two admitted and two refused. Both retries succeeded, 60,542.07 ms from the first offer through both retry acknowledgements. The receiver requested a 60-second delay. |
| Drain and reroute | 54.95 ms from starting the old listener drain through observing its refused connection and acknowledging the same span on the replacement |
| Snapshot cutoff | 20 signed rows through epoch millisecond 1796361995611. SHA-256 of ordered span IDs, receipt IDs, event hashes and payload hashes was `63632ef4dcbacdaae001eeb36d04cbfa8003c5af90ae096201bd8f27d70f4761` |
| Snapshot and recovery | 812.81 ms to create the encrypted backup and 325.87 ms to restore and verify all 20 entries |
| Final population | 27 offered spans including retries and connection refusal, 23 live distinct spans, 20 restored, zero missing through cutoff, three accepted afterward |
| Observed live-to-cutoff lag | 60,506 ms through the last quota retry |

To repeat from a checkout containing both Git objects, use the repository dependencies and Node 22. The fixture reads the pinned source through Git, runs entirely on loopback and removes the temporary workspaces and snapshot afterward.

```sh
AMC_QUAL_TRACE_TRANSITION=1 AMC_NO_AUTO_REBUILD=1 \
  node node_modules/vitest/vitest.mjs run --configLoader runner --no-cache \
  --maxWorkers=1 --silent=false --disableConsoleIntercept --reporter=verbose \
  tests/qualification/traceReceiverTransition.test.ts
```

These measurements cover one SQLite file, two compatible source revisions, one host, a common OTLP trace shape and one brief burst. The cutoff is the newest included receipt timestamp. The reported recovery lag is the gap from that timestamp to the latest accepted receipt after the retries. Sustained deployment capacity, separate hosts, a schema migration under load and a production recovery target require topology-specific evidence.
