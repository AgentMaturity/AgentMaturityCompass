# From a failed span to a release decision

Use a local workspace with scoped trace intake, a dataset, a tracked operator session and two active human reviewers. The reviewer logins come from `amc approvals login`. Each person keeps their own token file. These commands write private workspace records. Example identifiers below are placeholders for values returned by your workspace.

## Complete an assignment in Studio

Sign in with your own local user account. Open **My review assignments** from Agent sessions or open `/trace-reviews` on the same Studio workspace. Choose an assigned case to read the redacted question, its rubric and source classification. Enter an independent reference answer, score or category as requested. You may also reject an unsuitable case, abstain, or record a reason for recusal.

A browser reviewer sees only their own assignments and submissions. The source classification remains self-reported. The form checks the current signed assignment and rubric at submission. If another reviewer has advanced the case, reopen it from your assignments. A successful submission or recusal is announced on the page. The inbox supports keyboard navigation and paginates pending work.

## Select and review a case

1. Open the scoped trace query and select the received event. Open **Draft a regression case** in Studio. Enter the dataset name and exact revision, a human-authored redacted question and two distinct reviewer IDs. **Create draft and assign reviewers** submits with your active session and shows the draft ID. A retry returns the existing ID. You can also use the read-only command field, which contains the selected agent, project, lease ID and event ID. Use Tab to focus the field, then select and copy its text. **Return to selected evidence** restores focus to the source heading. An operator needs a current project and agent grant to draft, manage, freeze or publish a reviewed example. An owner has workspace-wide authority. A named reviewer can work on their assigned case. Write a small, redacted test question to a private UTF-8 file. The source link preserves the event hash, policy, trace/span identity and traffic class. The test question is authored separately from the source payload. [Trace projections](TRACE_PROJECTIONS.md)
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

Run the existing held-out experiment with a signed casebook, authenticated candidate and the selected provider. The Studio Experiments page shows measured pairs, excluded examples, status for each arm, units, interval and individual recorded executions where the report supplies them. Within a case, follow the numbered rows to its recorded executions for each arm. The count of distinct trial IDs describes observations for that case. Session IDs appear when the receipt supplies them. The duration table counts every recorded outcome, including timeouts, and gives the number measured, the number missing, and nearest-rank p50 and p95 in milliseconds. An observed zero participates in the distribution. Empty measurements show as unavailable. The case value difference and its paired bootstrap interval use points. Native reports currently supply no planned repetition count or direct project trace link. The policy action reads AMC’s gate. A historical decision can be exported to a new local file.

```sh
amc experiment packet export "$EXPERIMENT" --agent "$AGENT" --policy ./gate.json --out ./decision.json
amc experiment packet verify ./decision.json --key ./trusted-artifact-seal.pub
```

Give the verifier the canonical packet and an independently trusted public key. For a report that predates rotation, also pass `--report-key` with the earlier trusted public key. Verification checks both signatures, recomputes the historical decision and reasons, and reports pass, fail or inconclusive. A verified refusal is a successful verification of a failed gate. Verification does not run inference, evaluate current eligibility or promote a candidate. The packet includes the signed experiment report, including its case titles, outcomes and reasons. Keep it under the report’s access and retention rules.

### Use a verified decision in CI

Run `amc experiment packet verify decision.json --key trusted.pem --ci`. A verified pass exits 0, a verified failure exits 1 and an inconclusive verdict exits 2. An unreadable file, untrusted signature or inconsistent recorded decision exits 3 with `verified: false`. Read the JSON verdict for the signed policy outcome and reasons. Without `--ci`, a successful historical verification exits 0 for any authentic verdict.

## Freeze the reviewed dataset

`amc casebook freeze-reviewed --help` describes the arguments for freezing a retained dataset revision. The casebook records the verified review and answer digests on the judge side. Only the authored test question goes to the answer executor. The ordinary held-out experiment can now use this book and its signed candidate. Stable case IDs join the run, the dataset revision and the source receipt. [Freeze and execute the reviewed casebook](REVIEWED_CASEBOOKS.md)

## Prepare a training selection locally

