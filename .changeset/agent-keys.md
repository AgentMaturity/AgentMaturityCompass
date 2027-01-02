---
"agent-maturity-compass": minor
---

An owner can give one agent a key of its own for an AI company, so that its bill can be told apart: on the page of the agent under **A key of its own** (Pro), or with `amc credentials agent`. AMC tests the key first and proposes its name, like `AGENT_SHOP_ANTHROPIC_API_KEY`. The agent then never uses the usual key, no other agent can use this one, and when it is missing the agent waits instead of spending somebody else's money. The names stand in the signed file `.amc/ais.yaml`.

`POST /api/v1/a4/connections/keys` takes `agent` with `status`, answers then with the name that AMC proposes (`agentKeyName`), and has a new action `agent-key`. The chat options say in `credential.problem` why an agent cannot use its own key.

Error notes on the pages no longer begin with a code such as `A4_KEY_REFUSED`.

freeze-exception: SH-UI - `amc credentials agent` Show or choose a key that only one agent uses, so that its bill can be told apart.
