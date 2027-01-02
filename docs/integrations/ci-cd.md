# CI/CD Integration Guide

This guide covers integrating AMC scoring into your CI/CD pipelines.

## GitHub Actions

### Option 1: Reusable Workflow (Recommended)

Call the `amc-score.yml` workflow of the AMC repository. Replace `<reviewed-commit-sha>` with a commit you reviewed. It installs the last published release, 1.1.1:

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run tests
        run: npm test

  amc-gate:
    needs: test
    uses: AgentMaturity/AgentMaturityCompass/.github/workflows/amc-score.yml@<reviewed-commit-sha>
    with:
      agent-id: my-agent
      target-level: 3
      fail-below: true
```

### Option 2: Direct Integration

```yaml
- name: Install AMC
  run: curl -fsSL https://agentmaturity.co/install.sh | sh

- name: AMC gate
  env:
    AMC_VAULT_PASSPHRASE: ${{ secrets.AMC_VAULT_PASSPHRASE }}
  run: amc ci check --min-level 3 --agent my-agent
```

`amc ci check` reads the recorded evidence of the `.amc` workspace in the checkout. It ends with exit 1 when the level is lower.

### Option 3: PR Gate with Comments

Add the `amc-action` step to a workflow of your own. It scores every pull request, posts the result as a comment, makes a badge and fails when the level is below `target-level`:

```yaml
- uses: AgentMaturity/AgentMaturityCompass/amc-action@<reviewed-commit-sha>
  with:
    target-level: '3'
```

The [action's guide](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/amc-action/README.md#score-maturity-on-pull-requests) has the complete workflow file with the permissions it needs.

## pytest Integration

### Installation

Install the plugin from this repository. AMC has not published it on PyPI.

```bash
pip install "pytest-amc @ git+https://github.com/AgentMaturity/AgentMaturityCompass.git@<reviewed-commit-sha>#subdirectory=integrations/pytest-amc"
```

### Basic Usage

```bash
# Score after the tests. The run fails when the recorded evidence does not verify.
pytest --amc-score

# Fail below L3 as well
pytest --amc-score --amc-min-level 3

# Custom agent ID
pytest --amc-score --amc-agent-id my-agent
```

### pytest.ini Configuration

```ini
[pytest]
addopts = --amc-score --amc-min-level 3
```

### GitHub Actions with pytest

```yaml
- name: Install dependencies
  run: |
    pip install pytest "pytest-amc @ git+https://github.com/AgentMaturity/AgentMaturityCompass.git@<reviewed-commit-sha>#subdirectory=integrations/pytest-amc"
    curl -fsSL https://agentmaturity.co/install.sh | sh

- name: Run tests with AMC gate
  env:
    AMC_VAULT_PASSPHRASE: ${{ secrets.AMC_VAULT_PASSPHRASE }}
  run: pytest --amc-score --amc-min-level 3
```

## Badge Generation

### Static Badge (shields.io)

```markdown
[![AMC Score](https://img.shields.io/badge/AMC-L3-green)](https://github.com/AgentMaturity/AgentMaturityCompass)
```

### Dynamic Badge (from CI)

The `amc-action` step of option 3 puts the badge into the pull request comment.

## Best Practices

1. **Run AMC after tests pass** - Don't waste CI time scoring failed builds
2. **Use consistent agent IDs** - `pr-123`, `main`, `staging` for different contexts
3. **Set appropriate thresholds** - L2 for development, L3 for production
4. **Generate artifacts** - Save `amc-result.json` for historical tracking

## Next Steps

- [Scoring Methodology](../SCORING_METHODOLOGY.md)
- [After the First Score](../AFTER_FIRST_SCORE.md)
