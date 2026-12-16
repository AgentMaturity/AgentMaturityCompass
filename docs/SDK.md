# AMC SDKs (Node, Python, Go)

Use the main Python SDK to drive a local agent. The Bridge clients route model calls through AMC and attach a request ID.

## Current SDK Inventory

| Surface | Asset | Current scope |
|---|---|---|
| Node/TypeScript | `src/sdk/index.ts` exported through the root package | `AMCClient`, `createAMCClientFromEnv`, provider bridge methods, OpenAI/Anthropic/Gemini/Vercel/LangChain/LangGraph/OpenAI Agents instrumentation, mobile fetch wrapper, telemetry, redaction, and self-scoring guards |
| Python SDK (`amc-sdk`) | `sdk/python/` and `amc python-sdk` | Run an agent with `AmcAgent` or connect an app using `AMCClient` and optional FastAPI, Flask or LangChain adapters. Both include `py.typed`. Declares methods for 11 of the 11 model routes and two reporting routes. `amc python-sdk --coverage` compares the method list with the Bridge router. A listed method still needs permission and a compatible provider. |
| Go SDK | `src/sdk/go/` | `NewClientFromEnv`, provider bridge methods, telemetry/reporting helpers, response metadata, hashing, redaction, and tests |
| OpenAPI contract | `website/openapi.yaml` | REST/API contract for clients, tools, and generated integrations |

The website publishes a curated 3.0.3 reference. Its versioned paths use these roots unless an operation names a different server.

- Local development: `http://localhost:3212/api`
- Self-hosted production: `https://{host}/api`

For the Studio contract in this build, sign in to Studio and request `GET /openapi.yaml`, or run `amc openapi-generate --out studio.yaml`. The generated document uses OpenAPI 3.1. It includes Studio, Bridge and Gateway operations. Check the service, permissions and path before sending a request.

| What you need | Standalone Studio | Signed-in workspace host |
| --- | --- | --- |
| List agents | `GET /agents` | `GET /w/{workspaceId}/api/agents` |
| Review gateway destinations as the owner | `GET /leases/status` | `GET /w/{workspaceId}/api/leases/status` |
| Issue a lease as the owner | `POST /leases/issue` | `POST /w/{workspaceId}/api/leases/issue` |
| End access as the owner | `POST /leases/revoke` | `POST /w/{workspaceId}/api/leases/revoke` |

Keep the full `/api/v1/` prefix for versioned Studio routes. The unversioned standalone routes above start at the server root. For text access, sign in as the owner and read the status first. Check `revocationSignatureValid` and find a `textDestinations` entry with the requested path prefix and either your agent ID or no agent restriction. Check that you trust its `origin` with the messages. A proxy may send them elsewhere.

In this example, replace the fictional model with its exact ID and the 64 example letters with the `digest` from the entry you reviewed. Send that value as `destinationSha256` only with `gateway:text`. If Studio responds with 409, check the signed configuration and review the destination again before retrying.

```json
{"agentId":"default","ttl":"5m","scopes":"gateway:text","routes":"/local/v1/chat/completions","models":"example-local-model","destinationSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","rpm":2,"tpm":4096}
```

For `POST /agents/default/lease`, omit `agentId` because it is in the path. Send lists as comma-separated strings. Supply an explicit duration of at least one minute and explicit permissions. Studio rejects misspelled fields, duplicate JSON keys, invalid limits and mixed permissions with `gateway:text`. Check the signed control plan for a shorter maximum. The response includes a private `lease` token, `leaseId`, `agentId`, `issuedTs` and `expiresTs` in milliseconds. Keep tokens out of logs. Send only `leaseId` and an optional reason to revoke. An `auditWarning` means the revocation succeeded but the audit receipt could not be confirmed. [Use the grant with the gateway](LEASES.md).

External references checked on 2026-06-16

