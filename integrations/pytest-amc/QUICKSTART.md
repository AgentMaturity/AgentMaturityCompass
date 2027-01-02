# pytest-amc Quick Start

Get AMC scoring integrated into your pytest workflow in 5 minutes.

## 1. Install

Install the plugin from this repository. AMC has not published it on PyPI. Replace `<reviewed-commit-sha>` with a commit you reviewed. The second line installs the last published release of AMC, 1.1.1:

```bash
pip install "pytest-amc @ git+https://github.com/AgentMaturity/AgentMaturityCompass.git@<reviewed-commit-sha>#subdirectory=integrations/pytest-amc"
curl -fsSL https://agentmaturity.co/install.sh | sh
```

## 2. Initialize AMC

```bash
cd your-project
export AMC_VAULT_PASSPHRASE='<a passphrase you keep>'  # signing commands need it later
amc init --minimal
```

This creates the `default` agent, which `--amc-agent-id` scores unless you name another.

## 3. Run Tests with AMC

```bash
pytest --amc-score
```

## 4. Add Threshold Gate

```bash
pytest --amc-score --amc-min-level 3
```

## 5. Add to CI

**.github/workflows/test.yml:**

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

## Example Output

```
collected 42 items

tests/test_agent.py ..........................................           [100%]
AMC gate FAILED: AMC: lowest layer level L2 is below the required L3

============================== 42 passed in 2.34s ==============================
```

The tests passed, but pytest ends with exit code 1. When the gate passes, the line reads `AMC: lowest layer level L3 meets the required L3`.

## Configuration

Add to **pytest.ini** or **pyproject.toml**:

```ini
[tool.pytest.ini_options]
addopts = "--amc-score --amc-min-level 3"
```

## Troubleshooting

**"AMC CLI not found"**
```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
which amc  # Should show path
```

**"Score returns L0"**
```bash
amc init --minimal  # if the project has no .amc workspace yet
```

## Next Steps

- [Full Documentation](README.md)
- [CI/CD Integration](../../docs/integrations/ci-cd.md)
- [AMC Scoring Guide](https://github.com/AgentMaturity/AgentMaturityCompass)
