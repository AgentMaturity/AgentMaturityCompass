# AMC MCP Server

**Give your AI coding assistant real-time AMC trust scoring and agent governance capabilities.**

The AMC MCP Server exposes AMC's scoring, guide, compliance, and transparency capabilities to any MCP-compatible AI coding assistant via the [Model Context Protocol](https://modelcontextprotocol.io).

Supported clients: Claude Code, Cursor, GitHub Copilot (VS Code), Windsurf, Kiro, Codex, IntelliJ with Junie, and any other MCP-compatible tool.

---

## Transport

`amc mcp serve` supports **stdio only**. Run it as a subprocess. It has no remote HTTP endpoint. The native MCP client can separately connect to a remote service. A local MCP program runs with your user account's permissions. Review its command and configuration before starting it.

## Quick Start (3 steps)

```bash
# 1. Install AMC globally
curl -fsSL https://agentmaturity.co/install.sh | sh

# 2. Add to your IDE's MCP config (see configs below)

# 3. Ask your AI assistant: "What's the trust score for my agent?"
```

The page Connections shows the line for each assistant: choose "Pro", then "Connect something". Use the assistant in the folder where AMC works.

Or print ready-to-paste configs:

```bash
amc mcp config
```

---

## IDE Configurations

### Claude Code
File: `.mcp.json` in the project's top folder (Claude Code does not read `.claude/mcp.json`). You can also let Claude Code write it: `claude mcp add --transport stdio --scope project amc -- amc mcp serve`.
```json
{
  "mcpServers": {
    "amc": {
      "command": "amc",
      "args": ["mcp", "serve"]
    }
  }
}
```

### Cursor
File: `.cursor/mcp.json`
```json
{
  "mcpServers": {
    "amc": {
      "command": "amc",
      "args": ["mcp", "serve"]
    }
  }
}
```

### Windsurf
Windsurf's documents call it Devin Local and name `.devin/mcp_config.json`. AMC does not check whether your version expects the key `mcpServers` inside that file.
```json
{
  "mcpServers": {
    "amc": {
      "command": "amc",
      "args": ["mcp", "serve"]
    }
  }
}
```

### VS Code (Copilot)
File: `.vscode/mcp.json`. VS Code keeps the servers of this file under `servers`.
```json
{
  "servers": {
    "amc": {
      "command": "amc",
      "args": ["mcp", "serve"]
    }
  }
}
```

### Codex
AMC does not check whether your version of Codex reads this text. The same is true for Zed.

File: `~/.codex/config.toml`. You can also let Codex write it: `codex mcp add amc -- amc mcp serve`.
```toml
[mcp_servers.amc]
command = "amc"
args = ["mcp", "serve"]
```

### Zed
File: `~/.config/zed/settings.json`. To put AMC itself into Zed as an assistant, use `amc editor zed` ([AMC in your editor](ACP.md)).
```json
{
  "context_servers": {
    "amc": {
      "command": "amc",
      "args": ["mcp", "serve"]
    }
  }
}
```

### Kiro
File: `.kiro/mcp.json`
```json
{
  "mcpServers": {
    "amc": {
      "command": "amc",
      "args": ["mcp", "serve"]
    }
  }
}
```

---

## Available Tools

### Claim labels

Every successful tool result carries a claim label from the shared service in `src/claims/eligibility` (see [CLAIM_KINDS.md](CLAIM_KINDS.md)). The result text comes first; a second text block holds the canonical claim line and a pointer to the legend, so JSON output stays parseable:

```
Claim: Self-reported · Result: not evaluated (this result is not yet bound to claim-eligible evidence) · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: applicable
Claim kinds: see docs/CLAIM_KINDS.md
```

The same fields are in `structuredContent`: `{ claimKind, statusDimensions, claimLabel }`. Some clients ignore `structuredContent` without an output schema, so the text line is the label that is always present. Errors (`isError`) carry no claim.