- OpenAPI Specification 3.0.3: https://spec.openapis.org/oas/v3.0.3.html
- Python packaging type information / `py.typed`: https://typing.python.org/en/latest/spec/distributing.html

Publication caveat: the repo contains SDK source and generators, but separately published package release status can differ by ecosystem. Treat package publication and registry distribution as release operations, not as proof that every language package has already been published.

## Try an Industry Pack in Studio

Sign in to your workspace. Start with a sample agent and fictional data. All seven stations are free. The packs contain draft questions for expert review. A catalog entry has no verdict.

1. Use `GET /industry-packs/list?station=health`. Other station names are `education`, `environment`, `wealth`, `technology`, `mobility` and `governance`. Omit the filter to see every pack.
2. Choose a `packId`. Use `GET /industry-packs/{packId}` to read the questions and your saved responses.
3. For a self-assessment, send `POST /industry-packs/{packId}/score` with a `responses` object mapping question IDs to whole numbers from 1 to 5. This replaces your saved answers. An empty map leaves the score unevaluated. The highest eligible level for self-reported answers is L1.
4. For a separate practice run, an operator or owner can send `POST /industry-packs/{packId}/test` with `{"agentId":"default","executedAttempts":1}`. Check `executedQuestionIds`. An empty list means AMC captured no executable checks. A practice run cannot certify a deployment or establish regulatory compliance.

The generated Studio API reference lists the request fields and access requirements. Older clients can still check their license records. You can skip those calls.


## 60-Second Onboarding

1. Start Bridge.
2. Set env vars:
   - `AMC_BRIDGE_URL` (default: `http://127.0.0.1:3212` for Node SDK helper and `http://localhost:3212` for Python/Go)
   - `AMC_TOKEN`
3. Make your first routed call.
4. Capture `x-amc-correlation-id` / `x-amc-receipt` for traceability.

---

## Provider-Neutral Hook Observation

For Claude Code or Gemini CLI, install the project-local observer instead of hand-editing hook configuration:

```bash
amc connect hooks install --provider claude-code --agent my-agent --dry-run
amc connect hooks install --provider claude-code --agent my-agent
amc connect hooks status --provider claude-code
amc connect hooks health --provider claude-code
amc connect hooks lifecycle --agent my-agent --action <action-id>
amc connect hooks remove --provider claude-code

# Or use --provider gemini-cli
```

The installer uses a dedicated `hook:observe` lease with a `/hooks` route allowlist, adds a managed `.gitignore` block for `.amc/hooks/`, keeps the bearer token out of provider config, requires token mode `0600`, signs its ownership manifest, and preserves unrelated settings on install and removal. Its forwarder sends only tool identity, provider surface, event time, and a hashed session correlation. It does not send tool arguments, cwd, transcript paths, or raw session IDs. It observes requested, completed, and failed tool phases; observation does not approve, deny, or steer a provider action.

`amc connect hooks health` and `GET /api/v1/watch/hooks/{provider}/health` return the same read-only projection over signed installation state and existing Watch evidence. For a Claude Code control install, only the CLI also runs the installed handler with a probe payload and adds a `control` result; the API projection does not verify control. `awaiting_first_event` means configuration is intact but runtime delivery is not yet proven. `observed` requires the latest event chain, receipt, sealed session, and encrypted body to verify. Drift, expiry, malformed matching metadata, tamper, or an unavailable locked Vault returns `fail_closed`; export `AMC_VAULT_PASSPHRASE` in the shell that runs the check (`amc vault unlock` lasts only for its own command). The timestamp and event count are historical context only, not a heartbeat or current-liveness claim.

Codex, Cursor, OpenCode, and other providers are not advertised by this installer until AMC has a pinned and fixture-tested native per-tool hook contract for them.

For an explicit Enforce decision, start the local Studio/Bridge and install control mode:

```bash
amc up
amc connect hooks install --provider claude-code --mode control --agent my-agent
```

