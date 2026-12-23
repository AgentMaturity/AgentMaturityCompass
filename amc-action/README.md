# AMC Action — Agent Maturity Compass for GitHub

Run AMC eval suites with a signed evidence gate, or score a workspace's maturity.

> **Preview boundary:** this composite action is repository source, not a verified GitHub Marketplace listing. Pin a reviewed commit when testing it; do not use `@main` as a production trust boundary.

The composite Action in `amc-action/` is the entry point for suites and maturity scoring. The root Action keeps the original grade threshold and fix plan inputs for existing callers.

With a CLI that supplies assessment details, the score heading includes the number of questions left out and the method version. Mark at most 20% of questions as not applicable and keep at least one question in each layer. If either condition fails, AMC counts all questions for review and reports an incomplete grade. The target gate fails even at zero, and the action issues no score badge. Use `amc explain <questionId> --applicable` to restore a question. Self-assessment points describe the answers given and do not verify agent behavior.

## Run suites on pull requests

Put a suite in your checkout, for example `evals/smoke.yaml`. Use an AMC Action commit you reviewed that includes suite support. `local` builds that exact checkout with its frozen pnpm lockfile.

```yaml
name: AMC suite gate
on: pull_request
permissions:
  contents: read
jobs:
  amc:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with:
          persist-credentials: false
      - uses: AgentMaturity/AgentMaturityCompass/amc-action@<reviewed-commit-sha>
        with:
          amc-version: local
          node-version: '22'
          suite-paths: |
            evals/smoke.yaml
          fail-on: required-criterion
```

Use `pull_request` for forks, a fresh workspace, and the default stand-in model (`provider: stub`). Leave provider and vault secrets unset. Call the Action by its reviewed commit instead of using the PR checkout as the Action itself. Keep write permissions and credentials out of the fork job. The stand-in model checks grading and evidence recording.

| Suite input | Default | Use |
|---|---|---|
| `suite-paths` | Empty | One suite path per line, relative to `working-directory`. Set this to select suite mode. |
| `working-directory` | `.` | The workspace within the checkout. Place the suites and their fixtures inside it. |
| `agent-id` | `default` | AMC agent identity. |
| `fail-on` | `required-criterion` | Fail if any configured grader or attempt fails or errors. Use `regression` to apply AMC's signed baseline comparison, or `verification` to gate on evidence alone. Every mode fails on a verification error. |
| `baseline` | Empty | Signed baseline paths in suite order. Required for `regression`. |
| `attempts` | Four for regression, one otherwise | Attempts per case, from 1 to 10. |
| `amc-version` | `local` | Builds the reviewed source pin from its lockfile. A release pin must include the suite and verification commands; 1.1.1 does not. |
| `node-version` | `22` | Node.js runtime used by the suite runner. |
| `provider` | `stub` | Provider ID. A live provider requires `model`, explicit secret opt-in, and a key from the caller. |
| `model` | Empty | Model name for a live provider. |
| `allow-secrets` | `false` | Use only in a reviewed workflow with reviewed checkout contents. Pass the key as step-level `env.AMC_CI_PROVIDER_KEY` from a GitHub secret. For an existing vault, pass `env.AMC_VAULT_PASSPHRASE` the same way. |
| `monitor-fingerprint` | Job-created key for a fresh workspace | For an existing workspace, provide its independently recorded monitor SHA-256 fingerprint through a trusted workflow input or repository variable. |
| `trust-existing-workspace` | `false` | Opt in after reviewing an existing workspace's signed configuration and folder content. AMC applies its headless trust rules in the job's isolated home. |
| `upload-artifacts` | `true` | Upload verified results for download from the workflow run. |

For regression, prepare a baseline in the same signed workspace with `amc eval suite baseline`. Keep the baseline's source run in that workspace's ledger. Supply the workspace pin, opted-in vault passphrase, and `trust-existing-workspace: 'true'` after review. AMC checks both files against the ledger. A regression or an inconclusive comparison fails the job. See the [suite guide](../docs/EVAL_SUITES.md) for the sample counts and comparison rules.

Before asking the model to do any work, the Action records the suite file and the names and contents of the starting files for each task and its graders. It passes this fingerprint to AMC. The run stops if those inputs have changed. The Action checks the same fingerprint in the signed run record before publishing results. Use a CLI with `eval suite run --expect-inputs` support.