`amc dataset training preview` takes a project, agent, experiment, gate policy, rights file and tracked owner session. Each rights row names the example, an explicit permission decision, a basis reference and an expiry in epoch milliseconds. Use the schema purpose `local-training-preparation`. The exact file structure is `{"purpose":"local-training-preparation","project":"support","rows":[{"id":"EXAMPLE_ID","allowed":true,"basis":"RIGHTS_RECORD_ID","expiresMs":1800000000000}]}`.

The preview displays IDs and exclusion counts without prompt or answer text. The currently admitted native experiment must pass its declared policy. The exporter rederives its partition, excludes validation cases and any search example sharing a source trace with a validation case, then rechecks each selected example against its local signed review. Missing, denied and expired rights exclude the example. The owner passes the exact preview digest to `amc dataset training export --confirm DIGEST --out NEW_FILE`. The new private local file contains the selected inputs, references, scope and workspace signature. This operation makes zero provider calls. Any later transfer or training run requires separate authority.

## Run a reviewed case on an approved endpoint

A tracked owner runs `amc dataset remote register profile.json --session-token-file "$OWNER_SESSION"`. The signed profile binds an exact HTTPS destination (loopback HTTP is supported), project, agent, flat input/output and provider-run-ID fields, timeout, data-use basis and optional credential environment reference. The credential itself stays outside the profile. Use a synthetic case to qualify a new endpoint.

Prepare a request file containing the returned profile digest, dataset name, immutable revision, example ID and a run key. Run `amc dataset remote preview request.json`, review the destination and input digest, then run `amc dataset remote run request.json --confirm DIGEST`. Both commands require the tracked owner session. One confirmed request contains the reviewed question. AMC scores the reference locally and records digests for the result and provider run ID. Changing the run key creates a separate authorization.

Use `amc dataset remote status request.json --session-token-file "$OWNER_SESSION"` to read the local signed status. Add `--show-provider-id` to retrieve a retained opaque provider run identifier. The identifier must use letters, digits, periods, underscores, hyphens or colons and fit in 128 characters. Other returned identifiers retain only their digest. If the provider never responded, use the request idempotency key to look up the call under your provider account.

A recorded in-flight intent, late reply, server error or malformed response requires operator reconciliation at the endpoint using the idempotency key. The same confirmed request never sends a second time. Each confirmed run can send once. The profile also limits total requests across owners and run keys using `requestBudget` (default 1). A host-checkpointed reservation consumes the allowance before dispatch, including for an indeterminate outcome. A provider-specific financial ceiling requires a spending limit enforced at the destination. Local qualification covers a synthetic endpoint and performs no external training.


## Repeat the Studio handoff check

From this source checkout, run `node --import tsx/esm tests/qualification/traceCaseHandoff.browser.ts` with the project dependencies and Playwright Chromium installed. The local fixture traverses a real Studio page using keyboard events, creates the draft in Studio and repeats it through the selected CLI command with test credentials, checks the blind review inbox, repeats the draft, and reloads the original link after revocation. It also submits blind answers on two independent browser sessions, exercises exact text, numeric zero, categories and recusal, and checks stale forms, origin and CSRF rejection. This check uses synthetic identities.

## Apply a typed review rubric

In Studio, choose **Answer type** while drafting the case. **Reference text** uses the built-in independent answer instructions. **Numeric score** accepts a reviewer instruction, inclusive minimum and maximum (including zero), and the direction of the score. **Category** accepts an instruction and two to 64 distinct choices in display order. Use **Add category** or **Remove last category** to edit the list. Each choice can contain more than one line.

Submit the draft to pin the rubric and send the assignments. An identical CLI request with the same normalized rubric, current dataset revision, prompt and reviewers returns the same case ID. A different rubric creates another case, and existing reviewers keep their original instructions.

A draft uses the independent text-reference rubric by default. Pass `--rubric-file` to pin a version 1 span rubric. A numeric rubric defines an instruction, inclusive minimum and maximum, and direction. A categorical rubric declares a distinct list of allowed categories with nominal direction. Reviewers choose `--decision numeric` or `--decision category` and supply their own value in `--reference-file`. The original rubric and its digest appear in each assigned review. Changing the rubric creates a distinct draft. The frozen regression row compares the agreed answer's exact text representation. Numeric tolerances require a separately defined evaluator.