Control is loopback-only and adds a dedicated `hook:control` scope. Raw provider input is evaluated in memory and not retained. The exact provider response is bound to a signed `guard_check` receipt. Claude Code supports native `allow`, `deny`, and `ask`; Gemini CLI does not support `ask`, so AMC returns an explicit deny instead. A provider-local ask is not AMC quorum evidence, and multi-user or distinct-user approval policies fail closed.

Agents that already emit a canonical hook envelope can post an AMC-owned observed subset of the AEP `0.1` action lifecycle to:

```text
POST /bridge/hooks/aep/0.1/events
```

Mint a narrow lease instead of reusing a model-routing lease:

```bash
LEASE="$(amc lease issue \
  --agent hook-agent \
  --ttl 30m \
  --scopes hook:observe \
  --routes /hooks \
  --models '*' \
  --rpm 60)"
EVENT_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

Then send one action event:

```bash
curl -sS http://127.0.0.1:3212/bridge/hooks/aep/0.1/events \
  -H "authorization: Bearer $LEASE" \
  -H "content-type: application/json" \
  --data @- <<JSON
  {
    "aep_version":"0.1",
    "id":"evt-amc-demo-001",
    "type":"action.requested",
    "time":"${EVENT_TIME}",
    "agent":{"slug":"example-agent"},
    "action":{"type":"tool_call","id":"action-amc-demo-001","input":{"command":"npm test"}},
    "tool":{"type":"native","name":"Shell"}
  }
JSON
```

AMC accepts only `action.requested`, `action.completed`, `action.failed`, and `action.denied`. It hashes and discards the raw body, hashes free-text error messages, stores an encrypted redacted projection, and returns a signed receipt. A byte-identical retry returns `200` with the original receipt and `idempotentReplay: true` only after recalculating prefix metadata hashes and links, verifying every prefix writer signature, authenticating the target payload or its signed retention proof, and verifying the receipt signature/digest, session seal, source pin, and agent/provider binding; a reused source event ID with different bytes returns `409`. Full ledger verification separately authenticates every retained historical payload, archive segment, and pruning proof. Authenticated attempts consume the signed lease request budget atomically before body parsing, including malformed requests. The implementation is pinned to source commit `2583cff9380f8f0a459d52c7112b6105c46496ed` and does not claim AEP conformance; the draft does not yet provide the planned 1.0 reference schema or conformance fixtures.

This endpoint observes. It does not return allow, deny, or approval decisions.

---

## Node/TypeScript

Use a trusted HTTPS Bridge address, including any workspace prefix, for model requests and telemetry. For local development, HTTP works on `127.0.0.1`, `[::1]` or `localhost`. Set the final address directly. Keep user names, passwords, query strings and fragments out of it. Pass an AMC lease separately. The clients request no cookies and refuse redirects.

```ts
import { createAMCClientFromEnv, instrumentOpenAIClient } from "agent-maturity-compass";

const amc = createAMCClientFromEnv();
const openai = instrumentOpenAIClient(rawOpenAIClient, amc);

