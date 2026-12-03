# From a failed span to a release decision

Use a local workspace with scoped trace intake, a dataset, a tracked operator session and two active human reviewers. The reviewer logins come from `amc approvals login`. Each person keeps their own token file. These commands write private workspace records. Example identifiers below are placeholders for values returned by your workspace.

## Select and review a case

1. Open the scoped trace query and select the received event. Open **Draft a regression case** in Studio. Its read-only command field contains the selected agent, project, lease ID and event ID. Use Tab to focus the field, then select and copy its text. **Return to selected evidence** restores focus to the source heading. An operator needs a current project and agent grant to draft, manage, freeze or publish a reviewed example. An owner has workspace-wide authority. A named reviewer can work on their assigned case. Write a small, redacted test question to a private UTF-8 file. The source link preserves the event hash, policy, trace/span identity and traffic class. The test question is authored separately from the source payload. [Trace projections](TRACE_PROJECTIONS.md)
2. Create or select a dataset and read its current revision. Assign two active reviewers by user ID. Running the same request against the same dataset revision returns the existing draft. [Dataset revisions](DATASET_REVISIONS.md)

```sh
amc trace case draft --agent "$AGENT" --project "$PROJECT" --lease "$LEASE" --event "$EVENT" \
  --dataset support --head "$REVISION" --prompt-file ./question.txt \
  --reviewers "$FIRST_REVIEWER,$SECOND_REVIEWER" --session-token-file "$OPERATOR_SESSION"
amc trace case inbox --session-token-file "$REVIEWER_SESSION"
amc trace case show "$CASE" --session-token-file "$REVIEWER_SESSION"
amc trace case label "$CASE" --decision reference --reference-file ./reviewed-answer.txt \
  --sequence "$SEQUENCE" --rubric "$RUBRIC" --session-token-file "$REVIEWER_SESSION"
```

Each reviewer reads the current sequence immediately before submitting. The versioned rubric asks for an independent exact-text reference. A reviewer may reject an unsuitable question, abstain when the evidence is insufficient, or recuse with a reason. A manager can reassign an outstanding or expired slot, retaining its history. An independent auditor or owner can adjudicate a completed disagreement with a reference or rejection and a recorded reason. Individual answers stay hidden during blind review. A missing or disputed reference cannot enter the dataset. Ingestion remains self-reported after a human supplies a reference.

```sh
amc trace case show "$CASE" --session-token-file "$OPERATOR_SESSION"
amc trace case publish "$CASE" --session-token-file "$OPERATOR_SESSION"
```

Publication verifies the signed review history and live projection again. It conditionally updates the selected dataset revision. A retry returns the original publication receipt, including after an unrelated edit or removal. Changing the destination revision or projection requires a fresh draft. The question and each reference are private authored text. A review alone conveys no permission to train on or transmit those texts.

## Inspect and verify an experiment decision

Run the existing held-out experiment with a signed casebook, authenticated candidate and the selected provider. The Studio Experiments page shows measured pairs, excluded examples, status for each arm, units, interval and individual recorded executions where the report supplies them. The policy action reads AMC’s gate. A historical decision can be exported to a new local file.

```sh
amc experiment packet export "$EXPERIMENT" --agent "$AGENT" --policy ./gate.json --out ./decision.json
amc experiment packet verify ./decision.json --key ./trusted-artifact-seal.pub
```

Give the verifier the canonical packet and an independently trusted public key. For a report that predates rotation, also pass `--report-key` with the earlier trusted public key. Verification checks both signatures, recomputes the historical decision and reasons, and reports pass, fail or inconclusive. A verified refusal is a successful verification of a failed gate. Verification does not run inference, evaluate current eligibility or promote a candidate. The packet includes the signed experiment report, including its case titles, outcomes and reasons. Keep it under the report’s access and retention rules.

## Freeze the reviewed dataset

`amc casebook freeze-reviewed --help` describes the arguments for freezing a retained dataset revision. The casebook records the verified review and answer digests on the judge side. Only the authored test question goes to the answer executor. The ordinary held-out experiment can now use this book and its signed candidate. Stable case IDs join the run, the dataset revision and the source receipt. [Freeze and execute the reviewed casebook](REVIEWED_CASEBOOKS.md)

## Prepare a training selection locally

`amc dataset training preview` takes a project, agent, experiment, gate policy, rights file and tracked owner session. Each rights row names the example, an explicit permission decision, a basis reference and an expiry in epoch milliseconds. Use the schema purpose `local-training-preparation`. The exact file structure is `{"purpose":"local-training-preparation","project":"support","rows":[{"id":"EXAMPLE_ID","allowed":true,"basis":"RIGHTS_RECORD_ID","expiresMs":1800000000000}]}`.

The preview displays IDs and exclusion counts without prompt or answer text. The currently admitted native experiment must pass its declared policy. The exporter rederives its partition, excludes validation cases and any search example sharing a source trace with a validation case, then rechecks each selected example against its local signed review. Missing, denied and expired rights exclude the example. The owner passes the exact preview digest to `amc dataset training export --confirm DIGEST --out NEW_FILE`. The new private local file contains the selected inputs, references, scope and workspace signature. This operation makes zero provider calls. Any later transfer or training run requires separate authority.

## Run a reviewed case on an approved endpoint

A tracked owner runs `amc dataset remote register profile.json --session-token-file "$OWNER_SESSION"`. The signed profile binds an exact HTTPS destination (loopback HTTP is supported), project, agent, flat input/output and provider-run-ID fields, timeout, data-use basis and optional credential environment reference. The credential itself stays outside the profile. Use a synthetic case to qualify a new endpoint.

Prepare a request file containing the returned profile digest, dataset name, immutable revision, example ID and a run key. Run `amc dataset remote preview request.json`, review the destination and input digest, then run `amc dataset remote run request.json --confirm DIGEST`. Both commands require the tracked owner session. One confirmed request contains the reviewed question. AMC scores the reference locally and records digests for the result and provider run ID. Changing the run key creates a separate authorization.

A recorded in-flight intent, late reply, server error or malformed response requires operator reconciliation at the endpoint using the idempotency key. The same confirmed request never sends a second time. Each confirmed run can send once. The profile also limits total requests across owners and run keys using `requestBudget` (default 1). A host-checkpointed reservation consumes the allowance before dispatch, including for an indeterminate outcome. A provider-specific financial ceiling requires a spending limit enforced at the destination. Local qualification covers a synthetic endpoint and performs no external training.


## Repeat the Studio handoff check

From this source checkout, run `node --import tsx/esm tests/qualification/traceCaseHandoff.browser.ts` with the project dependencies and Playwright Chromium installed. The local fixture traverses a real Studio page using keyboard events, runs the selected command with test credentials, checks the blind review inbox, repeats the draft, and reloads the original link after revocation. This check uses synthetic identities.

## Apply a typed review rubric

A draft uses the independent text-reference rubric by default. Pass `--rubric-file` to pin a version 1 span rubric. A numeric rubric defines an instruction, inclusive minimum and maximum, and direction. A categorical rubric declares a distinct list of allowed categories with nominal direction. Reviewers choose `--decision numeric` or `--decision category` and supply their own value in `--reference-file`. The original rubric and its digest appear in each assigned review. Changing the rubric creates a distinct draft. The frozen regression row compares the agreed answer's exact text representation. Numeric tolerances require a separately defined evaluator.