## Verify on a machine without an AMC workspace

From the source checkout, build the portable verifier with the installed build tools. The resulting JavaScript file needs Node 22 and runs with an empty working directory, including on a disconnected machine.

```sh
node_modules/.bin/esbuild examples/decision-packet/verify.ts --bundle --platform=node --target=node22 --format=esm --outfile=verify.mjs
node verify.mjs decision.json trusted-packet-key.pem
```

If the report and outer packet have distinct trusted issuers, supply the trusted report key as the last argument. Obtain the expected signer fingerprint from your release authority through an independent channel. The qualified synthetic fixture can emit both example packets and its disposable public verification key. Set `AMC_SYNTHETIC_PACKET_DIR` to a new directory within your system temporary directory when running `tests/reviewedDatasetCasebook.test.ts`. The fixture never exports its private signing key.


## Restore a signed review history

Every new draft, label, recusal, reassignment and adjudication records its latest revision digest in the machine's protected AMC home outside the workspace. A missing committed revision or a different signed tip blocks reads, writes and publication. A committed revision still in staging after interruption remains readable and the next update completes its rename. Back up the workspace and the protected AMC home together.

For a history created by an earlier build, a tracked local workspace owner supplies the case ID, exact zero-based sequence and independently retained SHA-256 digest of the latest canonical review record. A published case includes the digest in its `evidence.reviewDigest` and must be independently known to be current. A trusted backup containing the latest signed revision also supplies these values. An ordinary read or draft will report that enrollment is required until the complete signed chain matches the supplied tip.

```sh
amc trace case enroll-history "$CASE_ID" --sequence "$SEQUENCE" --review-digest "$TRUSTED_DIGEST" --session-token-file "$OWNER_SESSION"
```

Keep the digest from an updated review receipt with the case ID and sequence. A case with no independently retained latest tip stays unavailable on a machine without its protected checkpoint.

### Provider-enforced USD ceiling

An owner can register a profile with an optional `spend` policy when the endpoint implements the following protocol. Obtain the billing account's Ed25519 public key through an independently trusted channel. The issuer signs the canonical JSON bytes of its contract using Ed25519. The endpoint must reject a request before incurring any charge above the submitted ceiling and deduplicate the request ID.

| Profile field under `spend` | Required value |
| --- | --- |
| `providerPublicKeySpkiBase64` | The trusted Ed25519 public key as base64 DER SubjectPublicKeyInfo |
| `contract` | An object with `schema` equal to `amc.remote-spend-contract/v1`, the exact registered `endpoint`, the issuer's billing `account`, `enforcement` equal to `reject-before-charge-above-cap`, and `currency` equal to `USD` |
| Contract bounds | Include `maxPerRequestUsdMicros`, `validFromMs` and `expiresMs` in the signed contract. Times use Unix milliseconds. |
| `signature` | The issuer's base64 Ed25519 signature over the contract |
| `perRequestUsdMicros`, `totalUsdMicros` | Positive safe integers accepted by the owner. One US dollar equals 1,000,000 microdollars. |

The preview includes the account, issuer key digest, contract digest, expiration, both limits and the maximum number of reservations. Each reservation permanently consumes one full per-request ceiling in this profile revision. For example, a 500-microdollar per-request ceiling and a 1,200-microdollar total allow two reservations, subject to the request budget. A timeout retains the full reservation. A different profile revision has its own budget.

AMC sends the reviewed question and an `amcSpend` object with `schema` (`amc.remote-spend-request/v1`), `currency` (`USD`), `contractSha256`, `requestId` and `maxChargeUsdMicros`. A successful endpoint returns the configured output and run ID plus `amcSpendReceipt`. The receipt uses schema `amc.remote-spend-receipt/v1`, echoes the currency, contract digest, request ID and ceiling, and includes `chargedUsdMicros`, `outputSha256` and `providerRunSha256`. Both hashes cover the UTF-8 strings in the response. Supply the issuer's base64 Ed25519 `signature` over canonical JSON of the remaining receipt fields. An absent, over-limit or unauthenticated receipt leaves the run unresolved. The signed local record retains the provider's attestation for reconciliation against its billing statement.