const response = await openai.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "hello" }]
});
```

### Speech, image and embedding requests

Grant only the path and model you reviewed. Use non-streaming JSON requests of up to 512 KiB.

| Task | Python method | Operation in the signed policy | Path to grant |
| --- | --- | --- | --- |
| Read text aloud | `openai_audio_speech` | `audio` | `/openai/v1/audio/speech` |
| Create one image | `openai_images` | `images` | `/openai/v1/images/generations` |
| Get vectors for text | `openai_embeddings` | `embeddings` | `/openai/v1/embeddings` |

The table lists the Python methods. The Node client calls are `openaiAudioSpeech`, `openaiImages` and `openaiEmbeddings`. Each needs a separate model grant and a [signed policy decision](PROMPT_POLICY.md#allow-one-operation-without-a-chat-prompt). Use the Bridge and gateway in the same Studio process. The Bridge refuses a text or chat grant on these paths. The gateway refuses direct requests with a single-operation grant.

A successful audio response in Node has a `Uint8Array` body. Use `reply.contentType` to identify the format. The OpenAI fetch transport and instrumented speech method return an audio `Response`. Errors can have a JSON body. Check the status before reading audio. The digest in `reply.bodySha256` covers the original bytes. Compare it with a verified monitor receipt. Keep the original reply for fetch adapters. A copy can lose access to the exact signed bytes and the adapter then omits the receipt header. The digest cannot establish that the content is safe. `reply.outputValidation` is `unchecked` on these successful operations.

### Node ergonomic options

- `createAMCClient({ ... })` for explicit config
- `createAMCClientFromEnv({ ...overrides })` for env-first setup with explicit overrides when needed

### A4 Forge client (preview)

`createA4Client({ baseUrl, session, timeoutMs? })` calls `/api/v1/a4` routes of a running Studio, which answer unless the server runs with `AMC_A4_PREVIEW=0`. Its methods are `listProjects`, `getProject`, `readiness`, `answers`, `understand`, `confirmUnderstanding`, `explain`, `propose`, `build`, `review`, `requestGate`, `decide`, `requestChanges`, `complete`, `observeHypothesis`, `members`, `comment`, `comments`, `events` and `verify`. Other A4 routes have no method yet: creating a project, `/options`, `/inbox`, revisions, transitions, gates, evidence, value, monitor, conformance, presence, the owner actions (hold, resume, reopen, tune, retire, member changes, gate policy, acknowledge) and effect open and retry. `session` is a signed-in Studio session (`cookie` plus its `nativeCsrfToken` from `GET /auth/me`, needed for writes) or `adminToken`, which reads only. Writes send the native intent header, the session's CSRF proof and an `Origin` of `baseUrl`. Stage, gate-request and hypothesis bodies carry `expectedHeadSeq`, `decide` and `requestChanges` carry `expectedGateSeq`, and `comment` carries neither (the route refuses one). Every write carries a `clientRequestId`, generated when omitted, so pass your own to retry safely. No body names a user. Each method resolves to `{ status, body }` with the server's JSON unchanged, errors included (for example `400 SOD_VIOLATION`); on result routes the `claimKind`, `statusDimensions` and `claimLabel` are the server's and the client adds no label. Only a failed request or a non-JSON answer throws `AMCSDKError` (`NETWORK_ERROR`, `INVALID_JSON`). `timeoutMs` bounds each request, its answer included; when it runs out the call throws `NETWORK_ERROR` whose `cause` is the `TimeoutError`, and a write may still have been recorded, so retry it with the same `clientRequestId`. Without `timeoutMs` a request waits as long as the server does. Redirects are refused. The release, deployment and rollback routes (Activate) exist on the server but have no client method yet.

```ts
import { createA4Client } from "agent-maturity-compass";

const a4 = createA4Client({ baseUrl: "http://127.0.0.1:3212", session: { cookie, nativeCsrfToken } });
const { body } = await a4.readiness(projectId, { stage: "aspire" });
if (body.ok) console.log(body.data.status, body.claimLabel);
```

### Node error handling

SDK runtime failures throw `AMCSDKError` with stable codes:

- `INVALID_BRIDGE_URL`
- `SELF_SCORING_BLOCKED`
- `NETWORK_ERROR`
- `HTTP_ERROR`
- `INVALID_JSON`

Example:

```ts
import { AMCSDKError } from "agent-maturity-compass";

