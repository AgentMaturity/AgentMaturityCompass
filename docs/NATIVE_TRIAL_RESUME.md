# Resume a held-out native experiment

Use an explicit resume key on the original execution and every retry. Configure a signed casebook, baseline and candidate through the existing experiment setup. Pick the same agent, provider, model and execution limits for each invocation.

```sh
amc experiment run --experiment <id> --agent <agent> --mode supervise \
  --execute-trials --provider <provider> --model <model> --resume-key support-release-01
```

The first call binds that key to its workspace, agent, experiment definition, casebook digest, held-out case IDs, partition, arm configuration digests, evaluator implementation, executor configuration and limits. A changed binding requires a separate experiment decision. Keep the workspace's normal trust, budget and signing configuration in place.

A cross-process lock coordinates runs with the same key. Each arm and case gets a stable dispatch identity. The native provider session records the evidence required by the casebook judge. When the executor returns, AMC seals a local model-return checkpoint before collecting resources and grading. A resumed run can finish grading from that checkpoint. Its signed settled executor receipt supports later report generation without a second provider call. Retrying after the report was published returns the same stored, verified report. Existing native case status and refusal semantics apply.

A durable start without a verified model return is ambiguous. AMC stops before dispatching more work. Inspect the native request and outcome receipts and the provider's account before making a new billing decision. A settled timeout or unavailable result remains preserved under the original key. A genuinely new execution needs a distinct explicit key and receives new trial IDs. Native per-request checks continue on ordinary CLI calls. The signed checkpoints and evidence ledger are both needed for recovery.

Verification covers a real native held-out fixture with three cases on each arm, an interruption before report publication, two competing resumptions, a return saved before grading, and a missing return that refuses another model call.

Supply an optional local JSON file using `--trial-budget-file <path>` alongside `--execute-trials`. For example:

```json
{"maxCostUsd":0.5,"maxRequestsPerExecution":{"baseline":1,"candidate":1}}
```

Each invocation requires the same aggregate limits and verified per-agent native budget policy when using the same resume key. The initial admission covers the maximum signed cost for every planned request. A retry restores each prior executor reservation from sealed native evidence by exact header, session and trial identity. A completely reported signed outcome contributes measured spend. An estimate or missing final cost keeps the original request reservation consumed. A changed policy, unverified slot, unmatched header or ambiguous dispatch stops recovery before the next model call. The resumable budget covers native baseline and candidate requests. Auxiliary models and custom budget hooks have no restoration contract. A published report replays the signed evidence and original ceilings, including a ceiling which has since expired. New dispatch still requires a current signed ceiling. The CLI prints the reserved USD, reported subtotal, measured request count and settlement completeness.