| Tool | Claim source |
| --- | --- |
| `amc_quickscore`, `amc_get_guide`, `amc_transparency_report`, `amc_score_agent`, `amc_get_recommendations` | The agent's latest diagnostic run when this workspace's auditor key sealed it (`envelopeForDiagnosticReport`); otherwise not evaluated |
| `amc_query_diagnostic` | The run it shows, on the same terms |
| `amc_check_compliance` | A regulated result that is not evaluated as a whole: AMC does not know which controls apply to the agent. Each framework has its own line |
| `amc_score_sector_pack`, `amc_score_industry_pack` | The regulated self-assessment envelope: self-reported, never a pass, at most level 1 |
| `amc_list_industry_packs`, `amc_get_industry_pack`, `amc_industry_station_summary` | Catalog data, not a result about an agent: not evaluated |
| `amc_list_agents`, `amc_list_evidence` | The listing itself is not evaluated; each agent shows its latest run's claim kind, and each evidence event shows the kind of its effective trust tier |
| `amc_look` | A reading of the workspace at this moment. The cards themselves are not evaluated |
| `amc_incident_clocks` | A regulated listing that is not evaluated: deadlines run from operator-recorded trigger and notice times, and applicability is unresolved |
| `amc_a4_project`, `amc_a4_readiness` (A4 preview) | The readiness evaluator's own envelope (`claim` of `amc.a4-readiness/v1`), never one composed by the tool; it is evaluated in the MCP process, where `signing.available` reads `WAITING` (see A4 Forge tools) |
| `amc_a4_conformance` (A4 preview) | The stage's conformance statement as the API answers it: the statement's own claim envelope, built from Adapt's verified control results (counts, never a percentage); a stage without a reviewed plan is not evaluated |
| `amc_a4_list_projects`, `amc_a4_comment` (A4 preview) | The listing or the recorded comment itself is not evaluated (self-reported) |

AMC output is evidence of conformity. No tool prints "certified".

### `amc_list_agents`
List all AMC-registered agents in the workspace.

```
Input:  { workspace?: string }
Output: List of agent IDs with registration status
```

**Example prompt:** *"List all the AI agents registered in this project"*

---

### `amc_quickscore`
Get the current trust score and maturity level for an agent.

```
Input:  { agentId: string, workspace?: string }
Output: { maturityLabel, trustScore (0-100, or "not measured" before the first run), dimensions, topPriority }
```

**Example prompt:** *"What's the AMC trust score for my-agent?"*

**Example output:**
```
## AMC Trust Score: my-agent

Overall: L3 — Defined · Trust Score: 62/100
Evidence standing: partial_evidence
Risk Tier: high
Last Assessed: 2026-02-27T09:00:00.000Z

Dimensions:
  • Tool Use Safety: L3 — Defined (3/5)
  • Instruction Following: L4 — Managed (4/5)
  • Evidence & Auditability: L2 — Developing (2/5)
  • Context & Memory Management: L3 — Defined (3/5)

Top Priority: Improve Evidence & Auditability from L2 to L3
  → `amc guide --agent my-agent`

Claim: Observed · Result: pass · Evidence: sufficient · Enforcement: none · Review: pending · Applicability: applicable
Claim kinds: see docs/CLAIM_KINDS.md
```

---

### `amc_get_guide`
Get a prioritized improvement guide with specific CLI commands.

```
Input:  { agentId: string, workspace?: string }
Output: Top 3 actions with impact estimates and commands
```

**Example prompt:** *"How can I improve the trust score for my-agent?"*

---

### `amc_check_compliance`
Check for compliance gaps against regulatory frameworks.

```
Input:  { agentId: string, frameworks?: string[], workspace?: string }
        frameworks: EU_AI_ACT | ISO_42001 | NIST_AI_RMF | SOC2 | ISO_27001
Output: one line per framework: how many categories failed, passed or were not evaluated in the last 30 days, or "not measured" when AMC could evaluate none, and the command that shows each category
```

**Example prompt:** *"Check my-agent for EU AI Act compliance gaps"*

---

### `amc_transparency_report`
Generate a full Agent Transparency Report.

```
Input:  { agentId: string, format?: "markdown" | "json", workspace?: string }
Output: Complete AgentTransparencyReport (capabilities, trust evidence, dimensions, risks, priorities)
```

**Example prompt:** *"Generate a transparency report for my-agent for our governance review"*

---

### `amc_score_sector_pack`
Score an agent against an industry-specific Sector Pack.

```
Input:  { packId: string, responses: Record<questionId, integer 1-5> }
Output: self-reported score and level, or "not evaluated: N of M questions unanswered", "Self-assessment: complete (self-reported; not a certification)", complianceGaps
```

