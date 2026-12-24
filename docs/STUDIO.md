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

Some firms let requests out only through a proxy. `amc up` takes the names that other programs take from the shell too:

| Name | What it does |
| --- | --- |
| `HTTPS_PROXY`, or `HTTP_PROXY` when the first is not set | The proxy, for example `http://proxy.example.org:8080` |
| `NO_PROXY` | Names that are asked without the proxy. AMC adds this computer itself, so Ollama and similar programs stay direct |
| `NODE_EXTRA_CA_CERTS` | A file with more certificates to trust, when the firm uses its own |

Set them before `amc up`. When AMC runs already, type `amc down` first. Chats in the browser and AMC's own questions to AI companies, such as the list of models, then use the proxy. With "Pro", the page Connections says so under **Your AIs**. It never shows a user name or a password of the proxy.

A chat never goes around a proxy that is set. When AMC cannot use it, nothing is sent and the chat says why. AMC takes proxies that begin with `http://` or `https://`, and needs Node 22.21 or Node 24. AMC has no switch that ignores certificates. A ChatGPT plan does not work behind a proxy yet: use an AI with a key there.

`amc chat`, `amc ask`, `amc review`, `amc models list`, `amc usage --left` and `amc credentials set` use the proxy in the same way. A key that you paste into `amc chat` is kept there without a test: `amc models list` shows whether it works. `amc studio start` and the other commands run in your own shell as it is. Set these two names there too: `NODE_USE_ENV_PROXY=1`, so that Node uses the proxy, and `NO_PROXY=localhost,127.0.0.1,::1` together with what you have there already, so that the questions for an AI on this computer do not go to the proxy. Do not set `NODE_TLS_REJECT_UNAUTHORIZED` there: Node would accept every certificate. Tools that open web pages do not use the proxy yet.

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
