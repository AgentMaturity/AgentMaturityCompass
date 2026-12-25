# pytest-amc

pytest plugin for Agent Maturity Compass (AMC) scoring and threshold gates.

## Installation

Install the plugin from this repository. AMC has not published it on PyPI. Replace `<reviewed-commit-sha>` with a commit you reviewed:

```bash
pip install "pytest-amc @ git+https://github.com/AgentMaturity/AgentMaturityCompass.git@<reviewed-commit-sha>#subdirectory=integrations/pytest-amc"
```

In a checkout of the repository:

```bash
cd integrations/pytest-amc
pip install -e .
```

## Prerequisites

The `amc` command must be on `PATH`, or `AMC_BIN` must name it. This line installs the last published release, 1.1.1:

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

The project needs an AMC workspace (`amc init --minimal`) with recorded work, and the shell that runs pytest needs the vault passphrase in `AMC_VAULT_PASSPHRASE`. Without them the gate fails and says why.

## Usage

### Basic Scoring

Score the workspace after the tests. The run fails when the recorded evidence does not verify:

```bash
pytest --amc-score
```

### Threshold Gates

Fail the test run when the lowest layer is below L3:

```bash
pytest --amc-score --amc-min-level 3
```

### Custom Agent ID

Score a specific agent:

```bash
pytest --amc-score --amc-agent-id my-agent
```

### CI/CD Integration

Example GitHub Actions workflow:

```yaml
- name: Run tests with AMC gate
  env:
    AMC_VAULT_PASSPHRASE: ${{ secrets.AMC_VAULT_PASSPHRASE }}
  run: |
    curl -fsSL https://agentmaturity.co/install.sh | sh
    pip install pytest "pytest-amc @ git+https://github.com/AgentMaturity/AgentMaturityCompass.git@<reviewed-commit-sha>#subdirectory=integrations/pytest-amc"
    pytest --amc-score --amc-min-level 3
```

## Options

- `--amc-score`: Score the workspace after the tests and fail the run when the gate fails
- `--amc-min-level N`: Lowest level that every layer must reach (0-5). The default, 0, checks only that the evidence verifies
- `--amc-agent-id ID`: Agent ID to score (default: "default")
- `--amc-allow-unverified`: Do not fail when the evidence does not verify

## Example Output

```
collected 42 items

tests/test_agent.py ..........................................           [100%]
AMC gate FAILED: AMC: lowest layer level L2 is below the required L3

============================== 42 passed in 2.34s ==============================
```

The tests passed, but pytest ends with exit code 1. When the gate passes, the line reads `AMC: lowest layer level L3 meets the required L3`.

## License

MIT
