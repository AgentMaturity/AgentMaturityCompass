# Review a synthetic support trace

A customer asks how long they have to request a replacement. A retrieval returns a policy with a 14-day window. A case-status tool fails twice before succeeding. The agent finishes successfully and answers **30 days**. One recorded delivery arrives after the final answer, carrying the earlier retrieval span, and the model reports 17 input tokens with its output count missing.

Use this example to reproduce a wrong answer in an otherwise completed interaction and check how a reviewer handles its six spans. It runs entirely on local files through AMC's existing harness comparison command. The trace, token counts, recorded delays and answer are synthetic. The command executes a fixture reader and a second process that checks its output. It makes no model request and sends no trace to Watch.

## Run the review

From an AMC source checkout containing this example, build the CLI with the project's normal build command. Use the same Node installation for preparation and both CLI commands. Give every execution a new output directory.

```sh
work=$(mktemp -d)
fixture=examples/harness-comparison/support-trace
node "$fixture/materialize.mjs" "$work/manifest.json"
node dist/amc.js bench harness-compare --manifest "$work/manifest.json" --check
node dist/amc.js bench harness-compare --manifest "$work/manifest.json" \
  --allow-adapter-execution --out "$work/result"
```

The check should exit 0 with `ready: true`. Execution should **exit 1** and write a trial with `status: executed`, a successful reader process and a failing `recorded-answer` check. In the result directory open `report.json` and inspect the only trial. Its other eight checks should pass. An inconclusive trial or setup error also needs investigation. Read the recorded verdict and check IDs to distinguish those cases.

`trace.json` contains a fixture ID and two recorded delivery batches. Each batch contains a timestamp and an OTLP JSON trace request. Arrival times and span start/end times use UTC Unix nanoseconds. The resource marker `amc.traffic.kind=synthetic-replay` and the lane identify test traffic. Use the original IDs and graph, including the retrieval delivered in the second batch. A fake private-field sentinel in the retrieval exercises the reader's allowlist for printed fields. The oracle checks for it in both streams.

`expected.json` independently identifies the reviewed case, label, trace, session, expected graph, tool attempts and correct answer. The runner records the execution as a distinct trial and keeps the independent oracle's checks and file digests in the report. Runner wall time includes process startup and differs from times recorded inside the trace.

The portable SHA-256 of the trace is `c433268ceeea326fe2336b64f743010ccc970f4431120ea5f8efc3e71ccec786`. The independent label digest is `4b0c710848ce1ff3424d912afd9dcf49ddd1e23ca31d6938d35180e09e0a9372`. The materializer binds their fixed hashes and the scripts to the local checkout and runtime. Editing a byte in either file invalidates readiness even if the manifest is prepared again. Two machines can reproduce the fixed input, references and verdict. Local paths, Node bytes, preparation time, execution timings and resulting report digests can differ.
