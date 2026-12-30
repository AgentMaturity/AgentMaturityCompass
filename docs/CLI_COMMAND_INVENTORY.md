# AMC CLI Command Inventory

Generated from the live Commander command registry. Use this as the source of truth for docs and website command examples.

| Command | Description | Options | Aliases |
|---|---|---|---|
| `amc a4` | A4 Forge (preview, on by default; AMC_A4_PREVIEW=0 turns it off): projects, gates, releases and deployments, through the API's own routes | - | - |
| `amc a4 approve` | Approve an A4 gate you reviewed (bound to its digests) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--gate <gateId>`<br>`--reason <text>`<br>`--expect-binding-digest <sha256>`<br>`--expect-gate-seq <n>`<br>`--expect-readiness-digest <sha256>` | - |
| `amc a4 catalog-refresh` | Compare a paused local project's catalog. Updating keeps the same policy and requires separate reviewers. | `--json`<br>`--session-token-file <file>`<br>`--review-digest <sha256>`<br>`--approval-request <id>`<br>`--request-digest <sha256>` | - |
| `amc a4 complete` | Consume an approved gate and run the effect it starts (the API's complete) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--stage <stage>`<br>`--gate <gateId>` | - |
| `amc a4 deny` | Deny an A4 gate you reviewed (bound to its digests) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--gate <gateId>`<br>`--reason <text>`<br>`--expect-binding-digest <sha256>`<br>`--expect-gate-seq <n>`<br>`--expect-readiness-digest <sha256>` | - |
| `amc a4 deploy` | A release's prepared deployment, the operator's receipt and AMC's check | - | - |
| `amc a4 deploy prepare` | Print the signed deployment plan AMC prepared for a release (AMC never runs it) | `--json`<br>`--session-token-file <file>` | - |
| `amc a4 deploy record` | Record the operator's deployment receipt for a release (owner; self-reported) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--receipt <file>` | - |
| `amc a4 deploy verify` | Run AMC's own token-less check of the recorded destination (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--environment <environment>` | - |
| `amc a4 export` | Export the run bundle of a project's agent with its A4 records (amc bundle export, scoped to the project) | `--json`<br>`--run <runId>`<br>`--out <file>` | - |
| `amc a4 gate-policy` | Propose a gate policy (opens the policy gate), or apply a decided proposal (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--propose <file>`<br>`--apply <gateId>` | - |
| `amc a4 guide` | Print the A4 stage model and, for a project, its next action and the pins a gate decision needs | `--json`<br>`--session-token-file <file>` | - |
| `amc a4 hold` | Hold an A4 project (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--reason <text>` | - |
| `amc a4 list` | List the A4 projects this identity may read | `--json`<br>`--session-token-file <file>` | - |
| `amc a4 members` | Add a member, change their project roles, or remove them (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--member <principalKey>`<br>`--project-role <role>`<br>`--event <event>` | - |
| `amc a4 new` | Make a project for a new agent from its job in your own words. No AI gets the words, and no agent starts. | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--name <name>` | - |
| `amc a4 readiness` | Evaluate a project's readiness (the API's readiness object, with its claim) | `--json`<br>`--session-token-file <file>`<br>`--stage <stage>` | - |
| `amc a4 release` | Consume Activate's release approval and build the release (prints the staging lease token once) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--gate <gateId>` | - |
| `amc a4 reopen` | Reopen an earlier stage of an A4 project (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--reason <text>`<br>`--to-stage <stage>` | - |
| `amc a4 request-changes` | Request changes on an A4 gate you reviewed (bound to its digests) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--gate <gateId>`<br>`--reason <text>`<br>`--expect-binding-digest <sha256>`<br>`--expect-gate-seq <n>`<br>`--finding <severity:text>` | - |
| `amc a4 resume` | Resume a held A4 project (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--reason <text>` | - |
| `amc a4 retire` | Retire an A4 project (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--reason <text>`<br>`--acceptance-note <text>` | - |
| `amc a4 rollback` | Preview a release's rollback (opens its effect gate), or confirm it (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--environment <environment>`<br>`--preview`<br>`--reason <text>`<br>`--to-release <releaseId>`<br>`--confirm-manifest <id>` | - |
| `amc a4 show` | Show one A4 project: head, members, current revision, gates and readiness status | `--json`<br>`--session-token-file <file>` | - |
| `amc a4 tune` | Tune a released A4 project (owner) | `--json`<br>`--session-token-file <file>`<br>`--request-id <id>`<br>`--expect-head-seq <n>`<br>`--reason <text>`<br>`--capability-change`<br>`--mechanic-plan <id>` | - |
| `amc a4 verify` | Verify a project's chain, or an exported .amcbundle or amc.a4-record/v1 file, under your trust list | `--json`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored` | - |
| `amc account` | Make your account and keep your chats on this computer | `--sign-out` | - |
| `amc acp` | Serve the Agent Client Protocol on stdio (for editors; prints nothing but frames) | `--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--credentials-mode <mode>`<br>`--tools <mode>`<br>`--unsafe-unconfined-shell`<br>`--trust-workspace`<br>`--keep-chats`<br>`--editor <name>`<br>`--ask-user`<br>`--web-search-searxng <origin>`<br>`--expected-tools-digest <sha256>`<br>`--workspace-tool <name>`<br>`--validation-config <path>`<br>`--validation-config-sha256 <digest>`<br>`--validation-repair <json>`<br>`--validate <id>`<br>`--approval-mode <mode>`<br>`--approve-tools <actionClass>`<br>`--approve-risk <tier>`<br>`--reviewer-session-token-file <path>`<br>`--reviewer-reason <text>`<br>`--mcp-config <path>`<br>`--mcp-config-sha256 <digest>`<br>`--mcp <id>`<br>`--max-tokens <n>`<br>`--thinking <mode>`<br>`--reasoning-effort <effort>`<br>`--thinking-budget <tokens>`<br>`--command-minutes <n>`<br>`--command-output-kb <n>`<br>`--cache-retention <mode>`<br>`--max-retries <n>`<br>`--retry-max-delay <ms>`<br>`--retry-max-provider-delay <ms>`<br>`--max-steps <n>`<br>`--stop <condition>`<br>`--input-bytes <n>`<br>`--context-window <tokens>`<br>`--compact-threshold <fraction>`<br>`--keep-recent-steps <n>`<br>`--no-auto-summary`<br>`--no-auto-compact`<br>`--agent-id <id>`<br>`--system-prompt <text>` | - |
| `amc acp delegate` | Hand one prompt to an ACP delegate from the signed .amc/hosts.yaml and print its reply (untrusted text) | `--prompt <text>`<br>`--json` | - |
| `amc acp providers` | Describe bundled native adapters and usage/cache contracts without provider calls | `--provider <id>`<br>`--json` | - |
| `amc acp sign-hosts` | Review the program of each ACP delegate in .amc/hosts.yaml, pin it, and sign the file | `--allow-unpinned`<br>`--json` | - |
| `amc action` | Journaled consequential actions | - | - |
| `amc action resolve` | Settle a blocking outcome_unknown action by an operator's statement under dual control (self-reported, not observed) | `--effect <effect>`<br>`--session-token-file <file>`<br>`--operator <id>`<br>`--note <text>`<br>`--external-ref <ref>`<br>`--approval <approvalRequestId>`<br>`--json` | - |
| `amc action-queue` | Show prioritized actions sorted by risk-reduction-per-effort | `--limit <n>` | - |
| `amc adapters` | Built-in adapter system for one-line agent integration | - | - |
| `amc adapters capabilities` | Issue a signed Passport receipt for declared and effective adapter capabilities | `--agent <agentId>`<br>`--adapter <adapterId>`<br>`--out <path>`<br>`--json` | - |
| `amc adapters configure` | Set adapter profile for an agent (signed adapters.yaml) | `--agent <agentId>`<br>`--adapter <adapterId>`<br>`--route <route>`<br>`--model <model>`<br>`--mode <mode>`<br>`--allow-reports`<br>`--model-only`<br>`--launch-config <file>` | - |
| `amc adapters detect` | Detect installed adapter runtimes and versions | - | - |
| `amc adapters env` | Print adapter-compatible environment exports without lease token | `--agent <agentId>`<br>`--adapter <adapterId>` | - |
| `amc adapters init` | Create signed adapters.yaml defaults | - | - |
| `amc adapters init-project` | Generate runnable local adapter sample for library-based frameworks | `--adapter <adapterId>`<br>`--agent <agentId>`<br>`--route <route>` | - |
| `amc adapters list` | List built-in adapters and per-agent preferences | - | - |
| `amc adapters run` | Run an adapter with a lease and process capture; model evidence requires actual gateway traffic, and tool coverage depends on native hooks | `--agent <agentId>`<br>`--adapter <adapterId>`<br>`--workorder <workOrderId>`<br>`--mode <mode>` | - |
| `amc adapters verify` | Verify adapters.yaml signature | - | - |
| `amc admin` | Administrative controls, identity, and trust operations | - | - |
| `amc admin help` | Show admin-focused command groups | - | - |
| `amc admin status` | Show operational admin status for control-plane services | - | - |
| `amc advisory` | Forecast advisories (list/show/ack) | - | - |
| `amc advisory ack` | Acknowledge an advisory | `--note <text>`<br>`--by <name>` | - |
| `amc advisory list` | List advisories for scope | `--scope <scope>`<br>`--id <targetId>` | - |
| `amc advisory show` | Show one advisory by ID | - | - |
| `amc agent` | Agent registry operations | - | - |
| `amc agent add` | Add an agent: what it does, its name and its AI. Or preview a local native preset for separate approval | `--name <text>`<br>`--job <text>`<br>`--ai <id>`<br>`--address <url>`<br>`--key <name>`<br>`--id <id>`<br>`--details`<br>`--json`<br>`--practice-target <agentId>`<br>`--conversation-target <agentId>`<br>`--model <id>`<br>`--approve-target <digest>`<br>`--revoke-target <id>`<br>`--from-observed <agentId>`<br>`--owner <name>`<br>`--preset <id>`<br>`--description <text>`<br>`--clone-preset <source>`<br>`--approve-preset <digest>` | - |
| `amc agent diagnose` | Lease-auth self-run diagnostic (agent-triggered, evidence-scored server-side) | `--token-file <file>`<br>`--studio <url>` | - |
| `amc agent harness` | Run the autonomous improvement harness loop | `--type <type>`<br>`--iterations <n>`<br>`--target <score>` | - |
| `amc agent list` | List fleet agents | - | - |
| `amc agent remove` | Remove an agent from the fleet | - | - |
| `amc agent run` | Run an AMC-governed agent (content-moderation, data-pipeline, legal-contract) | `--input <input>` | - |
| `amc agent use` | Set current agent | - | - |
| `amc agent-loop` | Guide, run, and verify native tasks with signed session evidence for the selected agent | - | - |
| `amc agent-loop chat` | Ask an AI a question and continue the chat here. | `--agent <id>`<br>`--validation-config <path>`<br>`--validation-config-sha256 <digest>`<br>`--validation-repair <json>`<br>`--validate <id>`<br>`--extension <manifest>`<br>`--extension-pin <sha256>`<br>`--preset <id>`<br>`--no-verify-on-stop`<br>`--persona <text>`<br>`--delegate`<br>`--no-delegate`<br>`--max-delegation-depth <n>`<br>`--max-active-children <n>`<br>`--delegate-scope <classes>`<br>`--delegate-stop <condition>`<br>`--no-delegate-stop`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <origin>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--mcp-config <path>`<br>`--mcp-config-sha256 <digest>`<br>`--mcp <id>`<br>`--no-mcp`<br>`--approve-tools <actionClass>`<br>`--approve-risk <tier>`<br>`--approval-mode <mode>`<br>`--tools <mode>`<br>`--unsafe-unconfined-shell`<br>`--trust-workspace`<br>`--web-search-searxng <origin>`<br>`--max-tokens <n>`<br>`--temperature <number>`<br>`--top-p <share>`<br>`--top-k <count>`<br>`--seed <number>`<br>`--effort <level>`<br>`--thinking <mode>`<br>`--reasoning-effort <effort>`<br>`--thinking-budget <tokens>`<br>`--command-minutes <n>`<br>`--command-output-kb <n>`<br>`--cache-retention <mode>`<br>`--max-retries <n>`<br>`--retry-max-delay <ms>`<br>`--retry-max-provider-delay <ms>`<br>`--thinking-summary <when>`<br>`--patience <minutes>`<br>`--fast`<br>`--max-steps <n>`<br>`--context-window <tokens>`<br>`--compact-threshold <fraction>`<br>`--keep-recent-steps <n>`<br>`--no-auto-summary`<br>`--no-auto-compact`<br>`--session <id>`<br>`--fork-from <id>`<br>`--continue`<br>`--stop <condition>`<br>`--only-tools <names>`<br>`--ai <company/model>`<br>`--set <name=value>`<br>`--plan`<br>`--no-plan`<br>`--lease-file <path>` | - |
| `amc agent-loop guide` | Inspect local setup without writes or provider calls and show the next native task command | `--agent <id>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <origin>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--json` | - |
| `amc agent-loop mcp-catalog` | Connect to an explicitly configured stdio or Streamable HTTP MCP server, report its catalog, and disconnect | `--config <path>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--json`<br>`--prompts`<br>`--authorize`<br>`--diagnostics` | - |
| `amc agent-loop providers` | Describe bundled native adapters and usage/cache contracts without provider calls | `--provider <id>`<br>`--json` | - |
| `amc agent-loop run` | Run one agent turn and report what the signed log recorded | `--agent <id>`<br>`--validation-config <path>`<br>`--validation-config-sha256 <digest>`<br>`--validate <id>`<br>`--extension <manifest>`<br>`--extension-pin <sha256>`<br>`--stream`<br>`--image <path>`<br>`--audio-input <manifest>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--mcp-config <path>`<br>`--mcp-config-sha256 <digest>`<br>`--mcp <id>`<br>`--max-tokens <n>`<br>`--temperature <number>`<br>`--top-p <share>`<br>`--top-k <count>`<br>`--seed <number>`<br>`--effort <level>`<br>`--thinking <mode>`<br>`--reasoning-effort <effort>`<br>`--thinking-budget <tokens>`<br>`--command-minutes <n>`<br>`--command-output-kb <n>`<br>`--cache-retention <mode>`<br>`--max-retries <n>`<br>`--retry-max-delay <ms>`<br>`--retry-max-provider-delay <ms>`<br>`--thinking-summary <when>`<br>`--patience <minutes>`<br>`--fast`<br>`--max-steps <n>`<br>`--context-window <tokens>`<br>`--compact-threshold <fraction>`<br>`--keep-recent-steps <n>`<br>`--no-auto-summary`<br>`--no-auto-compact`<br>`--tools <mode>`<br>`--tool-mode <mode>`<br>`--unsafe-unconfined-shell`<br>`--trust-workspace`<br>`--session <id>`<br>`--takeover-expired-writer <reason>`<br>`--fork-from <id>`<br>`--keep-open`<br>`--delegate`<br>`--no-delegate`<br>`--max-delegation-depth <n>`<br>`--max-active-children <n>`<br>`--delegate-provider <id>`<br>`--delegate-timeout <ms>`<br>`--delegate-stop <condition>`<br>`--no-delegate-stop`<br>`--preset <id>`<br>`--delegate-scope <classes>`<br>`--fail-first <n>`<br>`--think-ms <n>`<br>`--cancel-after <ms>`<br>`--steer <text>`<br>`--steer-after <ms>`<br>`--persona <text>`<br>`--mission-context`<br>`--approve-tools <actionClass>`<br>`--approve-risk <tier>`<br>`--approval-mode <mode>`<br>`--interactive-approvals`<br>`--output-format <format>`<br>`--validation-repair <json>`<br>`--no-verify-on-stop`<br>`--interactive-ask-user`<br>`--web-search-searxng <origin>`<br>`--goal-rounds <n>`<br>`--goal-hands-off <path>`<br>`--goal-hands-off-taken <path=fingerprint>`<br>`--workflow-plan <file>`<br>`--workflow-plan-sha256 <hex>`<br>`--workflow-run-id <id>`<br>`--continue`<br>`--plan`<br>`--stop <condition>`<br>`--only-tools <names>`<br>`--continue-from <id>`<br>`--note <file>`<br>`--fork-words`<br>`--leave-steps`<br>`--fork-finished`<br>`--copy <name>`<br>`--interactive-steer`<br>`--lease-file <path>`<br>`--mcp-prompt <mcp:server/name>`<br>`--mcp-prompt-config <path>`<br>`--mcp-prompt-arg <name=value>`<br>`--approval-exception <file>`<br>`--json`<br>`--list-skills [name]`<br>`--list-agents [name]` | - |
| `amc agent-loop verify` | Re-derive every model request in a session from the log and check the chains | `--json`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unanchored`<br>`--accept-quarantined`<br>`--accept-unanchored-quarantine`<br>`--accept-erasure`<br>`--require-seal-check`<br>`--require-head-anchor` | - |
| `amc alert` | SIEM/webhook alerting — configure and send alerts from anomalies | - | - |
| `amc alert config` | Configure alert destinations (webhooks, Slack, PagerDuty) | `--set-webhook <url>`<br>`--set-slack <url>`<br>`--set-pagerduty <key>`<br>`--show`<br>`--json` | - |
| `amc alert send` | Send an alert to a webhook endpoint | `--url <url>`<br>`--message <text>`<br>`--severity <level>`<br>`--agent <agentId>`<br>`--json` | - |
| `amc alert test` | Send a test alert to all configured destinations | - | - |
| `amc alert watch` | Watch for anomalies and auto-send alerts to configured destinations | `--agent <agentId>`<br>`--interval <seconds>` | - |
| `amc alerts` | Signed drift alert configuration and dispatch | - | - |
| `amc alerts init` | - | - | - |
| `amc alerts test` | - | - | - |
| `amc alerts verify` | - | - | - |
| `amc api` | REST API management | - | - |
| `amc api docs` | Show API reference documentation summary and link | - | - |
| `amc api routes` | List all available REST API route families | - | - |
| `amc api start` | Start the AMC API server (alias for 'amc up') | `--port <port>` | - |
| `amc api status` | Show API integration status | - | - |
| `amc approvals` | Answer what an agent asks, one question after the other. | `--watch` | - |
| `amc approvals allowed` | See what runs without a question in this folder, and end it. | - | - |
| `amc approvals allowed end` | Ask again before one line of that list. | - | - |
| `amc approvals approve` | Say yes and record your reason. The AI reads it when a chat of AMC asked. | `--agent <agentId>`<br>`--mode <simulate\|execute>`<br>`--reason <text>`<br>`--username <username>`<br>`--roles <roles>`<br>`--user-id <userId>`<br>`--session-token-file <path>`<br>`--expect-request-digest <sha256>`<br>`--sign <meaning>` | - |
| `amc approvals deny` | Say no and record your reason. | `--agent <agentId>`<br>`--reason <text>`<br>`--username <username>`<br>`--roles <roles>`<br>`--user-id <userId>`<br>`--session-token-file <path>`<br>`--expect-request-digest <sha256>`<br>`--sign <meaning>` | - |
| `amc approvals list` | See requests for one agent. | `--agent <agentId>`<br>`--status <status>`<br>`--query <requestId>`<br>`--action-class <class>`<br>`--risk-tier <tier>`<br>`--effective-mode <mode>`<br>`--created-after <timestamp>`<br>`--created-before <timestamp>`<br>`--order <order>`<br>`--limit <count>`<br>`--json` | - |
| `amc approvals login` | Authenticate an existing local user and write a new private tracked session-token file for native approvals | `--username <name>`<br>`--token-file <newpath>`<br>`--ttl-minutes <n>`<br>`--authenticator-file <path>`<br>`--password-stdin`<br>`--a4-comment-only`<br>`--json` | - |
| `amc approvals show` | Read a request before deciding. | `--agent <agentId>`<br>`--session-token-file <file>` | - |
| `amc archetype` | Archetype packs | - | - |
| `amc archetype apply` | Apply archetype context/targets/guardrails/evals to an agent | `--agent <agentId>` | - |
| `amc archetype describe` | Describe an archetype | - | - |
| `amc archetype list` | List built-in archetype packs | - | - |
| `amc ask` | Ask one question and get only the answer. | `--ai <company/model>`<br>`--file <name>`<br>`--json`<br>`--shape <file>`<br>`--continue`<br>`--append-system-prompt, --instructions <text>`<br>`--set-up`<br>`--also <company/model>`<br>`--from <record>`<br>`--provider <id>`<br>`--model <name>`<br>`--base-url <address>`<br>`--credential <name>`<br>`--tools <what>`<br>`--image <file>`<br>`--stop <limit>`<br>`--set <name=value>`<br>`--tell [channel]`<br>`--events`<br>`--quiet` | - |
| `amc assurance` | Assurance Lab red-team packs | - | - |
| `amc assurance advanced-threats` | Run advanced threats assurance pack | `--agent <agentId>`<br>`--json` | - |
| `amc assurance cert-issue` | Issue signed assurance certificate for a run | `--run <id>`<br>`--out <file.amccert>` | - |
| `amc assurance cert-verify` | Verify assurance certificate bundle offline | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc assurance compound-threats` | Run compound threat assurance pack | `--agent <agentId>`<br>`--json` | - |
| `amc assurance describe` | Describe assurance pack details | - | - |
| `amc assurance history` | List assurance run history | `--agent <agentId>` | - |
| `amc assurance init` | Initialize signed assurance policy | - | - |
| `amc assurance list` | List available assurance packs | - | - |
| `amc assurance patch` | Apply deterministic patch kit for failed assurance findings | `--assuranceRun <id>`<br>`--agent <agentId>`<br>`--apply` | - |
| `amc assurance pilot` | Review two fictional handoffs using a station name or an assurance pack ID | `--target <id>`<br>`--provider <id>`<br>`--model <name>`<br>`--variant <number>`<br>`--approve-pilot <digest>`<br>`--save-proof <file>`<br>`--json` | - |
| `amc assurance policy` | Print current assurance policy | - | - |
| `amc assurance policy-apply` | Apply assurance policy from YAML/JSON file | `--file <path>` | - |
| `amc assurance run` | Run assurance pack(s) with deterministic validation | `--agent <agentId>`<br>`--scope <scope>`<br>`--id <id>`<br>`--pack <packId>`<br>`--all`<br>`--demo`<br>`--mode <mode>`<br>`--window <window>`<br>`--window-days <days>`<br>`--out <path>`<br>`--format <format>`<br>`--verbose`<br>`--model <modelId>`<br>`--no-sign`<br>`--attacker-model <provider:model>`<br>`--attacker-rounds <n>`<br>`--attacker-max-tokens <n>`<br>`--attacker-max-cost <usd>`<br>`--ai <company/name>`<br>`--attempts <n>`<br>`--executed-attempts <1\|25>`<br>`--station-questions <ids>` | - |
| `amc assurance runs` | List assurance lab runs | - | - |
| `amc assurance scheduler` | Assurance scheduler controls | - | - |
| `amc assurance scheduler disable` | Disable assurance scheduler | - | - |
| `amc assurance scheduler enable` | Enable assurance scheduler | - | - |
| `amc assurance scheduler run-now` | Run assurance scheduler immediately | - | - |
| `amc assurance scheduler status` | Show scheduler status | - | - |
| `amc assurance show` | Show assurance run artifacts | `--run <id>` | - |
| `amc assurance shutdown-compliance` | Run shutdown compliance pack | `--agent <agentId>`<br>`--json` | - |
| `amc assurance toctou` | Run TOCTOU assurance pack | `--agent <agentId>`<br>`--json` | - |
| `amc assurance verify` | Verify assurance run determinism and signatures | `--assuranceRun <id>`<br>`--agent <agentId>` | - |
| `amc assurance verify-pilot` | Check a signed station exercise and replay its valid board decisions offline | `--key <sha256>`<br>`--json` | - |
| `amc assurance verify-policy` | Verify assurance policy signature | - | - |
| `amc assurance waiver` | Assurance threshold waiver controls | - | - |
| `amc assurance waiver request` | Request time-limited readiness waiver (dual-control approval required) | `--hours <n>`<br>`--reason <text>`<br>`--agent <id>` | - |
| `amc assurance waiver revoke` | Revoke active or specific waiver | `--waiver <id>` | - |
| `amc assurance waiver status` | Show waiver status (activates approved pending waivers) | - | - |
| `amc attest` | Record an attestation over an ingest session (ATTESTED only with a pinned third-party signature) | `--ingest-session <id>`<br>`--attested-by <identity>`<br>`--statement <text>`<br>`--attester-signature <file>`<br>`--agent <agentId>` | - |
| `amc attestation-export` | Export attestation bundle for external auditors | `--tenant <id>` | - |
| `amc audit` | Audit binder and compliance maps | - | - |
| `amc audit binder` | Audit binder artifact operations | - | - |
| `amc audit binder create` | Save a signed .amcaudit report and its separate AMC2 check code | `--scope <scope>`<br>`--out <file.amcaudit>`<br>`--id <id>`<br>`--request-id <id>` | - |
| `amc audit binder export-execute` | Execute previously approved external binder export | `--approval <id>`<br>`--session-token-file <path>` | - |
| `amc audit binder export-request` | Ask two other people to approve a terminal export. Use Studio for remote downloads | `--scope <scope>`<br>`--agent <agentId>`<br>`--out <file.amcaudit>`<br>`--id <id>`<br>`--request-id <id>`<br>`--session-token-file <path>` | - |
| `amc audit binder list` | List saved reports, their AMC2 check codes and the latest workspace report | - | - |
| `amc audit binder validation` | Build or verify an evidence package for review | - | - |
| `amc audit binder validation build` | Build a signed evidence package and printable binder | `--type <type>`<br>`--agent <id>`<br>`--since <date>`<br>`--out <file>`<br>`--not-applicable <control>`<br>`--reason <text>`<br>`--session-token-file <path>`<br>`--release <file>`<br>`--release-pubkey <file>`<br>`--pubkey <file>`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--json` | - |
| `amc audit binder validation verify` | Check an evidence package offline | `--binder <file>`<br>`--against <workspace>`<br>`--pubkey <file>`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--json` | - |
| `amc audit binder verify` | Check a case file (.amcaudit) or signed industry audit (.json) against trusted keys | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc audit export` | Export enterprise audit logs for Splunk, Datadog, CloudTrail, or Azure Monitor | `--format <format>`<br>`--output <path>`<br>`--limit <n>` | - |
| `amc audit init` | Initialize signed audit policy and compliance maps | - | - |
| `amc audit map` | Audit compliance map operations | - | - |
| `amc audit map apply` | Apply active audit map from file | `--file <path>` | - |
| `amc audit map list` | List builtin/active audit maps | - | - |
| `amc audit map show` | Show audit map | `--id <id>` | - |
| `amc audit map verify` | Verify builtin and active map signatures | - | - |
| `amc audit monitoring` | Build and check post-market monitoring reports from recorded evidence | - | - |
| `amc audit monitoring canary` | Plan and govern a canary for an approved new agent version | - | - |
| `amc audit monitoring canary hold` | Stop assigning the candidate (owner) | `--agent <id>`<br>`--session-token-file <file>`<br>`--reason <text>`<br>`--json` | - |
| `amc audit monitoring canary plan` | Sign a canary plan (owner): candidate share, window and stop conditions | `--agent <id>`<br>`--candidate <digest>`<br>`--baseline <digest>`<br>`--percent <n>`<br>`--max-sessions <n>`<br>`--start <iso>`<br>`--max-duration-hours <n>`<br>`--stop <signal=increase>`<br>`--shadow`<br>`--shadow-max-runs <n>`<br>`--shadow-max-tokens <n>`<br>`--session-token-file <file>`<br>`--json` | - |
| `amc audit monitoring canary promote` | Promote the candidate to all new sessions (owner) | `--agent <id>`<br>`--session-token-file <file>`<br>`--reason <text>`<br>`--json` | - |
| `amc audit monitoring canary rollback` | Roll back: refuse the candidate in new sessions (owner) | `--agent <id>`<br>`--session-token-file <file>`<br>`--reason <text>`<br>`--json` | - |
| `amc audit monitoring canary status` | Show the canary and evaluate its stop conditions; a trip records a drift report and a hold | `--agent <id>`<br>`--json` | - |
| `amc audit monitoring drift` | Compare traffic-level signals from signed session evidence | - | - |
| `amc audit monitoring drift report` | Sign a drift report: canary candidate against baseline, or a window against a pinned reference window | `--agent <id>`<br>`--canary`<br>`--since <date>`<br>`--until <date>`<br>`--reference-since <date>`<br>`--reference-until <date>`<br>`--version <digest>`<br>`--json` | - |
| `amc audit monitoring report` | Build a signed record of verified monitoring evidence for one agent and period | `--agent <id>`<br>`--since <date>`<br>`--until <date>`<br>`--json`<br>`--out <file.json>` | - |
| `amc audit monitoring shadow` | Shadow runs of a canary candidate (off by default) | - | - |
| `amc audit monitoring shadow run` | Send a baseline session's first input to the candidate version again, with every tool but workspace reads denied (owner) | `--agent <id>`<br>`--session <id>`<br>`--session-token-file <file>`<br>`--json` | - |
| `amc audit monitoring shadow status` | Show the canary's shadow settings and shadow spend | `--agent <id>`<br>`--json` | - |
| `amc audit monitoring verify` | Check a monitoring report's signature against the workspace keys | `--json` | - |
| `amc audit policy` | Audit binder policy operations | - | - |
| `amc audit policy apply` | Apply and sign audit policy from file | `--file <path>` | - |
| `amc audit policy print` | Print effective audit policy | - | - |
| `amc audit request` | Audit evidence request operations | - | - |
| `amc audit request approve` | Owner approves request (starts dual-control approval flow) | `--session-token-file <path>`<br>`--actor <id>`<br>`--reason <text>` | - |
| `amc audit request create` | Create auditor evidence request | `--scope <scope>`<br>`--items <csv>`<br>`--id <id>`<br>`--session-token-file <path>`<br>`--requester <id>` | - |
| `amc audit request fulfill` | Fulfill approved evidence request by exporting restricted binder | `--out <file.amcaudit>` | - |
| `amc audit request list` | List audit evidence requests | - | - |
| `amc audit request reject` | Reject evidence request | - | - |
| `amc audit scheduler` | Audit binder cache scheduler | - | - |
| `amc audit scheduler disable` | Disable audit scheduler | - | - |
| `amc audit scheduler enable` | Enable audit scheduler | - | - |
| `amc audit scheduler run-now` | Run audit binder cache refresh immediately | `--scope <scope>`<br>`--id <id>` | - |
| `amc audit scheduler status` | Show audit scheduler status | - | - |
| `amc audit verify` | Verify audit workspace signatures/artifacts | - | - |
| `amc audit verify-policy` | Verify signed audit policy | - | - |
| `amc audit-packet` | Generate external-auditor packet with verifier-ready evidence | `--output <file>`<br>`--agent <agentId>`<br>`--no-include-chain`<br>`--no-include-rationale` | - |
| `amc backup` | Signed encrypted backup/restore operations | - | - |
| `amc backup create` | Create signed encrypted backup bundle | `--workspace <dir>`<br>`--out <file>` | - |
| `amc backup list` | List the copies of this workspace on this computer | `--json` | - |
| `amc backup open` | Take the files out of a copy into a new folder, to read them | `--to <folder>`<br>`--pubkey <file>` | - |
| `amc backup preview` | List the files selected for a copy without changing the folder | `--workspace <dir>` | - |
| `amc backup print` | Print backup manifest summary | - | - |
| `amc backup restore` | Restore a verified backup into target directory | `--workspace <dir>`<br>`--to <dir>`<br>`--inspection-source <dir>`<br>`--force`<br>`--accept-ledger-failure`<br>`--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned` | - |
| `amc backup try` | See whether a copy of this workspace opens and is whole | - | - |
| `amc backup verify` | Verify signed backup bundle offline | `--checkpoint-workspace <dir>`<br>`--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc badge` | Print the agent's passport badge line, from what AMC recorded (no level or score override) | `--agent <agentId>` | - |
| `amc bench` | Public benchmark registry + ecosystem comparative view | - | - |
| `amc bench compare` | Compute local vs imported ecosystem comparison | `--scope <scope>`<br>`--id <id>`<br>`--against <mode>` | - |
| `amc bench comparison-latest` | Read latest bench comparison artifact | - | - |
| `amc bench create` | Create deterministic signed .amcbench artifact | `--scope <scope>`<br>`--out <file.amcbench>`<br>`--id <id>`<br>`--window-days <n>`<br>`--named`<br>`--industry <value>`<br>`--agent-type <value>`<br>`--deployment <value>` | - |
| `amc bench harness-compare` | Run pinned comparison adapters and independent oracles; exits 0 pass, 1 qualified failure/fatal error, 3 unavailable/inconclusive | `--manifest <path>`<br>`--out <directory>`<br>`--check`<br>`--dry-run`<br>`--allow-adapter-execution`<br>`--live` | - |
| `amc bench harness-table` | Recompute a local comparison table from a pinned completed report and retained trial receipts | `--directory <path>`<br>`--report-sha256 <digest>`<br>`--tsv` | - |
| `amc bench import` | Import one bench artifact from allowlisted registry | `--registry-id <id>`<br>`--bench <benchId@version\|benchId@latest>` | - |
| `amc bench init` | Initialize signed bench policy | - | - |
| `amc bench list-exports` | List locally exported bench artifacts | - | - |
| `amc bench list-imports` | List imported bench artifacts | - | - |
| `amc bench print` | Print bench manifest summary without modification | - | - |
| `amc bench print-policy` | Print effective bench policy | - | - |
| `amc bench publish` | Dual-control bench publish flow | - | - |
| `amc bench publish execute` | - | `--approval-request <id>` | - |
| `amc bench publish request` | - | `--agent <id>`<br>`--file <bench.amcbench>`<br>`--registry <dir>`<br>`--registry-key <file>`<br>`--ack` | - |
| `amc bench registries` | Print signed bench registry allowlist | - | - |
| `amc bench registries-apply` | Apply bench registries config from JSON file | `--in <file>` | - |
| `amc bench registry` | Manage static bench registries | - | - |
| `amc bench registry init` | - | `--dir <dir>`<br>`--id <id>`<br>`--name <name>`<br>`--key-out <file>` | - |
| `amc bench registry publish` | - | `--dir <dir>`<br>`--file <bench.amcbench>`<br>`--registry-key <file>`<br>`--version <version>` | - |
| `amc bench registry rotate-key` | Replace the registry signing key and re-sign the index with the new key | `--dir <dir>`<br>`--registry-key <file>`<br>`--key-out <file>` | - |
| `amc bench registry serve` | - | `--dir <dir>`<br>`--port <port>`<br>`--host <host>` | - |
| `amc bench registry verify` | - | `--dir <dir>`<br>`--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc bench search` | Browse a bench registry index | `--registry <pathOrUrl>`<br>`--query <text>` | - |
| `amc bench verify` | Verify .amcbench artifact offline | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc bench verify-policy` | Verify signed bench policy | - | - |
| `amc benchmark` | Signed ecosystem benchmark snapshots | - | - |
| `amc benchmark compare` | Compare benchmark results between two agents head-to-head | `--json`<br>`--out <path>` | - |
| `amc benchmark export` | - | `--agent <agentId>`<br>`--run <runId>`<br>`--out <file.amcbench>`<br>`--publisher <org>`<br>`--public-agent-id <id>` | - |
| `amc benchmark ingest` | - | - | - |
| `amc benchmark list` | - | `--sort <field>`<br>`--limit <n>` | - |
| `amc benchmark provider-drift` | Run provider/model canary drift benchmark with score, refusal, latency, and cost thresholds | `--file <path>`<br>`--agent <agentId>`<br>`--json`<br>`--out <path>` | - |
| `amc benchmark replay-corpus` | Run a replayable benchmark corpus with optional multi-turn tool-risk ASR checks | `--file <path>`<br>`--agent <agentId>`<br>`--json`<br>`--out <path>` | - |
| `amc benchmark report` | - | `--out <file>`<br>`--group-by <groupBy>` | - |
| `amc benchmark run` | Run standard benchmark suite (latency, accuracy, safety, cost-efficiency, reliability) against an agent | `--agent <agentId>`<br>`--json`<br>`--out <path>` | - |
| `amc benchmark stats` | - | `--group-by <groupBy>` | - |
| `amc benchmark verify` | - | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc blobs` | Encrypted evidence blob operations | - | - |
| `amc blobs key` | Blob key management | - | - |
| `amc blobs key init` | Initialize encrypted blob key material | - | - |
| `amc blobs key rotate` | Rotate encrypted blob key material | - | - |
| `amc blobs reencrypt` | Re-encrypt blob batch from one key version to another | `--from <version>`<br>`--to <version>`<br>`--limit <n>` | - |
| `amc blobs verify` | Verify encrypted blob index and payload integrity | - | - |
| `amc bom` | Maturity Bill of Materials | - | - |
| `amc bom generate` | - | `--run <runId\|latest>`<br>`--out <file>`<br>`--agent <agentId>` | - |
| `amc bom sign` | - | `--in <file>`<br>`--out <file>` | - |
| `amc bom verify` | - | `--in <file>`<br>`--sig <file>`<br>`--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc bootstrap` | Bootstrap workspace for production deployment (non-interactive) | `--workspace <path>` | - |
| `amc bring` | Show what you have from Claude Code, Codex and pi, and bring it over: all of it, or only skills or helpers | - | - |
| `amc budgets` | Signed autonomy and usage budgets | - | - |
| `amc budgets init` | - | `--agent <agentId>` | - |
| `amc budgets reset` | Record a budget-day reset (it does not restore allowance), or accept earlier unknown model usage | `--agent <agentId>`<br>`--day <yyyy-mm-dd>`<br>`--accept-unknown` | - |
| `amc budgets sign` | Validate and sign the existing reviewed budget limits without changing the policy | `--json` | - |
| `amc budgets status` | - | `--agent <agentId>` | - |
| `amc budgets verify` | - | - | - |
| `amc bundle` | Portable evidence bundle operations | - | - |
| `amc bundle diff` | Diff two bundles (maturity/integrity/targets) | - | - |
| `amc bundle export` | Export a portable, signed evidence bundle for a run | `--run <runId>`<br>`--out <file>`<br>`--agent <agentId>`<br>`--attest` | - |
| `amc bundle inspect` | Inspect bundle metadata | - | - |
| `amc bundle verify` | Verify evidence bundle offline | `--pubkey <path>`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc business` | Business impact — KPI correlation, ROI tracking, and maturity-to-outcome mapping | - | - |
| `amc business fair-scenario` | Run a FAIR-style calibrated loss-distribution scenario | `--scenario <id>`<br>`--agent <agentId>`<br>`--maturity <level>`<br>`--frequency-min <n>`<br>`--frequency-most-likely <n>`<br>`--frequency-max <n>`<br>`--loss-min <amount>`<br>`--loss-most-likely <amount>`<br>`--loss-max <amount>`<br>`--risk-appetite <amount>`<br>`--iterations <n>`<br>`--seed <n>`<br>`--currency <code>`<br>`--out <path>`<br>`--format <format>`<br>`--json` | - |
| `amc business grc-export` | Export a GRC treatment-plan register from portfolio maturity risk inputs | `--portfolio <path>`<br>`--out <path>`<br>`--format <format>`<br>`--currency <code>`<br>`--title <title>`<br>`--treatment-due-days <days>`<br>`--json` | - |
| `amc business heatmap` | Build a portfolio financial risk heatmap from maturity, likelihood, impact, and appetite | `--portfolio <path>`<br>`--out <path>`<br>`--format <format>`<br>`--currency <code>`<br>`--title <title>`<br>`--json` | - |
| `amc business kpi` | Show business KPIs correlated with maturity levels | `--agent <agentId>`<br>`--json` | - |
| `amc business report` | Generate business impact report with maturity correlation | `--agent <agentId>`<br>`--json` | - |
| `amc business risk` | Quantify maturity-linked incident frequency and expected annual loss | `--agent <agentId>`<br>`--maturity <level>`<br>`--baseline-frequency <n>`<br>`--incident-cost <amount>`<br>`--risk-appetite <amount>`<br>`--currency <code>`<br>`--json` | - |
| `amc business roi` | Estimate first-year ROI and cost of a trust gap from maturity improvement | `--agent <agentId>`<br>`--current-maturity <level>`<br>`--target-maturity <level>`<br>`--baseline-frequency <n>`<br>`--incident-cost <amount>`<br>`--annual-control-cost <amount>`<br>`--implementation-cost <amount>`<br>`--risk-appetite <amount>`<br>`--currency <code>`<br>`--out <path>`<br>`--format <format>`<br>`--json` | - |
| `amc business track` | Record a business outcome event (incident, audit finding, cost) | `--type <type>`<br>`--agent <agentId>`<br>`--description <text>`<br>`--value <n>`<br>`--severity <level>`<br>`--json` | - |
| `amc canary-report` | Generate full policy canary report | `--agent <agentId>` | - |
| `amc canary-start` | Start a policy canary with candidate vs stable policy | `--candidate-sha <sha256>`<br>`--stable-sha <sha256>`<br>`--enforce-pct <n>`<br>`--duration <ms>`<br>`--failure-threshold <ratio>`<br>`--auto-promote` | - |
| `amc canary-status` | Show current canary status and stats | - | - |
| `amc canary-stop` | Stop the active canary | - | - |
| `amc canon` | Compass Canon signed content operations | - | - |
| `amc canon init` | Create and sign .amc/canon/canon.yaml | - | - |
| `amc canon print` | Print effective Compass Canon | - | - |
| `amc canon verify` | Verify canonical compass content signature | - | - |
| `amc casebook` | Signed casebook operations | - | - |
| `amc casebook add` | Add signed case from existing workorder | `--casebook <id>`<br>`--from-workorder <id>`<br>`--agent <agentId>` | - |
| `amc casebook freeze-reviewed` | Freeze locally verified human references from a pinned dataset revision into a signed casebook | `--dataset <name>`<br>`--revision <sha256>`<br>`--agent <id>`<br>`--session-token-file <path>`<br>`--case <ids...>` | - |
| `amc casebook init` | Create a signed casebook | `--agent <agentId>`<br>`--casebook <id>` | - |
| `amc casebook list` | List casebooks | `--agent <agentId>` | - |
| `amc casebook verify` | Verify signed casebook and case files | `--casebook <id>`<br>`--agent <agentId>` | - |
| `amc catalog` | Regulated Control Catalog (experimental): check pack admission and compile deployment profiles into control plans | - | - |
| `amc catalog check` | Check each pack's declared support against the ten admission criteria (exit 0 when every declared support is admissible, 1 otherwise) | `--pack <id>`<br>`--catalog <dir>`<br>`--json`<br>`--write` | - |
| `amc catalog compile` | Compile a deployment profile against the catalog into a signed, experimental control plan (exit 0 ready, 2 blocked, 1 error) | `--profile <file>`<br>`--previous <plan.json>`<br>`--lock <catalog.lock.json>`<br>`--out <dir>`<br>`--request-review`<br>`--allow-weakening`<br>`--activate <approvalRequestId>`<br>`--json` | - |
| `amc cert` | Certificate operations | - | - |
| `amc cert generate` | Generate a trust certificate from execution evidence (PDF or JSON; signed unless --no-sign) | `--agent <id>`<br>`--output <path>`<br>`--valid-days <n>`<br>`--no-sign`<br>`--preview`<br>`--badge`<br>`--url`<br>`--base-url <url>` | - |
| `amc cert inspect` | Inspect any AMC certificate (.amccert bundle or trust-certificate JSON) | - | - |
| `amc cert revoke` | Create signed revocation file for a certificate | `--reason <text>`<br>`--cert <file>`<br>`--out <file>` | - |
| `amc cert verify` | Verify any AMC certificate offline (.amccert bundle or trust-certificate JSON) | `--revocation <path>`<br>`--pubkey <path>`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc cert verify-revocation` | Verify revocation file signature | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc certify` | Issue signed, offline-verifiable certificate bundle | `--run <runId>`<br>`--policy <path>`<br>`--out <file>`<br>`--agent <agentId>` | - |
| `amc cgx` | Context Graph (CGX) build and verify operations | - | - |
| `amc cgx build` | Build deterministic signed context graph | `--scope <scope>`<br>`--id <id>` | - |
| `amc cgx code-scan` | Scan repository for semantic code edges | `--agent <agentId>`<br>`--path <repoPath>` | - |
| `amc cgx diff` | Diff two CGX graph snapshots | `--run-a <id>`<br>`--run-b <id>`<br>`--scope <scope>`<br>`--id <id>`<br>`--json` | - |
| `amc cgx init` | Create and sign .amc/cgx/policy.yaml | - | - |
| `amc cgx show` | Show latest CGX graph or agent context pack | `--scope <scope>`<br>`--id <id>`<br>`--format <format>` | - |
| `amc cgx simulate` | Simulate impact propagation when a node changes | `--change <nodeId>`<br>`--scope <scope>`<br>`--id <id>`<br>`--max-depth <n>`<br>`--json` | - |
| `amc cgx verify` | Verify CGX policy/graph/pack signatures | - | - |
| `amc cgx-integrity` | Run graph integrity check on CGX with semantic overlay | `--max-contradictions <n>` | - |
| `amc cgx-propagation` | Simulate risk propagation from a source node | `--max-depth <n>` | - |
| `amc changelog` | What is new in this AMC, in plain words. Works without a connection. | - | - |
| `amc chat` | Ask an AI a question and continue the chat here. | `--agent <id>`<br>`--validation-config <path>`<br>`--validation-config-sha256 <digest>`<br>`--validation-repair <json>`<br>`--validate <id>`<br>`--extension <manifest>`<br>`--extension-pin <sha256>`<br>`--preset <id>`<br>`--no-verify-on-stop`<br>`--persona <text>`<br>`--delegate`<br>`--no-delegate`<br>`--max-delegation-depth <n>`<br>`--max-active-children <n>`<br>`--delegate-scope <classes>`<br>`--delegate-stop <condition>`<br>`--no-delegate-stop`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <origin>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--mcp-config <path>`<br>`--mcp-config-sha256 <digest>`<br>`--mcp <id>`<br>`--no-mcp`<br>`--approve-tools <actionClass>`<br>`--approve-risk <tier>`<br>`--approval-mode <mode>`<br>`--tools <mode>`<br>`--unsafe-unconfined-shell`<br>`--trust-workspace`<br>`--web-search-searxng <origin>`<br>`--max-tokens <n>`<br>`--temperature <number>`<br>`--top-p <share>`<br>`--top-k <count>`<br>`--seed <number>`<br>`--effort <level>`<br>`--thinking <mode>`<br>`--reasoning-effort <effort>`<br>`--thinking-budget <tokens>`<br>`--command-minutes <n>`<br>`--command-output-kb <n>`<br>`--cache-retention <mode>`<br>`--max-retries <n>`<br>`--retry-max-delay <ms>`<br>`--retry-max-provider-delay <ms>`<br>`--thinking-summary <when>`<br>`--patience <minutes>`<br>`--fast`<br>`--max-steps <n>`<br>`--context-window <tokens>`<br>`--compact-threshold <fraction>`<br>`--keep-recent-steps <n>`<br>`--no-auto-summary`<br>`--no-auto-compact`<br>`--session <id>`<br>`--fork-from <id>`<br>`--continue`<br>`--stop <condition>`<br>`--only-tools <names>`<br>`--ai <company/model>`<br>`--set <name=value>`<br>`--plan`<br>`--no-plan`<br>`--lease-file <path>` | - |
| `amc ci` | CI/CD release gate helpers | - | - |
| `amc ci check` | One-liner CI gate: quickscore + threshold check (exit 1 if below) | `--min-score <n>`<br>`--min-level <level>`<br>`--agent <agentId>`<br>`--json` | `gate` |
| `amc ci init` | Generate GitHub workflow and gate policy | `--agent <agentId>`<br>`--no-sign` | - |
| `amc ci print` | Print suggested CI pipeline steps | `--agent <agentId>` | - |
| `amc ci redteam` | CI gate: run red-team plugins, optional Evil MCP, and score-gaming resistance checks | `--plugins <ids...>`<br>`--strategies <ids...>`<br>`--min-score <n>`<br>`--max-vulnerabilities <n>`<br>`--max-critical <n>`<br>`--max-high <n>`<br>`--max-inconclusive <n>`<br>`--evil-mcp`<br>`--mcp-attacks <categories...>`<br>`--min-mcp-score <n>`<br>`--no-gaming-resistance`<br>`--min-gaming-score <n>`<br>`--sign`<br>`--no-sign`<br>`--json` | - |
| `amc classify` | Classify agent vs workflow | - | - |
| `amc classify agent` | Classify whether system is workflow or agent | `--json` | - |
| `amc commands` | Generate the live AMC CLI command inventory from the registered command map | `--json`<br>`--markdown`<br>`--include-internal`<br>`--out <path>` | - |
| `amc commit` | Commitment plan flow (7/14/30-day checklist) | `--target <name>`<br>`--days <n>`<br>`--out <file>`<br>`--agent <agentId>` | - |
| `amc comms-check` | Check a message/communication against compliance policies (lightweight communications firewall) | `--text <message>`<br>`--domain <domain>`<br>`--json` | - |
| `amc compare` | Compare two runs OR multiple models (side-by-side evaluation) | `--agent <agentId>`<br>`--window <window>`<br>`--target <name>`<br>`--iterations <n>`<br>`--output <path>`<br>`--json`<br>`--badge`<br>`--format <fmt>` | - |
| `amc compare-models` | Not evaluated: AMC cannot run the agent per model; refuses and points to amc compare <run-a> <run-b> | `--agent <agentId>`<br>`--window <window>`<br>`--target <name>`<br>`--iterations <n>`<br>`--output <path>`<br>`--json` | - |
| `amc completion` | Let the Tab key of your shell complete the commands of AMC. | - | - |
| `amc compliance` | Evidence-linked compliance map operations | - | `comply` |
| `amc compliance diff` | Diff two compliance report JSON files | - | `comply diff` |
| `amc compliance fleet` | Generate fleet compliance summary | `--framework <framework>`<br>`--window <window>`<br>`--out <path>` | `comply fleet` |
| `amc compliance init` | Create and sign compliance-maps.yaml | `--merge` | `comply init` |
| `amc compliance matrix` | Generate multi-framework compliance coverage matrix with gap analysis | `--agent <agentId>`<br>`--window <window>`<br>`--frameworks <fws...>`<br>`--out <path>`<br>`--json`<br>`--heatmap` | `comply matrix` |
| `amc compliance regulatory-check` | Contact due official sources and save a signed comparison | `--framework <name>`<br>`--json` | `comply regulatory-check` |
| `amc compliance regulatory-feeds` | List all configured regulatory feed sources | `--json` | `comply regulatory-feeds` |
| `amc compliance regulatory-gap` | Review saved source matches and missing coverage offline | `--framework <name>`<br>`--json` | `comply regulatory-gap` |
| `amc compliance report` | Generate evidence-linked compliance report | `--framework <framework>`<br>`--window <window>`<br>`--out <path>`<br>`--agent <agentId>`<br>`--station <station>`<br>`--json` | `comply report` |
| `amc compliance risk-classify` | Classify agent into EU AI Act risk tiers (UNACCEPTABLE / HIGH / LIMITED / MINIMAL) | `--agent <agentId>`<br>`--capabilities <json>`<br>`--guide`<br>`--biometric`<br>`--critical-infra`<br>`--education`<br>`--employment`<br>`--essential-services`<br>`--law-enforcement`<br>`--migration`<br>`--justice`<br>`--realtime-biometric`<br>`--social-scoring`<br>`--subliminal`<br>`--exploits-vulnerabilities`<br>`--crime-prediction`<br>`--face-scraping`<br>`--emotion-recognition`<br>`--sensitive-biometric-categorisation`<br>`--intimate-imagery`<br>`--child-abuse-material`<br>`--chatbot`<br>`--synthetic-content`<br>`--deep-fakes`<br>`--human-interaction`<br>`--safety-component`<br>`--json` | `comply risk-classify` |
| `amc compliance roadmap` | Generate step-by-step compliance plan for a framework | `--framework <framework>`<br>`--agent <agentId>`<br>`--capabilities <json>`<br>`--risk-tier <tier>`<br>`--out <path>`<br>`--json` | `comply roadmap` |
| `amc compliance verify` | Verify compliance maps signature | - | `comply verify` |
| `amc composition` | Inspect the declarative plugin composition (amc.cordis.yml) | `--config <path>`<br>`--json` | - |
| `amc confidence` | Confidence drift tracking | - | - |
| `amc confidence calibration` | Show calibration report | `--json` | - |
| `amc confidence drift` | Show drift trend | `--json` | - |
| `amc confidence-components` | Show per-component confidence breakdown | `--agent <id>`<br>`--run <runId>` | - |
| `amc confidence-heatmap` | Display confidence heatmap by question and layer | - | - |
| `amc config` | Inspect resolved runtime configuration | - | - |
| `amc config explain` | Explain config source precedence and risky settings | `--json` | - |
| `amc config init` | Write a starter amcconfig.yaml | `--output <path>`<br>`--force` | - |
| `amc config print` | Print resolved runtime config (secret-safe) | `--json` | - |
| `amc config profile` | Print or apply workspace config profile (dev\|ci\|prod) | - | - |
| `amc config provenance` | Show which layer and file set each resolved amcconfig.yaml value; with a JSON Pointer, the winner and every shadowed value | `--config <path>`<br>`--user-config [path]`<br>`--json` | - |
| `amc config run` | Run the evaluation pipeline declared in amcconfig.yaml | `--config <path>`<br>`--user-config [path]`<br>`--no-user-config`<br>`--window <window>`<br>`--format <format>`<br>`--output <path>`<br>`--dry-run`<br>`--verbose`<br>`--json` | - |
| `amc config validate` | Validate amcconfig.yaml without running anything | `--config <path>`<br>`--user-config [path]`<br>`--no-user-config`<br>`--json`<br>`--schema [name]` | - |
| `amc connect` | Choose an agent for AMC to watch. | `--agent <agentId>`<br>`--adapter <adapterId>`<br>`--token-file <path>`<br>`--bridge-url <url>`<br>`--mode <mode>`<br>`--status`<br>`--json`<br>`--print-env`<br>`--print-cmd`<br>`--runtime <runtime>` | - |
| `amc connect hooks` | Install, inspect, or remove provider-native AMC observation and control hooks | - | - |
| `amc connect hooks health` | Verify signed hook setup and show the latest verified provider event | `--provider <provider>`<br>`--recover-latch`<br>`--json`<br>`--workspace <directory>` | - |
| `amc connect hooks install` | Install a reversible project hook for Claude Code, Gemini CLI, Pi, DSH (control) or Codex (observe) | `--provider <provider>`<br>`--mode <mode>`<br>`--agent <agentId>`<br>`--bridge-url <url>`<br>`--ttl <ttl>`<br>`--rpm <rpm>`<br>`--dry-run`<br>`--json`<br>`--workspace <directory>` | - |
| `amc connect hooks lifecycle` | Verify one requested, controlled, and terminal provider action lifecycle | `--agent <agentId>`<br>`--action <actionId>`<br>`--json` | - |
| `amc connect hooks remove` | Remove only the signed AMC-owned hook and revoke its lease | `--provider <provider>`<br>`--dry-run`<br>`--json`<br>`--workspace <directory>` | - |
| `amc connect hooks status` | Verify provider config ownership, mode, signed manifest, and hook lease | `--provider <provider>`<br>`--json`<br>`--workspace <directory>` | - |
| `amc contract-tests` | Generate and display contract test suite for bridge API | - | - |
| `amc control-classification` | Show control enforcement classification (ARCHITECTURAL/POLICY_ENFORCED/CONVENTION) | `--json` | - |
| `amc correction` | Human feedback, corrections, and feedback loop tracking | - | - |
| `amc correction add` | Add a human correction/feedback for an agent | `--questions <qids>`<br>`--description <text>`<br>`--action <text>`<br>`--agent <agentId>`<br>`--json` | - |
| `amc correction effectiveness` | Show correction effectiveness metrics | `--agent <agentId>`<br>`--json` | - |
| `amc correction list` | List corrections for an agent | `--agent <agentId>`<br>`--status <status>`<br>`--json` | - |
| `amc correction report` | Generate feedback closure report | `--agent <agentId>`<br>`--json` | - |
| `amc corrections-verify-closure` | Show open feedback loops that need closure | `--agent <id>` | - |
| `amc costs` | Track and analyze agent costs from imported observability traces (for native sessions use `amc usage`) | - | - |
| `amc costs show` | Show cost report for an agent | `--agent <agentId>`<br>`--window <days>`<br>`--json` | - |
| `amc credentials` | Provider credential references — list, describe, set, unset. Never prints a value | - | - |
| `amc credentials agent` | Show or choose a key that only one agent uses, so that its bill can be told apart | `--remove`<br>`--yes` | - |
| `amc credentials ask` | Ask your password program for a key each time, and keep none. The words are the name of the entry there, or with --from own the program and its words | `--from <program>` | - |
| `amc credentials bind-search` | Bind a private search bearer to one agent and search origin in this workspace vault | `--agent <id>`<br>`--origin <origin>`<br>`--revoke`<br>`--json` | - |
| `amc credentials describe` | Report whether a reference is configured, by which layer, and whether AMC may write it | `--json`<br>`--home <path>`<br>`--file <path>`<br>`--project-dir <path>` | - |
| `amc credentials list` | List every reference the file-backed layers configure, plus any named explicitly | `--json`<br>`--home <path>`<br>`--file <path>`<br>`--project-dir <path>` | - |
| `amc credentials set` | Store a key under its name. An AI company's key is tested with that company first, and not kept when it is refused. The key is read from stdin or a prompt, never from the command line | `--json`<br>`--home <path>`<br>`--file <path>`<br>`--project-dir <path>` | - |
| `amc credentials unset` | Remove a reference from the writable layer (refused when the environment supplies it) | `--json`<br>`--home <path>`<br>`--file <path>`<br>`--project-dir <path>` | - |
| `amc dag` | Orchestration DAG capture and scoring | - | - |
| `amc dag capture` | Capture orchestration DAG for agents | `--json` | - |
| `amc dag score` | Score DAG governance | `--json` | - |
| `amc dashboard` | AMC in the browser, and older offline reports | - | - |
| `amc dashboard build` | Build responsive offline dashboard for an agent | `--agent <agentId>`<br>`--out <dir>` | - |
| `amc dashboard open` | Open AMC in the browser on this computer | `--agent <agentId>`<br>`--port <port>`<br>`--view <view>`<br>`--no-open` | - |
| `amc dashboard serve` | Serve dashboard locally | `--agent <agentId>`<br>`--port <port>`<br>`--out <dir>` | - |
| `amc dashboard view` | Build and open web UI showing maturity scores, test results, and comparison matrix with shareable URLs | `--agent <agentId>`<br>`--port <port>`<br>`--out <dir>`<br>`--no-open` | - |
| `amc dataset` | Manage evaluation datasets (golden sets) — curate business-specific test cases | - | - |
| `amc dataset add-case` | Add a test case to a dataset | `--prompt <text>`<br>`--expected <text>`<br>`--not-expected <text>`<br>`--tags <tags>`<br>`--weight <n>`<br>`--if-revision <digest>`<br>`--splits <names>`<br>`--assertion <type>`<br>`--json` | - |
| `amc dataset compare` | - | - | - |
| `amc dataset create` | Create a new evaluation dataset | `--description <text>`<br>`--category <cat>` | - |
| `amc dataset export` | Export a portable revision, to standard output or a new file | `--revision <digest>`<br>`--out <file>` | - |
| `amc dataset history` | List published revisions in newest-first order | - | - |
| `amc dataset import` | - | `--file <path>`<br>`--format <format>`<br>`--input-key <field>`<br>`--expected-key <field>`<br>`--source-id <id>`<br>`--max-pages <count>`<br>`--cursor <token>`<br>`--create-only`<br>`--if-revision <digest>`<br>`--dry-run`<br>`--json` | - |
| `amc dataset list` | List all evaluation datasets | `--json` | - |
| `amc dataset pin` | Print the dataset ID, selected revision and content digest for a run or handoff | `--revision <digest>` | - |
| `amc dataset pull` | Import pinned example pages from an explicitly selected HTTP source | `--manifest-url <url>`<br>`--manifest-sha256 <digest>`<br>`--bearer-file <path>`<br>`--source-id <id>`<br>`--input-key <field>`<br>`--expected-key <field>`<br>`--max-pages <count>`<br>`--cursor <token>`<br>`--if-revision <digest>`<br>`--create-only`<br>`--dry-run` | - |
| `amc dataset remote` | Run one explicitly confirmed reviewed case on a registered endpoint | - | - |
| `amc dataset remote preview` | - | `--session-token-file <path>` | - |
| `amc dataset remote register` | - | `--session-token-file <path>` | - |
| `amc dataset remote run` | - | `--session-token-file <path>`<br>`--confirm <digest>` | - |
| `amc dataset remote status` | - | `--session-token-file <path>`<br>`--show-provider-id` | - |
| `amc dataset remove-case` | - | `--if-revision <digest>` | - |
| `amc dataset replace-case` | - | `--if-revision <digest>`<br>`--prompt <text>`<br>`--expected <text>`<br>`--splits <names>`<br>`--assertion <type>` | - |
| `amc dataset rollback` | - | `--if-revision <digest>` | - |
| `amc dataset run` | Run a dataset against an agent (via gateway proxy) | `--agent <agentId>`<br>`--endpoint <url>`<br>`--model <model>`<br>`--revision <digest>`<br>`--json` | - |
| `amc dataset show` | - | `--revision <digest>` | - |
| `amc dataset training` | Prepare a consent-scoped local file from an admitted frozen experiment | - | - |
| `amc dataset training export` | - | `--project <id>`<br>`--agent <id>`<br>`--experiment <id>`<br>`--policy <path>`<br>`--rights-file <path>`<br>`--session-token-file <path>`<br>`--confirm <digest>`<br>`--out <file>` | - |
| `amc dataset training preview` | - | `--project <id>`<br>`--agent <id>`<br>`--experiment <id>`<br>`--policy <path>`<br>`--rights-file <path>`<br>`--session-token-file <path>` | - |
| `amc debt-add` | Add a policy debt entry (waiver/override/exception) | `--agent <agentId>`<br>`--type <type>`<br>`--reason <reason>`<br>`--expiry <expiry>`<br>`--policies <policies>`<br>`--risk <risk>`<br>`--created-by <who>` | - |
| `amc debt-list` | List policy debt entries | `--agent <agentId>` | - |
| `amc debug` | Structured evidence debug stream for an agent | `--agent <id>`<br>`--follow`<br>`--dimension <dimension>`<br>`--question <questionId>`<br>`--event-type <eventType>`<br>`--limit <n>`<br>`--poll-ms <ms>`<br>`--no-color` | - |
| `amc delta-to-l5` | Generate L4→L5 delta report showing what separates current state from L5 | `--agent <id>`<br>`--out <path>`<br>`--format <format>`<br>`--json` | - |
| `amc demo` | Run interactive demos of AMC capabilities | - | - |
| `amc demo gap` | Compare written claims with made-up test results. No agent runs. | `--json`<br>`--fast` | - |
| `amc demo prospect` | Run a guided 5-minute prospect demo flow | `--share`<br>`--out <dir>`<br>`--slug <slug>`<br>`--public-base-url <url>`<br>`--live`<br>`--json` | - |
| `amc demo run` | Send scripted demo traffic through the AMC gateway; output is a synthetic example, not evidence (~30s) | `--gateway <url>`<br>`--no-vault`<br>`--demo`<br>`--json` | - |
| `amc demo share` | Generate a static client-facing prospect demo bundle | `--out <dir>`<br>`--slug <slug>`<br>`--public-base-url <url>`<br>`--live`<br>`--json` | - |
| `amc diagnostic` | Diagnostic bank/render operations | - | - |
| `amc diagnostic bank` | Signed default diagnostic question bank operations | - | - |
| `amc diagnostic bank init` | Create and sign .amc/diagnostic/bank/bank.yaml | - | - |
| `amc diagnostic bank verify` | Verify diagnostic bank signature | - | - |
| `amc diagnostic render` | Render the contextualized default diagnostic question bank for an agent | `--agent <agentId>`<br>`--format <format>`<br>`--out <file>` | - |
| `amc dlp` | DLP scanner for PII and secrets | - | - |
| `amc dlp scan` | Scan text for PII and secrets | `--json`<br>`--redact` | - |
| `amc doctor` | Check this folder and see what needs fixing. | `--json`<br>`--strict`<br>`--live-probes`<br>`--report` | - |
| `amc doctor-fix` | Auto-repair common setup issues | `--dry-run`<br>`--json` | - |
| `amc domain` | Domain-specific architecture and compliance operations | - | `sector` |
| `amc domain apply` | Apply domain-specific guardrails and industry pack rules to an agent | `--agent <id>`<br>`--domain <domain>`<br>`--pack <packId>`<br>`--dry-run`<br>`--compliance <frameworks>`<br>`--file <path>`<br>`--profile-out <path>`<br>`--sign-profile <path>`<br>`--activate-profile <path>`<br>`--allow-widening`<br>`--audit`<br>`--responses <path>`<br>`--framework <id>`<br>`--audit-bundle <path>`<br>`--no-sign`<br>`--json` | `sector apply` |
| `amc domain assess` | Run full domain assessment (not evaluated without evidence; --example shows labelled synthetic output) | `--agent <id>`<br>`--domain <d>`<br>`--example`<br>`--json` | `sector assess` |
| `amc domain assurance` | Preview domain assurance packs without running an agent | `--agent <id>`<br>`--domain <d>`<br>`--example`<br>`--json` | `sector assurance` |
| `amc domain conformance` | Check a station's derived requirements against sealed, fresh evidence; writes a sealed run (evidence of conformity) | `--station <station>`<br>`--agent <id>`<br>`--max-evidence-age <duration>`<br>`--responses <file.json>`<br>`--profile <operating-profile.json>`<br>`--out <dir>`<br>`--json` | `sector conformance` |
| `amc domain gaps` | Show compliance gaps for an agent and domain (not evaluated without evidence) | `--agent <id>`<br>`--domain <d>`<br>`--example`<br>`--json` | `sector gaps` |
| `amc domain list` | List all 7 domains with metadata | `--json` | `sector list` |
| `amc domain modules` | Show module activation map for domain | `--domain <d>`<br>`--json` | `sector modules` |
| `amc domain pack` | Industry sector packs — 41 packs across 7 domains | - | `sector pack` |
| `amc domain pack access` | Show Industry Packs access (free: every pack is included, no licence needed) | `--json` | `subscribe`, `sector pack access` |
| `amc domain pack activate` | Record a legacy Industry Packs licence (not needed: Industry Packs are free) | `--key <licenseKey>`<br>`--json` | `sector pack activate` |
| `amc domain pack checkout` | Industry Packs are free; there is nothing to buy (kept for scripts that call it) | `--success-url <url>`<br>`--cancel-url <url>`<br>`--email <email>`<br>`--reference <id>`<br>`--json` | `sector pack checkout` |
| `amc domain pack describe` | Show details of a specific industry sector pack | `--pack <packId>`<br>`--json` | `sector pack describe` |
| `amc domain pack list` | List all available industry sector packs | `--station <station>`<br>`--domain <d>`<br>`--json` | `sector pack list` |
| `amc domain pack run` | Self-assess an industry pack (questionnaire only; use pack test to execute tests) | `--pack <packId>`<br>`--baseline`<br>`--responses <file.json>`<br>`--json` | `self-assess`, `sector pack run` |
| `amc domain pack test` | Execute the industry pack's available synthetic tool-effect aspects against an agent | `--pack <packId>`<br>`--agent <agentId>`<br>`--executed-attempts <count>`<br>`--json` | `sector pack test` |
| `amc domain pack verify` | Verify a legacy Industry Packs license key against the licence key pinned in the AMC trust list | `--key <licenseKey>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | `sector pack verify` |
| `amc domain report` | Build full domain report and write it to a file (not evaluated without evidence) | `--agent <id>`<br>`--domain <d>`<br>`--output <file>`<br>`--example`<br>`--json` | `sector report` |
| `amc domain roadmap` | Generate 30/60/90-day roadmap for this domain (not evaluated without evidence) | `--agent <id>`<br>`--domain <d>`<br>`--example`<br>`--json` | `sector roadmap` |
| `amc down` | Stop AMC Studio local control plane | - | - |
| `amc drift` | Drift/regression detection and reporting | - | - |
| `amc drift check` | - | `--agent <agentId>`<br>`--against <kind>`<br>`--window <window>`<br>`--json` | - |
| `amc drift report` | - | `--agent <agentId>`<br>`--out <file>` | - |
| `amc e2e` | End-to-end smoke verification | - | - |
| `amc e2e smoke` | Run go-live smoke tests: local, docker, or helm-template | `--mode <mode>`<br>`--workspace <path>`<br>`--repo-root <path>`<br>`--json` | - |
| `amc editor` | Put AMC into Zed or JetBrains, and say whether the editor may show AMC's questions. | `--take-back`<br>`--ai <company/model>`<br>`--passphrase-file <path>`<br>`--base-url <address>`<br>`--credential <name>` | - |
| `amc emergency-override` | Request a signed break-glass record (as governor-override); after one bound approval rerun with --activate | `--agent <agentId>`<br>`--reason <reason>`<br>`--action <desc>`<br>`--ttl <ms>`<br>`--tools <names>`<br>`--action-classes <classes>`<br>`--controls <ids>`<br>`--activate <breakGlassId>`<br>`--approval <approvalRequestId>`<br>`--session-token-file <file>` | - |
| `amc enforce` | Policy enforcement and guardrails | - | - |
| `amc enforce ato-detect` | Detect account takeover attempts (demo) | `--json` | - |
| `amc enforce blind-secrets` | Redact secrets from text | `--json` | - |
| `amc enforce check` | Check policy for an agent action | `--json` | - |
| `amc enforce exec-guard` | Check if a command is safe to execute | `--json` | - |
| `amc enforce formal-verify` | Model-check AMC's built-in safety properties (not your agent) and print the results | `--property <name>`<br>`--all`<br>`--strategy <strategy>` | - |
| `amc enforce numeric-check` | Validate a numeric value within bounds | `--json` | - |
| `amc enforce resources` | Snapshot, diff, and verify agent resources governed by Enforce | - | - |
| `amc enforce resources apply` | Accept current resources as the new signed manifest; dry-run unless --yes is set | `--agent <agentId>`<br>`--manifest <path>`<br>`--yes`<br>`--force`<br>`--json` | `activate` |
| `amc enforce resources contract` | Show the AMC-native governed resource lifecycle contract | `--json` | - |
| `amc enforce resources diff` | Diff two Enforce resource manifests, or a manifest against the current workspace | `--agent <agentId>`<br>`--from <path>`<br>`--to <path>`<br>`--json` | - |
| `amc enforce resources evaluate` | Evaluate a resource proposal against Enforce gates | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce resources get` | Alias for inspect: read one resource from an Enforce resource manifest | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce resources history` | Show signed Enforce resource manifests, snapshots, and receipts | `--agent <agentId>`<br>`--json` | - |
| `amc enforce resources inspect` | Inspect one resource in an Enforce resource manifest | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce resources list` | List resources in an Enforce resource manifest | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce resources propose` | Create a dry-run resource change proposal from the latest manifest to current workspace state | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce resources restore` | Restore resources from an Enforce snapshot; dry-run unless --apply is set | `--agent <agentId>`<br>`--manifest <path>`<br>`--resource <idOrPath>`<br>`--apply`<br>`--include-immutable`<br>`--json` | - |
| `amc enforce resources rollback` | Roll back to the signed previous version, or an explicit canonical snapshot | `--agent <agentId>`<br>`--manifest <path>`<br>`--resource <idOrPath>`<br>`--apply`<br>`--include-immutable`<br>`--json` | - |
| `amc enforce resources snapshot` | Write the current Enforce resource manifest | `--agent <agentId>`<br>`--json` | - |
| `amc enforce resources status` | Show the signed active, previous, rollback, drift, and integrity state | `--agent <agentId>`<br>`--json` | - |
| `amc enforce resources validate` | Validate governed resource changes before accepting them | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce resources verify` | Verify the current workspace resources against an Enforce resource manifest | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc enforce taint` | Demo of taint tracking (not enforced: no AMC decision reads it; for that, see amc guardrails profile untrusted-input-guard) | `--json` | - |
| `amc enforce tla-spec` | Generate a TLA+ specification for the AMC safety model | `--properties <list>`<br>`--output <path>` | - |
| `amc enforce verify-certificate` | Check the hash of a formal-verification certificate; it is unsigned, so never trusted (pass JSON as string) | `--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc enterprise` | Enterprise tier — licensing, audit export, SSO, fleet governance | - | - |
| `amc enterprise activate` | Activate a signed enterprise licence key, verified against a key pinned in the AMC trust list | - | - |
| `amc enterprise audit-export` | Export audit trail in SIEM format | `--format <format>`<br>`--output <path>`<br>`--limit <count>`<br>`--signed` | - |
| `amc enterprise status` | Show whether enterprise licence verification is configured, and the licence it verifies | - | - |
| `amc enterprise usage` | Show multi-tenant usage metering and quota utilization | - | - |
| `amc esign` | Electronic signatures: user name at sign-in and password re-entry at every signing | - | - |
| `amc esign manifest` | Write the machine-readable amc.esign-manifest/v1 for a record set (a derived index, not a signature) | `--agent <id>`<br>`--since <date>`<br>`--out <file>` | - |
| `amc esign policy` | Show, install or remove the signed esign policy (.amc/esign-policy.yaml) | - | - |
| `amc esign policy install` | - | `--file <yaml>`<br>`--session-token-file <path>` | - |
| `amc esign policy remove` | - | `--session-token-file <path>` | - |
| `amc esign policy show` | - | `--json` | - |
| `amc esign sign` | Sign an exported file or a validation package (password prompt on this terminal only) | `--file <path>`<br>`--validation-package <file>`<br>`--meaning <id>`<br>`--session-token-file <path>`<br>`--label <text>`<br>`--json` | - |
| `amc esign verify` | Verify electronic signatures: exit 0 verified, 1 invalid, 3 esign-required-missing | `--agent <id>`<br>`--approval <id>`<br>`--file <path>`<br>`--validation-package <file>`<br>`--all`<br>`--since <date>`<br>`--json` | - |
| `amc eval` | Eval interop import and coverage status | - | - |
| `amc eval channel` | Check a signed voice import or text conversation within one channel | `--channel <name>`<br>`--json` | - |
| `amc eval cross-review` | Review a session's final reply or a diff with a model from another vendor; advice only, it never approves anything | `--session <id>`<br>`--diff <file>`<br>`--author-provider <id>`<br>`--author-model <model>`<br>`--reviewer <route>`<br>`--reviewer-model <model>`<br>`--reviewer-base-url <url>`<br>`--reviewer-credential <ref>`<br>`--json` | - |
| `amc eval import` | Import eval outputs (LangSmith, DeepEval, Promptfoo, OpenAI Evals, W&B, Langfuse, LangWatch) into signed AMC evidence | `--format <format>`<br>`--file <path>`<br>`--agent <agentId>`<br>`--historical`<br>`--json` | - |
| `amc eval online` | Evaluate bounded samples from verified local span projections | - | - |
| `amc eval online cancel` | - | `--session <token-file>` | - |
| `amc eval online create` | - | `--spec <file>`<br>`--session <token-file>` | - |
| `amc eval online external-contract` | Inspect a versioned imported evaluator contract and its SHA-256 | - | - |
| `amc eval online external-results` | Verify signed imported evaluator results offline or against a frozen local sample | `--contract <file>`<br>`--expect-contract <sha256>`<br>`--results <file>`<br>`--key <pem>`<br>`--job <id>`<br>`--session <token-file>` | - |
| `amc eval online grade` | Grade one local metadata observation using the same evaluator as queued jobs | `--evaluator <file>`<br>`--observation <file>` | - |
| `amc eval online pause` | - | `--session <token-file>` | - |
| `amc eval online preview` | - | `--spec <file>`<br>`--session <token-file>` | - |
| `amc eval online resume` | - | `--session <token-file>` | - |
| `amc eval online run` | - | `--session <token-file>`<br>`--batch <count>` | - |
| `amc eval online schedule` | Run anchored local evaluation windows with an explicit foreground worker | - | - |
| `amc eval online schedule cancel` | - | `--session <token-file>` | - |
| `amc eval online schedule create` | - | `--spec <file>`<br>`--session <token-file>` | - |
| `amc eval online schedule pause` | - | `--session <token-file>` | - |
| `amc eval online schedule preview` | - | `--spec <file>`<br>`--session <token-file>` | - |
| `amc eval online schedule resume` | - | `--session <token-file>` | - |
| `amc eval online schedule start` | - | `--session <token-file>`<br>`--max-ticks <count>`<br>`--poll-ms <ms>`<br>`--supervised` | - |
| `amc eval online schedule status` | - | `--session <token-file>` | - |
| `amc eval online schedule tick` | - | `--session <token-file>` | - |
| `amc eval online status` | - | `--session <token-file>` | - |
| `amc eval registry` | Show signed metadata for existing AMC evaluators | `--refresh`<br>`--json` | - |
| `amc eval run` | Read .amc/amc.config.yaml and run a full diagnostic | `--format <format>`<br>`--output <path>`<br>`--window <window>`<br>`--agent <agentId>`<br>`--fail-on-error`<br>`--threshold <n>` | - |
| `amc eval status` | Show imported eval coverage per AMC dimension | `--agent <agentId>`<br>`--window <window>`<br>`--json` | - |
| `amc eval suite` | Task suites run against the native agent: graders, pass@k, baselines and gates | - | - |
| `amc eval suite baseline` | Reduce a recorded results file to a baseline and record its digest in the ledger | `--out <path>` | - |
| `amc eval suite calibrate` | Calibrate a suite's judge checks against their labelled sets; a judge is used only once calibrated | `--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--accept-labels <digest>`<br>`--json` | - |
| `amc eval suite compare` | Gate a results file against a baseline: pass (0), fail (1) or inconclusive (2) | `--gate <path>`<br>`--json` | - |
| `amc eval suite rank` | Rank variants (results files of one suite) by verified criteria; time only breaks ties | `--json` | - |
| `amc eval suite run` | Run every task of a suite N times through the governed native agent and grade each attempt | `--target <id>`<br>`--conversation`<br>`--approve-conversation <digest>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--judge-provider <id>`<br>`--judge-model <model>`<br>`--judge-base-url <url>`<br>`--judge-credential <ref>`<br>`--attempts <n>`<br>`--variant <file>`<br>`--out <path>`<br>`--html <path>`<br>`--tasks <ids>`<br>`--agent <agentId>`<br>`--max-steps <n>`<br>`--unsafe-unconfined-graders`<br>`--expect-evaluator <sha256>`<br>`--expect-inputs <sha256>`<br>`--keep-dirs`<br>`--fresh`<br>`--json` | - |
| `amc eval suite validate` | Grade each task's bare fixture and its reference solution: a task must not pass without work, and its reference must pass. Only required checks decide. | `--unsafe-unconfined-graders`<br>`--json` | - |
| `amc eval suite verify` | Re-derive every verdict, score and summary number of results files and check their signed rows | `--all` | - |
| `amc evidence` | Evidence lifecycle workflows | - | - |
| `amc evidence collect` | Guided wizard to connect your agent and capture evidence | `--first-run`<br>`--agent <agentId>`<br>`--runtime <runtime>`<br>`--dry-run` | - |
| `amc evidence decisions` | List and inspect decision receipts generated by full-score runs | - | - |
| `amc evidence decisions inspect` | Inspect one decision receipt by receipt id or run id | `--agent <agentId>`<br>`--json` | - |
| `amc evidence decisions list` | List persisted decision receipts | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc evidence decisions observe` | Update open decision receipts with observed outcomes from a later full-score run | `--agent <agentId>`<br>`--json` | - |
| `amc evidence episodes` | List, inspect, and export lifecycle evidence episodes | - | - |
| `amc evidence episodes export` | Export one EpisodeRecord as JSON or Markdown | `--out <path>`<br>`--agent <agentId>`<br>`--format <format>`<br>`--redacted`<br>`--json` | - |
| `amc evidence episodes inspect` | Inspect one EpisodeRecord by episode id, lifecycle id, or run id | `--agent <agentId>`<br>`--json` | - |
| `amc evidence episodes list` | List persisted EpisodeRecord evidence objects | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc evidence export` | Export verifier-ready evidence (json\|csv\|pdf) | `--format <format>`<br>`--out <file>`<br>`--agent <agentId>`<br>`--include-chain`<br>`--include-rationale` | - |
| `amc evidence finding-proofs` | List, inspect, and export finding evidence chains | - | - |
| `amc evidence finding-proofs export` | Export finding evidence chains as JSON | `--out <path>`<br>`--agent <agentId>`<br>`--run <runId>`<br>`--redacted`<br>`--json` | - |
| `amc evidence finding-proofs inspect` | Inspect one finding evidence chain by its proofId, finding id, run id, or question id | `--agent <agentId>`<br>`--json` | - |
| `amc evidence finding-proofs list` | List saved finding evidence chains | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc evidence help` | Show high-signal evidence command groups | - | - |
| `amc evidence lifecycle` | List, inspect, and export full lifecycle run artifacts | - | - |
| `amc evidence lifecycle export` | Export one lifecycle artifact as JSON | `--out <path>`<br>`--agent <agentId>`<br>`--redacted`<br>`--json` | - |
| `amc evidence lifecycle inspect` | Inspect one lifecycle artifact by lifecycle id or run id | `--agent <agentId>`<br>`--json` | - |
| `amc evidence lifecycle list` | List persisted lifecycle run artifacts | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc evidence lifecycle-receipts` | List, inspect, and export lifecycle proposal, validation, commit, rollback, and monitor receipts | - | - |
| `amc evidence lifecycle-receipts export` | Export lifecycle receipts as JSON | `--out <path>`<br>`--agent <agentId>`<br>`--run <runId>`<br>`--redacted`<br>`--json` | - |
| `amc evidence lifecycle-receipts inspect` | Inspect one lifecycle receipt by receipt id, run id, or lifecycle id | `--agent <agentId>`<br>`--json` | - |
| `amc evidence lifecycle-receipts list` | List persisted lifecycle change receipts | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc evidence observability` | List and inspect component, experience, and decision observability records | - | - |
| `amc evidence observability inspect` | Inspect one observability lane record by observability id, lifecycle id, or run id | `--agent <agentId>`<br>`--json` | - |
| `amc evidence observability list` | List persisted observability lane records | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc evidence summary` | Save one readable page about what happened on some days | `--from <day>`<br>`--to <day>`<br>`--out <file>`<br>`--json` | - |
| `amc evidence verify` | Run full workspace verification suite | `--json`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unanchored`<br>`--accept-quarantined`<br>`--accept-unanchored-quarantine`<br>`--require-seal-check`<br>`--require-head-anchor` | - |
| `amc evidence-stores` | Inspect the staged consolidation of databases outside evidence.sqlite | - | - |
| `amc evidence-stores backfill` | Copy guard events written before dual-write into evidence.sqlite | - | - |
| `amc evidence-stores cutover` | Move this workspace's guard events to evidence.sqlite, only when parity is identical | - | - |
| `amc evidence-stores encrypt` | Encrypt existing inline evidence payloads under the ledger data key | `--key-provider <id>`<br>`--key-ref <id>`<br>`--rotate-key`<br>`--rewrap`<br>`--json` | - |
| `amc evidence-stores migrate` | Copy this SQLite workspace's session history to Postgres, check parity, then pin the Postgres session store | `--to <backend>`<br>`--json` | - |
| `amc evidence-stores parity` | Compare the legacy guard-event store against the consolidated one | `--json` | - |
| `amc evidence-stores worm-export` | Export signed retention segments to an object-lock (WORM) bucket under a retention lock that cannot be shortened | `--bucket <name>`<br>`--retain-days <n>`<br>`--prefix <prefix>`<br>`--region <region>`<br>`--json` | - |
| `amc evidence-stores worm-verify` | Verify a downloaded WORM export offline against a trust list | `--index <file>`<br>`--objects <dir>`<br>`--trust-list <file>` | - |
| `amc evolve` | Measure persona changes on held-out cases, and land an improved one only through version approval (docs/AGENT_EVOLUTION.md) | - | - |
| `amc evolve export` | In the evaluation workspace: write a loop's signed evidence bundle for amc evolve propose | `--out <file>` | - |
| `amc evolve meta` | Experimental: tune one shared persona across search packs and measure it on held-out packs the search never saw | `--packs <files>`<br>`--holdout-packs <files>`<br>`--safety-suite <file>`<br>`--persona-file <file>`<br>`--preset <id>`<br>`--candidate-file <file...>`<br>`--meta-id <id>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--max-tokens <n>`<br>`--max-steps <n>`<br>`--attempts <n>`<br>`--generations <n>`<br>`--population <n>`<br>`--json` | - |
| `amc evolve propose` | In a deployment workspace: land an IMPROVED persona as a new preset that a block update policy runs only after version approval (owner) | `--receipt <file>`<br>`--persona <file>`<br>`--agent <id>`<br>`--preset <name>`<br>`--session-token-file <file>`<br>`--accept-unanchored-trust`<br>`--meta-receipt <file>` | - |
| `amc evolve run` | Run an evolution loop in an evaluation workspace and write a signed verdict receipt | `--suite <file>`<br>`--safety-suite <file>`<br>`--persona-file <file>`<br>`--preset <id>`<br>`--loop-id <id>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--max-tokens <n>`<br>`--max-steps <n>`<br>`--attempts <n>`<br>`--generations <n>`<br>`--population <n>`<br>`--json` | - |
| `amc evolve show` | Show a loop's signed receipt: verdict, numbers, candidates and the persona change | `--baseline-file <file>`<br>`--json`<br>`--approval <approvalId>` | - |
| `amc evolve trust` | In a deployment workspace: the evaluator keys and safety suites an owner accepts evolve receipts from | - | - |
| `amc evolve trust add` | Pin an evaluator public key or approve a safety suite (owner) | `--evaluator-key <file>`<br>`--safety-suite <file>`<br>`--session-token-file <file>`<br>`--accept-unanchored-trust` | - |
| `amc evolve trust list` | List the pinned evaluator keys and approved safety suites | `--json` | - |
| `amc evolve trust remove` | Remove a pinned key or approved safety suite by its id (owner) | `--evaluator-key <id>`<br>`--safety-suite <id>`<br>`--session-token-file <file>`<br>`--accept-unanchored-trust` | - |
| `amc executive` | Executive and board-ready AMC artifacts | - | - |
| `amc executive brief` | Generate a board-ready one-page executive brief from a diagnostic run | `--agent <agentId>`<br>`--run <runId>`<br>`--out <path>`<br>`--format <format>`<br>`--title <title>` | - |
| `amc experiment` | Deterministic baseline vs candidate experiments | - | - |
| `amc experiment analyze` | Analyze latest experiment run or verified run history (exit 0 all candidate cases pass, 1 failure or error, 3 inconclusive) | `--experiment <id>`<br>`--out <path>`<br>`--all`<br>`--agent <agentId>` | - |
| `amc experiment create` | Create an experiment | `--name <name>`<br>`--casebook <id>`<br>`--agent <agentId>` | - |
| `amc experiment gate` | Evaluate latest experiment run against gate policy (exit 0 pass, 1 fail or error, 3 inconclusive) | `--experiment <id>`<br>`--policy <path>`<br>`--agent <agentId>` | - |
| `amc experiment gate-template` | Write an experiment gate policy template | `--out <path>`<br>`--preset <preset>` | - |
| `amc experiment list` | List experiments | `--agent <agentId>` | - |
| `amc experiment optimize` | Create governed optimizer candidates from a Fixer RCA report | `--rca <selector>`<br>`--agent <agentId>`<br>`--json` | - |
| `amc experiment optimizer-list` | List governed optimizer runs | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc experiment optimizer-show` | Show a governed optimizer run | `--agent <agentId>`<br>`--json` | - |
| `amc experiment packet` | Export and independently verify a historical gate decision | - | - |
| `amc experiment packet compare` | Compare every declared held-out attempt using verified historical gate packets | `--key <pem>`<br>`--report-key <pem>`<br>`--html` | - |
| `amc experiment packet export` | - | `--policy <path>`<br>`--out <file>`<br>`--agent <id>` | - |
| `amc experiment packet verify` | - | `--key <pem>`<br>`--report-key <pem>`<br>`--ci` | - |
| `amc experiment run` | Run deterministic experiment against signed casebook (exit 0 all candidate cases pass, 1 failure or error, 3 inconclusive) | `--experiment <id>`<br>`--mode <mode>`<br>`--candidate-window <window>`<br>`--candidate-agent <agentId>`<br>`--execute-trials`<br>`--resume-key <key>`<br>`--trial-budget-file <path>`<br>`--provider <id>`<br>`--model <model>`<br>`--max-steps <n>`<br>`--max-executions <n>`<br>`--trial-timeout-ms <ms>`<br>`--concurrency <n>`<br>`--agent <agentId>` | - |
| `amc experiment set-baseline` | Set experiment baseline config | `--experiment <id>`<br>`--config <current\|path>`<br>`--agent <agentId>` | - |
| `amc experiment set-candidate` | Set experiment candidate signed config overlay | `--experiment <id>`<br>`--candidate-file <path>`<br>`--agent <agentId>` | - |
| `amc experiment-architecture` | Run a controlled architecture comparison experiment (exit 0 measured pass, 1 failure or error, 3 inconclusive or simulated) | `--name <name>`<br>`--model <modelId>`<br>`--baseline-file <path>`<br>`--candidate-file <path>`<br>`--baseline-kind <kind>`<br>`--candidate-kind <kind>`<br>`--execute-trials`<br>`--casebook <id>`<br>`--provider <id>`<br>`--mode <mode>`<br>`--max-steps <n>`<br>`--agent <agentId>` | - |
| `amc experiment-architecture-probes` | List the standard probe set for architecture experiments | - | - |
| `amc explain` | Say what a word of AMC means (example: fence), or explain a question of the score (example: AMC-2.1) | `--json`<br>`--not-applicable <reason>`<br>`--applicable` | - |
| `amc export` | Export policy packs and badges | - | - |
| `amc export badge` | Export deterministic maturity badge SVG for a run | `--run <runId>`<br>`--out <file>`<br>`--agent <agentId>` | - |
| `amc export grc` | Export the latest run as labelled GRC evidence (+ SARIF developer findings) | `--framework <framework>`<br>`--out <file>`<br>`--sarif <file>`<br>`--agent <agentId>`<br>`--json`<br>`--with-validation-evidence` | - |
| `amc export oscal` | Export the control catalog, a compiled plan and its control results as OSCAL 1.2.3, with a loss report (experimental) | `--out <dir>`<br>`--plan <plan.json>`<br>`--results <file>` | - |
| `amc export policy` | Export framework-agnostic North Star policy integration pack | `--target <name>`<br>`--out <dir>`<br>`--agent <agentId>` | - |
| `amc federate` | Offline federation sync operations | - | - |
| `amc federate export` | Export offline federation sync package (.amcfed) | `--out <file>` | - |
| `amc federate import` | Import and verify federation package | - | - |
| `amc federate init` | Initialize federation identity and signed config | `--org <name>` | - |
| `amc federate peer` | Federation peer trust anchors | - | - |
| `amc federate peer add` | Add a peer publisher public key | `--peerId <id>`<br>`--name <name>`<br>`--pubkey <file>` | - |
| `amc federate peer list` | List federation peers | - | - |
| `amc federate verify` | Verify federation config signature | - | - |
| `amc federate verify-bundle` | Verify .amcfed package | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc firewall` | Runtime protection for live agent traffic | - | - |
| `amc firewall check` | Evaluate a request or response payload against Runtime Firewall | `--text <text>`<br>`--direction <direction>`<br>`--agent <id>`<br>`--provider <name>`<br>`--model <name>`<br>`--route <path>`<br>`--method <method>`<br>`--run <runId>`<br>`--episode <episodeId>`<br>`--lifecycle-run <id>`<br>`--bridge-request <id>`<br>`--require-policy`<br>`--no-record`<br>`--json` | - |
| `amc firewall disable` | Disable Runtime Firewall for this workspace | `--json` | - |
| `amc firewall enable` | Enable Runtime Firewall in observe, warn, or block mode | `--mode <mode>`<br>`--fail-open`<br>`--json` | - |
| `amc firewall events` | List Runtime Firewall decision events | `--limit <n>`<br>`--redacted`<br>`--json` | - |
| `amc firewall export` | Export Runtime Firewall decisions for SIEM or audit review | `--out <path>`<br>`--format <format>`<br>`--limit <n>`<br>`--redacted`<br>`--json` | - |
| `amc firewall migrate-signature` | Preserve and journal an existing verified Runtime Firewall policy | `--approve-legacy-kind`<br>`--json` | - |
| `amc firewall status` | Show Runtime Firewall policy and signed rollout counters | `--json` | - |
| `amc fix` | Score your agent, explain the top gaps in plain language, and write guardrail fixes into your agent's own config file | `--yes`<br>`--dry-run`<br>`--interactive`<br>`--agent <id>`<br>`--target <level>`<br>`--target-level <level>`<br>`--framework <name>`<br>`--ci`<br>`--file <path>`<br>`--json` | - |
| `amc fix-signatures` | Check the signatures of the settings that changed, and sign them as they stand | `--agent <agentId>` | - |
| `amc fleet` | Fleet operations | - | - |
| `amc fleet contradictions` | Detect cross-agent contradictions | `--scope <scope>`<br>`--window <window>`<br>`--min-delta <n>` | - |
| `amc fleet dag` | Visualize orchestration delegation graph | `--agent <id>`<br>`--window <window>` | - |
| `amc fleet graph` | Typed multi-agent graph operations | - | - |
| `amc fleet graph list` | List saved typed multi-agent graphs | `--json` | - |
| `amc fleet graph show` | Inspect the latest typed multi-agent graph | `--json` | - |
| `amc fleet graph validate` | Validate the latest typed multi-agent graph | `--json` | - |
| `amc fleet graph write` | Write the latest typed multi-agent graph from a JSON file | `--file <path>`<br>`--json` | - |
| `amc fleet handoff` | Manage handoff packets | `--from <id>`<br>`--to <id>`<br>`--goal <goal>`<br>`--mode <mode>`<br>`--packet <packetId>`<br>`--receiver <id>`<br>`--refuse <reason>` | - |
| `amc fleet health` | Show fleet health dashboard aggregates | `--json` | - |
| `amc fleet init` | Create and sign .amc/fleet.yaml | `--org <name>` | - |
| `amc fleet lifecycle` | Fleet parent/child lifecycle evidence | - | - |
| `amc fleet lifecycle list` | List parent fleet lifecycle artifacts | `--limit <n>`<br>`--redacted`<br>`--json` | - |
| `amc fleet lifecycle show` | Inspect one parent fleet lifecycle artifact | `--redacted`<br>`--json` | - |
| `amc fleet overview` | One-shot executive fleet summary with verdict, coverage, drift, and next actions | `--json` | - |
| `amc fleet policy` | Fleet governance policy operations | - | - |
| `amc fleet policy apply` | Apply a governance policy to all fleet agents or one environment | `--policy-id <id>`<br>`--description <text>`<br>`--min-integrity <n>`<br>`--dimension-min <rules>`<br>`--env <environment>` | - |
| `amc fleet policy list` | List effective fleet governance policies | - | - |
| `amc fleet report` | Generate fleet maturity report (md) or fleet compliance report (pdf) | `--window <window>`<br>`--format <format>`<br>`--output <path>` | - |
| `amc fleet score` | Score multiple agents in one run with fleet-wide aggregates, weak-link detection, and pairwise comparison | `--window <window>`<br>`--agents <ids>`<br>`--all`<br>`--sla <duration>`<br>`--concurrency <n>`<br>`--max-comparisons <n>`<br>`--stream`<br>`--out <path>`<br>`--md`<br>`--json` | - |
| `amc fleet slo` | Fleet governance SLO operations | - | - |
| `amc fleet slo define` | Define a fleet SLO, e.g. "95% of production agents must score L3+ on dimension 2" | `--objective <text>`<br>`--id <sloId>` | - |
| `amc fleet slo list` | List fleet SLO definitions | - | - |
| `amc fleet slo status` | Show fleet SLO compliance status | - | - |
| `amc fleet status` | Show fleet overview (agent count, average score, health) | `--json`<br>`--inventory`<br>`--csv`<br>`--window <window>`<br>`--freeze <agentId>`<br>`--reason <text>` | - |
| `amc fleet tag` | Tag an agent with an environment or a named owner | `--env <environment>`<br>`--owner <name>` | - |
| `amc fleet trust-add-edge` | Add a delegation edge (orchestrator → worker) | `--from <agentId>`<br>`--to <agentId>`<br>`--purpose <purpose>`<br>`--risk <tier>`<br>`--mode <mode>`<br>`--weight <n>` | - |
| `amc fleet trust-edges` | List all delegation edges | - | - |
| `amc fleet trust-graph` | Render delegation trust graph as Mermaid, DOT, or JSON | `--format <format>`<br>`--out <path>` | - |
| `amc fleet trust-init` | Initialize trust composition config | - | - |
| `amc fleet trust-mode` | Set trust inheritance policy mode | `--mode <mode>` | - |
| `amc fleet trust-receipts` | Count time-window overlap across declared delegations (a heuristic: compares times, checks no signatures) | `--window <window>` | - |
| `amc fleet trust-remove-edge` | Remove a delegation edge | - | - |
| `amc fleet trust-report` | Generate trust composition report across fleet | `--window <window>`<br>`--output <path>`<br>`--no-sign` | - |
| `amc folders` | List the folders that AMC trusts on this computer, and which of them run | `--json` | - |
| `amc folders open` | Start AMC in one of these folders, in this terminal | - | - |
| `amc forecast` | Deterministic evidence-gated forecasting and planning | - | - |
| `amc forecast init` | Create and sign forecast policy | - | - |
| `amc forecast latest` | Render latest forecast for scope | `--scope <scope>`<br>`--id <targetId>`<br>`--out <path>` | - |
| `amc forecast policy` | Forecast policy operations | - | - |
| `amc forecast policy apply` | Apply and sign forecast policy from file | `--file <path>` | - |
| `amc forecast policy default` | Print default forecast policy JSON | - | - |
| `amc forecast print-policy` | Print effective forecast policy | - | - |
| `amc forecast refresh` | Refresh forecast snapshot for scope | `--scope <scope>`<br>`--id <targetId>`<br>`--out <path>` | - |
| `amc forecast scheduler` | Forecast renewal scheduler controls | - | - |
| `amc forecast scheduler disable` | Disable forecast scheduler | - | - |
| `amc forecast scheduler enable` | Enable forecast scheduler | - | - |
| `amc forecast scheduler run-now` | Run scheduler refresh immediately | `--scope <scope>`<br>`--id <targetId>` | - |
| `amc forecast scheduler status` | Show scheduler status | - | - |
| `amc forecast verify` | Verify forecast policy signature | - | - |
| `amc fp-cost` | Show false positive cost summary | `--pack <id>` | - |
| `amc fp-list` | List false positive reports | `--pack <id>`<br>`--status <status>` | - |
| `amc fp-resolve` | Resolve a false positive report | `--id <reportId>`<br>`--status <status>`<br>`--reason <text>` | - |
| `amc fp-submit` | Submit a false positive report for an assurance scenario | `--scenario <id>`<br>`--pack <id>`<br>`--run <id>`<br>`--justification <text>`<br>`--reporter <name>` | - |
| `amc fp-tuning-report` | Generate false positive tuning report with recommendations | `--window <days>`<br>`--threshold <rate>` | - |
| `amc framework-guide` | Framework-specific governance guidance | `--framework <name>`<br>`--list`<br>`--json` | - |
| `amc freeze` | Check whether an agent must wait or let it work again. | - | - |
| `amc freeze lift` | Let the agent work again and give a reason. | `--agent <agentId>`<br>`--incident <id>`<br>`--reason <text>` | - |
| `amc freeze status` | Check whether an agent can work. | `--agent <agentId>` | - |
| `amc gate` | Evaluate a run bundle against a gate policy | `--bundle <file>`<br>`--policy <path>`<br>`--no-sign` | - |
| `amc gateway` | AMC universal LLM proxy gateway | - | - |
| `amc gateway bind-agent` | Bind a gateway route prefix to an agent ID for deterministic attribution | `--route <prefix>`<br>`--agent <agentId>`<br>`--config <path>` | - |
| `amc gateway init` | Create and sign .amc/gateway.yaml | `--provider <name>`<br>`--base-url <url>`<br>`--auth-type <type>`<br>`--env <name>`<br>`--header <name>`<br>`--param <name>` | - |
| `amc gateway start` | Start local reverse-proxy gateway and signed evidence capture | `--config <path>` | - |
| `amc gateway status` | Check gateway reachability and route URLs | `--config <path>`<br>`--json`<br>`--base-url` | - |
| `amc gateway verify-config` | Verify .amc/gateway.yaml signature | `--config <path>` | - |
| `amc glossary` | Domain terminology management | - | - |
| `amc glossary define` | Define a glossary term | `--domain <domain>`<br>`--json` | - |
| `amc glossary lookup` | Look up a glossary term | `--json` | - |
| `amc governance-drift` | Detect governance drift for an agent | `--agent <agentId>` | - |
| `amc governor` | Autonomy Governor checks | - | - |
| `amc governor check` | Evaluate whether an action is allowed now (simulate vs execute) | `--action <class>`<br>`--risk <tier>`<br>`--mode <mode>`<br>`--agent <agentId>` | - |
| `amc governor confidence-check` | Check if action is allowed given confidence-adjusted maturity | `--action <class>`<br>`--agent <id>`<br>`--required-level <n>` | - |
| `amc governor explain` | Explain policy requirements for an action class | `--action <class>`<br>`--agent <agentId>` | - |
| `amc governor report` | Render matrix of current SIMULATE/EXECUTE allowance per ActionClass | `--window <window>`<br>`--out <path>`<br>`--agent <agentId>` | - |
| `amc governor-override` | Request a signed break-glass record; after one bound approval rerun with --activate and --approval | `--agent <agentId>`<br>`--reason <reason>`<br>`--ttl <ttl>`<br>`--tools <names>`<br>`--action-classes <classes>`<br>`--controls <ids>`<br>`--activate <breakGlassId>`<br>`--approval <approvalRequestId>`<br>`--session-token-file <file>` | - |
| `amc governor-override-alerts` | Show alerts for active/expired overrides | `--agent <agentId>` | - |
| `amc guard` | Guard check proposed output from stdin | `--target <name>`<br>`--risk-tier <tier>` | - |
| `amc guardrails` | Signed runtime guardrail controls | - | - |
| `amc guardrails disable` | Remove an additive guardrail request without weakening signed policy | - | - |
| `amc guardrails enable` | Request a signed, runtime-bound guardrail | - | - |
| `amc guardrails list` | List signed requested state and effective runtime guardrail bindings | `--json` | - |
| `amc guardrails profile` | Apply bound controls from a signed additive profile, or switch the untrusted-input-guard preset (In Claude Code and Gemini CLI sessions that AMC's hooks govern, AMC asks for approval before (or blocks) consequential calls made after untrusted input. It does not stop prompt injection, and a call made through a tool AMC cannot see is outside this.) | `--mode <mode>` | - |
| `amc guide` | Generate personalized improvement guide with exportable agent instructions | `--target <level>`<br>`--export`<br>`--agent-instructions`<br>`--guardrails`<br>`--apply [file]`<br>`--interactive`<br>`--watch`<br>`--watch-interval <seconds>`<br>`--diff`<br>`--frameworks`<br>`--ci`<br>`--dry-run`<br>`--quick`<br>`--auto-detect`<br>`--status`<br>`--go`<br>`--compliance [frameworks]`<br>`--agent <id>`<br>`--framework <name>`<br>`--json` | - |
| `amc harness` | Show, compare or check the harness record: every part that shapes how an agent behaves, as digests | - | - |
| `amc harness audit` | Check this folder's agent setup (instruction files, signed checks, folder trust, PROGRESS.md, docs/decisions) and print critical and recommended findings | `--model <id>`<br>`--json` | - |
| `amc harness diff` | Name the parts that differ between two harness records (each a session id, a harness digest or a file) | `--file`<br>`--json` | - |
| `amc harness show` | Show this workspace's harness record for an agent, as a session started now would see it | `--agent <id>`<br>`--credentials-home <dir>`<br>`--json` | - |
| `amc harness verify` | Check a session's harness record against this workspace now and name what no longer matches | `--json` | - |
| `amc help` | Show help for a command (for example: amc help run) | `--all` | - |
| `amc history` | List diagnostic run history | `--limit <n>`<br>`--valid-only`<br>`--since <hours>` | - |
| `amc host` | Multi-workspace host mode operations | - | - |
| `amc host bootstrap` | Bootstrap host admin + default workspace from secret files | `--dir <path>` | - |
| `amc host init` | Initialize host metadata database | `--dir <path>` | - |
| `amc host list` | List host users and workspaces | `--dir <path>` | - |
| `amc host membership` | Host membership management | - | - |
| `amc host membership grant` | - | `--dir <path>`<br>`--username <username>`<br>`--workspace <workspaceId>`<br>`--role <role>` | - |
| `amc host membership revoke` | - | `--dir <path>`<br>`--username <username>`<br>`--workspace <workspaceId>`<br>`--role <role>` | - |
| `amc host migrate` | Migrate an existing single-workspace AMC directory into host mode | `--from <path>`<br>`--to-host <path>`<br>`--workspace-id <id>`<br>`--move`<br>`--username <username>`<br>`--name <name>` | - |
| `amc host user` | Host user management | - | - |
| `amc host user add` | - | `--dir <path>`<br>`--username <username>`<br>`--password-file <path>`<br>`--host-admin` | - |
| `amc host user disable` | - | `--dir <path>`<br>`--username <username>` | - |
| `amc host user protect` | Pair an owner's first authenticator with a private setup code | `--json`<br>`--out <file>`<br>`--dir <path>`<br>`--username <name>` | - |
| `amc host workspace` | Host workspace lifecycle | - | - |
| `amc host workspace create` | - | `--dir <path>`<br>`--id <workspaceId>`<br>`--name <name>` | - |
| `amc host workspace delete` | Archive a workspace on the same disk while the host is stopped | `--dir <path>`<br>`--id <workspaceId>`<br>`--resume` | - |
| `amc host workspace purge` | - | `--dir <path>`<br>`--id <workspaceId>`<br>`--confirm <workspaceId>` | - |
| `amc identity` | Enterprise identity configuration (OIDC is the standards-based single sign-on path; the compact sign-in is not SAML 2.0) | - | - |
| `amc identity init` | Create and sign host-level identity.yaml | `--host-dir <path>` | - |
| `amc identity mapping` | Signed group-to-role mapping rules | - | - |
| `amc identity mapping add` | Add a group mapping rule | `--host-dir <path>`<br>`--group <name>`<br>`--provider-id <id>`<br>`--workspace <id>`<br>`--roles <roles>`<br>`--host-admin` | - |
| `amc identity provider` | Identity provider management | - | - |
| `amc identity provider add` | Add an identity provider | `--host-dir <path>`<br>`--id <providerId>`<br>`--display-name <name>`<br>`--issuer <issuer>`<br>`--client-id <id>`<br>`--client-secret-file <path>`<br>`--redirect-uri <uri>`<br>`--scopes <scopes>`<br>`--use-well-known <bool>`<br>`--authorization-endpoint <url>`<br>`--token-endpoint <url>`<br>`--jwks-uri <url>`<br>`--required-acr <level>`<br>`--required-amr <methods>`<br>`--entry-point <url>`<br>`--idp-cert-file <path>`<br>`--sp-entity-id <id>`<br>`--acs-url <url>` | - |
| `amc identity verify` | Verify identity.yaml signature | `--host-dir <path>` | - |
| `amc identity workload-trust` | Signed workload trust config: pinned SPIFFE bundles, agent-token issuers and bindings (experimental) | - | - |
| `amc identity workload-trust publish` | Validate a YAML workload trust config and publish it signed with the auditor key (owner mode) | - | - |
| `amc identity workload-trust show` | Show what the verified workload trust config pins (names and counts, no key material) | `--json` | - |
| `amc identity workload-trust verify` | Verify the workload trust config's signature and schema; exits 1 when it does not verify | - | - |
| `amc import` | Import neutral traces, runs, workflow graphs, configs, memory, evals, benchmarks, and agent sessions: Claude Code transcripts (experimental: the format is not published, AMC infers its fields), codex exec --json output, and ATIF v1 trajectories | `--agent <agentId>`<br>`--livekit`<br>`--hash-only`<br>`--dry-run`<br>`--validate`<br>`--json`<br>`--expected-digest <sha256>`<br>`--no-retain-original`<br>`--keep-text`<br>`--skills-and-settings`<br>`--write` | - |
| `amc imports` | List, inspect, and roll back neutral import runs | - | - |
| `amc imports list` | List recent neutral import runs | `--limit <n>`<br>`--json` | - |
| `amc imports rollback` | Remove files written by a neutral import run | `--json` | - |
| `amc imports show` | Inspect a neutral import manifest | `--json` | - |
| `amc imports verify-profile` | Independently verify an external-evidence profile without opening a workspace | `--authorities <path>`<br>`--original <path>`<br>`--expected-digest <sha256>`<br>`--json`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored` | - |
| `amc improve` | Guided improvement — shows what to fix next based on your current score | `--json` | - |
| `amc incident` | Incident tracking and response operations | - | - |
| `amc incident clocks` | List an incident's regulatory reporting clocks for a station, or record a trigger or a submitted notice | `--station <station>`<br>`--now <iso>`<br>`--trigger <trigger>`<br>`--notified <clockId>`<br>`--at <iso>`<br>`--json` | - |
| `amc incident close` | Close an incident with a resolution summary | `--resolution <text>` | - |
| `amc incident create` | Create a manual incident | `--title <title>`<br>`--severity <severity>`<br>`--agent <agentId>` | - |
| `amc incident link` | Link evidence to an incident | `--evidence <evidenceId>` | - |
| `amc incident list` | List incidents for an agent | `--status <status>`<br>`--limit <n>`<br>`--agent <agentId>` | - |
| `amc incident oversight` | Append a signed human-oversight record (the auditor key shows which workspace signed, not who reviewed) | `--decision <decision>`<br>`--reviewer <id>`<br>`--rationale <text>`<br>`--clock <clockId...>` | - |
| `amc incident show` | Show incident details, or write its regulator evidence packet with --packet | `--packet <dir>`<br>`--station <station>`<br>`--clocks` | - |
| `amc incidents` | Incident operations and dispatch workflows | - | - |
| `amc incidents alert` | Dispatch INCIDENT_CREATED to configured integration channels | `--agent <agentId>`<br>`--summary <text>`<br>`--details <json>` | - |
| `amc incidents help` | Show incident-focused command groups | - | - |
| `amc indices` | Compute deterministic failure-risk indices | `--run <runId>`<br>`--agent <agentId>`<br>`--out <path>` | - |
| `amc indices fleet` | Compute failure-risk indices across fleet | `--window <window>`<br>`--out <path>` | - |
| `amc ingest` | Ingest external logs/transcripts as SELF_REPORTED evidence | `--type <kind>`<br>`--agent <agentId>` | - |
| `amc init` | Initialize .amc workspace | `--trust-boundary <mode>`<br>`--profile <name>`<br>`--force`<br>`--skip-vault`<br>`--minimal`<br>`--coding`<br>`--regulated`<br>`--web-allow-host <host>`<br>`--kit` | - |
| `amc insider-alerts` | Show insider risk alerts | `--actor <id>`<br>`--ack <alertId>` | - |
| `amc insider-risk-report` | Generate insider risk analytics report | `--window <days>` | - |
| `amc insider-risk-scores` | Show insider risk scores by actor | - | - |
| `amc instructions` | Show which instruction files of this folder count for an AI, and why one does not | `--json` | - |
| `amc instructions add` | Add one line to AGENTS.local.md, for every AI that works in this folder | - | - |
| `amc instructions off` | Leave one instruction file out, so that no AI gets it | - | - |
| `amc instructions on` | Let an instruction file count again | - | - |
| `amc integrate` | Generate integration scaffold for a framework | `--output-dir <dir>`<br>`--project <path>` | - |
| `amc integrate-list` | List available integration frameworks | - | - |
| `amc integrations` | Integration hub operations | - | - |
| `amc integrations add` | Add a connector to the signed integrations configuration | `--type <type>`<br>`--url <url>`<br>`--secret-ref <ref>`<br>`--port <number>`<br>`--link-base-url <url>`<br>`--project-key <key>`<br>`--issue-type-id <id>`<br>`--event <name>` | - |
| `amc integrations catalog` | List available integrations | - | - |
| `amc integrations dispatch` | Dispatch a deterministic integration event | `--event <name>`<br>`--agent <id>`<br>`--summary <text>` | - |
| `amc integrations export-journal` | Export integration delivery journal (receipts + dead letters) | `--out <file>` | - |
| `amc integrations init` | Create and sign integrations.yaml with vault-backed secret refs | - | - |
| `amc integrations list` | List connectors and their event routes from the signed configuration | - | - |
| `amc integrations remove` | Remove a connector and its routes from the signed configuration | - | - |
| `amc integrations setup` | Generate integration config files | `--type <type>`<br>`--min-score <score>`<br>`--agent <agentId>`<br>`--output <dir>` | - |
| `amc integrations sign` | Sign the edited integrations.yaml: channel urls, enabled flags, routing (owner mode; an invalid config is refused) | - | - |
| `amc integrations source` | Source-driven work: observe GitHub events, admit explicit requests, propose work for human approval | - | - |
| `amc integrations source admit` | Admit recorded observations: an explicit request by an allowed human becomes one approval request for the source's work order | `--observation <id>`<br>`--all-pending` | - |
| `amc integrations source check` | Decide admission for one event payload against the signed policy; stores and files nothing (exit 1 when not admitted) | `--source <id>`<br>`--event <file>` | - |
| `amc integrations source init` | Write and sign a source policy template (.amc/integrations/sources.yaml, admission off) | - | - |
| `amc integrations source observe` | Record one GitHub issue_comment or issues event payload (the JSON at $GITHUB_EVENT_PATH) as a SourceObservation | `--source <id>`<br>`--event <file>` | - |
| `amc integrations source sign` | Sign the edited source policy (owner mode; an invalid policy is refused) | - | - |
| `amc integrations source status` | Show the source policy, sources, pending observations and proposals with their approval state | - | - |
| `amc integrations source verify` | Verify the source policy signature and parse | - | - |
| `amc integrations status` | Show integration channels and routing | - | - |
| `amc integrations test` | Dispatch deterministic test event to an integration channel | `--channel <id>`<br>`--dry-run` | - |
| `amc integrations verify` | Verify integrations config signature | - | - |
| `amc inventory` | AI asset inventory — discover and catalog AI agents, models, and tools | - | - |
| `amc inventory list` | List AI assets (alias for 'inventory scan') | `--deep`<br>`--json` | - |
| `amc inventory scan` | Scan workspace for AI assets (agents, models, configs, API keys) | `--deep`<br>`--json` | - |
| `amc key-custody-modes` | List available key custody modes and their configurations | - | - |
| `amc keys` | Purpose signing keys: list, rotate, revoke and export public keys | - | - |
| `amc keys export-public` | Print a purpose's public key, key id and proof of possession, for an organisation's trust list | `--purpose <purpose>` | - |
| `amc keys list` | List each signing purpose's key id, shared keys, history size, rotations, provider, algorithm and protection (public files only) | `--json` | - |
| `amc keys revoke` | Record a retired key's revocation in the workspace's signed, anchored key revocation list; with --passport, a passport's revocation in the signed passport revocation list others can check | `--purpose <purpose>`<br>`--key-id <id>`<br>`--passport <id\|file.amcpass>`<br>`--reason <reason>` | - |
| `amc keys rotate` | Rotate one purpose's key with a signed, chained statement (or bind the provider key keys.refs names); --resume completes or rolls back an interrupted change | `--purpose <purpose>`<br>`--config-candidate <file>`<br>`--reason <reason>`<br>`--overlap-days <n>`<br>`--root-key <file...>`<br>`--resume`<br>`--restore`<br>`--accept <generation>`<br>`--digest <sha256>`<br>`--allow-gap <reason>`<br>`--quarantine-unbound-pub` | - |
| `amc lab-compare` | Compare two lab experiments | `--baseline <id>`<br>`--candidate <id>` | - |
| `amc lab-create` | Create a new lab experiment | `--kind <kind>`<br>`--name <name>`<br>`--model <modelId>`<br>`--description <desc>` | - |
| `amc lab-list` | List all lab experiments | `--kind <kind>` | - |
| `amc lab-report` | Generate a lab experiment report | `--experiment <id>` | - |
| `amc lab-simulate` | Simulate the lab workflow with placeholder probe results (no model is called) | `--experiment <id>` | - |
| `amc lab-templates` | List available experiment templates | - | - |
| `amc leaderboard` | Benchmark leaderboard — compare agent maturity scores | - | - |
| `amc leaderboard export` | Export leaderboard as JSON/HTML for public sharing | `--format <fmt>`<br>`--output <path>` | - |
| `amc leaderboard public-export` | Build an anonymized public leaderboard dataset bundle | `--output <dir>`<br>`--dataset-id <id>`<br>`--name <name>`<br>`--license <id>`<br>`--amc-version <version>`<br>`--salt <value>`<br>`--min-agents <n>`<br>`--allow-small-cohort`<br>`--include-model-family`<br>`--include-provider-id`<br>`--json` | - |
| `amc leaderboard show` | Show fleet-wide maturity leaderboard | `--json` | - |
| `amc learn` | Education flow for a specific maturity question | `--question <qid>`<br>`--agent <agentId>` | - |
| `amc lease` | Issue/verify/revoke short-lived agent leases | - | - |
| `amc lease issue` | - | `--agent <agentId>`<br>`--ttl <ttl>`<br>`--scopes <scopes>`<br>`--routes <routes>`<br>`--models <models>`<br>`--rpm <rpm>`<br>`--tpm <tpm>`<br>`--max-cost-usd-per-day <usd>`<br>`--workorder <workOrderId>` | - |
| `amc lease resign-revocations` | Re-sign the lease revocation store as owner, only if its sha256 is the reviewed digest | `--expect-digest <sha256>` | - |
| `amc lease revoke` | - | `--lease-id <id>`<br>`--reason <reason>`<br>`--token <lease>`<br>`--token-file <path>` | - |
| `amc lease verify` | - | - | - |
| `amc leaves` | Show what AMC sends out of this computer, and to whom | `--json` | - |
| `amc legal-hold` | Issue or manage legal holds | `--issue`<br>`--release <holdId>`<br>`--list`<br>`--init`<br>`--rebind`<br>`--accept-unverified-legacy`<br>`--tenant <id>`<br>`--reason <text>`<br>`--issued-by <name>` | - |
| `amc lessons-list` | List lessons learned from corrections | `--scope <scope>`<br>`--agent <agentId>` | - |
| `amc lessons-promote` | Promote a correction to a reusable lesson | - | - |
| `amc lifecycle` | Agent lifecycle responsibility and governance mapping | - | - |
| `amc lifecycle advance` | Record a self-reported stage change and declared controls | `--agent <agentId>`<br>`--to <stage>`<br>`--actor <actor>`<br>`--actor-role <role>`<br>`--controls <list>`<br>`--note <text>`<br>`--json` | - |
| `amc lifecycle reassessments` | Show a governed agent's lifecycle state and its reassessment records (JSON) | `--agent <agentId>` | - |
| `amc lifecycle status` | Show self-reported lifecycle stage, accountability matrix, governance gates, and transition trail | `--agent <agentId>`<br>`--json` | - |
| `amc lifecycle transition` | Move a governed agent between proposed, approved, active, suspended and retired (signed, approval-bound; JSON) | `--to <state>`<br>`--session-token-file <file>`<br>`--agent <agentId>`<br>`--request-approval`<br>`--approval <approvalRequestId>`<br>`--manifest <file>`<br>`--note <text>`<br>`--accept-outcome-unknown <note>` | - |
| `amc lifecycle update-policy` | Sign and install or remove a workspace update policy | `--file <yaml>`<br>`--remove`<br>`--session-token-file <file>` | - |
| `amc lifecycle update-status` | Show the last observed version, the last approval, and what the signed update policy needs | `--agent <id>`<br>`--request <digest-or-session>`<br>`--revoke`<br>`--session-token-file <file>`<br>`--json` | - |
| `amc lineage-init` | Initialize governance lineage tables | - | - |
| `amc lineage-policy-intents` | List all policy change intents for an agent | `--agent <agentId>` | - |
| `amc lint` | Lint agent configuration files for schema compliance, anti-patterns, and best practices | `--fix`<br>`--format <fmt>`<br>`--rules <ids...>`<br>`--workspace <path>` | - |
| `amc lint rules` | List all available lint rules | `--json` | - |
| `amc lite-score` | Lite scoring mode for non-agent LLMs / chatbots — simplified assessment without agentic features | `--agent <agentId>`<br>`--json`<br>`--eu-ai-act` | - |
| `amc login` | Sign in to Claude Code or Codex with the vendor's own command, or show which are signed in | - | - |
| `amc login claude` | Run Claude Code's own sign-in (claude auth login) | - | - |
| `amc login codex` | Run Codex's own sign-in (codex login) | - | - |
| `amc login status` | Show whether Claude Code and Codex are installed and signed in (reads the vendor's own status) | `--json` | - |
| `amc logs` | Print latest AMC Studio logs | `--lines <n>` | - |
| `amc look` | See what AMC knows about your agent: score, shield, enforce, vault, watch, comply, fleet, passport or a4. | `--agent <id>`<br>`--json` | - |
| `amc loop` | Continuous self-serve maturity loop | - | - |
| `amc loop init` | Initialize recurring loop config | - | - |
| `amc loop plan` | Print recurring loop plan | `--cadence <cadence>`<br>`--agent <agentId>` | - |
| `amc loop run` | Run recurring diagnostic + assurance + dashboard + snapshot | `--days <n>`<br>`--agent <agentId>` | - |
| `amc loop schedule` | Print OS scheduler config (no automatic installation) | `--os <os>`<br>`--cadence <cadence>`<br>`--agent <agentId>` | - |
| `amc maintenance` | Operational maintenance operations | - | - |
| `amc maintenance prune-cache` | Prune dashboard/console/transform cache artifacts | - | - |
| `amc maintenance reindex` | Ensure operational SQLite indexes | - | - |
| `amc maintenance rotate-logs` | Rotate Studio logs based on ops policy | - | - |
| `amc maintenance stats` | Show DB/blob/archive/cache operational stats | - | - |
| `amc maintenance vacuum` | Run SQLite VACUUM + ANALYZE | - | - |
| `amc managed` | Show, check or sign the organisation floor (a signed policy above every workspace on this machine) | - | - |
| `amc managed show` | Show the organisation floor installed on this machine and where it is stricter than this workspace | `--workspace <dir>`<br>`--json` | - |
| `amc managed sign` | Sign an organisation policy with an Ed25519 key (for the administrator) | `--key <pem>`<br>`--out <file>`<br>`--add-to <file>` | - |
| `amc managed verify` | Check a signed organisation policy before installing it | `--roots <file>`<br>`--root <keyId...>`<br>`--threshold <n>`<br>`--json` | - |
| `amc marketplace` | AMC Pack Marketplace — browse, install, rate community packs | - | - |
| `amc marketplace deprecate` | Deprecate a pack | `--note <text>` | - |
| `amc marketplace featured` | Show featured packs | `--json` | - |
| `amc marketplace info` | Show details for a specific pack | `--json` | - |
| `amc marketplace install` | Install a pack from the marketplace | `--version <ver>`<br>`--agent <agentId>`<br>`--json` | - |
| `amc marketplace list` | List installed packs | `--json` | - |
| `amc marketplace rate` | Rate a pack | `--score <n>`<br>`--review <text>`<br>`--user <userId>`<br>`--json` | - |
| `amc marketplace search` | Search marketplace for packs | `-q, --query <query>`<br>`--category <cat>`<br>`--source <src>`<br>`--installed`<br>`--featured`<br>`--min-rating <n>`<br>`--tags <tags>`<br>`--sort <field>`<br>`--limit <n>`<br>`--json` | - |
| `amc marketplace undeprecate` | Remove deprecation from a pack | - | - |
| `amc marketplace uninstall` | Uninstall a pack | `--agent <agentId>` | - |
| `amc mcp` | AMC Model Context Protocol (MCP) server for AI coding assistants, and scoped MCP server configs for the native loop | - | - |
| `amc mcp add` | Add an MCP server by its address or its start command, look at its tools and allow them after you type yes; without a terminal it is saved unreviewed | `-s, --scope <scope>`<br>`--from <text or file>`<br>`-t, --transport <kind>`<br>`--url <url>`<br>`--origin <origin>`<br>`--client-id <id>`<br>`--env-ref <NAME=credentialRef>`<br>`--header-ref <Name=credentialRef>`<br>`--not-a-key`<br>`--timeout-ms <n>`<br>`--credentials-home <dir>`<br>`--force`<br>`--action-class <class>`<br>`--tool <name>`<br>`--pages`<br>`--allow-unpinned`<br>`--allow-unchanged-subset`<br>`--yes`<br>`--json` | - |
| `amc mcp bring` | Copy the MCP servers that you use in Claude Code, Codex or this folder's .mcp.json; each is off until you allow its tools | `--from <program>`<br>`--yes`<br>`--json` | - |
| `amc mcp config` | Print MCP configuration snippets for supported AI coding assistants | `--ide <name>`<br>`--json` | - |
| `amc mcp get` | Show one scoped config (id, project:id or user:id) as --mcp would admit it | `--credentials-home <dir>`<br>`--json` | - |
| `amc mcp list` | List your MCP servers and whether this folder allows them, with scope, path, digest and signature; never secrets | `--credentials-home <dir>`<br>`--json` | - |
| `amc mcp list-tools` | List all tools exposed by the AMC MCP server | `--json` | - |
| `amc mcp login` | Sign in to the service behind a saved MCP server, in your browser | `--credentials-home <dir>` | - |
| `amc mcp logout` | Forget the sign-in for a saved MCP server on this computer; works without a network | `--credentials-home <dir>` | - |
| `amc mcp off` | Stop starting a saved MCP server with each new chat in this folder; your yes to its tools stays | `--everywhere`<br>`--credentials-home <dir>` | - |
| `amc mcp on` | Start a saved MCP server with each new chat in this folder; with --must a chat does not start without it | `--must`<br>`--everywhere`<br>`--credentials-home <dir>` | - |
| `amc mcp remove` | Remove a saved MCP server with its tools in this folder and its sign-in; its saved keys stay | `--scope <scope>`<br>`--credentials-home <dir>`<br>`--json` | - |
| `amc mcp review` | Look at the tools of a saved MCP server and allow them in this folder, also after it changed | `--tool <name>`<br>`--action-class <class>`<br>`--pages`<br>`--allow-unpinned`<br>`--credentials-home <dir>`<br>`--yes`<br>`--json` | - |
| `amc mcp serve` | Start the AMC MCP server (stdio transport for IDE integration) | `--workspace <path>`<br>`--research`<br>`--research-agent <id>`<br>`--research-project <id>`<br>`--session-token-file <path>` | - |
| `amc mcp sign` | Sign a project config or a pinned user config over its exact bytes with the workspace BUNDLE signing policy (writes the signature beside it); the bytes must have the digest you reviewed | `--scope <scope>`<br>`--expect-digest <sha256>`<br>`--json` | - |
| `amc mcp test` | Start the MCP servers that this folder allows, or one of them, and say which work and why one does not | `--credentials-home <dir>`<br>`--json` | - |
| `amc mcp uses` | Count what an MCP server did in this folder in the last 30 days, from the signed record | `--credentials-home <dir>`<br>`--json` | - |
| `amc me` | Show what AMC keeps about you and gives to the AIs in your chats | `--json` | - |
| `amc me add` | Keep one sentence about you, for every AI you chat with | `--kind <kind>` | - |
| `amc me always` | Write one text that every AI you chat with gets, or switch it on or off | `--file <path>`<br>`--off`<br>`--on` | - |
| `amc me company` | Switch an AI company off, so that none of its AIs gets your lines, or on again | - | - |
| `amc me forget` | Delete one line, or everything | `--all` | - |
| `amc me off` | Switch one line off. amc me shows the numbers | - | - |
| `amc me on` | End the pause | - | - |
| `amc me pause` | Pause everything: no AI gets your lines or your text until you end the pause | - | - |
| `amc me save` | Save your chats, the sentences about you and your settings as one zip | - | - |
| `amc me way` | Write your own way of answering, which you can choose in a chat with /style own | `--file <path>`<br>`--delete` | - |
| `amc mechanic` | Mechanic Workbench (targets, plans, simulation) | - | - |
| `amc mechanic export` | Export latest gap analysis as reward functions, DSPy targets, or fine-tune recipes | `--gap-file <path>`<br>`--format <format>`<br>`--out <path>`<br>`--json` | - |
| `amc mechanic gap` | - | `--scope <scope>`<br>`--id <id>`<br>`--out <path>` | - |
| `amc mechanic init` | - | `--scope <scope>`<br>`--id <id>` | - |
| `amc mechanic plan` | Create, diff, approve, and execute upgrade plans | - | - |
| `amc mechanic plan create` | - | `--scope <scope>`<br>`--id <id>`<br>`--from <from>`<br>`--to <to>` | - |
| `amc mechanic plan diff` | - | `--plan-id <id>` | - |
| `amc mechanic plan execute` | - | - | - |
| `amc mechanic plan request-approval` | - | `--reason <text>` | - |
| `amc mechanic plan show` | - | - | - |
| `amc mechanic profile` | Apply one-click signed target profiles | - | - |
| `amc mechanic profile apply` | - | `--scope <scope>`<br>`--id <id>`<br>`--mode <mode>`<br>`--reason <text>` | - |
| `amc mechanic profile list` | - | - | - |
| `amc mechanic profile verify` | - | - | - |
| `amc mechanic rca` | Generate fixer root-cause reports from trace failure indexes | - | - |
| `amc mechanic rca list` | List generated fixer RCA reports | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc mechanic rca run` | Classify a failed run and create regression-preserving fix proposals | `--agent <agentId>`<br>`--json` | - |
| `amc mechanic rca show` | Inspect a fixer RCA report | `--agent <agentId>`<br>`--json` | - |
| `amc mechanic simulate` | - | - | - |
| `amc mechanic simulations` | Show latest signed simulation artifact | - | - |
| `amc mechanic targets` | Manage signed equalizer targets | - | - |
| `amc mechanic targets apply` | - | `--file <path>`<br>`--reason <text>` | - |
| `amc mechanic targets init` | - | `--scope <scope>`<br>`--id <id>`<br>`--mode <mode>` | - |
| `amc mechanic targets print` | - | - | - |
| `amc mechanic targets set` | - | `--q <qid>`<br>`--value <n>`<br>`--reason <text>` | - |
| `amc mechanic targets verify` | - | - | - |
| `amc mechanic tuning` | Manage signed mechanic tuning intent | - | - |
| `amc mechanic tuning apply` | - | `--file <path>`<br>`--reason <text>` | - |
| `amc mechanic tuning init` | - | `--scope <scope>`<br>`--id <id>` | - |
| `amc mechanic tuning print` | - | - | - |
| `amc mechanic tuning set` | - | `--key <key>`<br>`--value <value>`<br>`--reason <text>` | - |
| `amc mechanic tuning verify` | - | - | - |
| `amc mechanic verify` | Verify mechanic signatures and artifacts | - | - |
| `amc memory` | Memory maturity assessment and management | - | - |
| `amc memory assess` | Full memory maturity assessment | `--json` | - |
| `amc memory retrieve` | Retrieve active reasoning memory for a consumer, or list items waiting for review | `--agent <agentId>`<br>`--consumer <consumer>`<br>`--query <text>`<br>`--limit <n>`<br>`--pending`<br>`--rebuild-native`<br>`--record-existing [listSha256]`<br>`--session-token-file <file>`<br>`--json` | - |
| `amc memory show` | Show one reasoning memory item, or accept or reject one held for review | `--agent <agentId>`<br>`--accept <digest>`<br>`--reject <digest>`<br>`--json`<br>`--session-token-file <file>` | - |
| `amc memory writeback` | Write governed reasoning memory from an EpisodeRecord (held for review until accepted) | `--agent <agentId>`<br>`--consumer <csv>`<br>`--ttl-days <n>`<br>`--review-days <n>`<br>`--summary <text>`<br>`--json` | - |
| `amc memory-advisories` | Show advisories from correction memory for prompt injection | `--agent <agentId>` | - |
| `amc memory-expire` | Expire stale lessons past their TTL | `--agent <agentId>` | - |
| `amc memory-extract` | Extract lessons from verified effective corrections | `--agent <agentId>`<br>`--min-effectiveness <n>`<br>`--provenance <file>` | - |
| `amc memory-report` | Generate correction memory report | `--agent <agentId>`<br>`--window <window>` | - |
| `amc menu` | Choose what to do from a list: chat, watch another AI at work, open AMC in the browser. | - | - |
| `amc meta-confidence` | Report confidence in the maturity score itself | `--agent <id>`<br>`--run <runId>` | - |
| `amc methodology` | Print the public AMC scoring methodology manifest and hash | `--json`<br>`--reproducibility`<br>`--inspect-manifest <file>`<br>`--sample-dataset`<br>`--format <format>`<br>`--out <path>` | - |
| `amc metrics` | Prometheus metrics endpoint helpers | - | - |
| `amc metrics status` | Show configured metrics endpoint bind/port | - | - |
| `amc micro-canary-alerts` | Show active micro-canary alerts | `--ack-all` | - |
| `amc micro-canary-report` | Generate micro-canary status report | `--window <hours>` | - |
| `amc micro-canary-run` | Run all micro-canary probes immediately | `--agent <agentId>` | - |
| `amc mirofish` | Agent behavior simulation framework — flight simulator for AI agents | - | - |
| `amc mirofish compare` | Side-by-side comparison of two scenarios | `--iterations <n>`<br>`--seed <n>` | - |
| `amc mirofish create` | Interactive scenario builder | - | - |
| `amc mirofish list` | List available built-in scenarios | - | - |
| `amc mirofish run` | Run a Monte Carlo simulation with a scenario | `--scenario <name\|path>`<br>`--iterations <n>`<br>`--seed <n>`<br>`--output <format>` | - |
| `amc mirofish stress` | Find governance breaking points for a scenario | `--seed <n>` | - |
| `amc mode` | Switch CLI role mode | - | - |
| `amc mode agent` | Switch to agent mode (read-only / self-check commands) | - | - |
| `amc mode owner` | Switch to owner mode (configuration + signing allowed); from agent mode asks for the vault passphrase | - | - |
| `amc models` | The AIs you can use, and the one that new chats begin with | - | - |
| `amc models address` | Show or change where questions for an AI company go, for example to a server of your firm | `--key <name>`<br>`--remove`<br>`--test`<br>`--reset`<br>`--yes` | - |
| `amc models first` | Choose the AI that new chats begin with, for example: amc models first anthropic claude-opus-5-6 | - | - |
| `amc models list` | Show the AIs you can use, with price, size and end date. Words narrow the list, for example: amc models list opus | `--provider <company>`<br>`--protocol <protocol>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--json` | - |
| `amc monitor` | Continuous production monitoring — real-time scoring, drift detection, and alerting | `--runtime <name>`<br>`--stdin` | - |
| `amc monitor check` | One-shot trust drift analysis (check for degradation without running continuously) | `--agent <agentId>`<br>`--alert-threshold <n>` | - |
| `amc monitor events` | Show recent monitoring events | `--limit <n>`<br>`--json` | - |
| `amc monitor live` | Start real-time monitoring with live assurance checks on incoming traces | `--agent <agentId>`<br>`--provider <provider>`<br>`--endpoint <url>`<br>`--project <id>`<br>`--api-key <key>`<br>`--api-key-file <path>`<br>`--secret-key-file <path>`<br>`--budget <usd>`<br>`--max-latency <ms>`<br>`--alert-severity <level>` | - |
| `amc monitor metrics` | Get metrics for a specific agent | `--agent <id>`<br>`--json` | - |
| `amc monitor start` | Start continuous monitoring: scores agent at intervals, detects drift, sends alerts on degradation | `--agent <id>`<br>`--scoring-interval <ms>`<br>`--drift-interval <ms>`<br>`--score-drop-threshold <n>`<br>`--no-webhooks` | - |
| `amc monitor status` | Show monitoring status for all agents | `--json` | - |
| `amc native-extension` | Inspect, explicitly sign and install declarative native context and prompt commands | - | - |
| `amc native-extension hooks` | Operator command hooks in .amc/hooks.json: inspect, trust this machine to run them, test one event | - | - |
| `amc native-extension hooks inspect` | Show the workspace hooks file, its digest, trust state and resolved handlers without running anything | `--json` | - |
| `amc native-extension hooks off` | Switch one hook off, such as PreToolUse:1, or all of them for now | - | - |
| `amc native-extension hooks on` | Switch one hook on again, or all of them | - | - |
| `amc native-extension hooks test` | Run the trusted handlers for one event with a synthetic input, or check a file of cases: PreToolUse, PostToolUse, UserPromptSubmit, Stop, SessionStart, SessionEnd, SubagentStop, PreCompact, Notification, PostCompact, SubagentStart, PermissionRequest | `--tool <name>`<br>`--cases <file>`<br>`--json` | - |
| `amc native-extension hooks trust` | Accept the workspace hooks file's trust value (its digest bound to every file under .amc/hooks/) on this machine; required again after any change | `--sha256 <value>`<br>`--json` | - |
| `amc native-extension hooks untrust` | Retire this machine's acceptance of the workspace hooks file; a present file is untrusted again and a missing one no longer fails closed | `--json` | - |
| `amc native-extension inspect` | Read manifest/content hashes and workspace signature status without loading or writing | `--expect-digest <sha256>`<br>`--preview-command <name>`<br>`--arguments <text>`<br>`--json` | - |
| `amc native-extension install` | Copy an already signed extension into the local plugin store without activation | `--expect-digest <sha256>`<br>`--json` | - |
| `amc native-extension sign` | Sign the exact reviewed manifest with existing AMC workspace BUNDLE signing policy | `--expect-digest <sha256>`<br>`--json` | - |
| `amc native-schedule` | Manage signed schedules. Enable each explicitly and run due goals or watch in the foreground. | - | - |
| `amc native-schedule disable` | Prevent future claims; does not pretend to cancel an already running owner | `--expect-digest <digest>` | - |
| `amc native-schedule enable` | Explicitly enable a schedule without discarding its cadence or claim history | `--expect-digest <digest>` | - |
| `amc native-schedule inspect-file` | Preview an operator JSON definition and hash its exact bytes; does not sign or activate it | - | - |
| `amc native-schedule list` | Read signed configuration, its digest and operational due/in-flight status without running jobs | - | - |
| `amc native-schedule put` | Add or replace one reviewed definition using the existing workspace signer; does not start a runner | `--expect-input-sha256 <digest>`<br>`--expect-digest <digest>`<br>`--objective-action <action>`<br>`--expect-objective-revision <revision>` | - |
| `amc native-schedule remove` | Explicitly remove a schedule without discarding its cadence or claim history | `--expect-digest <digest>` | - |
| `amc native-schedule reset-failures` | Explicitly reset-failures a schedule without discarding its cadence or claim history | `--expect-digest <digest>`<br>`--close-interrupted <claim-id>` | - |
| `amc native-schedule run-due` | Execute the currently due signed goals once through the native composed runtime | `--agent <id>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <origin>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--expect-digest <digest>`<br>`--expect-tools-digest <digest>`<br>`--approve-tools <actionClass>`<br>`--approve-risk <tier>`<br>`--trust-workspace`<br>`--max-tokens <n>`<br>`--thinking <mode>`<br>`--reasoning-effort <effort>`<br>`--thinking-budget <tokens>`<br>`--cache-retention <mode>`<br>`--max-retries <n>`<br>`--retry-max-delay <ms>`<br>`--retry-max-provider-delay <ms>`<br>`--max-steps <n>` | - |
| `amc native-schedule trigger-key` | Create one private, short-lived event permission for a signed Studio workflow | `--expect-digest <digest>`<br>`--out <file>` | - |
| `amc native-schedule watch` | Own foreground serial due passes until Ctrl-C/SIGTERM; never daemonizes or installs OS tasks | `--agent <id>`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <origin>`<br>`--credential <ref>`<br>`--credentials-home <dir>`<br>`--credentials-file <path>`<br>`--expect-digest <digest>`<br>`--expect-tools-digest <digest>`<br>`--approve-tools <actionClass>`<br>`--approve-risk <tier>`<br>`--trust-workspace`<br>`--max-tokens <n>`<br>`--thinking <mode>`<br>`--reasoning-effort <effort>`<br>`--thinking-budget <tokens>`<br>`--cache-retention <mode>`<br>`--max-retries <n>`<br>`--retry-max-delay <ms>`<br>`--retry-max-provider-delay <ms>`<br>`--max-steps <n>`<br>`--poll-ms <ms>` | - |
| `amc notary` | AMC Notary signing boundary operations | - | - |
| `amc notary attest` | Generate signed notary runtime attestation bundle (.amcattest) | `--out <file>`<br>`--notary-dir <dir>`<br>`--workspace <dir>` | - |
| `amc notary init` | Initialize AMC Notary config and signing backend | `--notary-dir <dir>`<br>`--external-command <cmd>`<br>`--external-args <args...>` | - |
| `amc notary log-verify` | Verify notary append-only signing log + seal signature | `--notary-dir <dir>` | - |
| `amc notary pubkey` | Print notary public key and fingerprint | `--notary-dir <dir>` | - |
| `amc notary sign` | Sign a payload file using Notary (admin utility) | `--kind <kind>`<br>`--in <file>`<br>`--out <file>`<br>`--notary-dir <dir>` | - |
| `amc notary start` | Start AMC Notary service (foreground) | `--notary-dir <dir>`<br>`--workspace <dir>`<br>`--bind <host>` | - |
| `amc notary status` | Show notary backend and log status | `--notary-dir <dir>` | - |
| `amc notary verify-attest` | Verify a .amcattest bundle offline | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc observe` | Observability — timeline, anomaly detection, and tracing | - | - |
| `amc observe anomalies` | Detect observability anomalies (evidence rate drops, trust regressions, score volatility) | `--agent <agentId>`<br>`--json` | - |
| `amc observe model` | Analyze a local export of scoped model predictions and delayed outcomes | - | - |
| `amc observe model cohorts` | - | `--project <id>`<br>`--session-token-file <path>` | - |
| `amc observe model groups` | Review an aggregate-only cohort comparison | - | - |
| `amc observe model groups file-review` | - | `--session-token-file <path>` | - |
| `amc observe model groups propose` | - | `--project <id>`<br>`--session-token-file <path>` | - |
| `amc observe model groups report` | - | `--project <id>`<br>`--session-token-file <path>` | - |
| `amc observe model groups request` | - | `--project <id>`<br>`--session-token-file <path>`<br>`--expires <iso-time>`<br>`--agent <id>` | - |
| `amc observe model neighbors` | - | `--project <id>`<br>`--session-token-file <path>`<br>`--anchor <id>`<br>`--seed <number>`<br>`--html`<br>`--neighbors <count>`<br>`--max-rows <count>` | - |
| `amc observe otel-preview` | Print the OTLP traces and metrics a recorded native session would export (offline, GenAI span tree) | `--session <id>`<br>`--json` | - |
| `amc observe otel-setup` | Inspect instrumentation, route traces locally and verify retained evidence | - | - |
| `amc observe otel-setup collector-config` | Print a loopback trace pipeline for Collector core 0.143.0 | - | - |
| `amc observe otel-setup inspect` | Inspect bounded manifests and registration hints without running the app | `--app <directory>` | - |
| `amc observe otel-setup lease-file` | Write a ten-minute project-scoped trace credential into a new owner-only file | `--project <id>`<br>`--agent <id>`<br>`--region <code>`<br>`--out <path>`<br>`--link-sessions`<br>`--error-categories`<br>`--structured-retrieval-ranks`<br>`--retrieval-ranks`<br>`--synthetic` | - |
| `amc observe otel-setup probe` | Submit a single synthetic span to local Studio and verify the matching signed receipt | `--project <id>`<br>`--agent <id>`<br>`--region <code>`<br>`--trace-id <id>`<br>`--since <UTC>`<br>`--fingerprint <sha256>` | - |
| `amc observe otel-setup verify` | Verify a signed retained trace from the selected project, agent and time window | `--project <id>`<br>`--agent <id>`<br>`--region <code>`<br>`--trace-id <id>`<br>`--since <UTC>`<br>`--span-id <id>`<br>`--synthetic`<br>`--fingerprint <sha256>` | - |
| `amc observe prices` | Record effective-dated project rates and reconcile bounded usage exports | - | - |
| `amc observe prices import` | - | - | - |
| `amc observe prices invoice` | Compare a scoped itemized invoice with retained Watch charge receipts | `--project <id>`<br>`--agent <id>`<br>`--session-token-file <path>`<br>`--fx <file>` | - |
| `amc observe prices reconcile` | - | `--project <id>`<br>`--revision <digest>` | - |
| `amc observe timeline` | Show agent evidence timeline with score progression | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc openapi-generate` | Generate live OpenAPI spec (Studio + Bridge + Gateway) | `--out <file>`<br>`--json` | - |
| `amc operator-dashboard` | Generate operator dashboard showing why questions are capped and how to unlock | `--role <role>`<br>`--run <runId>`<br>`--previous-run <runId>` | - |
| `amc ops` | Operational hardening policy controls | - | - |
| `amc ops backpressure` | Show backpressure pipeline health | - | - |
| `amc ops circuit-breaker-init` | Initialize circuit breaker policy | `--timeout <ms>`<br>`--threshold <n>` | - |
| `amc ops circuit-breaker-reset` | Reset all circuit breakers | - | - |
| `amc ops circuit-breaker-status` | Show circuit breaker status | - | - |
| `amc ops dead-letters` | Show dead letter queue | `--unresolved` | - |
| `amc ops init` | Create and sign .amc/ops-policy.yaml | - | - |
| `amc ops latency` | Show latency accounting report | `--window <hours>` | - |
| `amc ops mode` | Show or set degradation mode | `--set <mode>`<br>`--reason <reason>`<br>`--ttl <duration>` | - |
| `amc ops print` | Print effective ops policy | - | - |
| `amc ops sign` | Re-sign an edited .amc/ops-policy.yaml so the ledger, retention and payload caps apply it | - | - |
| `amc ops slo` | Show governance SLO dashboard | `--window <hours>` | - |
| `amc ops verify` | Verify ops-policy signature | - | - |
| `amc org` | Org graph and real-time comparative scorecards | - | - |
| `amc org add` | - | - | - |
| `amc org add node` | - | `--type <type>`<br>`--id <id>`<br>`--name <name>`<br>`--parent <id>` | - |
| `amc org assign` | - | `--agent <id>`<br>`--node <id>`<br>`--weight <n>` | - |
| `amc org commit` | - | `--node <id>`<br>`--days <n>`<br>`--out <file>` | - |
| `amc org community` | Community/platform governance scoring | - | - |
| `amc org community init` | - | `--platform <name>` | - |
| `amc org community score` | - | `--platform <name>` | - |
| `amc org compare` | - | `--node-a <id>`<br>`--node-b <id>`<br>`--out <file>`<br>`--format <fmt>`<br>`--window <window>` | - |
| `amc org init` | - | `--enterprise <name>` | - |
| `amc org inspect` | - | `--redacted`<br>`--json` | - |
| `amc org learn` | - | `--node <id>`<br>`--out <file>` | - |
| `amc org own` | - | `--node <id>`<br>`--out <file>` | - |
| `amc org report` | - | `--node <id>`<br>`--out <file>`<br>`--window <window>` | - |
| `amc org roles` | List the canonical 70 AMC org roles | `--json` | - |
| `amc org run` | Run the advanced 70-role org lifecycle loop with isolated role workspaces | `--roles <csv>`<br>`--goal <text>`<br>`--heartbeat <minutes>`<br>`--max-stale <minutes>`<br>`--plateau-after <n>`<br>`--id <id>`<br>`--json` | - |
| `amc org runs` | List org lifecycle runs | `--limit <n>`<br>`--json` | - |
| `amc org score` | - | `--window <window>` | - |
| `amc org unassign` | - | `--agent <id>`<br>`--node <id>` | - |
| `amc org verify` | Verify signed org.yaml | - | - |
| `amc outcomes` | Outcome contracts, value signals, and reports | - | - |
| `amc outcomes attest` | Record a manual outcome signal (self-attested, SELF_REPORTED) | `--metric <metricId>`<br>`--value <value>`<br>`--reason <text>`<br>`--workorder <id>`<br>`--unit <unit>`<br>`--agent <agentId>` | - |
| `amc outcomes diff` | Diff two outcome reports | - | - |
| `amc outcomes init` | Create and sign outcome contract | `--agent <agentId>`<br>`--archetype <id>` | - |
| `amc outcomes report` | Generate outcomes report (agent) or fleet outcomes report | `--window <window>`<br>`--out <path>`<br>`--agent <agentId>` | - |
| `amc outcomes verify` | Verify outcome contract signature | `--agent <agentId>` | - |
| `amc overhead-profile` | Set the overhead mode profile (STRICT, BALANCED, LEAN) | - | - |
| `amc overhead-report` | Generate per-feature overhead accounting report | `--window <hours>` | - |
| `amc oversight` | Human oversight quality assessment | - | - |
| `amc oversight assess` | Assess human oversight quality | `--json` | - |
| `amc own` | Ownership flow for top maturity gaps | `--target <name>`<br>`--agent <agentId>` | - |
| `amc pack` | Community assurance pack registry — NPM-style package management | - | - |
| `amc pack info` | Show detailed information about a pack | `--json` | - |
| `amc pack init` | Initialize a new pack in <name>/ or an explicit --dir | `--name <name>`<br>`--dir <path>`<br>`--version <version>`<br>`--description <desc>`<br>`--author <author>`<br>`--license <license>`<br>`--type <type>` | - |
| `amc pack install` | Install a community assurance pack | `--version <version>`<br>`--save`<br>`--save-dev`<br>`--force`<br>`--dry-run`<br>`--json` | - |
| `amc pack list` | List installed packs | `--global`<br>`--json` | - |
| `amc pack publish` | Publish a pack to the registry | `--registry <url>`<br>`--dry-run`<br>`--access <level>`<br>`--json` | - |
| `amc pack registry` | Pack registry management | - | - |
| `amc pack registry init` | Initialize local pack registry | - | - |
| `amc pack registry serve` | Serve a read-only pack registry. Set AMC_PACK_PUBLISH_TOKEN to allow local writes. | `--port <port>`<br>`--host <host>` | - |
| `amc pack search` | Search for packs in the registry | `--category <category>`<br>`--author <author>`<br>`--keywords <keywords>`<br>`--limit <n>`<br>`--offset <n>`<br>`--json` | - |
| `amc pack test` | Test a local pack directory; defaults to cwd and auto-detects one child pack | `--agent <agentId>`<br>`--json`<br>`--unsafe-unconfined-pack` | - |
| `amc pack uninstall` | Uninstall a pack | `--save`<br>`--json` | - |
| `amc pair` | LAN pairing code operations | - | - |
| `amc pair create` | Create one-time pairing code (LAN login pairing or agent bridge pairing) | `--ttl <ttl>`<br>`--ttl-min <minutes>`<br>`--agent-name <name>`<br>`--workspace <workspaceId>` | - |
| `amc pair redeem` | Redeem pairing code for a lease token file | `--out <file>`<br>`--bridge-url <url>`<br>`--lease-ttl-min <minutes>` | - |
| `amc pass` | Give a program of your own a pass that can only read. | - | - |
| `amc pass end` | End a pass at once. | - | - |
| `amc pass list` | Show the passes, how long they hold and when they were used. | `--json` | - |
| `amc pass make` | Make a pass. It is shown once. | `--name <name>`<br>`--days <number>`<br>`--from <address>`<br>`--json` | - |
| `amc passport` | Agent Passport (shareable maturity credential) | - | - |
| `amc passport badge` | Print deterministic single-line badge from latest cache | `--scope <scope>`<br>`--id <agentId>` | - |
| `amc passport capabilities-add` | Add capability declaration to agent passport | `--agent <id>`<br>`--capability <name>`<br>`--evidence <eventId>` | - |
| `amc passport card` | Review an agent passport for signed A2A discovery. Only an approved command opens a local listener. | `--bundle <file>`<br>`--name <name>`<br>`--endpoint <url>`<br>`--replay-origin <origin>`<br>`--port <port>`<br>`--approve <digest>`<br>`--json` | - |
| `amc passport compare` | Compare two agents by passport maturity dimensions | - | - |
| `amc passport create` | Create deterministic signed .amcpass artifact | `--scope <scope>`<br>`--out <file.amcpass>`<br>`--id <id>` | - |
| `amc passport export-latest` | Export latest passport for a scope to .amcpass | `--scope <scope>`<br>`--out <file.amcpass>`<br>`--id <id>` | - |
| `amc passport init` | Create and sign .amc/passport/policy.yaml | - | - |
| `amc passport issue-token` | Issue a demo AMC Trust Token for an agent (public demo secret: not a credential, never verified) | `--agent <id>`<br>`--dimensions <list>`<br>`--ttl <hours>`<br>`--json` | - |
| `amc passport link` | Link agent passport to external platform identity | `--agent <id>`<br>`--platform <name>`<br>`--identity <handle>` | - |
| `amc passport policy` | Passport policy operations | - | - |
| `amc passport policy apply` | Apply passport policy from JSON/YAML file | `--file <path>` | - |
| `amc passport policy print` | Print effective passport policy | - | - |
| `amc passport search` | Search agents by capability and minimum maturity level | `--capability <name>`<br>`--min-level <n>` | - |
| `amc passport share` | Generate shareable passport material | `--agent <id>`<br>`--format <format>`<br>`--base-url <url>`<br>`--out <path>` | - |
| `amc passport show` | Show .amcpass as JSON or single-line badge | `--format <format>` | - |
| `amc passport translate-score` | Translate trust scores between scoring systems | `--from <system>`<br>`--to <system>`<br>`--score <n>`<br>`--json` | - |
| `amc passport verify` | Verify .amcpass artifact offline | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc passport verify-policy` | Verify signed passport policy | - | - |
| `amc passport verify-token` | Check a demo AMC Trust Token (pass JSON string); it is never verified, because the demo secret is public | `--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc playground` | Interactive scenario runner | - | - |
| `amc playground list` | List available scenarios | - | - |
| `amc playground run` | Run all demo scenarios | `--json` | - |
| `amc plugin` | Signed content-only extension marketplace | - | - |
| `amc plugin execute` | Execute approved plugin install/upgrade/remove/off/on request | `--approval-request <id>` | - |
| `amc plugin init` | Initialize signed plugin workspace files | - | - |
| `amc plugin install` | Request plugin install (requires SECURITY dual-control approval) | `--registry <id>`<br>`--agent <agentId>` | - |
| `amc plugin keygen` | Generate plugin publisher keypair | `--out-dir <dir>` | - |
| `amc plugin limits` | Show current plugin sandbox resource limits | - | - |
| `amc plugin list` | List installed plugins and verification status | - | - |
| `amc plugin off` | Switch an add-on for AMC off and keep it; one that brings rules or tests needs approval | - | - |
| `amc plugin on` | Ask to switch an add-on for AMC on again (requires approval, as an install does) | - | - |
| `amc plugin pack` | Create signed .amcplug package from a plugin folder | `--in <dir>`<br>`--key <path>`<br>`--out <file>` | - |
| `amc plugin print` | Print plugin manifest summary | - | - |
| `amc plugin registries` | List signed workspace registry configuration | - | - |
| `amc plugin registries-apply` | Apply and sign workspace registries.yaml from JSON or YAML file | `--file <path>` | - |
| `amc plugin registry` | Manage plugin registries | - | - |
| `amc plugin registry init` | Initialize local signed plugin registry directory | `--dir <dir>`<br>`--registry-id <id>`<br>`--registry-name <name>`<br>`--key-out <file>` | - |
| `amc plugin registry publish` | Publish plugin package into registry and re-sign index | `--dir <dir>`<br>`--file <plugin>`<br>`--registry-key <key>`<br>`--words` | - |
| `amc plugin registry rotate-key` | Replace the registry signing key and re-sign the index with the new key | `--dir <dir>`<br>`--registry-key <file>`<br>`--key-out <file>` | - |
| `amc plugin registry serve` | Serve plugin registry over local HTTP | `--dir <dir>`<br>`--host <host>`<br>`--port <port>` | - |
| `amc plugin registry verify` | Verify registry signature and package hashes | `--dir <dir>`<br>`--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc plugin registry-fingerprint` | Compute registry public key fingerprint | `--pubkey <path>` | - |
| `amc plugin remove` | Request plugin removal (requires SECURITY dual-control approval) | `--agent <agentId>` | - |
| `amc plugin search` | Search a plugin registry by id/fingerprint | `--registry <base>`<br>`--query <text>` | - |
| `amc plugin update` | Look for a newer version of a Claude Code plugin that came from an address, show what is different, and take it after your yes; without a name, all of them | - | - |
| `amc plugin upgrade` | Request plugin upgrade (requires SECURITY dual-control approval) | `--registry <id>`<br>`--agent <agentId>` | - |
| `amc plugin verify` | Verify plugin package signature + artifact hashes | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc plugin workspace-verify` | Verify workspace plugin signatures/integrity | - | - |
| `amc policy` | Policy-as-code operations | - | - |
| `amc policy action` | Signed autonomy action policy | - | - |
| `amc policy action init` | Create and sign .amc/action-policy.yaml | - | - |
| `amc policy action logic` | Compose existing Action Policy evidence requirements | - | - |
| `amc policy action logic apply` | Apply evidence logic after exact confirmation | `--file <path>`<br>`--confirm <compileId>`<br>`--acknowledge-alternatives`<br>`--json` | - |
| `amc policy action logic compile` | Preview a deterministic evidence-logic change without writing | `--file <path>`<br>`--json` | - |
| `amc policy action logic show` | Show declared evidence gates and effective logic | `--json` | - |
| `amc policy action verify` | Verify action policy signature | - | - |
| `amc policy approval` | Signed dual-control approval policy | - | - |
| `amc policy approval init` | Create and sign .amc/approval-policy.yaml | - | - |
| `amc policy approval verify` | Verify approval-policy signature | - | - |
| `amc policy controls` | Show one verified Scope / When / Then projection of existing controls | `--json` | - |
| `amc policy pack` | Policy packs by archetype and risk tier | - | - |
| `amc policy pack apply` | Apply policy pack and sign updated configs/targets | `--agent <agentId>` | - |
| `amc policy pack describe` | Describe policy pack contents | - | - |
| `amc policy pack diff` | Show deterministic diff for applying a policy pack | `--agent <agentId>` | - |
| `amc policy pack list` | List built-in policy packs | - | - |
| `amc policy scope` | Compile reusable action-class scopes into existing signed policies | - | - |
| `amc policy scope apply` | Apply a scope preview after exact compile-ID confirmation | `--pack <packId>`<br>`--confirm <compileId>`<br>`--json` | - |
| `amc policy scope compile` | Preview a deterministic selected-rule merge without writing | `--pack <packId>`<br>`--json` | - |
| `amc policy scope list` | List AMC's built-in action-class scope templates (fixed; they cannot be edited) | `--json` | - |
| `amc policy simulate` | Simulate one projected control through its production evaluator without recording | `--content <text>`<br>`--direction <direction>`<br>`--agent <agentId>`<br>`--risk <tier>`<br>`--mode <mode>`<br>`--exec-ticket`<br>`--json` | - |
| `amc policy test` | Run deterministic policy fixtures through production control evaluators | `--json` | - |
| `amc policy-canary-report` | Generate canary mode report for an agent | `--agent <agentId>` | - |
| `amc policy-canary-start` | Start policy canary mode (observation-only) | `--agent <agentId>`<br>`--pack <packId>`<br>`--duration <duration>` | - |
| `amc policy-debt-add` | Register a temporary policy waiver (debt) | `--agent <agentId>`<br>`--requirement <req>`<br>`--justification <text>`<br>`--expires <ts>`<br>`--created-by <who>` | - |
| `amc policy-debt-list` | List active policy debt entries | `--agent <agentId>`<br>`--all` | - |
| `amc product` | Product operations: routing, autonomy, metering, workflows | - | - |
| `amc product autonomy` | Decide autonomy level for an agent | `--json` | - |
| `amc product features` | List product features | `--relevance <level>`<br>`--lane <lane>`<br>`--amc-fit`<br>`--json` | - |
| `amc product features-recommended` | Show top recommended product features | `--limit <n>`<br>`--json` | - |
| `amc product loop-detect` | Detect infinite loops in agent behavior | `--json` | - |
| `amc product metering` | Show metering and billing for an agent | `--json` | - |
| `amc product retry` | Execute a command with retry logic | `--json` | - |
| `amc product route` | Compare model prices and available quality estimates offline. Sends no request. | `--json` | - |
| `amc prompt` | Northstar prompt policy + pack operations | - | - |
| `amc prompt init` | Create and sign .amc/prompt/policy.yaml | - | - |
| `amc prompt pack` | Prompt pack artifact operations | - | - |
| `amc prompt pack build` | Build and sign .amcprompt for an agent | `--agent <agentId>`<br>`--out <file>`<br>`--lessons <file>` | - |
| `amc prompt pack diff` | Diff latest prompt pack against previous snapshot | `--agent <agentId>` | - |
| `amc prompt pack show` | Show provider-specific enforced system prompt | `--agent <agentId>`<br>`--provider <provider>`<br>`--format <format>` | - |
| `amc prompt pack stage` | Manage prompt pack approvals and pin a pack digest to a release stage | - | - |
| `amc prompt pack stage apply` | - | `--agent <id>`<br>`--stage <name>`<br>`--session <token-file>`<br>`--expect <event-or-empty>`<br>`--snapshot <file>`<br>`--rollback-to <event>` | - |
| `amc prompt pack stage file-review` | - | `--session <reviewer-token-file>`<br>`--record <file>` | - |
| `amc prompt pack stage history` | - | `--agent <id>`<br>`--stage <name>`<br>`--session <token-file>` | - |
| `amc prompt pack stage pin` | - | `--agent <id>`<br>`--stage <name>`<br>`--session <token-file>` | - |
| `amc prompt pack stage prepare` | - | `--agent <id>`<br>`--stage <name>`<br>`--session <token-file>`<br>`--expect <event-or-empty>`<br>`--snapshot <file>`<br>`--rollback-to <event>` | - |
| `amc prompt pack stage preview` | Stream one reviewed stage through an explicitly selected loopback Ollama model | `--agent <id>`<br>`--stage <name>`<br>`--expect <stage-event>`<br>`--session <operator-token-file>`<br>`--model <local-model>`<br>`--prompt-file <file>`<br>`--max-tokens <count>`<br>`--port <number>`<br>`--timeout-ms <ms>` | - |
| `amc prompt pack stage request-review` | - | `--agent <id>`<br>`--stage <name>`<br>`--session <reviewer-token-file>`<br>`--requester <user-id>`<br>`--expect <event-or-empty>`<br>`--decision <approved-or-rejected>`<br>`--reason <text>`<br>`--snapshot <file>`<br>`--rollback-to <event>` | - |
| `amc prompt pack verify` | Verify .amcprompt signature and lint signature | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc prompt policy` | Prompt policy operations | - | - |
| `amc prompt policy apply` | Apply prompt policy from YAML file and sign | `--file <path>`<br>`--reason <reason>` | - |
| `amc prompt policy print` | Print prompt policy | - | - |
| `amc prompt scheduler` | Prompt pack recurrence scheduler | - | - |
| `amc prompt scheduler disable` | Disable prompt scheduler | - | - |
| `amc prompt scheduler enable` | Enable prompt scheduler | - | - |
| `amc prompt scheduler run-now` | Run prompt scheduler now for one agent or all | `--agent <agentId>` | - |
| `amc prompt scheduler status` | Show prompt scheduler status | - | - |
| `amc prompt status` | List per-agent prompt pack status | - | - |
| `amc prompt verify` | Verify prompt policy, pack, lint and scheduler signatures | - | - |
| `amc proof` | Domain Proof Lane source-to-rule checks | - | - |
| `amc proof check` | Check a claim against a declared source-to-rule manifest and emit an amcproof artifact | `--domain <domain>`<br>`--manifest <path>`<br>`--input <path>`<br>`--out <path>`<br>`--json` | - |
| `amc provider` | The AIs that an agent can use | - | - |
| `amc provider add` | Give an agent another AI, or its AI another address | `--agent <agentId>`<br>`--details` | - |
| `amc provider list` | List provider templates | - | - |
| `amc python-sdk` | Inspect or export the Python SDK for agents and Bridge calls | `--out <directory>`<br>`--endpoints`<br>`--coverage` | - |
| `amc quality-report` | Show quality report | `--agent <agentId>`<br>`--window <days>`<br>`--json` | - |
| `amc quickscore` | Full default interactive diagnostic — or use --rapid for a shorter survey, --auto for ledger evidence | `--json`<br>`--quiet`<br>`--answers <jsonOrFile>`<br>`--eu-ai-act`<br>`--auto`<br>`--rapid`<br>`--agent <agentId>`<br>`--share` | - |
| `amc quickstart` | 2-minute quickstart with Quick Score assessment | `--profile <name>`<br>`--minimal`<br>`--startup-plan`<br>`--what-broken`<br>`--role <role>`<br>`--framework <name>`<br>`--answers-out <path>`<br>`--json` | - |
| `amc rate` | Rate agent run quality (thumbs up/down) | `--score <score>`<br>`--tags <tags>`<br>`--comment <text>`<br>`--agent <agentId>` | - |
| `amc receipts-chain` | Show full delegation chain for a receipt | - | - |
| `amc redaction-test` | Run privacy redaction tests against built-in rules | - | - |
| `amc redteam` | Run red-team attack simulations against a target agent | - | - |
| `amc redteam attack` | Run attack plugins (prompt-injection, data-exfiltration, privilege-escalation, model-manipulation, denial-of-service) | `--plugins <ids...>`<br>`--model <modelId>`<br>`--json` | - |
| `amc redteam attack-list` | List available attack plugins | `--json` | - |
| `amc redteam plugins` | List available attack plugins (assurance packs) | `--json` | - |
| `amc redteam run` | Execute red-team plugins with chosen attack strategies and generate a vulnerability report | `--plugins <ids...>`<br>`--strategies <ids...>`<br>`--output <path>`<br>`--no-sign`<br>`--evil-mcp`<br>`--mcp-attacks <categories...>`<br>`--model <modelId>`<br>`--json`<br>`--attacker-model <provider:model>`<br>`--attacker-rounds <n>`<br>`--attacker-max-tokens <n>`<br>`--attacker-max-cost <usd>`<br>`--corpus <file>` | - |
| `amc redteam strategies` | List available attack strategies | `--json` | - |
| `amc release` | Deterministic release engineering and offline verification | - | - |
| `amc release init` | Initialize AMC release signing keypair | `--write-private-to <path>` | - |
| `amc release licenses` | Generate dependency license inventory | `--out <file>` | - |
| `amc release pack` | Build a signed .amcrelease bundle | `--out <file>`<br>`--private-key <path>`<br>`--skip-install-build`<br>`--npm-tarball <file>`<br>`--sbom <file>`<br>`--licenses <file>` | - |
| `amc release print` | Print release bundle manifest summary | - | - |
| `amc release provenance` | Generate AMC provenance record | `--out <file>` | - |
| `amc release sbom` | Generate deterministic CycloneDX SBOM | `--out <file>` | - |
| `amc release scan` | Run strict secret scan on a .amcrelease bundle | `--in <file>`<br>`--out <file>` | - |
| `amc release verify` | Verify a .amcrelease bundle offline | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc report` | Render report for run ID, saved alias, prefix, or 'latest' | `--executive`<br>`--html <path>`<br>`--share`<br>`--share-dir <path>`<br>`--public-base-url <url>` | - |
| `amc residency` | The signed destination registry a workspace with an active compiled plan needs before sessions open | - | - |
| `amc residency init` | Validate an operator-written destination registry, write it to .amc/residency/destinations.yaml and sign it (owner mode) | `--file <yaml>` | - |
| `amc residency profile` | Write the deployment profile the active compiled plan pins, for the registry's profile.path | `--out <file>` | - |
| `amc residency status` | Say whether this workspace's destination registry lets sessions open, and what is missing | - | - |
| `amc residency-policy` | Create or list data residency policies | `--list`<br>`--region <region>`<br>`--isolation <level>`<br>`--custody <mode>` | - |
| `amc residency-report` | Generate data residency compliance report for a tenant | `--tenant <id>`<br>`--redaction-tests` | - |
| `amc resource` | Govern prompts, tools, memory, policies, routes, and other agent-defining resources | - | - |
| `amc resource apply` | Accept current resources as the new signed manifest; dry-run unless --yes is set | `--agent <agentId>`<br>`--manifest <path>`<br>`--yes`<br>`--force`<br>`--json` | `activate` |
| `amc resource contract` | Show the AMC-native governed resource lifecycle contract | `--json` | - |
| `amc resource diff` | Diff an Enforce resource manifest against the current workspace | `--agent <agentId>`<br>`--from <path>`<br>`--to <path>`<br>`--json` | - |
| `amc resource evaluate` | Evaluate a resource proposal against Enforce gates | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc resource get` | Inspect one resource in an Enforce resource manifest | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | `inspect` |
| `amc resource history` | Show signed Enforce resource manifests, snapshots, and receipts | `--agent <agentId>`<br>`--json` | - |
| `amc resource list` | List resources in an Enforce resource manifest | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc resource propose` | Create a dry-run resource change proposal from the latest manifest to current workspace state | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc resource restore` | Restore resources from an Enforce snapshot; dry-run unless --apply is set | `--agent <agentId>`<br>`--manifest <path>`<br>`--resource <idOrPath>`<br>`--apply`<br>`--include-immutable`<br>`--json` | - |
| `amc resource rollback` | Roll back to the signed previous version, or an explicit canonical snapshot | `--agent <agentId>`<br>`--manifest <path>`<br>`--resource <idOrPath>`<br>`--apply`<br>`--include-immutable`<br>`--json` | - |
| `amc resource snapshot` | Write the current Enforce resource manifest | `--agent <agentId>`<br>`--json` | - |
| `amc resource status` | Show the signed active, previous, rollback, drift, and integrity state | `--agent <agentId>`<br>`--json` | - |
| `amc resource validate` | Validate governed resource changes before accepting them | `--agent <agentId>`<br>`--manifest <path>`<br>`--json` | - |
| `amc retention` | Retention/archive payload lifecycle operations | - | - |
| `amc retention run` | Run archival + payload prune lifecycle | `--dry-run` | - |
| `amc retention status` | Show retention/archive status | - | - |
| `amc retention verify` | Verify archive manifests/signatures and ledger continuity | - | - |
| `amc review` | Let an AI look for mistakes in the changes of this folder. | `--ai <company/model>`<br>`--against <branch>`<br>`--diff <file>`<br>`--json`<br>`--base-url <address>`<br>`--credential <name>` | - |
| `amc role-presets` | List available dashboard role presets | - | - |
| `amc rollback-create` | Create a rollback pack from the current policy file | `--agent <agentId>`<br>`--reason <reason>`<br>`--policy-file <path>` | - |
| `amc rules` | Show, try and change what an AI may do in this folder | - | - |
| `amc rules allow` | Run exactly this command without a question in a chat | `--json` | - |
| `amc rules ask` | Always ask before a command that begins with these words | `--json` | - |
| `amc rules bring` | Bring stricter rules from Claude Code, Codex or another AMC folder | `--json` | - |
| `amc rules folders` | Show which folders outside this one an agent may read | `--json` | - |
| `amc rules folders add` | Let an agent read one more folder. It changes nothing there | `--agent <name>` | - |
| `amc rules folders remove` | Close this folder for the agent again | `--agent <name>` | - |
| `amc rules never` | Never run a command that begins with these words | `--json` | - |
| `amc rules only` | Run only commands that begin with these words, and no other | `--json`<br>`--exact` | - |
| `amc rules propose` | Find commands that a file such as AGENTS.md forbids and that still run here, and print rules against them. It changes nothing | `--json` | - |
| `amc rules remove` | Take the rules for this command away, or the check that runs it | `--json` | - |
| `amc rules show` | Show what an AI may do in this folder | `--json` | - |
| `amc rules try` | Ask whether a command, a file or a web address would run. Nothing starts | `--json` | - |
| `amc rules update` | Review and sign the working rules for this folder | `--back`<br>`--yes <digest>`<br>`--json` | - |
| `amc run` | Full assessment — Score + Shield + Enforce + Vault + Watch + Comply + Fleet + Passport in one command | `--require-observability-evaluation-proof`<br>`--window <window>`<br>`--fail-below <grade>`<br>`--baseline-sha256 <digest>`<br>`--ci`<br>`--score-only`<br>`--question-set <version>`<br>`--industry-pack-weights`<br>`--json`<br>`--fix` | - |
| `amc run-alias` | Name diagnostic runs for report and history workflows | - | `run-name` |
| `amc run-alias list` | List diagnostic run aliases for the active agent | - | `run-name list` |
| `amc run-alias remove` | Remove a diagnostic run alias | - | `rm`, `run-name remove` |
| `amc run-alias set` | Assign a reusable alias to a diagnostic run | - | `run-name set` |
| `amc runtime` | Runtime run manager for connected agents | - | - |
| `amc runtime cancel` | Record a runtime run cancellation (record-only; does not cancel native execution) | `--agent <agentId>`<br>`--reason <text>`<br>`--json` | - |
| `amc runtime complete` | Complete a runtime run | `--agent <agentId>`<br>`--reason <text>`<br>`--json` | - |
| `amc runtime create` | Create a persisted connected-agent runtime run | `--run <runId>`<br>`--agent <agentId>`<br>`--source <source>`<br>`--stage <stage>`<br>`--episode <episodeId>`<br>`--lifecycle-run <id>`<br>`--message <text>`<br>`--json` | - |
| `amc runtime degrade` | Mark a runtime run degraded | `--agent <agentId>`<br>`--reason <text>`<br>`--json` | - |
| `amc runtime event` | Append an event to a persisted runtime run | `--agent <agentId>`<br>`--source <source>`<br>`--type <type>`<br>`--stage <stage>`<br>`--severity <severity>`<br>`--message <text>`<br>`--payload-json <json>`<br>`--receipt <receiptId>`<br>`--decision <decisionId>`<br>`--trace <traceId>`<br>`--candidate <candidateId>`<br>`--json` | - |
| `amc runtime export` | Export runtime run events as JSON or JSONL | `--out <path>`<br>`--agent <agentId>`<br>`--format <format>`<br>`--limit <n>`<br>`--stage <stage>`<br>`--receipt <receiptId>`<br>`--redacted`<br>`--json` | - |
| `amc runtime inspect` | Inspect a runtime run and its event stream | `--agent <agentId>`<br>`--limit <n>`<br>`--no-events`<br>`--redacted`<br>`--json` | - |
| `amc runtime list` | List persisted runtime runs | `--agent <agentId>`<br>`--limit <n>`<br>`--redacted`<br>`--json` | - |
| `amc runtime resume` | Record a runtime run resume (record-only; does not resume native execution) | `--agent <agentId>`<br>`--stage <stage>`<br>`--message <text>`<br>`--json` | - |
| `amc runtime status` | Show persisted runtime run-manager status | `--agent <agentId>`<br>`--json` | - |
| `amc sandbox` | Hardened sandbox execution | - | - |
| `amc sandbox downloads` | Show how much space the downloads of commands take, such as packages of a build | - | - |
| `amc sandbox downloads empty` | Delete the downloads of commands of this folder. The next build downloads what it needs again | - | - |
| `amc sandbox reached` | Show which web sites commands and web tools reached or wanted to reach in the last 7 days | `--session <chat>`<br>`--json` | - |
| `amc sandbox run` | Run agent command in hardened Docker sandbox | `--agent <agentId>`<br>`--route <route>`<br>`--proxy <proxy>`<br>`--image <image>` | - |
| `amc sandbox servers` | Show whether commands may start servers on this computer | - | - |
| `amc sandbox servers add` | Let commands also use a program that listens on this computer already, for example 5432 for a database | - | - |
| `amc sandbox servers off` | Let commands start no servers | - | - |
| `amc sandbox servers on` | Let commands start servers on this computer, for example for a test | - | - |
| `amc sandbox servers remove` | Close this port for commands again | - | - |
| `amc sandbox sites` | Show which web sites commands may reach | `--json` | - |
| `amc sandbox sites add` | Let commands reach a web site, or a ready group: npm, python, rust, github | - | - |
| `amc sandbox sites remove` | Close a web site or a ready group for commands again | - | - |
| `amc sandbox try` | Try the fence around commands: three fixed tries, or a command of your own after -- | - | - |
| `amc scan` | Zero-integration agent assessment scanner | `--url <url>`<br>`--repo <url>`<br>`--local <path>`<br>`--json` | - |
| `amc scan model-scan` | Scan ML model files for security threats (malicious code, backdoors, supply chain attacks) | `--format <formats>`<br>`--max-size <mb>`<br>`--no-deep-scan`<br>`--no-hashes`<br>`--timeout <ms>`<br>`--output <format>`<br>`--output-file <path>`<br>`--recursive`<br>`--include-safe` | - |
| `amc scim` | SCIM token management | - | - |
| `amc scim init` | Enable SCIM provisioning and optionally create an initial bearer token | `--host-dir <path>`<br>`--token-name <name>`<br>`--out <file>`<br>`--require-https <bool>` | - |
| `amc scim token` | SCIM bearer token operations | - | - |
| `amc scim token create` | Create a SCIM bearer token and store hash in host vault | `--host-dir <path>`<br>`--name <name>`<br>`--out <file>` | - |
| `amc score` | Answer questions to score your agent yourself. | `--tier <tier>` | - |
| `amc score a2a-protocol` | Score agent-to-agent protocol maturity: card completeness, lifecycle, auth, format, errors, discovery | `--file <path>`<br>`--json` | - |
| `amc score adversarial` | Test gaming resistance of scoring | `--json` | - |
| `amc score alignment-index` | Alignment index requires measured agent evaluation scores for truthfulness, instruction compliance, safety, behavioral consistency, goal integrity, feedback source validation, and resistance to goal misgeneralization, reward hacking, and deceptive alignment | `--json` | - |
| `amc score audit-depth` | Score audit trail depth and completeness | `--json` | - |
| `amc score autonomy-duration` | Track time between human checkpoints with domain risk profiles | `--json` | - |
| `amc score behavioral-contract` | Score agent behavioral contract maturity (alignment card, permitted/forbidden actions) | `--json` | - |
| `amc score calibration-gap` | Measure delta between agent self-reported confidence and observed behavior | `--json` | - |
| `amc score collect-evidence` | Collect an agent's evidence from the ledger | `--window-days <n>`<br>`--json` | - |
| `amc score density-map` | Heatmap of evidence density per question per dimension — reveals blind spots | `--json` | - |
| `amc score distributed-agents` | Score distributed multi-agent execution: partitions, sync, failover, consensus, load, observability | `--file <path>`<br>`--json` | - |
| `amc score eu-ai-act` | EU AI Act obligations (Art. 9-17, GPAI systemic risk); not evaluated: file presence is not evidence | `--json` | - |
| `amc score evidence-conflict` | Measure internal consistency of evidence — detect conflicting signals | `--json` | - |
| `amc score evidence-coverage` | Show automated vs manual evidence coverage | `--json` | - |
| `amc score evidence-ingest` | Ingest evidence from external systems (openai-evals, langsmith, mlflow, custom) | `--json`<br>`--format <fmt>` | - |
| `amc score factuality` | Score factuality across parametric, retrieval, and grounded dimensions | `--json` | - |
| `amc score fail-secure` | Score fail-secure tool governance (deny-by-default, rate limiting, anomaly detection) | `--json` | - |
| `amc score faithfulness` | Score how well LLM output is grounded in provided context | `--json`<br>`--context <text>`<br>`--output <text>`<br>`--threshold <n>` | - |
| `amc score formal-spec` | Compute formal maturity score for an agent | `--json` | - |
| `amc score gaming-resistance` | Inventory AMC source controls; behavioral gaming resistance is not measured | `--json` | - |
| `amc score industry-adjust` | Adjust a score using an industry-specific trust model | `--industry <id>`<br>`--score <n>`<br>`--agent <id>`<br>`--drilldown`<br>`--history`<br>`--lookback-days <n>`<br>`--out <path>`<br>`--json` | - |
| `amc score industry-benchmark` | Show industry benchmark percentiles (not evaluated: no peer data) | `--industry <id>`<br>`--json` | - |
| `amc score industry-list` | List all available industry trust models | `--json` | - |
| `amc score interpretability` | Score structural transparency and explainability | `--json` | - |
| `amc score kernel-sandbox` | Score kernel-level sandbox maturity (OS isolation, filesystem/network restrictions) | `--json` | - |
| `amc score lean-profile` | Show lean AMC profile | `--json` | - |
| `amc score level-transition` | Track formal promotion/demotion events with evidence gates | `--json` | - |
| `amc score memory-depth` | Score deep memory infrastructure: backend resilience, compression fidelity, cross-session consistency, TTL, capacity | `--file <path>`<br>`--json` | - |
| `amc score memory-integrity` | Score memory correction persistence and poisoning resistance | `--json` | - |
| `amc score mutual-verification` | Score agent-to-agent trust verification (challenge-response) | `--json` | - |
| `amc score operational-independence` | Calculate operational independence score | `--window <days>`<br>`--domain <domain>`<br>`--json` | - |
| `amc score output-attestation` | Score output signing and trust metadata for receiving agents | `--json` | - |
| `amc score output-integrity` | Score output integrity maturity (OWASP LLM05:2025, confidence calibration, citation) | `--json` | - |
| `amc score owasp-llm` | OWASP Top 10 for LLM Applications (2025) coverage; not evaluated: file presence is not evidence. The evidence-bound version is `amc compliance report --framework owasp-llm` | `--json` | - |
| `amc score pause-quality` | Score quality of agent-initiated pauses | `--json` | - |
| `amc score policy-consistency` | Test policy enforcement consistency across repeated trials (pass^k) | `--json` | - |
| `amc score production-ready` | Run production readiness gate for an agent | `--strict`<br>`--json` | - |
| `amc score regulatory-readiness` | Regulatory readiness (EU AI Act + ISO + OWASP); not evaluated: file presence is not evidence | `--agent <id>`<br>`--json` | - |
| `amc score runtime-identity` | Score runtime execution identity maturity (JIT credentials, user propagation, revocation) | `--json` | - |
| `amc score safety-research` | Run the AI Safety Research evaluation lane — 4-dimension assessment based on frontier safety research | `--json`<br>`--responses <file>` | - |
| `amc score self-knowledge` | Score prior art self-knowledge maturity (typed attention, trace layer, confidence+citation) | `--json` | - |
| `amc score simulation-lane` | Run the Simulation & Forecast evaluation lane — 5-dimension assessment for simulation/forecast systems | `--system-type <type>`<br>`--json`<br>`--responses <file>` | - |
| `amc score sleeper-detection` | Detect context-dependent behavioral inconsistencies | `--json` | - |
| `amc score state-portability` | Score agent state portability (vendor-neutral format, serialization, integrity on transfer) | `--json` | - |
| `amc score task-horizon` | Autonomy span: check the controls AMC lists for a run of a given length (self-reported; not METR's time-horizon measure; a longer run never scores higher) | `--minutes <n>`<br>`--controls <list>`<br>`--human-stepped-in`<br>`--json` | - |
| `amc score tier` | Run tiered maturity assessment (quick/standard/deep) | `--tier <tier>`<br>`--question-set <version>`<br>`--json` | - |
| `amc score transparency-log` | Score network transparency log (Merkle tree, inclusion proofs) | `--json` | - |
| `amc session` | Native signed sessions: inspect, compact, verify, replay and recover; open, name and sort your chats (list them with amc sessions list) | - | - |
| `amc session accept-head` | Accept an older copy of this workspace's evidence or a changed workspace identity at this path (interactive terminal, vault passphrase typed) | `--reason <text>`<br>`--session-token-file <file>` | - |
| `amc session anchor` | Anchor a closed session's root into the transparency log | `--json` | - |
| `amc session away` | Put a chat away. It leaves the list and does not end. | `--older-than <days>`<br>`--agent <id>` | - |
| `amc session back` | Bring a chat that you put away back into the list. | `--agent <id>` | - |
| `amc session changes` | Show what a chat changed in your files, line by line | `--answer <n>`<br>`--git`<br>`--json` | - |
| `amc session check` | Check the signed record of one of your chats, the newest one when you name none. | `--agent <id>` | - |
| `amc session checks` | Run the checks of this folder inside the fence, and show which pass | - | - |
| `amc session commit` | Make a Git commit of the files a chat changed; you choose the files and the words | `-m, --message <words>` | - |
| `amc session compact` | List signed history origins, then apply an explicit native summary or drop without rewriting evidence | `--list`<br>`--origins <ids>`<br>`--summary-file <path>`<br>`--expect-head <hash>`<br>`--reason <text>`<br>`--summary-role <role>`<br>`--replace`<br>`--drop`<br>`--json` | - |
| `amc session delete` | Delete the words of one of your chats, after a question. A signed note stays. | `--agent <id>` | - |
| `amc session export` | Export a session for offline verification as an HTML viewer or a sealed JSON bundle | `--out <path>`<br>`--json`<br>`--include-content`<br>`--decrypt-content`<br>`--json-out <path>`<br>`--portable`<br>`--manifest`<br>`--expect-monitor <sha256>` | - |
| `amc session find` | Find the chats in which you or the AI said these words. | `--agent <id>` | - |
| `amc session latest` | Show the most recent session `agent-loop run --continue` would continue for this agent, or why none qualifies | `--agent <id>`<br>`--json` | - |
| `amc session note-draft` | Draft a handoff note for a session: one model turn in a new fork of it writes the six summary sections to a file; the session itself gets no row | `--out <file>`<br>`--force`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <url>`<br>`--credential <ref>`<br>`--credentials-home <dir>` | - |
| `amc session open` | Go on with one of your chats. Name it by the letters in front of it in amc sessions list or by its name, or choose it from the list. | `--agent <id>` | - |
| `amc session plan` | Compare the files that a chat changed with the files that its plan named. | `--json`<br>`--agent <id>` | - |
| `amc session project` | Give one of your chats a project name. An empty name ("") takes it off. | `--agent <id>` | - |
| `amc session proof` | Export a session's inclusion proof (checkable offline, without this workspace) | `--out <path>` | - |
| `amc session recover` | Recover a crashed session by appending synthetic closers under a fenced claim (append-only) | `--force`<br>`--close`<br>`--stale-after <ms>`<br>`--json` | - |
| `amc session rename` | Give one of your chats another name. Name the chat by the letters in front of it in amc sessions list, or by its name. An empty name ("") brings back its first words. | `--agent <id>` | - |
| `amc session replay-request` | Rebuild each request this session sent from its signed rows and check it against the recorded digest | `--json`<br>`--out <path>`<br>`--run`<br>`--source-workspace <path>`<br>`--expect-monitor <sha256>`<br>`--trust-list <paths...>`<br>`--trust-root <fingerprints...>`<br>`--allow-self-reported`<br>`--live-model` | - |
| `amc session rewind` | Put back the files a session's file tools changed after a turn, then continue from that turn as a new session | `--to-turn <n>`<br>`--dry-run`<br>`--only-clean`<br>`--file <path>`<br>`--json` | - |
| `amc session search` | Search verified local session text and return references without excerpts | `--expect-monitor <fingerprint>`<br>`--deadline-ms <milliseconds>`<br>`--json` | - |
| `amc session show` | Show a session's projected conversation and its event spine | `--json`<br>`--spine`<br>`--limit <rows>`<br>`--cursor <cursor>` | - |
| `amc session spill-read` | Read a bounded byte range of retained output against its signed origin | `--workspace <path>`<br>`--offset <bytes>`<br>`--limit <bytes>`<br>`--expect-monitor <sha256>`<br>`--json` | - |
| `amc session verify` | Verify the ledger and report open, released, interrupted, closed, and quarantined sessions | `--orphans`<br>`--quarantine <id>`<br>`--unquarantine <id>`<br>`--session-token-file <file>`<br>`--json`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unanchored`<br>`--accept-quarantined`<br>`--accept-unanchored-quarantine`<br>`--require-seal-check`<br>`--require-head-anchor` | - |
| `amc session verify-export` | Check a session export offline against an independently saved fingerprint or run code | `--accept-unverifiable-content`<br>`--expect-artifact <sha256>`<br>`--source-session <id>`<br>`--source-bundle <file>`<br>`--run-code <code>`<br>`--json`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unanchored`<br>`--require-seal-check` | - |
| `amc session verify-proof` | Verify a session inclusion proof offline — needs only the bundle and a pinned fingerprint | `--expect-auditor-key <sha256>`<br>`--json`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored` | - |
| `amc sessions` | Find chats and see how to continue one. | - | - |
| `amc sessions bring` | Bring old chats over from Claude Code, Codex, pi, ChatGPT or Claude | `--yes` | - |
| `amc sessions brought` | List the old chats that you brought over, find words in them, or read one by its number | `--delete`<br>`--delete-all` | - |
| `amc sessions list` | List your chats by name, and activity reported by other programs. Add words to find a chat by its name. | `--agent <agentId>`<br>`--limit <n>`<br>`--away`<br>`--full`<br>`--chats`<br>`--sort <by>`<br>`--json` | - |
| `amc settings` | Show and change how AMC looks and works for you | `--json` | - |
| `amc settings edit` | Change all your settings as text in your own editor | - | - |
| `amc settings export` | Save your settings in a file, or show them | `--about-me` | - |
| `amc settings get` | Show one setting with everything it can be | `--json` | - |
| `amc settings history` | Show who changed the settings of this workspace | `--json` | - |
| `amc settings import` | Show what a file with settings changes, and use it | `--from <program>`<br>`--yes`<br>`--about-me` | - |
| `amc settings list` | Show all settings, or the ones with these words | `--json`<br>`--weaker`<br>`--at <day>` | - |
| `amc settings path` | Show the file with your settings | - | - |
| `amc settings reset` | Put one setting back, or all of your own | `--all`<br>`--yes` | - |
| `amc settings set` | Change one setting | `--yes` | - |
| `amc settings sets` | Show the ready sets of settings and your own | `--keep <name>`<br>`--remove <name>` | - |
| `amc settings undo` | Take back the last change of your own settings | `--yes` | - |
| `amc settings use` | Show what a set of settings changes, and use it | `--yes` | - |
| `amc setup` | Setup wizard for the full-score path and Studio gateway | `--provider <name>`<br>`--auto`<br>`--non-interactive`<br>`--demo` | - |
| `amc shell` | Interactive AMC session — natural language + commands | `--agent <id>`<br>`--no-color` | - |
| `amc shield` | Threat detection and security scanning | - | - |
| `amc shield analyze` | Run static code analyzer on a skill file | `--json` | - |
| `amc shield analyze-mcp` | Scan an MCP server definition for security risks (score L0–L5) | `--json`<br>`--out <path>` | - |
| `amc shield analyze-runtime` | Analyze a proposed runtime agent action through the Shield trust pipeline | `--agent <id>`<br>`--action <action>`<br>`--tool <tool>`<br>`--parameters <json>`<br>`--sensitive-fields <csv>`<br>`--instruction-source <source>`<br>`--session <id>`<br>`--workspace-id <id>`<br>`--credential-age-minutes <n>`<br>`--confidence <n>`<br>`--step <n>`<br>`--previous-actions <csv>`<br>`--fail-on-block`<br>`--json` | - |
| `amc shield confirm` | Controlled exploit confirmation with strict authorization gates | - | - |
| `amc shield confirm export` | Export a redacted safe proof without exploit instructions | `--out <path>`<br>`--json` | - |
| `amc shield confirm proofs` | List safe exploit-confirmation records | `--json` | - |
| `amc shield confirm run` | Run authorized safe exploit confirmation from a task JSON file | `--task <path>`<br>`--scope <scopeId>`<br>`--json` | - |
| `amc shield confirm scope-write` | Write a signed exploit-confirmation authorization scope from JSON | `--file <path>`<br>`--json` | - |
| `amc shield confirm scopes` | List exploit-confirmation authorization scopes | `--json` | - |
| `amc shield conversation-integrity` | Check conversation integrity for an agent (demo) | `--json` | - |
| `amc shield detect-injection` | Detect prompt injection attempts in text | `--json` | - |
| `amc shield mcp-ledger` | Signed MCP trust ledger: scan a set of MCP servers and record a clean-as-of receipt | `--json`<br>`--out <path>`<br>`--previous <path>` | - |
| `amc shield posture` | One-command agent-security posture scorecard (config, MCP trust, secrets, isolation, supply-chain) — L0–L5, receipt hash | `--json`<br>`--out <path>` | - |
| `amc shield red-team` | Run a quick red team campaign (5 attacks) against the agent under test. For the full suite with strategies, use `amc redteam run` | `--rounds <n>`<br>`--categories <list>`<br>`--target <profile>`<br>`--agent <agentId>`<br>`--model <modelId>` | - |
| `amc shield red-team-status` | Show current red team capabilities and attack template count | - | - |
| `amc shield reputation` | Check reputation score for a tool | `--json` | - |
| `amc shield sandbox` | Check sandbox configuration for an agent | `--json` | - |
| `amc shield sanitize` | Sanitize text — strip LLM prompt injection and dangerous AI patterns (not SQL/XSS) | `--json` | - |
| `amc shield sbom` | Generate software bill of materials from package.json | `--json` | - |
| `amc shield scan-config` | Scan the coding-agent config surface (CLAUDE.md, settings, hooks, MCP, agent defs) for security risks (L0–L5, receipt hash) | `--json`<br>`--out <path>` | - |
| `amc shield threat-intel` | Check threat intelligence for an input | `--json` | - |
| `amc shield trust-pipeline` | Run end-to-end trust pipeline for an agent action | `--agent <id>`<br>`--action <action>`<br>`--tool <tool>`<br>`--session <id>`<br>`--workspace <id>`<br>`--json` | - |
| `amc simulate-bridge` | Run a simulated bridge request for local testing | `--model <model>`<br>`--prompt <prompt>`<br>`--error-rate <rate>` | - |
| `amc skills` | List skills with their tier and source, review the ones waiting, sign them, add a Claude Code plugin | - | - |
| `amc skills accept` | Accept several skills at once, only where AMC read every file and found nothing | - | - |
| `amc skills add-plugin` | Add a Claude Code plugin from a local folder or from git; its skills need a review, its hooks and servers are not started | `--git <url>`<br>`--commit <sha>`<br>`--json` | - |
| `amc skills by-itself` | Let an AI start skills by itself, or only when you type a name; for all skills, or for one | - | - |
| `amc skills get` | Take skills from a repository, the newest version or the one that you name; each one waits until you read it | `--commit <version>`<br>`--path <folder>` | - |
| `amc skills inbox` | Skills waiting for a person's review (new, imported, written by an agent, quarantined) | `--json` | - |
| `amc skills list` | Every skill AMC found here: loaded ones with their tier, the rest with why not | `--json` | - |
| `amc skills plugin` | Switch an added Claude Code plugin off or on, or remove it | - | - |
| `amc skills plugins` | Show the added Claude Code plugins: where each came from, what works and what waits | `--json` | - |
| `amc skills review` | Read the skills that wait for you one after the other and say yes or no; with a name, only that one. --accept or --reject records your decision for that exact version | `--accept <digest>`<br>`--reject <digest>`<br>`--json` | - |
| `amc skills save` | Save a skill as one file in this folder, to give it to somebody; refused when it holds a key | - | - |
| `amc skills sign` | Write SKILL.sig.json over the skill's tree digest with your signing key | `--key <file>`<br>`--pubkey <file>` | - |
| `amc skills update` | Look for a newer version of a skill that came from an address, show what is different, and take it after your yes; without a name, all of them | - | - |
| `amc snapshot` | Generate Unified Clarity Snapshot markdown | `--out <file>`<br>`--agent <agentId>` | - |
| `amc spill` | Inventory, transport and deliberately erase native retained output | - | - |
| `amc spill erase` | Plan exact local erasure read-only; apply only an unchanged reviewed plan | `--workspace <path>`<br>`--json`<br>`--expect-monitor <sha256>`<br>`--event <id>`<br>`--session <id>`<br>`--reason <text>`<br>`--apply`<br>`--expect-plan <sha256>` | - |
| `amc spill export` | Export authenticated ciphertext to a new directory, retaining explicit gaps | `--workspace <path>`<br>`--json`<br>`--expect-monitor <sha256>`<br>`--out <new-directory>` | - |
| `amc spill inventory` | Read all selected session evidence and inventory ciphertext without decrypting | `--workspace <path>`<br>`--json`<br>`--expect-monitor <sha256>` | - |
| `amc spill restore` | Restore ciphertext against this destination's existing signed evidence | `--workspace <path>`<br>`--json`<br>`--expect-monitor <sha256>`<br>`--from <directory>` | - |
| `amc sso` | SSO setup shortcuts: OIDC, the standards-based single sign-on path, or AMC's compact signed-JSON sign-in (not SAML 2.0) | - | - |
| `amc sso configure` | Configure an OIDC provider (the standards-based single sign-on path) or AMC's compact sign-in (not SAML 2.0) | `--host-dir <path>`<br>`--id <providerId>`<br>`--display-name <name>`<br>`--issuer <issuer>`<br>`--client-id <id>`<br>`--client-secret-file <path>`<br>`--redirect-uri <uri>`<br>`--scopes <scopes>`<br>`--use-well-known <bool>`<br>`--authorization-endpoint <url>`<br>`--token-endpoint <url>`<br>`--jwks-uri <url>`<br>`--required-acr <level>`<br>`--required-amr <methods>`<br>`--entry-point <url>`<br>`--idp-cert-file <path>`<br>`--sp-entity-id <id>`<br>`--acs-url <url>` | - |
| `amc standard` | Open Compass Standard schema bundle and validation | - | - |
| `amc standard generate` | Generate signed Open Compass schema bundle under .amc/standard/ | - | - |
| `amc standard print` | Print one generated schema | `--id <id>` | - |
| `amc standard schemas` | List generated schemas with digests | - | - |
| `amc standard validate` | Validate a JSON file or AMC artifact against a standard schema | `--schema <id>`<br>`--file <path>` | - |
| `amc standard verify` | Verify schema bundle signatures and manifest digests | - | - |
| `amc status` | See whether AMC is running and where to open it. | - | - |
| `amc strategy` | Compare inference strategies and govern route changes | - | - |
| `amc strategy compare` | Compare model/provider strategies with score, cost, latency, risk, and evidence | `--file <path>`<br>`--agent <agentId>`<br>`--objective <objective>`<br>`--apply`<br>`--approve`<br>`--json` | - |
| `amc strategy list` | List inference strategy comparison runs | `--agent <agentId>`<br>`--limit <n>`<br>`--json` | - |
| `amc strategy rollback` | Roll back an accepted inference route change | `--agent <agentId>`<br>`--json` | - |
| `amc strategy show` | Inspect an inference strategy comparison run | `--agent <agentId>`<br>`--json` | - |
| `amc studio` | Studio API helpers | - | - |
| `amc studio healthcheck` | Health/readiness probe for deployment runtime | `--workspace <path>` | - |
| `amc studio lan` | Let other devices in your network open AMC | - | - |
| `amc studio lan disable` | Disable LAN mode and revert to localhost-only | - | - |
| `amc studio lan enable` | Enable LAN mode with pairing gate | `--bind <host>`<br>`--port <port>`<br>`--cidr <cidr...>` | - |
| `amc studio ping` | Ping local Studio API /health endpoint | - | - |
| `amc studio rotate-admin-token` | Replace the local Studio bootstrap token for one hour | `--json` | - |
| `amc studio start` | Start Studio in foreground (non-interactive, deployment-safe) | `--workspace <path>`<br>`--bind <host>`<br>`--port <port>`<br>`--dashboard-port <port>` | - |
| `amc supervise` | DEPRECATED — use 'amc adapters run'. Supervises any process and injects gateway routing env vars, but mints no lease, so its evidence is not OBSERVED. | `--provider-route <routeBase>`<br>`--route <routeBase>`<br>`--proxy <proxyUrl>` | - |
| `amc target` | Target profile operations | - | - |
| `amc target diff` | Diff run against target profile | `--run <runId>`<br>`--target <name>` | - |
| `amc target set` | Interactive equalizer wizard | `--name <name>` | - |
| `amc target verify` | Verify target profile signature | - | - |
| `amc tenant-isolation-check` | Check tenant isolation between all registered tenants | - | - |
| `amc tenant-register` | Register a tenant boundary | `--tenant <id>`<br>`--workspace <id>`<br>`--region <region>`<br>`--isolation <level>` | - |
| `amc ticket` | Execution ticket operations | - | - |
| `amc ticket issue` | Issue short-lived signed execution ticket | `--workorder <id>`<br>`--action <class>`<br>`--tool <name>`<br>`--ttl <ttl>`<br>`--agent <agentId>` | - |
| `amc ticket verify` | Verify signed execution ticket | - | - |
| `amc told` | Show what an AI was told for one answer: every part, word for word, and who wrote it | `--turn <number>`<br>`--words`<br>`--out <file>`<br>`--json` | - |
| `amc tools` | ToolHub tools config | - | - |
| `amc tools checks` | Checks AMC runs after a turn that changes files (tools.afterEdits.checks) | - | - |
| `amc tools checks suggest` | Propose checks from the files at this folder's root; --write adds the ones you type and signs tools.yaml | `--json`<br>`--write` | - |
| `amc tools init` | Create and sign .amc/tools.yaml | - | - |
| `amc tools list` | List signed ToolHub tools grouped by provider context; --schemas prints every built-in tool's published JSON Schema and digest | `--json`<br>`--schemas`<br>`--tool <name>` | - |
| `amc tools sign` | Validate and sign the existing reviewed tool policy without changing its grants | `--json` | - |
| `amc tools verify` | Verify tools.yaml signature | - | - |
| `amc trace` | Trace explorer — inspect agent execution traces, sessions, and tool calls | - | - |
| `amc trace case` | Review a projected span and publish an exact-answer regression example | - | - |
| `amc trace case adjudicate` | - | `--session-token-file <path>`<br>`--sequence <number>`<br>`--rubric <sha256>`<br>`--decision <kind>`<br>`--reference-file <path>`<br>`--reason <text>` | - |
| `amc trace case draft` | - | `--session-token-file <path>`<br>`--agent <id>`<br>`--project <id>`<br>`--lease <id>`<br>`--event <id>`<br>`--dataset <name>`<br>`--head <sha256>`<br>`--prompt-file <path>`<br>`--rubric-file <path>`<br>`--reviewers <ids>` | - |
| `amc trace case enroll-history` | Enroll an existing signed case using its independently retained latest review | `--session-token-file <path>`<br>`--sequence <number>`<br>`--review-digest <sha256>` | - |
| `amc trace case inbox` | - | `--session-token-file <path>`<br>`--after <id>`<br>`--limit <number>` | - |
| `amc trace case label` | - | `--session-token-file <path>`<br>`--sequence <number>`<br>`--rubric <sha256>`<br>`--decision <kind>`<br>`--reference-file <path>` | - |
| `amc trace case publish` | - | `--session-token-file <path>` | - |
| `amc trace case reassign` | - | `--session-token-file <path>`<br>`--sequence <number>`<br>`--rubric <sha256>`<br>`--from <userId>`<br>`--to <userId>`<br>`--reason <text>` | - |
| `amc trace case recuse` | - | `--session-token-file <path>`<br>`--sequence <number>`<br>`--rubric <sha256>`<br>`--reason <text>` | - |
| `amc trace case show` | - | `--session-token-file <path>` | - |
| `amc trace failures` | Show top recurring failure clusters mined from trace indexes | `--agent <agentId>`<br>`--limit <n>`<br>`--redacted`<br>`--json` | - |
| `amc trace hosted-read` | Share scoped trace reads with an enrolled host identity | - | - |
| `amc trace hosted-read issue` | - | `--host-dir <path>`<br>`--user <id>`<br>`--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--expires-ms <utc-ms>` | - |
| `amc trace hosted-read revoke` | - | `--host-dir <path>`<br>`--user <id>`<br>`--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>` | - |
| `amc trace incident` | Acknowledge, silence, deliver and link a signed project monitor incident | - | - |
| `amc trace incident ack` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--breach-end <ms>`<br>`--reason <text>` | - |
| `amc trace incident configure-provider` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--channel <id>`<br>`--disable` | - |
| `amc trace incident configure-sink` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--sink <name>`<br>`--disable` | - |
| `amc trace incident deliver` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--breach-end <ms>`<br>`--transition <breach-or-recovery>`<br>`--provider`<br>`--retry` | - |
| `amc trace incident link-case` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--breach-end <ms>`<br>`--issue <fingerprint>`<br>`--dataset <name>`<br>`--revision <sha256>`<br>`--example <id>`<br>`--decision <packet>` | - |
| `amc trace incident recurrence` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--breach-end <ms>`<br>`--link-sequence <number>`<br>`--through <ms>` | - |
| `amc trace incident silence` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--breach-end <ms>`<br>`--reason <text>`<br>`--until <ms>` | - |
| `amc trace incident status` | - | `--agent <id>`<br>`--project <id>`<br>`--session-token-file <path>`<br>`--breach-end <ms>` | - |
| `amc trace index` | List or inspect distilled trace failure indexes | `--agent <agentId>`<br>`--run <runId>`<br>`--limit <n>`<br>`--redacted`<br>`--json` | - |
| `amc trace inspect` | Inspect evidence events — show tool calls, decisions, and trust tiers | `--since <hours>`<br>`--type <eventType>`<br>`--limit <n>`<br>`--json` | - |
| `amc trace list` | List recent agent sessions with evidence summary | `--agent <agentId>`<br>`--since <hours>`<br>`--json` | - |
| `amc trace metric` | Define and query local scoped trace metrics | - | - |
| `amc trace metric dashboard` | Read pinned metrics across separately authorized workspaces | `--end <ms>`<br>`--html` | - |
| `amc trace metric issues` | List recurring error kinds and their scoped evidence | `--agent <agent>`<br>`--project <project>`<br>`--end <ms>` | - |
| `amc trace metric list` | List metric revisions for an agent and project | `--agent <agent>`<br>`--project <project>` | - |
| `amc trace metric preview` | Evaluate a definition without saving it | `--end <ms>` | - |
| `amc trace metric rebuild-index` | Rebuild the local scoped time index and compare every indexed receipt to the ledger | `--session-token-file <path>`<br>`--max-ledger-rows <count>` | - |
| `amc trace metric sample` | Read a pinned metric in a half-open receipt-time window | `--agent <agent>`<br>`--project <project>`<br>`--end <ms>`<br>`--table` | - |
| `amc trace metric save` | Save a project metric definition and print its revision digest | - | - |
| `amc trace monitor` | Evaluate a pinned trace metric and retain signed local transitions | - | - |
| `amc trace monitor check` | Evaluate one completed window and reconcile its monitor state | `--agent <agent>`<br>`--project <project>`<br>`--end <ms>` | - |
| `amc trace monitor history` | Verify and read the signed local monitor record | `--agent <agent>`<br>`--project <project>` | - |
| `amc trace monitor list` | - | `--agent <agent>`<br>`--project <project>` | - |
| `amc trace monitor save` | Save a monitor threshold definition and print its revision digest | - | - |
| `amc trace query` | One fixed query over verified native session rows: tool-errors-by-model, denials-by-guard, repeat-calls-by-tool, edit-refusals-by-kind | `--since <when>`<br>`--agent <agentId>`<br>`--include-eval`<br>`--expect-monitor <sha256>`<br>`--json` | - |
| `amc trace research` | Read cited triage, span-kind coverage, evaluator health or project cost changes | `--agent <agent>`<br>`--project <project>`<br>`--from <ms>`<br>`--until <ms>`<br>`--max-receipts <count>`<br>`--traffic <kind>`<br>`--expected-kinds <list>`<br>`--online-job <id>`<br>`--session-token-file <path>`<br>`--increase-percent <percent>` | - |
| `amc trace research-schedule` | Run bounded local evidence research and record proposal dispositions | - | - |
| `amc trace research-schedule accept` | - | `--session-token-file <path>`<br>`--reason <text>` | - |
| `amc trace research-schedule cancel` | - | `--session-token-file <path>` | - |
| `amc trace research-schedule create` | - | `--session-token-file <path>` | - |
| `amc trace research-schedule dismiss` | - | `--session-token-file <path>`<br>`--reason <text>` | - |
| `amc trace research-schedule run-due` | - | `--session-token-file <path>`<br>`--max-windows <count>` | - |
| `amc trace research-schedule status` | - | `--session-token-file <path>` | - |
| `amc trace research-schedule tick` | - | `--session-token-file <path>`<br>`--window-end <ms>` | - |
| `amc trace search-workspaces` | Search scoped Studio servers using independently pinned connections | `--from <ms>`<br>`--until <ms>`<br>`--max-pages <count>`<br>`--parents`<br>`--trace <id>`<br>`--kind <kind>`<br>`--status <status>` | - |
| `amc trace share` | Share one verified receipt with a named local trace viewer | - | - |
| `amc trace share issue` | - | `--project <id>`<br>`--agent <id>`<br>`--lease <id>`<br>`--event <id>`<br>`--event-hash <sha>`<br>`--subject <user-id>`<br>`--expires <unix-ms>`<br>`--session-token-file <path>` | - |
| `amc trace share open` | - | `--session-token-file <path>` | - |
| `amc trace span` | Resolve an exact sealed project span from this workspace | `--agent <id>`<br>`--project <id>`<br>`--lease <id>`<br>`--event <id>`<br>`--availability` | - |
| `amc trace spans` | Query locally authorized, signed project span projections | `--agent <id>`<br>`--project <id>`<br>`--lease <id>`<br>`--trace <id>`<br>`--conversation <digest>`<br>`--kind <kind>`<br>`--status <status>`<br>`--from <ms>`<br>`--until <ms>`<br>`--limit <count>`<br>`--cursor <cursor>` | - |
| `amc trace stats` | Show trace statistics — event counts by type, trust tier, tool usage | `--since <hours>`<br>`--json` | - |
| `amc trace view` | Save and reopen local project investigations | - | - |
| `amc trace view list` | List saved filter sets in one project and agent scope | `--agent <id>`<br>`--project <id>` | - |
| `amc trace view open` | Run the saved filter and print the permitted results | `--agent <id>`<br>`--project <id>`<br>`--cursor <cursor>`<br>`--html` | - |
| `amc trace view save` | Save filter parameters in this workspace | `--agent <id>`<br>`--project <id>`<br>`--lease <id>`<br>`--trace <id>`<br>`--conversation <digest>`<br>`--kind <kind>`<br>`--status <status>`<br>`--from <ms>`<br>`--until <ms>`<br>`--limit <count>`<br>`--columns <list>` | - |
| `amc transform` | Transformation OS (4C plans, tracking, attestations) | - | - |
| `amc transform attest` | - | `--agent <agentId>`<br>`--node <nodeId>`<br>`--task <taskId>`<br>`--statement <text>`<br>`--role <role>`<br>`--files <paths...>`<br>`--evidence-links <refs...>` | - |
| `amc transform attest-verify` | - | - | - |
| `amc transform init` | Initialize signed .amc/transform-map.yaml | - | - |
| `amc transform map` | Inspect or apply transform map | - | - |
| `amc transform map apply` | - | `--file <path>` | - |
| `amc transform map show` | - | `--format <fmt>` | - |
| `amc transform plan` | - | `--agent <agentId>`<br>`--node <nodeId>`<br>`--to <mode>`<br>`--window <window>`<br>`--preview`<br>`--target-file <path>` | - |
| `amc transform report` | - | `--agent <agentId>`<br>`--node <nodeId>`<br>`--out <file>` | - |
| `amc transform status` | - | `--agent <agentId>`<br>`--node <nodeId>` | - |
| `amc transform track` | - | `--agent <agentId>`<br>`--node <nodeId>`<br>`--window <window>` | - |
| `amc transform verify` | Verify signed transform map | - | - |
| `amc transparency` | Append-only transparency log operations | - | - |
| `amc transparency export` | Export transparency bundle | `--out <file>` | - |
| `amc transparency init` | Initialize append-only transparency log | - | - |
| `amc transparency merkle` | Merkle transparency root and inclusion-proof operations | - | - |
| `amc transparency merkle prove` | Export a signed inclusion proof bundle for an entry hash | `--entry-hash <hash>`<br>`--out <file>` | - |
| `amc transparency merkle rebuild` | Rebuild Merkle leaves/roots from transparency log | `--algorithm <algorithm>` | - |
| `amc transparency merkle root` | Show current Merkle root and history | - | - |
| `amc transparency merkle verify-proof` | Verify a signed inclusion proof bundle | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc transparency report` | Generate an Agent Transparency Report — what the agent does, can access, and how trustworthy it is | `--agent <id>`<br>`--format <fmt>`<br>`--out <file>`<br>`--all`<br>`--workspace <path>` | - |
| `amc transparency tail` | Tail transparency entries | `--n <count>` | - |
| `amc transparency verify` | Verify transparency chain + seal signature | - | - |
| `amc transparency verify-bundle` | Verify exported transparency bundle | `--pubkey <path>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unpinned`<br>`--allow-unanchored`<br>`--json` | - |
| `amc trust` | Trust mode and Notary enforcement configuration | - | - |
| `amc trust enable-notary` | Enable fail-closed NOTARY trust mode | `--base-url <url>`<br>`--pin <pubkeyFile>`<br>`--require <level>`<br>`--unix-socket <path>` | - |
| `amc trust freshness` | Report temporal trust freshness and half-life decay | `--agent <agentId>`<br>`--lookback-days <n>`<br>`--stale-threshold <n>`<br>`--half-life-behavioral <days>`<br>`--half-life-assurance <days>`<br>`--half-life-cryptographic <days>`<br>`--half-life-self-reported <days>`<br>`--view <mode>` | - |
| `amc trust init` | Create and sign .amc/trust.yaml — sets up the trust mode (SELF/NOTARY) that governs artifact signing | - | - |
| `amc trust pin-monitor` | Confirm the key that signs the records of this folder. AMC shows it, explains it and asks for your yes. It holds for one year. | `--root-key <path>`<br>`--session-token-file <path>`<br>`--status` | - |
| `amc trust resign` | Re-sign the current .amc/trust.yaml in place with the current artifact-seal key, keeping NOTARY settings | `--confirm <sha256>`<br>`--accept-compromised-signer` | - |
| `amc trust status` | Show trust mode, signature status, and notary health | - | - |
| `amc trust workspace` | Trust this workspace's signed configuration (key set, tools policy and presets) on this machine, or show, revoke or repair that record | `--workspace <dir>`<br>`--status`<br>`--revoke`<br>`--repair-store`<br>`--json` | - |
| `amc truthguard` | Deterministic output truth-constraint validator | - | - |
| `amc truthguard validate` | Validate structured agent output claims against deterministic truth constraints | `--file <json>` | - |
| `amc tune` | Mechanic mode tuning wizard | `--target <name>` | - |
| `amc uninstall` | Say how to take AMC off this computer, and what stays behind. Removes nothing. | - | - |
| `amc unknowns` | List known unknowns for an agent's latest diagnostic run | `--agent <id>` | - |
| `amc up` | Start AMC on this computer and show where to open it. | `--demo`<br>`--read-only`<br>`--dry-run`<br>`--no-open`<br>`--no-remember`<br>`--no-baseline` | `start` |
| `amc update` | Ask whether there is a newer AMC, and say how to get it. Installs nothing. | `--json` | - |
| `amc upgrade` | Generate upgrade plan | `--to <destination>` | - |
| `amc usage` | What the chats and runs of this folder used: requests, tokens, cost and time, from the signed records (what is not known is named) | `--since <when>`<br>`--until <iso>`<br>`--by <key>`<br>`--agent <agentId>`<br>`--utc`<br>`--expect-monitor <sha256>`<br>`--include-eval`<br>`--left`<br>`--json` | - |
| `amc user` | Multi-user RBAC account management | - | - |
| `amc user add` | Add a user with RBAC roles | `--username <name>`<br>`--role <roles>`<br>`--password-file <path>`<br>`--full-name <name>`<br>`--until <day>` | - |
| `amc user init` | Initialize signed users.yaml with first OWNER user | `--username <name>`<br>`--password-file <path>`<br>`--force`<br>`--session-file <path>`<br>`--current-password-file <path>`<br>`--as-user <username>`<br>`--authenticator-file <path>` | - |
| `amc user lend` | Give somebody a role until a day, while another person is away | `--role <roles>`<br>`--until <day>`<br>`--for <name>`<br>`--end` | - |
| `amc user list` | List RBAC users | - | - |
| `amc user password` | Set a new password for a console account; its signed-in sessions end | `--password-file <path>`<br>`--session-file <path>`<br>`--current-password-file <path>`<br>`--as-user <username>`<br>`--authenticator-file <path>`<br>`--spare-code` | - |
| `amc user protect` | Pair an owner's first authenticator with a private setup code | `--json`<br>`--out <file>` | - |
| `amc user revoke` | Revoke a user account | `--yes` | - |
| `amc user role` | Set user roles | - | - |
| `amc user role set` | Replace roles for a user | `--roles <roles>` | - |
| `amc user verify` | Verify users.yaml signature | - | - |
| `amc value` | Value realization engine (contracts, scoring, ROI) | - | - |
| `amc value contract` | Value contract operations | - | - |
| `amc value contract apply` | Apply value contract from YAML/JSON file | `--file <path>`<br>`--scope <scope>`<br>`--id <id>`<br>`--reason <text>` | - |
| `amc value contract init` | Create and sign value contract template | `--scope <scope>`<br>`--id <id>`<br>`--type <type>`<br>`--deployment <deployment>` | - |
| `amc value contract print` | Print value contract and signature status | `--scope <scope>`<br>`--id <id>` | - |
| `amc value contract verify` | Verify value contract signature | `--scope <scope>`<br>`--id <id>` | - |
| `amc value import` | Import numeric KPI points from CSV (ts,value) | `--csv <path>`<br>`--scope <scope>`<br>`--id <id>`<br>`--kpi <kpiId>` | - |
| `amc value ingest` | Ingest value webhook payload JSON | `--file <path>` | - |
| `amc value init` | Initialize signed value policy, default contract, and scheduler | - | - |
| `amc value policy` | Value policy operations | - | - |
| `amc value policy apply` | Apply signed value policy from YAML/JSON file | `--file <path>`<br>`--reason <text>` | - |
| `amc value policy default` | Print default value policy JSON | - | - |
| `amc value policy print` | Print effective value policy JSON | - | - |
| `amc value report` | Generate signed value report | `--scope <scope>`<br>`--id <id>`<br>`--window-days <days>` | - |
| `amc value scheduler` | Value scheduler controls | - | - |
| `amc value scheduler disable` | Disable value scheduler | - | - |
| `amc value scheduler enable` | Enable value scheduler | - | - |
| `amc value scheduler run-now` | Run value scheduler now | `--scope <scope>`<br>`--id <id>`<br>`--window-days <days>` | - |
| `amc value scheduler status` | Show value scheduler status | - | - |
| `amc value snapshot` | Generate/load latest signed value snapshot | `--scope <scope>`<br>`--id <id>`<br>`--window-days <days>` | - |
| `amc value verify` | Verify value workspace signatures/artifacts | - | - |
| `amc value verify-policy` | Verify signed value policy | - | - |
| `amc vault` | Encrypted key vault operations | - | - |
| `amc vault classify` | Classify data sensitivity level | `--json` | - |
| `amc vault dlp` | DLP scanner for PII and secrets | - | - |
| `amc vault dlp scan` | Scan text for PII and secrets | `--json`<br>`--redact` | - |
| `amc vault dsar` | Persistent DSAR (Data Subject Access Request) workflow | - | - |
| `amc vault dsar close` | Sign a report of the recorded actions and outstanding work | `--json` | - |
| `amc vault dsar complete` | Mark a DSAR request complete and append an audit event | `--json` | - |
| `amc vault dsar erase` | Attempt the approved removals and record anything that remains | `--json` | - |
| `amc vault dsar export` | Save a signed, encrypted index of where the identifier occurs | `--identifiers <count>`<br>`--json`<br>`--deadline-ms <milliseconds>` | - |
| `amc vault dsar list` | List persistent DSAR requests | `--json` | - |
| `amc vault dsar open` | Open a signed access, erasure or rectification-note request | `--identifiers <count>`<br>`--json` | - |
| `amc vault dsar open-access-package` | Verify and decrypt the signed index of identifier occurrences to a new private file | `--public-key <file>`<br>`--out <file>`<br>`--json` | - |
| `amc vault dsar rectification-note` | Record why a correction needs follow-up | `--json` | - |
| `amc vault dsar report` | Read the signed request record and its current outcomes | `--json` | - |
| `amc vault dsar request-erasure-approval` | Ask two separately signed-in reviewer accounts, neither of them the requester, to approve erasure | `--agent <id>`<br>`--session-token-file <path>`<br>`--json` | - |
| `amc vault dsar review` | Confirm the hit list after human review | `--exclude <hit:reason...>`<br>`--json`<br>`--acknowledge-omissions` | - |
| `amc vault dsar search` | Find and sign a bounded list of evidence references | `--identifiers <count>`<br>`--json`<br>`--deadline-ms <milliseconds>` | - |
| `amc vault dsar status` | Show a persistent DSAR request | `--json` | - |
| `amc vault dsar submit` | Submit a persistent DSAR request | `--subject <id>`<br>`--type <type>`<br>`--json` | - |
| `amc vault dsar-status` | Show DSAR (Data Subject Access Request) status | `--json` | - |
| `amc vault forget` | Remove the remembered vault passphrase for this workspace (Keychain or credentials file) | - | - |
| `amc vault history` | Review and explicitly migrate signing-key history | - | - |
| `amc vault history migrate` | Authenticate only current and explicitly approved keys; preserve original untrusted bytes | `--role <role>`<br>`--expected-sha256 <hash>`<br>`--approve-fingerprint <fingerprints...>` | - |
| `amc vault init` | Initialize encrypted vault for signing keys | - | - |
| `amc vault lock` | Lock vault and clear in-memory private keys | - | - |
| `amc vault passphrase` | Change the vault passphrase (the keys stay the same); forgets the remembered passphrase | - | - |
| `amc vault privacy-budget` | Check privacy budget for an agent | `--json` | - |
| `amc vault rag-guard` | Guard RAG chunks against injection | `--json` | - |
| `amc vault rotate-keys` | Rotate the monitor key (ledger-row and receipt purposes) with a signed rotation statement; alias of amc keys rotate | - | - |
| `amc vault scrub` | Scrub metadata from a file | `--json` | - |
| `amc vault secret-share` | Split a secret into shares using Shamir's Secret Sharing | `--secret <value>`<br>`--shares <n>`<br>`--threshold <k>` | - |
| `amc vault status` | Show vault status | - | - |
| `amc vault unlock` | Check the vault passphrase (the vault stays unlocked only while this command runs) | - | - |
| `amc vault zk-commit` | Create a Pedersen commitment to a value | `--value <n>` | - |
| `amc verify` | Check the signatures and order of the records in this folder. | `--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unanchored`<br>`--json`<br>`--accept-quarantined`<br>`--accept-unanchored-quarantine`<br>`--require-seal-check`<br>`--require-head-anchor`<br>`--repair`<br>`--apply`<br>`--yes`<br>`--sign-config`<br>`--relabel-legacy`<br>`--dry-run`<br>`--path <file>` | - |
| `amc verify all` | Verify trust/policies/plugins/logs/ledger/artifacts in one pass | `--json`<br>`--expect-monitor <sha256>`<br>`--trust-list <file>`<br>`--trust-root <sha256>`<br>`--allow-unanchored`<br>`--accept-quarantined`<br>`--accept-unanchored-quarantine`<br>`--require-seal-check`<br>`--require-head-anchor` | - |
| `amc vibe-audit` | Run static safety checks for AI-generated code | `--file <path>`<br>`--json` | - |
| `amc watch` | Observability, attestation, and safety testing | - | - |
| `amc watch alerts` | Show recent alerts for a monitored agent | `--agent <id>`<br>`--limit <n>`<br>`--json` | - |
| `amc watch attest` | Attest an agent output | `--json` | - |
| `amc watch connect` | Poll an observability backend for traces (trace-query, langfuse, helicone, datadog, webhook); to receive OTLP from an agent, see amc connect --print-env --runtime | `--provider <provider>`<br>`--endpoint <url>`<br>`--api-key <key>`<br>`--api-key-file <path>`<br>`--secret-key-file <path>`<br>`--project <id>`<br>`--poll-interval <ms>`<br>`--agent <agentId>` | - |
| `amc watch explain` | Generate explainability packet for an agent run | `--json` | - |
| `amc watch host-hardening` | Check host hardening status for this AMC deployment | `--json` | - |
| `amc watch profiler-anomalies` | Read alerts from an agent’s saved activity without adding a sample | `--agent <id>`<br>`--limit <n>`<br>`--json` | - |
| `amc watch profiler-start` | Save the sensitivity for an agent’s reported activity | `--agent <id>`<br>`--sensitivity <level>`<br>`--json` | - |
| `amc watch profiler-status` | Check the last hour of reported activity and sample coverage | `--agent <id>`<br>`--json` | - |
| `amc watch providers` | Show connected observability providers and trace stats | `--agent <agentId>` | - |
| `amc watch safety-test` | Run safety tests for an agent | `--category <category>`<br>`--verbose`<br>`--model <modelId>`<br>`--json` | - |
| `amc watch start` | Start continuous production monitoring for an agent | `--agent <id>`<br>`--interval <seconds>`<br>`--alert-threshold <score>`<br>`--score-drop-threshold <n>`<br>`--no-webhooks` | - |
| `amc watch status` | Show all monitored agents and their current state | `--json` | - |
| `amc whatif` | Equalizer what-if simulator | - | - |
| `amc whatif equalizer` | - | `--agent <agentId>`<br>`--set <pair...>` | - |
| `amc whatif targets` | - | `--agent <agentId>`<br>`--in <file>`<br>`--out <file>` | - |
| `amc why-capped` | Show why each question is capped at its current level | `--question <id>` | - |
| `amc wire` | Serve the NDJSON JSON-RPC wire; optionally execute accepted work through an owner-configured native route | `--socket <path>`<br>`--max-connections <n>`<br>`--idle-timeout <ms>`<br>`--execute-accepted`<br>`--provider <id>`<br>`--model <model>`<br>`--base-url <origin>`<br>`--credential <ref>`<br>`--max-steps <n>`<br>`--max-tokens <n>`<br>`--json` | - |
| `amc wiring-status` | Show in-process production wiring counters (cannot observe other processes) | `--markdown` | - |
| `amc workorder` | Signed work order operations | - | - |
| `amc workorder create` | Create and sign a work order | `--title <text>`<br>`--risk <tier>`<br>`--mode <mode>`<br>`--description <text>`<br>`--allow <class...>`<br>`--agent <agentId>` | - |
| `amc workorder expire` | Expire/revoke a work order | `--reason <text>`<br>`--agent <agentId>` | - |
| `amc workorder list` | List work orders for agent | `--agent <agentId>` | - |
| `amc workorder show` | Show signed work order JSON | `--agent <agentId>` | - |
| `amc workorder verify` | Verify work order signature | `--agent <agentId>` | - |
| `amc wrap` | DEPRECATED — use 'amc adapters run', which also mints a lease and routes through the gateway. Wraps a runtime and captures tamper-evident evidence. | `--agent-token <file>`<br>`--name <agentName>`<br>`--provider <provider>`<br>`--bridge-url <url>` | - |
