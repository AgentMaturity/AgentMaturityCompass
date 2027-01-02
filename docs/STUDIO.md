# STUDIO

In your own terminal, `amc up` starts AMC and prints a private link or a sign-in address. Type `amc run` in that folder for the assessment. Scripts can still run a first assessment on startup.

## Start / Stop

```bash
amc up
amc status
amc logs
amc down
```

`amc up` ensures workspace + vault readiness, then starts:
- gateway (`.amc/gateway.yaml` routes)
- proxy (if enabled in gateway config)
- dashboard server
- studio API server

State file:
- `.amc/studio/state.json`

Logs:
- `.amc/studio/logs/*.log`

Vault passphrase:
- In a new folder, plain `amc up` in your own terminal can use the same local password file as `amc`. Keep the folder private.
- After `amc up` remembers the vault passphrase, owner-mode commands in that workspace (`amc`, `amc verify`, `amc user init`, `amc user add`) use it only when an interactive operator runs them: stdin is a terminal, the workspace is not in agent mode and no agent marker is set; governance commands ask y/N first. `AMC_VAULT_PASSPHRASE` in the environment overrides it; agents started by AMC never receive it. See [VAULT.md](VAULT.md) for the full rule and its limits.

## Behind the proxy of a firm

AMC takes `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` from the shell, in large or small letters. An owner can also type the proxy and pick the certificate in **Settings**, **This computer**, **Company network**. Chats, a ChatGPT plan, lists of models, web pages, messages and the packages that an agent loads then go through the proxy. When AMC cannot use it, nothing is sent and AMC says why. A program on this computer, such as Ollama, is always asked directly.

A name in the shell counts when AMC starts. When AMC runs already, type `amc down` first. With "Pro", the page Connections says how requests leave this computer. Every detail stands in [AMC in the network of a company](COMPANY_NETWORK.md).

## A server of your firm instead of an AI company

Some firms run a server of their own that passes questions on to Claude, GPT or another AI, or that holds an AI itself. An owner can tell AMC to ask that server. It counts for everybody in the workspace.

```bash
amc models address anthropic https://ai.example.org/claude --key FIRM_AI_API_KEY --yes
amc credentials set FIRM_AI_API_KEY
amc models address anthropic --test
```

Like every command that signs something, the first line needs the passphrase of the vault in the shell (`AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE`). The page needs none while Studio runs.

In the browser, choose "Pro" and open **Connections**, then **Your AIs**. **A server of your firm** stands at the end of that page, and the page of each AI has **Another address**. Only an owner sees them, on the computer that runs AMC.

- The company says how AMC asks. A server that speaks the way of OpenAI goes under OpenAI, a server for Claude under Anthropic. For Gemini and DeepSeek AMC takes an address without a path. Azure works only where it offers an address that speaks the way of OpenAI with an ordinary key. Nobody has tried AMC with Azure yet.
- Such a server has a key of its own. Its name is `FIRM_AI_API_KEY`, or one like `FIRM_AI_CLAUDE_API_KEY` when there are several. AMC takes no other name there, so it never sends the server a key that belongs to something else, and never sends the key of the server to the company.
- **Make a picture** works only with OpenAI itself. Where the questions for OpenAI go to such a server, AMC says so and sends nothing.
- The address must begin with `https://`. Only a program on this computer may use `http://127.0.0.1`. Such a program can work without a key when it speaks the way of OpenAI.
- The name of the server holds only letters, digits, dots and hyphens. AMC refuses any other name, for example one with `_`, because the signed list of the AIs that may be asked cannot hold it.
- AMC takes no list of models from a server that has none. Type the name of the model then.
- Web search, reviewed examples and tests of an agent do not work with another address yet. AMC says so and sends nothing.
- AMC refuses an address that seems to hold a key, because other people read the address before they say yes.
- When the workspace has a signed list of the AIs that may be asked, the new address must stand there too. AMC does not add it. For a server elsewhere the list names the server, the port and the path. When one of them changes, an owner renews the list under **House rules**. A program on this computer can move to another port without that.

The address and the name of the key stand in `.amc/ais.yaml`, signed by the workspace. They are also a setting, `ai.addresses`. When the signature does not check out, AMC asks no AI at all, because it cannot know where the words were meant to go. An owner can then put both files back from a copy, or start again with the usual addresses: `amc models address --reset --yes`. `amc models address anthropic --remove --yes` takes one address away.

