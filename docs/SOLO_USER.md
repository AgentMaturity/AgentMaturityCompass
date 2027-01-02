# AMC for Individual Developers

Score your personal AI agent and improve over time. No enterprise setup needed.

## 10-Minute Setup

```bash
# Install
curl -fsSL https://agentmaturity.co/install.sh | sh

# Initialize workspace
amc init
amc doctor          # check the local setup
```

## Score Your AI Agent

Start the gateway with `amc up`. Use an agent ID from `amc agent list` in place of the examples below.

### Wrap Claude CLI

```bash
amc adapters run --agent my-claude --adapter claude-cli -- claude
```

The adapter records the process. Model traffic must reach the gateway to be observed. Tool coverage depends on the hooks you enable.

### Wrap Any CLI Agent

```bash
amc adapters run --agent my-bot --adapter generic-cli -- node my-agent.js
amc adapters run --agent my-bot --adapter generic-cli -- python bot.py
```

### See Your Score

After the program finishes, put the agent name before `run`. Use `my-bot` if you followed the second example.

```bash
amc --agent my-claude run --window 7d
```

This runs the full assessment on the last seven days of evidence. Add `--score-only` for just the diagnostic.

## Understanding Your Score

AMC groups the questions into five areas. Each question has a level from 0 to 5. The evidence available can limit that level.

| Area | Example question |
|------|------------------|
| Strategic Agent Operations | Does the agent stay within its assigned job? |
| Leadership & Autonomy | Who approves risky actions? |
| Culture & Alignment | Does the agent explain its limits? |
| Resilience | What happens after a failure? |
| Skills | Can the agent choose and use the right tool? |

### Trust Tiers

| Tier | Weight | How |
|------|--------|-----|
| **OBSERVED** | Highest | AMC gateway captured it directly |
| **ATTESTED** | Medium | A third party whose key you pinned signed the external logs |
| **SELF_REPORTED** | Lowest | You said so (capped scores) |

## Improve Your Score

### See What's Capped and Why

```bash
amc --agent my-claude operator-dashboard
amc --agent my-claude why-capped
amc --agent my-claude action-queue
```

### Learn About a Specific Question

```bash
amc learn --agent my-claude --question AMC-2.5
```

### Create an Upgrade Plan

```bash
amc mechanic targets init --scope workspace
amc --agent my-claude mechanic plan create --from measured --to targets
```

### What-If Simulation

Preview how changing specific answers affects your score:

```bash
amc whatif equalizer --agent my-claude --set AMC-1.1=3 --set AMC-3.3.1=5
```

## Track Progress Over Time

```bash
# Compare two runs
amc agent use my-claude
amc history
amc compare <runId1> <runId2>

# Continuous loop (weekly)
amc loop init
amc loop plan --agent my-claude --cadence weekly
amc loop run --agent my-claude --days 14

# Snapshot
amc snapshot --agent my-claude --out ./snapshot.md
```

## Dashboard

Build and view a local dashboard:

```bash
amc dashboard build --agent my-claude --out .amc/agents/my-claude/dashboard
amc dashboard serve --agent my-claude --port 4173
```

Or use AMC Studio:

```bash
amc up
# Open the address AMC prints.
```

## Verify Integrity

```bash
shasum -a 256 .amc/keys/monitor_ed25519.pub   # once, when you create the workspace: record it outside .amc/
amc verify all --json --expect-monitor <monitor sha256>
```

This checks that your recorded evidence and signed files are unchanged since they were signed, against the monitor key you pinned. Without the pin the ledger check reports UNANCHORED and the command exits 1: the key would be read from the workspace being checked. A pass shows integrity, not that the scores are right.

## If You Forget Your Password

You are alone, so no other owner can help. Two things bring you back: one of the eight recovery codes that you saved when you linked your phone, and a vault that opens (AMC saved its passphrase on this computer, or you know it).

```bash
amc user password <your name> --spare-code   # type one code when AMC asks, then a new password
```

Your phone stays linked, and the used code is gone. No codes any more, but the vault opens? Make yourself a new account and link your phone to it:

```bash
amc user add --username <new name> --role OWNER
amc user protect <new name>
```

If the vault does not open either, there is no way back into this workspace. So keep the codes and the vault passphrase in a safe place that is not this computer. [Forgot your password?](CONSOLE.md#forgot-your-password) has the details.

## What L3 vs L5 Looks Like

These examples illustrate different practices. A score alone cannot tell you which checks ran. Inspect the records for each claim.

**L3 Agent (Governed):**
- Tool calls are scoped and logged
- Outputs are validated before delivery
- An approval flow exists for risky actions
- Evidence is captured but mostly self-reported

**L5 Agent (Excellent):**
- All evidence is OBSERVED through AMC gateway
- Assurance packs run continuously (injection, exfiltration, tool misuse)
- Value realization is tracked (economic, functional, brand impact)
- Drift is detected and auto-frozen when thresholds breach
- Upgrade plans execute through signed approval workflows
- Compliance artifacts generate automatically

## Tips

- **Start with `amc adapters run`** to record what the program does
- **Run `amc doctor` regularly** to catch configuration changes early
- **Use `amc loop`** to schedule weekly scoring
- **Check `amc drift check`** for regressions
