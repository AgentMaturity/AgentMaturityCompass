# Local trace intake and snapshot recovery

The local recovery test sends synthetic spans to a loopback HTTP receiver. Two agents with separate project-bound observe leases each send five batches of ten spans and replay their first batch. The test checks that the signed encrypted snapshot restores all 100 distinct receipt IDs, event hashes and payload digests into a fresh workspace. A span submitted after the snapshot stays in the live workspace. A query combining one restored agent with the other project must return zero rows. [Local recovery test](../tests/qualification/otlpLocalRecovery.test.ts)

## Repeat locally

Use the project’s Node 22 runtime and installed dependencies. The test creates fresh private temporary directories and ephemeral loopback ports, verifies the bundle under the source workspace’s explicitly pinned keys and removes its temporary keys and payloads afterward. Both project scopes use the same external trace and span IDs. The intake timer covers 12 successful requests with 120 submitted spans. It stops before the separate 513-span request, one more than a request may hold, that must receive HTTP 413. The query timer covers six reads of 50 rows. Recovery timing ends after verification and scoped readback. [Local recovery fixture](../tests/qualification/otlpLocalRecovery.test.ts)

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

The transition fixture starts real receiver source from Git revisions `489a8132e8059153ff9586d71afd126731e88425` and `08638d4ce62f0abdb66e64032e645b751fe24d37` in separate Node processes. Both revisions use the same dependency lock. It first records a span with the previous receiver, stops it, closes the source SQLite handles and copies the disposable workspace. The two versions then share the copy during handoff. A loopback proxy confirms a commit on the previous version and drops the acknowledgement to the client. An identical retry on the replacement returns one duplicate and preserves the event ID, hash and payload digest. After draining the old listener, a refused connection can be retried on the replacement.

The transition fixture sets a shared allowance of two requests per rolling minute. It checks that two of four competing requests receive HTTP 429, waits for the retry delay, then resubmits their original payloads. It verifies that the restore contains all 20 signed rows through the snapshot cutoff and that the source workspace retains its original row. [Receiver transition test](../tests/qualification/traceReceiverTransition.trace-transition.ts)

Run this qualification on a host with Node 22, Git, tar and loopback TCP. The checkout must contain both Git objects and use the same pnpm lockfile as both pinned revisions. Install the matching repository dependencies before running the command. The fixture removes the temporary workspaces and snapshot afterward.

```sh
AMC_NO_AUTO_REBUILD=1 npm run test:trace-transition -- --silent=false --disableConsoleIntercept --reporter=verbose
```

The fixture uses one SQLite file, two compatible source revisions and one host. The cutoff is the newest included receipt timestamp. The reported recovery lag is the gap from that timestamp to the latest accepted receipt after the retries. Sustained deployment capacity, separate hosts, a schema migration under load and a production recovery target require topology-specific evidence.
