# Fleet Mode

Fleet Mode lets one AMC workspace look after many agents. Each agent has its own context, targets and runs, and all
of them share one signed evidence ledger (the log of records AMC keeps).

## Files

- `.amc/fleet.yaml` + `.amc/fleet.yaml.sig`
- `.amc/current-agent`
- `.amc/agent.config.yaml` + `.sig` (the workspace's own agent, called `default`)
- `.amc/agents/<agentId>/agent.config.yaml` + `.sig` (each named agent, with its owner when one is set)
- `.amc/agents/<agentId>/context-graph.json`
- `.amc/agents/<agentId>/targets/*.target.json`
- `.amc/agents/<agentId>/runs/*.json`
- `.amc/agents/<agentId>/reports/*.md`
- `.amc/agents/<agentId>/incidents/*.json` (freezes)

## Setup

```bash
amc fleet init --org "Acme AI Ops"
amc agent add
amc agent list
amc agent use salesbot
amc fleet tag salesbot --owner "Priya Shah"
```

`amc agent add` asks what the agent does, its name and its AI. The vault passphrase comes first, and the AI that your new
chats begin with stands at the top of the list. Ollama, LM Studio, vLLM and llama.cpp stand there by name, each with its own
address on this computer. AMC makes the id from the name and fills in the rest. `--details` asks for the role, the field, the
risk, the address and the key as well. In a script, give the answers in the command:

```bash
amc agent add --name "Sales Bot" --id salesbot --job "Answer questions about our prices" --ai openai
```

`amc provider list` shows the ids of the AIs. `--address` names the web address of an AI that AMC does not know, and `--key`
the name of the key for it, or `none`. `amc provider add --agent salesbot` gives the agent another AI later, and the path on
the AMC gateway that its programs need. The other agents keep theirs.

AMC writes a first `.amc/fleet.yaml` when it makes the workspace, and `amc fleet init` puts your own name into it. Once the
file holds settings of your own, the command leaves it as it is and says so. Change the file, then sign it with
`amc fix-signatures`.

`amc fleet tag <agent> --owner "<name>"` names the person or team answerable for an agent. `--env` still sets the
environment, and both can be given together. AMC then saves both, or neither when it cannot read a file it needs.

## Which agent a command means

A command or a request about scores, runs or an agent's settings takes the agent you name (`--agent <id>`, or `agentId`
in a request). When you name none, AMC takes, in this order:

1. the agent in `AMC_AGENT_ID`
2. the agent you chose for this folder with `amc agent use <id>`
3. the only agent in the folder

When the folder holds several agents and none of these says which one you mean, AMC scores nothing. It lists the agents
and asks for the name (exit code 1; in a request the answer is 409 with the code `AGENT_NOT_NAMED`). Two ways to answer:

```bash
amc --agent salesbot history   # name the agent for one command, before the command
amc agent use salesbot         # choose it for this folder; "amc agent use default" chooses the folder's own agent
```

Commands that record an agent at work (`amc wrap`, `amc supervise`, `amc connect`) do not ask. They use the folder's
current agent, which is `default` until you choose one.

Setup selects `default` by itself, and that alone is not your choice. A folder below `.amc/agents` counts as an agent only
when it has an `agent.config.yaml`, so a mistyped name does not make AMC ask.

History and `latest` show the runs of one agent only. The latest run is the newest one, also when that run failed. A run you
name by its id is found whichever agent it belongs to. Name an agent as well, and AMC looks only among that agent's runs.

## Your agents at a glance

```bash
amc fleet status --inventory            # one block per agent, in words
amc fleet status --inventory --json     # the same as JSON
amc fleet status --csv > fleet.csv      # the same as a spreadsheet file
amc fleet status --inventory --window 7d
```

For each agent the inventory shows:

- **Owner**, and how many agents have none.
- **Runs on**: the runtime and its version, taken from the sessions that registered with AMC's hooks. A Claude Code
  or Pi release AMC has not qualified is marked as such.
- **Last record** includes records linked through the opening of a chat. A person's approval can move this time
  forward. AMC leaves out stop records. The time alone cannot tell you whether the agent is working.
- **Hooks**: which hook is installed, in which mode, and whether control is verified for a registered session.
- **Budget**: the daily limit from the signed budgets file, or "none".
- **Frozen**: yes or no.
- **Cost**: see below.
- **Still needs**: what the agent lacks from the fleet minimum: an owner, a budget, verified control and a qualified
  runtime release. Verified control is named only where Claude Code or Pi is connected. This is a list for you to act on; nothing is
  blocked because of it.

Open **Agents** (`/console/fleet`) and find **Inventory and shared work**. Choose **Download as CSV** or **Download as JSON**. Choose **Pro** behind your picture to see the table. Studio answers `GET /api/v1/fleet/inventory` (add `?format=csv` for the spreadsheet file, `?window=7d` for
another cost window). Reading the inventory writes nothing.

Use `GET /api/v1/fleet/inventory?light=1` for JSON without costs. Both forms include the agent's job, the most
recent model AMC recorded, the number of watched runs and the result of checking the limits. A missing limit
result means AMC could not check it. `GET /api/v1/console/limits-today?agentId=default` gives the counts behind
the result. These figures can be up to one minute old.