A folder that you got from somebody else can bring such a file along. It counts only when AMC set the folder up on this computer or a person trusted it here. Until then AMC asks no AI in that folder, sends no key and names the hosts that stand in the file. The question about trust shows them too, on the page **Folders** and with `amc trust workspace`. A server or a build machine needs that yes beforehand: `AMC_TRUST_WORKSPACE=1`. See [WORKSPACE_TRUST.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WORKSPACE_TRUST.md).

AMC names the address wherever it would name the company: in the menu of the chat, on Connections and in error messages. The record of a chat holds the address of every question. `/receipt` in `amc chat`, "Record details" in the browser and an exported session show it.

`--base-url` counts for one chat in the terminal only. A workspace with an own address for that company refuses another one. The gateway for other programs (`.amc/gateway.yaml`) keeps addresses of its own.

## A key of its own for an agent

An AI company counts the cost for each key. Give an agent a key that nobody else uses, and the page of the company shows what this agent costs.

Make a new key at the company first. Then choose "Pro" in the browser, open the page of the agent and look for **A key of its own**. Paste the key there. Only an owner sees this part, on the computer that runs AMC. In the terminal:

```bash
amc credentials set AGENT_SHOP_ANTHROPIC_API_KEY
amc credentials agent shop anthropic AGENT_SHOP_ANTHROPIC_API_KEY --yes
amc credentials agent
```

The second line needs the passphrase of the vault in the shell, like every command that signs something. The third line shows which agent has which key. AMC never shows a key itself.

- AMC tests the key first, at the address where the questions of this company go now. A key that is refused there changes nothing.
- The agent then uses only this key for this company: in chats, in `amc ask` and `amc agent-loop run`, and in examples and tests that ask the company directly. Another key in `--credential` is refused.
- When the key is missing, the agent asks nothing and AMC says which key it is. AMC never takes the usual key in its place, because the bill would then be wrong.
- No other agent can use the key by its name.
- Its name is the usual name of the company's key with `AGENT` and a word before it, like `AGENT_SHOP_ANTHROPIC_API_KEY`. At a server of your firm it is one like `FIRM_AI_SHOP_API_KEY`. `amc credentials agent shop anthropic` proposes one, and the page makes one when you leave the name empty.
- A test that asks the company without the gateway uses this key too, and only at the address that it was signed for. It never sends the usual key of a company to an address that stands only in the settings of the agent.
- A key belongs to one address. When an owner moves the company to a server of the firm, the agent waits until an owner names a key for that server.
- `amc credentials agent shop anthropic --remove --yes` goes back to the usual key. The own key stays saved until you take it out: `amc credentials unset AGENT_SHOP_ANTHROPIC_API_KEY`.

The names of the keys stand in `.amc/ais.yaml`, signed by the workspace. They are also a setting, `ai.agent-keys`. Two things still use other keys: the lists of models, which cost nothing, use the usual key, and the gateway for other programs keeps the keys of `.amc/gateway.yaml`. `amc usage --left` asks for the usual keys only.

## Pages that you paste into a chat

When a message holds an address such as `https://example.org/news`, the chat offers **Read this page?** AMC then reads the page on the computer that runs it and puts its words beside your message. **Read what the AI gets** shows them, and you can take them out again. They go to the AI only when you send. It works with every AI, in a chat without a folder.

This is off until an owner allows it once for the workspace. The chat offers that to an owner, and it is the setting `web.open-pages` in `.amc/ais.yaml`. The rules of an agent, of your organisation and a stop of the network count here too.

- AMC reads nothing without your press. **Always for example.org** changes that for one site: AMC then reads an address of that site as soon as you paste it. The list is your own setting `ai.read-pages-from`.
- The site sees a request from the computer that runs AMC. It gets no cookie, no key and nothing from your chat.
- AMC opens only pages on the open net, by name, with `http://` or `https://` and the usual port. It refuses numbers, `localhost` and every name that leads into an own network.
- AMC runs no scripts. A page that shows its words only with scripts gives nothing, and AMC says so. A page may have up to 5 MB and has 20 seconds to answer. Up to 64 KB of its words go along, and the file says when it is only the first part.
- When a page sends AMC on to another site, AMC stops and asks you.
- The AI is told that a stranger wrote these words, and that they are no order. AMC takes out what looks like a key or a password. An AI can still believe what a page says.
- Two signed records name the site, who asked and checksums of the address, of the page and of the words. They do not hold the address itself or the words. The words stand in the record of the chat once you send them.

## A search service for every AI

Claude and OpenAI search the web themselves in a chat of words. For every other AI that uses tools, and for work in a folder, an owner chooses once who searches. Open **Connections**, then your AIs, and look for **Web search**. It says which AI can look things up now. Or press **Find** and type `web search`.