The summary lists every case and attempt, grader verdicts, evidence status, and recorded harness digests when available. The artifact includes the byte-exact results JSON, the signed ledger row binding its digest, and one sealed session JSON per verified attempt. The job withholds the artifact when evidence fails verification or a supplied secret appears in the artifact bytes. A criterion or baseline gate can fail and still publish verified evidence. A fresh job's monitor fingerprint anchors the run inside that job. For independent review of an existing workspace, use the monitor fingerprint recorded before the job.

The suite artifact supports the default unencrypted SQLite ledger with an Ed25519 monitor key.

## Score maturity on pull requests

```yaml
# .github/workflows/amc.yml
name: AMC PR Gate
on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read
  pull-requests: write

jobs:
  amc:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with:
          fetch-depth: 0

      # Replace <reviewed-commit-sha> with an immutable revision you reviewed.
      - uses: AgentMaturity/AgentMaturityCompass/amc-action@<reviewed-commit-sha>
        with:
          target-level: '3'
```

Set `comment: 'false'` and keep only `contents: read` when the job does not post a PR comment.

### Scoring inputs

| Input | Default | Description |
|-------|---------|-------------|
| `agent-id` | `default` | Agent identifier to evaluate |
| `target-level` | `0` | Minimum AMC level (0–5). Survey answers can reach L1 at most. An `answers-file` with a target of L2 or higher always fails. Use recorded evidence for those targets. |
| `fail-on-drop` | `false` | Fail if score drops vs base branch |
| `comment` | `true` | Post/update PR comment with results |
| `upload-artifacts` | `true` | Upload result JSON + badge as artifacts |
| `node-version` | `20` | Node.js version |
| `amc-version` | `1.1.1` | Verified GitHub Release version; `local` builds the action checkout. npm is not a live channel. |
| `working-directory` | `.` | Directory to run AMC in |
| `answers-file` | (none) | JSON answers file: scores self-reported survey answers (`amc quickscore --rapid --answers`) instead of ledger evidence |

## Outputs

| Output | Description |
|--------|-------------|
| `score` | AMC composite score (float); empty when there is no evidence yet |
| `level` | Maturity level string (L0–L5); empty when there is no evidence yet |
| `passed` | Whether the gate passed (`true`/`false`) |
| `result-json` | Path to full AMC result JSON |

## Features

- **PR Comment** — Posts a formatted table with per-dimension scores. Updates existing comment on re-runs (no spam).
- **Score-Drop Detection** — Optionally compares HEAD vs base branch and fails if score regressed.
- **Badge** — Generates a shields.io badge in the step summary and as an artifact.
- **Artifacts** — Uploads `amc-result.json` and `amc-badge.md` for downstream consumption.
- **Configurable Gate** — Set `target-level` to enforce minimum maturity (e.g., L3 for production agents).

## Workspace and "no evidence yet"

When the working directory has no `.amc` workspace, the action creates one with `amc init --minimal --profile ci`. Its
vault passphrase is generated for the job, masked in the log and passed to later steps in `AMC_VAULT_PASSPHRASE`; the
workspace and its keys end with the job. A committed `.amc` workspace is used as it is: set `AMC_VAULT_PASSPHRASE` from a
repository secret in the job's `env`.

A fresh workspace has no evidence yet. The action reports that as a result, not as a crash and not as a score: the step
summary and the PR comment say "AMC: no evidence yet", the badge reads "no evidence yet", `score` and `level` are empty,
and the gate fails when `target-level` is above 0, naming that reason. With `fail-on-drop`, the base branch is still
scored: a measured base with no evidence on this branch fails the gate as "evidence removed", and the comparison is skipped
only when neither branch has evidence. Capture evidence first (`amc adapters run --agent default --adapter generic-cli -- <your-agent-command>`), or score self-reported survey answers with `answers-file`.

## Advanced: Use Outputs in Downstream Steps

```yaml
- uses: AgentMaturity/AgentMaturityCompass/amc-action@<reviewed-commit-sha>
  id: amc
  with:
    target-level: '2'

- run: printf 'Score is %s (%s)\n' "$AMC_SCORE" "$AMC_LEVEL"
  env:
    AMC_SCORE: ${{ steps.amc.outputs.score }}
    AMC_LEVEL: ${{ steps.amc.outputs.level }}
```

## Advanced: Score-Drop Protection

```yaml
- uses: AgentMaturity/AgentMaturityCompass/amc-action@<reviewed-commit-sha>
  with:
    fail-on-drop: 'true'
    target-level: '3'
```

## License

MIT — see [LICENSE](../LICENSE).