An owner signed in to Studio can send `POST /api/v1/fleet/quiet` with `{"agentId":"default","everyHours":24}`.
Use the same browser request headers as other owner setup changes. Choose a whole number from 1 to 168 or use
`null` to clear the interval. Inventory compares the last record with this interval in elapsed hours. Without a
first record there is no overdue time. A false `quietKnown` means AMC could not verify the setting. A false
`lastSeenKnown` means AMC could not check the records. In either case AMC cannot tell whether the agent is
overdue. This check runs when you read the inventory. It sends no messages.

For the same totals as `amc usage`, use `GET /api/v1/usage`. It leaves out web searches, pictures, test runs and questions from your
own programs. It starts at local midnight on the first day of the month by default. You can give `since` and
`until` as ISO times with a time zone. Check the returned window and the number of requests with unknown prices.
For each group, including each agent and AI company pair, `usd` adds only priced calls. It stays `null`
when no price is known. If `unknownRequests` is positive, the amount covers only part of the work.
A failed check gives `known: false` and no totals.

In the CSV, a cell that starts with `=`, `+`, `-` or `@` gets a leading `'`, so a spreadsheet shows it as text and
does not run it as a formula.

### Cost

Cost per agent and per owner is an **estimate** from the token counts AMC recorded and the model price list, or the
cost the provider reported. Calls from case-execution sessions (eval suite attempts, judge sessions, the evolve editor and experiment trials) are included, and the page says so. A call to a model with no price, or a
call with no usage report, is shown as **not known**, never as zero. Only calls that went through AMC are counted. The
default window is the last 30 days.

## Agents AMC has seen but nobody registered

The inventory also lists names AMC found in its records or in a hook setup that are not registered agents. They are
shown as AMC recorded them, escaped, and they never become registered agents on their own. To add one on purpose:

```bash
amc agent add --from-observed support-bot --owner "Support team"
```

AMC refuses a name that is not a plain agent id (1 to 64 lower-case letters, digits, `-` and `_`; no `/`, `\` or
`.`). It fills in placeholders for the role, tasks and provider; edit them when you know them.

## Freeze an agent now

1. Sign in as an owner. Open **Agents** and choose the registered agent. On **My agent**, press **Stop it**. Picking a reason stops changes immediately. To write your own reason, enter it and press **Stop it** again. Leave private details out.
2. Check the agent's records. Reading stays available. An action already running may finish. Other agents can keep working.
3. To resume, choose **Let it work again**. Review every stop listed, fill in **What did you find?** and press **Let it work again**. This can lift several incidents, including drift stops. Check the result. A separate workspace stop still applies.

For a single incident, use the terminal commands below.

```bash
amc fleet status --freeze support-bot --reason "Sent refunds it should not have"
```

The owner sends `POST /api/v1/fleet/freeze` with `{"agentId": "...", "reason": "..."}`. To lift one incident, send `POST /api/v1/fleet/freeze/lift` with the same fields and `incidentId`.

A freeze writes a signed freeze incident and a signed audit row (`FLEET_AGENT_FROZEN`) that names who froze which
agent and why. Every action above read-only is then refused for that agent until a person lifts the freeze:

```bash
amc freeze lift --agent support-bot --incident <incident id> --reason "<why it is safe again>"
```

**What a freeze does not do.** A freeze stops only calls that are routed through AMC (for example its tool hub, the
native agent's tools and hooks in control mode). An agent that calls a model or a tool directly, without AMC in the path, is not stopped.

Lifting a freeze needs a person. Every way of lifting one (`amc freeze lift`, the SDK, Studio's lift routes) is
refused in a process that carries an agent marker (for example one started by Claude Code, Codex, Gemini CLI or pi)
and in a workspace in agent mode, and Studio's lift routes also need an OWNER session, never an agent's lease. Use your own account to lift a stop.

If a workspace stop is active, review it first. **Stop every agent** opens a different page (`/console/stop-all`). An owner gives a reason and presses **Stop every agent** there. A full stop blocks new actions and AI questions through AMC, including chats. Close programs AMC only watches where they run. To lift workspace stops, review the reports, enter what you found and choose **Open work again**. Check individual stops separately.

If AMC cannot read its records, the inventory says cost and last seen are **not known** (for each agent and each
owner) rather than showing zero or "never".

## Delegations: time-window overlap

`amc fleet trust-add-edge` declares that one agent hands work to another. `amc fleet trust-receipts` then counts, for
each declared delegation, how many of the first agent's recorded calls had any activity from the second agent within
60 seconds:

```bash
amc fleet trust-receipts --window 12h
```

This is a **time-window overlap**, a heuristic. It compares times only: it checks no signatures and does not show
that one call led to the other. `--window` takes a whole number and a unit: `30s`, `45m`, `12h` or `30d`. Anything
else is refused.

## Per-agent operations

Use the global `--agent` option or set the current agent with `amc agent use`:

```bash
amc --agent salesbot run --window 14d
amc --agent salesbot target set --name default
amc --agent salesbot tune --target default
```

## Fleet report

```bash
amc fleet report --window 30d --output .amc/reports/fleet.md
```

The fleet report includes:

- overall score and IntegrityIndex per agent
- top target gaps
- model and provider usage
- a cross-agent heatmap over the default diagnostic question bank
- governance and honesty hotspots
- gaps in OBSERVED evidence