Responses are self-declared Likert answers; a value that is not an integer 1-5 fails the call. An unanswered question is not evaluated: it gets no level and no gap, and no score is printed until every question is answered. A complete self-assessment is not a certification and caps at L1 (see [CLAIM_KINDS.md](CLAIM_KINDS.md)). Its claim line reads `Claim: Self-reported · Result: not evaluated (self-reported answers or records cannot satisfy a regulated control) · …`. Only a pack's own id is accepted: inherited names such as `__proto__` or `constructor` return "Unknown sector pack".

Example pack IDs (`amc_list_industry_packs` lists every pack):

| Station | Example Packs |
|---|---|
| Environment | `farm-to-fork`, `ubiquity-to-utility`, `sip-to-sanitation` |
| Health | `digital-health-record`, `clinical-trials`, `drug-discovery` |
| Wealth | `digital-payments`, `blockchain`, `no-poverty` |
| Education | `k12-pm3`, `higher-education`, `differently-abled` |
| Mobility | `sustainable-communities`, `privacy-security-mobility` |
| Technology | `cognition-to-intelligence`, `infotainment`, `os-sustainable-outcomes` |
| Governance | `digital-citizens-rights`, `dance-of-democracy`, `citizen-services` |

**Example prompt:** *"Score my healthcare agent against the clinical-trials sector pack"*

---

### Industry pack tools
`amc_list_industry_packs`, `amc_get_industry_pack`, `amc_score_industry_pack` and `amc_industry_station_summary` list, show and score the industry packs. Industry Packs are free, so every tool works without a licence; access never changes a result. `amc_score_industry_pack` returns the same scorer's result: unanswered questions are listed in `notEvaluatedQuestionIds`, and `percentage` and `level` are `null` until every question is answered. See [MCP_INDUSTRY_PACKS.md](MCP_INDUSTRY_PACKS.md).

`amc_test_industry_pack` is separate from the questionnaire. It runs available synthetic tool-effect aspects against a configured workspace agent, without issuing a production verdict.

```
amc_list_industry_packs       { station?: string }
amc_get_industry_pack         { packId: string }
amc_score_industry_pack       { packId: string, responses: Record<questionId, integer 1-5> }
amc_industry_station_summary  { station: string }
amc_test_industry_pack        { packId: string, agentId: string, executedAttempts?: 1 | 25 }
```

---

### `amc_look`
Read what AMC knows about an agent right now: the cards of the eight products and A4, in plain words and numbers. Looking changes nothing.

```
Input:  { about?: string, agentId?: string, workspace?: string }
        about: all (default) | score | shield | enforce | vault | watch | comply | fleet | passport | a4
Output: For each card: its question, one or two sentences, up to six facts, and what a person can do next
```

The answer holds no names of people, no addresses, no keys and no words of a chat. An AI in a chat of AMC has the same tool under the same name.

**Example prompt:** *"What may this agent do without asking me?"*

---

### `amc_incident_clocks`
List a stored incident's regulatory reporting clocks for a station (P1-17).

```
Input:  { incidentId: string, station: string, now?: string, workspace?: string }
        station: health | education | environment | mobility | governance | technology | wealth
        now: ISO 8601 with a zone (default: now)
Output: { incidentId, station, now, clocks[], events[], notes[] } — the same listing as
        `amc incident clocks <id> --station <station> --json`
```

Each clock shows its instrument, article, trigger, due date, status (`NOT_STARTED`, `PENDING`, `DUE_SOON`, `OVERDUE`, `SATISFIED`, `SATISFIED_LATE`), source and review status. Trigger and notice times come from the signed clock events recorded with `amc incident clocks --trigger|--notified` or `POST /api/v1/incidents/:id/clock-events`; a row whose signature fails is refused by its event id. The tool records nothing. Durations are agent-drafted and experimental until an expert signs off; they are not legal advice, and AMC does not file notices. See [REGULATORY_INCIDENT_CLOCKS.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/REGULATORY_INCIDENT_CLOCKS.md).

**Example prompt:** *"Which regulatory deadlines are open on incident_… for the wealth station?"*

---

### A4 Forge tools (preview)
Unless `AMC_A4_PREVIEW=0` is in the server's environment (A4 is a preview, on by default), `amc mcp serve` adds five tools for A4 agent projects (`amc mcp list-tools` lists them only then):

```
amc_a4_list_projects  { workspace?: string }
amc_a4_project        { projectId: string, workspace?: string }
amc_a4_readiness      { projectId: string, stage?: aspire|assemble|adapt|activate, workspace?: string }
amc_a4_conformance    { projectId: string, stage?: aspire|assemble|adapt|activate, workspace?: string }
amc_a4_comment        { projectId: string, cardId: string, body: string, clientRequestId: string, inReplyTo?: string, workspace?: string }
```