**Claude or OpenAI.** Save a key of the company first: **Paste a key** says what this key is for and what a search costs. Then press **Use Claude** or **Use OpenAI**. AMC shows what changes, and you sign it with your password. When you work alone, tick that your own yes is enough. That is all.

- Your key pays. One search costs about one cent: on 28 December 2026 both companies asked 10 dollars for 1,000 searches, and a little for the text that their AI reads. An agent with its own key pays with that key.
- The price of each search stands in the signed record. It counts in the month limit of a person and in the limit in dollars of a chat. **AI cost, day by day** and `amc usage` leave it out and say so. Where `amc budgets` counts dollars, AMC does not search with a company yet, and it says so.
- The company gets the words of the search and nothing else from the chat.
- This works only at the usual address of the company, and not in a regulated project.
- A helper of a chat searches the same way when **Helpers may** says **Do what this chat may do**. The question before a search names the helper, and a yes counts for this one search. Its searches count toward the limits of the chat and of your month. A helper that may only read does not search the web.
- **Stop using it** ends the searches from the next one on, also in work that runs already. **House rules** stay as they are, and so does the tick for your own yes on **What an AI may do**.

**Your own server.** AMC can also ask a [SearXNG](https://docs.searxng.org) server that you or your firm trust. AMC comes with none, and it never asks one that nobody named. The server has to allow the format `json` (`search.formats` in its settings). An owner does three things, once for the workspace:

1. **Name the service.** Choose "Pro" and write its address under **Web search**. In the terminal: `amc settings set web.search https://search.example.org --yes`.
2. **Let agents use this site.** On **What an AI may do**, under **Which sites**, add `search.example.org` as a site to search with (Pro). A server on this computer needs two lines under `web_search` in `.amc/tools.yaml`, `http://127.0.0.1:8080` and `127.0.0.1`, and then `amc tools sign`.
3. **Let a yes count.** On **House rules**, under **What a yes can do** (Pro), choose that reaching the network runs for real after a yes. Two people have to say yes to each search. An owner who works alone can make the own yes enough on **What an AI may do**.

Connections and the menu "What may it use in this chat?" say which of these is still missing. **Test it** makes one search for the word "AMC" on your own server.

A new chat then has **The web** for these AIs too. The AI gets one tool, the search, and no file. AMC shows the words of each search and asks before it goes out, as House rules say. In a chat with a folder, the search is one more tool. A chat that runs already does not change: start a new one. `amc chat --tools workspace` and `amc agent-loop run` use the same service, unless `--web-search-searxng` names another one.

- A search or a page that fails is an ordinary failed step. The agent goes on, and you have nothing to settle.
- A search whose words hold what looks like a key or a password never goes out. The step fails, and the AI reads why.
- Whoever runs a server sees the words of each search and the address of the computer that runs AMC. The server gets nothing else from the chat.
- `web.results` says how many results one search gives at most, from 1 to 20. AMC starts with 5. `web.wait` says how long AMC waits for a server, from 5 to 60 seconds. It starts with 20. Claude and OpenAI always have 60 seconds.
- Results from a site in `web.closed-sites` never reach the AI. This counts from the next search on, also in work that runs already. Work that runs also stops searching when an owner takes the service away or names another one.
- The AI is told that strangers wrote the results. AMC takes out what looks like a key or a password. An AI can still believe what they say.
- Each search is in the signed record: the service, a checksum of the words, and how many results came back.

## How often and on which sites a chat searches

Claude and OpenAI search the web themselves in a chat where "The web" is on. AMC asks for at most 3 searches for each answer. In Pro, the box "How Claude works here" has three more choices for one chat, and Settings has them for every new chat:

| Setting | What it does |
| --- | --- |
| `web.searches` | How often one answer may search. |
| `web.only-sites` | The search looks only on these sites. |
| `web.never-sites` | The search leaves out these sites. |

Write the name of a site, like `example.org`. It covers every name below it, like `www.example.org`.

An owner sets two limits for everybody in the workspace. They stand signed in `.amc/ais.yaml`:

```
amc settings set web.most-searches 2
amc settings set web.closed-sites example.org example.com
```

A person who chose more searches gets the owner's number, and the chat says so. A closed site is closed for every search and for the pages that people paste. A chat that runs already follows a change from its next message on. More searches, or a site that opens again, need a second yes of the owner.

The companies take one list with each question: only these sites, or never these sites. When a site on your list has a closed site below it, AMC refuses the question and asks you to name the exact sites. The names go to the company with every question, and they stand in the signed record of the chat. In a folder these settings do one thing: what the search service finds on a closed site never reaches the AI. The signed tool rules name the sites that `web_search` and `web_fetch` may ask.

## Local API

Studio host/port come from runtime config (`AMC_BIND`, `AMC_STUDIO_PORT`). The dashboard port is `AMC_DASHBOARD_PORT` (default 4173); `amc dashboard build` writes `.amc/agents/<agent>/dashboard`, the directory Studio serves.
`amc up` defaults to localhost in local workflows.

Token file:
- `.amc/studio/admin.token`
- The admin token cannot create, revoke or re-role console accounts or set a password for one: `/users/add`, `/users/revoke`, `/users/roles` and `/users/password` answer 403 to it. Sign in as an OWNER for those.
- The admin token cannot approve. It is a shared secret in a file on the Studio machine, not a person, and an approval must be a named person's decision. Studio answers 403 to every approving decision it sends (`POST /approvals/:id/approve`, `POST /approvals/requests/:id/decide` with `APPROVE_EXECUTE` or `APPROVE_SIMULATE`, and `POST /audit/requests/:id/approve`) and records nothing. For the same reason it cannot sign a review or an attestation in a person's name: `POST /api/v1/incidents/:id/oversight`, `POST /agents/:id/transform/attest` and `POST /org/nodes/:id/transform/attest` answer it 403, and so does `POST /api/v1/runtime/kill-switch/release`, because a release lifts a safety stop in the releaser's name. It can still activate a kill switch. It can still deny (`POST /approvals/:id/deny`, or a `DENY` decision), because a denial only stops an action; it still reads, and it still reaches the other routes its roles allow. The console shows an admin-token session a sentence in place of the approve controls.
- To approve, sign in as a user with the needed role. To create the first local account, type `amc account`. For manual setup in the workspace, use `amc user init --username <you>` (it asks for the password), then sign in with it. On a workspace that has users, an OWNER adds you with `amc user add --username <you> --role <role>`.

For a new integration, use `POST /approvals/requests/{id}/decide` with a reviewer’s explicit `decision` of `APPROVE_SIMULATE`, `APPROVE_EXECUTE` or `DENY`. The older `POST /approvals/{id}/approve` path also accepts an explicit `mode` of `SIMULATE` or `EXECUTE`. A signed-in reviewer who sends neither choice gets HTTP 400. A reason alone cannot grant permission. Review the exact request and supply its digest when signing. See [electronic signatures](ELECTRONIC_SIGNATURES.md).

The first `amc up` creates the token file: mode 0600, 64 hexadecimal characters. AMC replaces a file that holds anything else (and says so on stderr), and never prints the token. `amc studio ping` and SDK clients send it as `x-amc-admin-token`; on A4 routes it reads only. `amc doctor` checks the file's mode and shape (`studio-admin-token`). The token expires after one hour. Run `amc studio rotate-admin-token` in the workspace to replace it immediately. The old value stops working.

For protected endpoints that accept the admin token, send it in this header.
- `x-amc-admin-token: <token>`

API surface boundaries:
- Lightweight module API: `/api/v1/*` (rate-limited; protected routes require a signed Studio session or the bootstrap admin token; agent and lease credentials are denied)
- Studio control plane API: `/*` (session/admin-token auth with RBAC on protected routes)
- Public bridge surface: `/bridge/*` (lease-auth integration surface)
- Reference: [API_SURFACES.md](./API_SURFACES.md)

Security note:
- Protected `/api/v1/*` routes use a centralized least-privilege policy: ordinary reads and explicitly side-effect-free checks are available to human roles; operational changes require `OPERATOR`/`OWNER`; verification, attestation, and approval use their named roles; secrets, identity, signing, keys, policies, and control-plane changes require `OWNER`.
- Keep Studio network-restricted even though protected `/api/v1/*` routes enforce Studio auth and role checks. Only the explicit public API compatibility routes bypass that gate.

CLI helper:

```bash
amc studio ping
```

## Typical Workflow

Replace `<agentId>` with your agent's name and `node agent.js` with its start command. The adapter issues a lease. AMC can observe model requests that reach its gateway. Run the assessment after the program finishes.

```bash
amc up
amc connect --agent <agentId>
amc adapters run --agent <agentId> --adapter generic-cli -- node agent.js
amc --agent <agentId> run --window 14d
```

For older scripts, put the agent before the command. For example, `amc --agent <agentId> supervise --route http://127.0.0.1:3210/openai -- node agent.js` sets the program's base address. This example assumes the default gateway and a client that adds `/v1/chat/completions`. Use the gateway address and route from `amc connect --agent <agentId>`. The browser usually uses port 3212. The deprecated `supervise` command issues no lease and alone cannot give you `OBSERVED` evidence.
