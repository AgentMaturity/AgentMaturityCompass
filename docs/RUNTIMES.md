# Runtime Integrations

AMC includes built-in runtime integrations for:

- Claude CLI (`claude`)
- Gemini CLI (`gemini`)
- OpenClaw CLI (`openclaw`)
- Generic process capture (`amc adapters run --adapter generic-cli`)
- Universal HTTP provider routing via AMC gateway (`amc gateway start`)

## Detection and Doctor

Run:

```bash
amc doctor
```

Doctor checks:

- executable resolution via config or `PATH`
- capability discovery via `--help`
- basic wrap readiness via `--version` probe
- gateway config signature validity
- gateway auth env completeness (names only, no secret output)
- supervise recommendations (`--route`) and proxy hints

## Config Template

File: `.amc/amc.config.yaml`

```yaml
runtimes:
  claude:
    command: "claude"
    argsTemplate: []
  gemini:
    command: "gemini"
    argsTemplate: []
  openclaw:
    command: "openclaw"
    argsTemplate: []
  any:
    command: ""
    argsTemplate: []
security:
  trustBoundaryMode: isolated   # the operator's declaration that agents cannot reach AMC home; AMC checks it, it does not enforce it
supervise:
  extraEnv: {}
  includeProxyEnv: true
  customBaseUrlEnvKeys: []
```

Use `argsTemplate` for harness mode if discovery fails in your environment.

AMC starts the programs and passes the environment values that this file names only when a person trusts the folder on this
computer (`amc trust workspace`) and the file is signed as it stands (`amc verify --sign-config` after a change). Otherwise
it starts its own defaults and says so. When a folder already holds this file before AMC is set up there, AMC keeps it
beside as `.amc/amc.config.yaml.found-<time>`, does not use it, and begins with its own settings.

## Adapter Run Examples

Choose a signed profile for the matching [launcher](ADAPTER_COMPATIBILITY.md#built-in-declarations). Supply only arguments after `--` for an executable launcher. Give the generic launcher the whole command.

```bash
amc adapters run --agent my-agent --adapter claude-cli -- --help
amc adapters run --agent my-agent --adapter gemini-cli -- --model gemini-flash
amc adapters run --agent my-agent --adapter openclaw-cli -- run
amc adapters run --agent my-agent --adapter generic-cli -- python my_agent.py
```

`amc wrap claude|gemini|openclaw|any` still runs these runtimes but is deprecated and prints a warning; use `amc adapters run` (see [ADAPTERS](ADAPTERS.md)).

## Gateway Mode Examples

```bash
amc gateway init --provider "OpenAI"
amc gateway start --config .amc/gateway.yaml
amc gateway status
amc gateway verify-config
```

Route through gateway:

```bash
amc supervise --route http://127.0.0.1:3210/openai -- node myAgent.js
amc supervise --route http://127.0.0.1:3210/anthropic -- python app.py
```

## Gateway Config Template

File: `.amc/gateway.yaml`

```yaml
listen:
  host: "127.0.0.1"
  port: 3210
redaction:
  headerKeysDenylist: ["authorization", "x-api-key", "api-key", "x-openai-key", "x-amc-lease", "x-goog-api-key", "x-anthropic-api-key", "cookie", "set-cookie"]
  jsonPathsDenylist: ["$.api_key", "$.key"]
  textRegexDenylist:
    - "(?i)sk-[A-Za-z0-9_-]{10,}"
    - "(?i)bearer\\s+[A-Za-z0-9._-]{10,}"
upstreams:
  openai:
    baseUrl: "${OPENAI_BASE_URL:-https://api.openai.com}"
    auth:
      type: "bearer_env"
      env: "OPENAI_API_KEY"
routes:
  - prefix: "/openai"
    upstream: "openai"
    stripPrefix: true
    openaiCompatible: true
proxy:
  enabled: true
  port: 3211
  allowlistHosts:
    - "api.openai.com"
  denyByDefault: true
```

In a folder that nobody trusted on this computer, AMC sends a key only to an address that AMC knows for that key, or that your own environment names (`${OPENAI_BASE_URL}`). An upstream with an address of its own waits: a request to it gets HTTP 403 and the code `AMC_FOLDER_NOT_TRUSTED`, and `amc up` says so. Look at `.amc/gateway.yaml`, type `amc trust workspace`, and start AMC again. A server without a person sets `AMC_TRUST_WORKSPACE=1`.

Every request to an upstream resolves the `baseUrl` host again and connects only to an address it checked. A host that resolves to a loopback, private, link-local or otherwise non-public address is refused (HTTP 403 and an `UNSAFE_PROVIDER_ROUTE` audit event naming the address, the upstream and the requesting agent) unless the upstream opts in: write the IP literal as the `baseUrl` host, list the addresses under `allowNonPublicAddresses` (for example a private endpoint reached by name over TLS; honoured only while `gateway.yaml` is validly signed), or set `allowLocalhost: true` for 127.0.0.1 and ::1. A `baseUrl` expanded from an environment variable (`${OPENAI_BASE_URL}`) opts nothing in by its literal host, because the configuration signature does not cover the variable. A loopback literal such as `http://127.0.0.1:8000` passes this check, but the diagnostic still reports `UNSAFE_PROVIDER_ROUTE` for every request to a 127.0.0.1, localhost or [::1] upstream unless `allowLocalhost: true` is set. A host that does not resolve fails the request with HTTP 502 and a `request_error` gateway event, like any other transport failure, and records no audit.

## Harness Mode Notes

Set `claimMode: harness` under `diagnostic` in `amcconfig.yaml`, then run `amc config run`. AMC asks Claude Code to rate each question.

Harness expects strict JSON output and validates with `zod`. If invalid JSON repeats, AMC falls back to owner interactive input.