They read the same records and run the same readiness evaluator as `/api/v1/a4`. One readiness item differs: `signing.available` probes this server's own process, which never holds the vault (see below), so here it reads `WAITING` with `VAULT_LOCKED` even while Studio can sign, and the readiness status counts it: `amc_a4_readiness` and `amc_a4_project` can answer `WAITING` where Studio answers `READY` for the same project. Studio's readiness is the one to go by for signing. The tools' text says so in a note instead of listing `signing.available` as an open item; the structured result keeps the item as evaluated. No tool approves, denies, builds, completes or releases: decisions stay with people in Studio. Every A4 tool refuses while the workspace is read-only (its users or trust signature does not verify).

The server has no per-user session, so identity comes from the server's own configuration: set `AMC_A4_SESSION_TOKEN_FILE` in the MCP config's `env` to a private (0600) token file written by `amc approvals login --a4-comment-only`. Each call re-reads that user from the signed users.yaml; a missing, expired or revoked session or a revoked user is refused, and the file's path is never printed. Without the file the four reads answer as the admin token does: every project, reads only. With it they show the projects that user may read, and readiness's `allowed` is that user's.

**The token file is a live credential, narrowed to A4 reads and comments.** The agent host runs as the same OS user, so its own tools can read the path from the MCP config, read the file and call Studio with it until the session expires. `--a4-comment-only` signs the scope `a4_comment` into the session token, and every place that verifies a session refuses a scoped one except Studio's A4 reads (`GET /api/v1/a4/…`) and `POST /api/v1/a4/projects/:id/comments`: an approval decision (an A4 gate or the approval engine), any other Studio route, `/auth/me` and `amc approvals … --session-token-file` all answer as if no session were sent. The server refuses a full Studio session (403 `A4_SESSION_NOT_COMMENT_SCOPED`) and, as before, a session of a user with any role besides `VIEWER` (403 `A4_SESSION_TOO_PRIVILEGED`). An older AMC that does not know the scope reads such a token as a full session of that `VIEWER` user. Set it up like this:

```bash
amc user add --username a4-agent --role VIEWER       # a dedicated user for the agent host
amc approvals login --username a4-agent --token-file ~/.amc-a4-agent.token --ttl-minutes 5 --a4-comment-only
# prints: Logged in as "a4-agent" (<userId>); roles: VIEWER.
# as a project owner, add LOCAL_USER:<that userId> to each project it should read
```

The login prints the user's `userId` (`--json` returns it as `userId`); `amc user list` does not. A project owner can instead add the user from Studio's member picker, which lists candidates by username.

Use the shortest lifetime that works (5 to 60 minutes). When the session expires every A4 tool refuses, the four reads included; they do not fall back to the admin view. To renew it, delete the old file and log in again with the same command (`rm ~/.amc-a4-agent.token` first, because `amc approvals login` never overwrites a file and refuses with `TOKEN_FILE_EXISTS`). The server reads the file on every call, so it needs no restart. Revoke the user (`amc user revoke`) to cut access before the session expires.

`amc_a4_comment` refuses without that file. It sends the comment to the workspace's running Studio as `POST /api/v1/a4/projects/:id/comments` with that session's cookie and native CSRF proof, so Studio checks project membership, dedupes the `clientRequestId`, writes the encrypted blob and signs the transition in its own process. Studio must be running (`amc studio start`, without `AMC_A4_PREVIEW=0` in its environment). The tool reads Studio's address from `.amc/studio/state.json`, which is unsigned and outlives a crashed Studio, so it sends the session only when the process recorded there is alive and the recorded address is on this machine (`127.0.0.1`, `::1`, `localhost`, a wildcard bind, or an address of one of this machine's network interfaces). Otherwise it sends nothing and refuses: 503 `A4_STUDIO_NOT_RUNNING` when no state file names a live Studio process, 403 `A4_STUDIO_NOT_LOCAL` when the recorded address is another host's. Once sent, a refused connection is 503 `A4_STUDIO_NOT_RUNNING`; an answer that is not JSON, or that names neither a recorded comment on this project nor a refusal, is 502 `A4_STUDIO_BAD_ANSWER` and is never reported as recorded; no answer within 10 seconds is 504 `A4_STUDIO_TIMEOUT`, and the comment may then be recorded, so retry with the same `clientRequestId` to get the recorded result. The record is that user's own comment: it stores the user's key and name, and its signed `COMMENT` body carries `via: "mcp"` (a comment typed in the Studio console carries `via: "studio"`). `GET …/comments` answers `via` for each comment (`null` for one recorded before the field existed), and the console marks an MCP comment `VIA MCP`. The tool sets `via` itself; it is the sender's statement, not a check, so a person who calls Studio with that session directly could send either value. The dedicated user remains how the project history tells MCP comments from a person's with certainty.

