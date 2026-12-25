# Value Contracts

Value contracts define what "value" means for a scope and how AMC scores it deterministically.

The workspace uses `.amc/value/contracts/workspace.yaml`. Agents use `.amc/value/contracts/agents/<agentId>.yaml` and need their own contract. A node can add a contract in `.amc/value/contracts/nodes/<nodeId>.yaml`. A node inherits workspace rules only while **both** the node file and its signature are absent.

Changing rules for a node leaves the workspace and agents untouched. The scope in a contract must match its destination. If an older installation saved a node contract at the workspace path, keep a protected copy, restore the workspace contract and apply the node contract to the correct node. Check both scopes before resuming reports.

## Contract Structure

A contract defines:

- Agent profile (`agentType`, domain, deployment)
- KPI list with deterministic normalization ranges
- Per-KPI impacts on value dimensions
- Trusted evidence sources and trust tiers
- Baseline window and attribution method
- Constraints (for example, forbidding self-reported data from affecting economic value)

## Built-In Templates

Starter templates are included for:

- `code-agent`
- `support-agent`
- `ops-agent`
- `research-agent`
- `sales-agent`
- `other`

## CLI

```bash
# initialize policy + default contract assets
amc value init

# create an agent contract from built-in template
amc value contract init --scope agent --id agent-1 --type code-agent

# inspect and verify
amc value contract print --scope agent --id agent-1
amc value contract verify --scope agent --id agent-1

# apply a custom contract file
amc value contract apply --file ./contract.yaml --scope agent --id agent-1
```

## Safety Rules

- Only OWNER/OPERATOR can apply contracts.
- Calculating a new report requires a valid signature on the contract and the policy. An edited policy cannot disable its own signature check.
- Agent lease-auth cannot mutate value contracts.
