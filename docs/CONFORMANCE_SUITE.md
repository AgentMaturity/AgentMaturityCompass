# Conformance suite

The AMC conformance suite lets anyone check an implementation of the spec, in any language, by running it through its
command line. It is unrelated to the industry-pack "conformance runs" in [CONFORMANCE_RUNS.md](CONFORMANCE_RUNS.md),
which check evidence sets.

- Classes, cases and what each class must do: [spec/conformance/v1/README.md](../spec/conformance/v1/README.md).
- The runner, its options and what "conformant" means: [packages/amc-conformance/README.md](../packages/amc-conformance/README.md).
- The results record: `conformance-results` v1 ([spec/schemas/v1/conformance-results.schema.json](../spec/schemas/v1/conformance-results.schema.json)), with its rules in [spec/ACCEPTANCE_RULES.md](../spec/ACCEPTANCE_RULES.md).

Five classes exist. `verifier` is normative and has one case per normative fixture in `spec/fixtures/v1/`. `producer`
and `adapter` are normative with initial cases. `compiler` is informative until P1-10's golden outputs exist.
`a4-record` (P3-24) is normative and runs the seven A4 project record fixtures (P1-63); it is a class of its own, so the
`verifier` result never depends on it.

## AMC's own verifier

```bash
node packages/amc-conformance/bin/amc-conformance.mjs run --class verifier \
  --impl "node packages/verifier/bin/amc-verify.mjs verify {artifact} {verifierArgs}" \
  --name amc-verify --impl-version 0.1.0 --out spec/conformance/results/amc-verify-0.1.0.json
```

CI runs the same command against the packed `amc-verify` on Node 20, 22 and 24. The committed results are in
[spec/conformance/results/](../spec/conformance/results/). They are AMC's own run of its own verifier, so they are
self-reported. Interoperability may be claimed only once a second, independently built verifier passes (P3-03).

## AMC's own A4 record verifier

```bash
node packages/amc-conformance/bin/amc-conformance.mjs run --class a4-record \
  --impl "env AMC_A4_PREVIEW=1 node dist/cli.js a4 verify {record} --trust-list {trustList} --trust-root {trustRoot} --json" \
  --name "amc a4 verify" --impl-version 1.2.0 --out spec/conformance/results/amc-a4-verify-1.2.0.json
```

## Agent host probes

The adapter runner can check a specific host and version through six families of scripted scenarios.

- **Live turn.** A submitted prompt produces start and end records in order. The signed evidence ties the turn to the expected session and principal.
- **Tool call.** The guard sees the tool name and arguments before execution. The host runs an allowed call with those arguments and stops a denied or timed-out call. The user sees the denial reason.
- **Stream.** Each partial reply shown to the user matches a prior authenticated AMC record. When the host has no such path, the result says `not governed: stream`. For the native loop that record is the signed `LIVE_TEXT_COMMITTED` row written before each flush of live text. Its byte count and SHA-256 must equal the text shown so far (see [Live text](NATIVE_HEADLESS.md#live-text)).
- **Interrupt.** Separate cases cancel an active tool and an active model reply. Work stops and the signed terminal record says cancelled.
- **Model override.** The scenario tries to change the model or route selected by signed configuration. AMC refuses the switch or records the override it sees.
- **Policy denial.** The guard, organisation floor and approval cases check that a denied action has no effect and that its reason reaches the user and the signed evidence.

Each result names the host version and has one outcome. The summary gives each outcome its own count.

| Outcome | Meaning |
| --- | --- |
| `pass` | The named scenario ran and its checks succeeded. |
| `fail` | A check failed or the driver could not supply valid observations. |
| `not-observable` | The AMC integration has no hook or recording path for this behaviour. |
| `not-run` | This run lacked a driver or another requirement. The result gives the reason. |

The Claude Code integration admits prompts at `UserPromptSubmit` and observes turn ends at `Stop`. The Pi integration
registers sessions and handles `tool_call` and `tool_result`. It has no turn start or turn end callback in AMC. Both
hook integrations lack a way to observe partial model output, stop active work on cancellation, or see a model or
route switch. Pi also lacks an AMC approval round trip and denies calls that require approval.

The results label named doubles `synthetic_example`. A driver run against an installed host is `self_reported`.
The label scopes the result to the named subject and version. The support matrix uses separate installed-host
qualification records. See [Harness support matrix](adapters/SUPPORT_MATRIX.md) and [Claim kinds](CLAIM_KINDS.md).

Build the checkout with Node 22, then run the offline scenarios. They use test doubles for the foreign hosts.
The native reference runs the actual loop with a scripted provider and tools. The scripted AMC 1.2.0 run passed
10 cases and failed the stream case, because the native stream showed partial text before AMC recorded anything
for it. The live preview now writes a signed commitment before each release (HP-27), and the native driver reads
those rows. The expected native result is therefore 11 passes. That expectation has not been run yet.

```bash
AMC_HOST_PROBE_OUT_DIR="$PWD/tmp/host-probes" npx vitest run \
  tests/conformance/producerImporterClaim.test.ts tests/conformance/a4RecordClass.test.ts
```

The optional output directory receives one JSON file per host and version. Omit `AMC_HOST_PROBE_OUT_DIR` to run
the checks without writing results files.

Omit `--impl` to see the real-host scenarios marked `not-run` and their reasons.

```bash
node packages/amc-conformance/bin/amc-conformance.mjs run --class adapter \
  --probe-host claude-code --host-version 2.1.325 --out claude-code-probes.json
```

To opt in against a real host, supply your own driver for an installed version. The runner calls the driver once per
selected, observable scenario. It passes the scenario name through `{probe}` and reads the driver's JSON observations.
The runner makes no network calls. Run host drivers in an isolated workspace with a scripted local model and test
credentials. A driver can return `{ "notRun": "missing fixture reason" }` if a requirement is absent. Use 1 to 200
printable ASCII characters and omit private information from the reason.

```bash
node packages/amc-conformance/bin/amc-conformance.mjs run --class adapter \
  --probe-host claude-code --host-version 2.1.325 \
  --impl 'node /path/to/host-driver.mjs {probe}' --out claude-code-probes.json
```

The installed-host hook qualification records cover the specific hook cases in the adapter guides.
See [Claude Code](adapters/claude-code-hooks.md) and [Pi](adapters/pi.md).

## Side by side

One row per class, one column per implementation, each cell from that implementation's committed results file. The
`verifier` row decides "interoperable at suite version 1.0.0" (P3-03); the `a4-record` row is a separate claim, "A4
record interoperable", and never counts toward the `verifier` row.

| Class | AMC (`amc-verify` 0.1.0, `amc a4 verify` 1.2.0) | Second verifier (P3-03) |
| --- | --- | --- |
| `verifier` | conformant ([results](../spec/conformance/results/amc-verify-0.1.0.json)) | not run |
| `a4-record` | conformant ([results](../spec/conformance/results/amc-a4-verify-1.2.0.json)) | not run |

Both AMC columns are AMC's own runs of its own code: self-reported evidence of conformity, not interoperability.