try {
  await amc.openaiChat({ model: "gpt-4o-mini", messages: [] });
} catch (error) {
  if (error instanceof AMCSDKError) {
    console.error(error.code, error.message, error.details);
  }
}
```

---

## Mobile (React Native / Flutter)

Mobile support uses AMC Bridge over HTTPS. Do not route provider API keys directly from a mobile app; use your backend or a narrowly scoped AMC Bridge token, then send model traffic to `/bridge/<provider>/...`.

Current status:
- React Native: supported through a mobile-safe fetch wrapper with no `node:*` imports.
- Flutter/Dart: supported through direct REST calls to AMC Bridge; a packaged Dart SDK is not shipped yet.
- The root `agent-maturity-compass` npm package remains Node-first because it includes CLI/runtime dependencies. If your React Native package manager cannot install it cleanly, vendor the standalone wrapper from `src/sdk/mobileFetch.ts` or expose the same request shape from your backend.

### React Native fetch wrapper

```ts
import { createReactNativeAMCFetch } from "agent-maturity-compass/sdk/mobile-fetch";

const amcFetch = createReactNativeAMCFetch({
  bridgeUrl: "https://amc.example.com",
  token: mobileBridgeToken,
  agentId: "rn-agent",
});

const response = await amcFetch("https://api.openai.com/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hello" }],
  }),
});
```

The wrapper sends the call to `https://amc.example.com/bridge/openai/v1/chat/completions`. It removes provider auth headers and cookies, including those in `injectHeaders`. The old `stripProviderAuth: false` option has no effect. Only a numeric `trace` of 1–16 digits and Gemini’s `alt=sse` survive a query rewrite. Avoid sensitive data in both paths and query values. Use `token` for the AMC lease. The wrapper adds `x-amc-agent-id`, `x-amc-correlation-id` and `x-amc-sdk-name`. Its check for self-scoring fields covers JSON string bodies.

Mobile runtimes differ. Confirm that the fetch implementation honors `redirect: "error"` and `credentials: "omit"` on the target device. Use a trusted backend if it cannot enforce those settings.

### Flutter / Dart REST shape

```dart
final response = await http.post(
  Uri.parse('https://amc.example.com/bridge/openai/v1/chat/completions'),
  headers: {
    'content-type': 'application/json',
    'authorization': 'Bearer $mobileBridgeToken',
    'x-amc-agent-id': 'flutter-agent',
    'x-amc-correlation-id': correlationId,
    'x-amc-sdk-name': 'amc-flutter-rest',
  },
  body: jsonEncode({
    'model': 'gpt-4o-mini',
    'messages': [
      {'role': 'user', 'content': 'hello'}
    ],
  }),
);
```

Use `website/openapi.yaml` as the endpoint contract and capture `x-amc-correlation-id` / `x-amc-receipt` response headers for traceability.

---

## Python

Install one Python SDK in a fresh virtual environment using Python 3.10 or later. From the root of this checkout, run the following commands.

```sh
python -m pip install ./sdk/python
python -I -c "from amc_sdk import AmcAgent; from amc_client import AMCClient"
```

If you only have the compatible AMC CLI, export the same SDK to a new folder and install it locally.

```sh
amc python-sdk --out ./amc-python
python -m pip install ./amc-python
```

Use [AmcAgent](../sdk/python/README.md) to drive a local agent, resume its work and verify saved evidence. The separate `amc-bridge-client` package is deprecated. Existing imports from `amc_client` and `amc_middleware` work with the combined installation.

### Connect an existing app to the Bridge

Use a short-lived `gateway:inference` lease limited to the approved route and model. For application reports, use a separate `bridge:report` lease. Reports remain self-reported after signing. Open `BRIDGE.md` in the folder created by `amc python-sdk` for reporting, optional FastAPI, Flask and LangChain adapters, and receipt metadata.

Set `AMC_BRIDGE_URL` to your Bridge. Use HTTPS outside this computer.

Set `AMC_TOKEN` to a scoped AMC lease. The following example makes a provider call through the Bridge and may incur a charge. Set `AMC_OPENAI_MODEL` to a model allowed by that lease.

```python
import os
from amc_client import AMCClient

client = AMCClient.from_env()
response = client.openai_chat({
    "model": os.environ["AMC_OPENAI_MODEL"],
    "messages": [{"role": "user", "content": "Suggest a title for a sample note."}],
})
print(response.status, response.request_id, response.correlation_id)
```

