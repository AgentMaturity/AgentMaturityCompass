# RECIPES.md — Copy-paste quick wins

These are the smallest useful AMC workflows.

## 1. Get a first score
```bash
curl -fsSL https://agentmaturity.co/install.sh | sh && amc
```

## 2. Add a CI trust gate
Start from:
- `.github/workflows/amc-score.yml`
- `docs/CI_TEMPLATES.md`

## 3. Use browser try-now
Start from:
- `website/playground.html`
- `docs/BROWSER_SANDBOX.md`

## 4. Record an existing CLI agent

Start AMC in a test workspace and configure the [generic launcher](adapters/generic-cli.md).
Replace `my_agent.py` with your program. AMC records the process. Model calls appear only if they pass through the gateway.
For other programs see [adapter capabilities](ADAPTER_COMPATIBILITY.md#built-in-declarations).

```bash
amc adapters run --agent default --adapter generic-cli -- python3 my_agent.py
```

## 5. Run an assurance pack
Use Shield-oriented workflows and assurance docs to test prompt injection, misuse, or leakage scenarios.

## 6. Create a compliance binder
Use compliance/reporting workflows when you need audit-oriented evidence outputs.

## Next
- `docs/START_HERE.md`
- `docs/AFTER_FIRST_SCORE.md`
- `docs/EXAMPLES_INDEX.md`
