# One-command fix — `amc run --fix`

AMC does not just grade an agent; it can hand you the fixes. `amc run --fix`
scores the agent across all eight surfaces and then generates a **signed,
prioritized fix plan** that turns every weak surface into a concrete next step.

```bash
amc run --fix
```

For each surface below target the plan gives you:

- **The problem**, in plain language (the flagged gap for that surface).
- **The fix** — what to do to raise it.
- **The exact one-command to apply it** (reusing AMC's own commands — `amc
  domain apply`, `amc vault init`, `amc monitor`, `amc comply init`, `amc
  passport create`, `amc shield analyze`, `amc improve`), so nothing is invented.
- **A generated starter artifact where one applies** — e.g. a ready-to-review
  `guardrails.yaml` for Enforce or a `metrics.yaml` for Watch.

The whole plan is canonicalized and hashed into a tamper-evident receipt, and
written to `.amc/fix-plan/<runId>/`:

```
.amc/fix-plan/<runId>/
  fix-plan.json        # the signed plan (with receiptHash)
  fix-plan.md          # human-readable
  enforce-guardrails.yaml   # generated starter artifacts (when applicable)
  watch-metrics.yaml
```

## Use a plan with the CI check

Compare signed question levels and request a fix plan in one full assessment. Shield can contact the configured model. Check its destination and cost first.

```bash
amc run --ci --fail-below regression --fix
```

A lower question level blocks the comparison. Check the command output for a saved plan and review its recommendations before applying any of them. An incomplete assessment cannot produce this plan. A valid plan signature identifies the signer and protects the recorded content. Test any proposed changes and score the agent again to see their effect.

For a local comparison that needs no model request, use `amc run --score-only --ci --fail-below regression`. See [baseline requirements and limits](GITHUB_ACTION.md).