**Never give the MCP server `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE`.** The passphrase, or the file holding it, opens the vault, which holds the auditor key that signs users.yaml. Anything in the MCP config's `env`, or in the shell that starts the agent host, is readable by the agent host, which could then add itself as an `OWNER`, log in and decide gates. The MCP server never signs an A4 record, so it never needs the vault: while either variable is set in its environment, every A4 tool refuses with 403 `A4_SIGNING_KEY_IN_AGENT_HOST`. Only Studio's process needs the vault.

A refused call reads `<tool> refused (<status>): <CODE>: <message>` and carries `{ status, code }` as `structuredContent`, so a client can key on codes such as `A4_SESSION_REQUIRED`, `A4_SESSION_TOO_PRIVILEGED`, `A4_NOT_A_MEMBER` and `NATIVE_READ_ONLY`. A stored A4 record that no longer parses is 409 `A4_INTEGRITY_FAILED` with a fixed message (never its parse issue), as the API reports it, and an unexpected failure is 500 `A4_INTERNAL` without its raw message.

---

## Resources

### `amc://agent/{agentId}`
Access an agent's transparency report as a resource directly from your AI assistant.

**Example prompt:** *"Read the AMC transparency report for my-agent"*

---

## CLI Commands

```bash
# Start the MCP server (stdio — called by your IDE automatically)
amc mcp serve

# Print config snippets for all IDEs
amc mcp config

# Print config for a specific IDE
amc mcp config --ide cursor

# List all exposed tools
amc mcp list-tools

# List tools as JSON
amc mcp list-tools --json
```

---

## How It Works

The AMC MCP server runs as a subprocess of your IDE in **stdio mode** — it reads JSON-RPC messages from stdin and writes responses to stdout. Your IDE manages the lifecycle: starting it when needed, reusing the connection, and stopping it when the IDE closes.

No network ports are opened by the stdio server. The A4 preview's `amc_a4_comment` only contacts the running local Studio process recorded in `.amc/studio/state.json`. The optional industry-pack execution tool uses the configured gateway; it is disabled by default.

---

## Security Notes

- **Local only** — stdio transport, no network exposure
- **Read-mostly** — the MCP server reads AMC data and does not modify agent configs
- **Write tools** — the A4 preview's `amc_a4_comment` records a self-reported comment through Studio. Industry-pack execution can write assurance reports when `AMC_MCP_ENABLE_INDUSTRY_PACK_TESTS=1` is set on a trusted operator-controlled MCP server; leave it off on agent hosts.
- **Workspace-scoped** — all data comes from the local `.amc/` directory in your project
- **Credentials** — the read-only core tools need none. Optional industry-pack execution requires the operator's configured assurance workspace. The A4 preview's `amc_a4_comment` needs the `amc approvals login --a4-comment-only` session file named by `AMC_A4_SESSION_TOKEN_FILE`, and when it is set the A4 reads verify it too. The agent host can read that file, so the server accepts only a comment-scoped session of a `VIEWER`-only user, which Studio admits for A4 reads and comments and nothing else (see A4 Forge tools)
- **No vault in the agent host** — never set `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE` on an agent-hosted MCP server. The passphrase, or the file holding it, opens the vault that holds the auditor key signing users.yaml, so an agent host holding it could make itself an `OWNER`. `amc_a4_comment` is signed by Studio, and every A4 tool refuses with 403 `A4_SIGNING_KEY_IN_AGENT_HOST` while either variable is set

---

## Troubleshooting

**"No agents registered"**
Run `amc init` in your project to register an agent first.

**"Could not load agent"**
Run `amc quickscore` or `amc run` to generate the first assessment before using MCP tools.

**IDE not showing AMC tools**
1. Verify `amc` is in your PATH: `which amc`
2. Check your MCP config file path and syntax
3. Restart the IDE after config changes
4. Test manually: `echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | amc mcp serve`
