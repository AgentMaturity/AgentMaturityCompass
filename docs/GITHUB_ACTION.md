# Run AMC in CI (GitHub Action)

Use the root Action to compare eight checks with a minimum grade. Run it against a workspace with approved evidence and a separately pinned monitor key. An empty checkout cannot demonstrate that the agent did its job. A passing grade alone cannot authorize deployment.

```yaml
name: agent-trust
on: [pull_request, push]

jobs:
  amc:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # Replace <release-tag> with a release that ships action.yml (see Notes); never @main.
      - uses: AgentMaturity/AgentMaturityCompass@<release-tag>
        with:
          fail-below: C+     # omit to follow the default for the pinned release
          fix: "true"        # also generate a signed fix plan for any gaps
```

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `fail-below` | `C+` | Fail the job if the overall grade is below this (`A+`…`F`). |
| `fix` | `false` | Also run `amc run --fix` to generate a signed fix plan for any gaps. |

## How high can the grade go?

With all 244 questions included, only four can currently reach L2. One can reach L5. The diagnostic therefore contributes about five points out of 25 to the combined result. Shield includes 1,235 scenarios. Its 119 executed industry scenarios carry no binary pass credit. Even if every other scenario passes, Shield reaches 90/100. Assuming 100 on the remaining six modules gives an upper bound of **78/100 (C+)**. The default requires 77. A minimum of B− would require 80. Explicit thresholds still apply unchanged.

The build compares the root Action default with the grade calculated from the question gates, layer weights and module weights. Run `pnpm run check:gates` after building to see the table. Each CI run prints the calculated ceiling separately from the measured grade. Excluding questions never moves the default. Excluding more than 20% or every question in a layer withholds the grade even if the chosen minimum is F.

This calculation describes the full question bank. Whether one workspace can supply the remaining six modules with the necessary records is a separate operational test. The `amc-action/` subdirectory has its own level and regression checks.

## What you get in the PR

- **Inline annotations** on the failing surfaces (via `amc run --ci`).
- **A hard gate**: the job exits non-zero when the grade is below `fail-below`,
  so the PR can be blocked until the agent meets the bar.
- **A fix plan** (when `fix: "true"`) staged under `.amc/fix-plan/` with the
  exact one-command to close each gap — so a red check comes with its remedy.

## Equivalent local command

The Action is a thin wrapper over the same command you run locally, so CI and
your terminal agree:

```bash
amc run --ci --fail-below C+ --fix
```

## Notes

- The Action installs the AMC release named by the `VERSION` line in
  `action.yml`: it downloads that release's package and `SHA256SUMS` from GitHub
  Releases and refuses a package whose checksum does not match. The release
  tooling sets `VERSION` when a release is cut, so a release tag installs itself.
- Pin `uses:` to a release tag that contains `action.yml`, or to a commit you
  reviewed, never `@main`. Releases up to v1.1.1 predate `action.yml`. A commit
  between releases names the release being prepared in `VERSION`, and its
  install step fails until that release is published.