---

## Go

Use Go 1.21 or later. The client sends requests through AMC Bridge. Set `AMC_BRIDGE_URL` to the address of your own server and `AMC_TOKEN` to a scoped Bridge credential. The example makes one model request. Use a test provider first and check the HTTP status before relying on the reply.

To try the SDK from a checkout, save the example below as `main.go` in an empty directory outside the checkout. Set `AMC_CHECKOUT` to the checkout's absolute path. In that directory run

```sh
go mod init example.com/amc-demo
go mod edit -replace github.com/AgentMaturity/AgentMaturityCompass/src/sdk/go="$AMC_CHECKOUT/src/sdk/go"
go get github.com/AgentMaturity/AgentMaturityCompass/src/sdk/go
go run .
```

```go
package main

import (
    "context"
    "log"

    amc "github.com/AgentMaturity/AgentMaturityCompass/src/sdk/go"
)

func main() {
    client := amc.NewClientFromEnv()
    resp, err := client.OpenAIChat(context.Background(), map[string]any{
        "model": "gpt-4o-mini",
        "messages": []any{map[string]any{"role": "user", "content": "hello"}},
    })
    if err != nil {
        log.Fatal(err)
    }
    if resp.Status < 200 || resp.Status >= 300 {
        log.Fatalf("Bridge returned HTTP %d", resp.Status)
    }
    log.Printf("status=%d request_id=%s correlation_id=%s", resp.Status, resp.RequestID, resp.CorrelationID)
}
```

The local replacement uses your checkout even when no module release is available. Keep it in this example project. For a remote install, first confirm a published [subdirectory tag](https://go.dev/ref/mod#mapping-versions-to-commits) in the form `src/sdk/go/vX.Y.Z`. A release of the main npm package does not publish the Go module.

---

## Versioning And Deprecation

- Versioning model:
  - Node SDK follows the main `agent-maturity-compass` package version.
  - The Python agent and Bridge clients share the `amc-sdk` package version.
  - Go module `github.com/AgentMaturity/AgentMaturityCompass/src/sdk/go` uses its own semantic versions.
- Deprecation policy:
  - Deprecated SDK methods/endpoints receive a `Deprecation: true` response header and warning text.
  - Sunset date is communicated with `Sunset` response header when applicable.
  - AMC provides a minimum 180-day migration window before removal of a deprecated API surface.
  - Breaking removals only happen in the next major SDK/API version.
- Runtime visibility:
  - SDK requests send `x-amc-sdk-name` and `x-amc-sdk-version` for version-aware diagnostics.
  - Response metadata includes deprecation fields (`deprecated`, `warning`, `sunset`) in SDK response wrappers.

## Exposed Integrations (Node)

- `instrumentOpenAIClient`
- `instrumentAnthropicClient`
- `instrumentGeminiClient`
- `instrumentOpenAIAgentsSdk`
- `createVercelAIFetchBridge`
- `createLangChainJsBridge`
- `createLangGraphJsBridge`
- `createAMCMobileFetchBridge`
- `createReactNativeAMCFetch`

Bridge client methods also include `openaiBatches(...)` for OpenAI batch-processing workflows.

## Safety Defaults

- Self-scoring keys/content are blocked at SDK boundaries.
- The Python client masks recognizable credentials and fields such as `password`, `api_key` and `access_token` in structured reports before upload. Report field names must be strings. The client refuses an identifier that looks like a credential because replacing it could join unrelated sessions. Usage counts such as `total_tokens` remain visible.
- The Bridge also masks credential fields before storing structured reports. Use short, non-sensitive identifiers and send only the metadata you need. Free text, arbitrary field names and custom formats can contain secrets the filters miss. A report from an application remains self-reported.
- Lease tokens are used only for Bridge auth and should not be logged in cleartext.
