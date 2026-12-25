# One-command fix — `amc run --fix`

AMC does not just grade an agent; it can also tell you what to do next. `amc run --fix`
scores the agent across all eight surfaces and then saves a **prioritized fix
plan** with a next step for every weak surface.

```bash
amc run --fix
```

For each surface below target the plan gives you:

- **The problem**, in plain language (the flagged gap for that surface).
- **The fix** — what to do to raise it.
- **The command to run next**, one of AMC's own, for example `amc up`, `amc connect`
  or `amc --agent <id> improve`. It names the agent where a folder with several agents needs that.
  When a signed rule file does not check, the Enforce step names `amc doctor`.
  Where the workspace has a vault, the Vault step names `amc verify --repair`. That command
  says what does not check and changes nothing. The Comply and Fleet steps name the command that
  comes next for what is there. Neither writes an existing compliance list or fleet file anew.
- **Starter values** for rules and monitoring. AMC does not read these files. You enter
  the values by hand, and the comments in each file say where, for example under
  **House rules**.

AMC applies no step by itself.

If the `domain` in the agent's settings belongs to one of the seven stations, as `healthcare`
belongs to health, the Enforce step also names `amc domain apply` for that station, until the
agent has those rules. The command adds proposed rules to the agent's instructions. AMC does not
enforce a proposal. For any other agent the plan offers no such rules.

While AMC has seen nothing of the agent, there is nothing to grade. The plan then lists its steps
without grades, and `fix-plan.json` has `null` for them.

The plan has a fingerprint, `receiptHash`: a SHA-256 hash that changes when the plan changes. The
plan is not signed, so the fingerprint does not show who wrote it. AMC saves these files in
`.amc/fix-plan/<runId>/`:

```
.amc/fix-plan/<runId>/
  fix-plan.json        # the plan (with receiptHash)
  fix-plan.md          # human-readable
  enforce-guardrails.yaml   # starter values to enter by hand (when applicable)
  watch-metrics.yaml
```

## Use a plan with the CI check

Compare signed question levels and request a fix plan in one full assessment. Shield can contact the configured model. Check its destination and cost first.

```bash
amc run --ci --fail-below regression --fix
```

A lower question level blocks the comparison. Check the command output for a saved plan and review its recommendations before applying any of them. An incomplete assessment cannot produce this plan. Test any proposed changes and score the agent again to see their effect.

For a local comparison that needs no model request, use `amc run --score-only --ci --fail-below regression`. See [baseline requirements and limits](GITHUB_ACTION.md).
