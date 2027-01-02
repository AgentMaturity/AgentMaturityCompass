# Compare agent assessments in CI

Use the root GitHub Action to catch a drop in a question’s maturity level. It reads the current agent’s evidence and signed history. The default check runs locally without sending prompts to a model.

### What it installs

The action builds AMC from its own checkout, at the commit you name. It needs no published release. The last published release, 1.1.1, is older than this action and does not know the `regression` check.

## Prepare a baseline

1. Use a trusted runner with the AMC workspace, signing access and a monitor key fingerprint verified outside that workspace. Keep secrets away from untrusted pull requests. A fresh checkout alone has no assessment history.
2. Record the agent’s work. Run `amc run --score-only --json` from the workspace and review the evidence. Save the `reportJsonSha256` from an accepted assessment in a protected setting to compare every release with that report.
3. Keep the signed history, ledger and workspace together. A digest identifies the report. It cannot replace a missing report. After the agent works again, run the check.

```bash
amc run --score-only --ci --fail-below regression
```

To choose a specific baseline, add `--baseline-sha256 "$REVIEWED_DIGEST"`. With no pin, AMC keeps the highest level earned on each question across comparable earlier assessments. If a level falls, running the same check again still fails. An improvement on another question cannot offset the loss.

## Example workflow step

Run this in the prepared workspace. Replace the placeholder with a commit you reviewed. Omit the `with` section to use the highest prior levels.

```yaml
- uses: AgentMaturity/AgentMaturityCompass@<reviewed-revision>
  with:
    baseline-sha256: ${{ vars.AMC_REVIEWED_DIGEST }}
```

An unset or empty variable selects the history comparison. If a fixed reference is mandatory, check that the protected variable is set before this step.

| Input | Default | Effect |
|---|---|---|
| `fail-below` | `regression` | Compare signed question levels. Choose a letter grade from A+ to F to require that minimum in a full assessment. |
| `baseline-sha256` | Empty | Use one reviewed report from the same agent’s trusted history. Works only with `regression`. |
| `fix` | `false` | With `true`, request the full assessment and a plan with next steps under `.amc/fix-plan/`. The plan is not signed. Check that it was written before relying on it. |

## Read the result

A passing comparison means the agent kept every level it previously demonstrated on the questions AMC could measure. At least one applicable question must have reached L1 or higher. For each positive level, AMC needs an accepted observation that matches an original ledger entry signed by an admitted writer for this agent. An import, a system record or a different agent’s record alone cannot qualify. L1 remains a declaration. Observing an event cannot prove that the answer was correct.

AMC checks the agent, target profile, methodology, question set, window length and exclusions. The output lists how many questions are still at L0. A question that falls back to L0 blocks the job, even if another question improves. Questions with no prior positive level cannot earn comparison credit. An approved exclusion requires no observation. Use `--json` to inspect `gate.comparedIds`, `gate.unmeasured`, `gate.losses` and `gate.evidenceStatus`.

Two runs can reuse the same evidence. A passing check can cover just one question or carry a low-integrity warning. Use it to spot a change internally. A decline in evidence readiness blocks the comparison, and invalid signatures, a failed required proof or a trust violation also block it. Review the evidence and required controls separately before authorizing deployment.

The job blocks when the current report is incomplete, the history cannot be verified, a comparable baseline is missing or a level falls. More than 20% excluded, or an entire layer excluded, makes the assessment incomplete. For the default 244 questions, the 49th exclusion exceeds the limit. If the set of applicable questions changes, review a comparable assessment and use its digest.

## Full assessments

A letter minimum or `fix: "true"` runs the full assessment. Shield can make requests to the configured model. Review the destination, permissions, data and cost first. Combining a letter grade or a fix request with `--score-only` fails. When requesting a fix with the regression check, a failed module also blocks the job.

The combined grade is a workspace self-assessment. The default bank has 244 questions. Four can reach L2 and one can reach L5. Shield counts all 1,235 scenarios. The 119 industry scenarios that have no binary score stay in the denominator. The **78/100 (C+) upper bound** assumes six other modules earn 100. The current compliance mapping leaves applicability unresolved, so this upper bound does not establish an achievable grade. A grade cannot certify safety, compliance or fitness for deployment.

Run `pnpm run check:gates` after building to check the reach table and default. The separate `amc-action/` workflow uses target levels and its own evidence checks.

## Installation

The root Action sets up pnpm 10.33.0 and Node.js 22 and builds AMC from its own checkout (`pnpm install --frozen-lockfile`, then `pnpm run build`). This takes longer than installing a package. Later steps of the same job use that Node.js too; if they need another version, set it up after this step. Releases through v1.1.1 predate this Action, so name a commit and not one of their tags.
