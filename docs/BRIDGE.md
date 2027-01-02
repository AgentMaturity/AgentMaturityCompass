# AMC Bridge

Use Bridge when an application already sends requests in a supported provider format. Bridge checks an AMC lease, applies policy and sends approved requests through AMC Gateway. Confirm the model destination, data policy and cost before sending a real prompt. For a first run without code, use A4 Forge in Studio.

## Endpoints

- `GET /bridge/health`
- `POST /bridge/lease/verify`
- `POST /bridge/evidence`
- `POST /bridge/telemetry`
- `POST /bridge/hooks/aep/0.1/events`
- `POST /bridge/hooks/aep/0.1/correlation`
- `POST /bridge/hooks/codex/v1`
- `POST /bridge/hooks/session/v1`
- `POST /bridge/hooks/control/v1`
- `POST /bridge/hooks/acs/v0.1`
- `POST /bridge/openai/v1/chat/completions`
- `POST /bridge/openai/v1/batches`
- `POST /bridge/openai/v1/responses`
- `POST /bridge/openai/v1/embeddings`
- `POST /bridge/openai/v1/images/generations`
- `POST /bridge/openai/v1/audio/speech`
- `POST /bridge/anthropic/v1/messages`
- `POST /bridge/gemini/v1beta/models/:model:generateContent`
- `POST /bridge/openrouter/v1/chat/completions`
- `POST /bridge/xai/v1/chat/completions`
- `POST /bridge/local/v1/chat/completions`

In host mode, the same routes are available under `/w/:workspaceId/bridge/*`.

For speech, images and embeddings, enable only the [operations you reviewed](./PROMPT_POLICY.md#allow-one-operation-without-a-chat-prompt). Use a fresh [single-operation grant](./LEASES.md#give-an-application-one-speech-image-or-embedding-operation) with the Bridge and gateway running in one Studio process. Direct gateway requests with this grant are refused. Check for separate gateway credentials that could allow broader access.

Bridge is an integration interface. Each listener and workspace can impose additional access checks.
See [API_SURFACES.md](./API_SURFACES.md) for the boundary and deprecation mapping.

## Trust and Anti-Cheat

- `GET /bridge/health` reports liveness without calling a model. `POST /bridge/lease/verify` inspects the `gateway:llm` token in the JSON body, for example `{"token":"<lease>"}`. A header cannot substitute for it. Keep this token private and use a trusted local listener or an encrypted connection. Success confirms the credential at that instant. Each model request still needs its own route, model and policy checks.
- For model calls, send an AMC lease as `x-amc-lease` or `Authorization: Bearer <lease>`. Use a separate `bridge:report` lease for evidence and telemetry. A legacy `gateway:llm` lease with the wildcard model `*` can also submit reports. Reports describe what the application said happened. They provide no independent proof that a process ran.
- Observation hooks need `hook:observe`. Control and ACS hooks need `hook:control`. Match the allowed hook route and use a local connection. The Codex, session, control and ACS endpoints require loopback. Use `x-amc-hook-provider: codex` for a Codex report on the session endpoint. The default is `claude-code`. AMC refuses unknown session providers. The control endpoint requires a provider header naming `claude-code`, `gemini-cli`, `pi` or `dsh`.
- Workspace is taken from lease claim. In host mode, a request under `/w/:workspaceId/` carrying a lease that verifies
  under another workspace is refused and audited in the requested workspace; a lease naming another workspace that does
  not verify there is refused without a ledger row. A provider call that reaches the bridge itself with a missing or
  invalid lease is refused and recorded in the ledger.
- A `session_id` (`/bridge/evidence`) or `sessionId` (`/bridge/telemetry`) beginning `a4-` is refused (400,
  `A4_SESSION_RESERVED`): that namespace witnesses A4 Forge transitions, and the ledger accepts no writer there but the
  A4 store.
- Configure the provider and model allowlists and sign both settings files before deployment.
- Bridge writes `llm_request` + `llm_response` evidence with receipts and hashes.
- Leased session hooks record [who the lease names](AGENT_IDENTITY.md#who-started-a-run) alongside the provider's self-reported account.
- Keep secrets out of prompts and reports. Inspect the redaction policy, evidence and surrounding server logs before using sensitive data.

## Provider Coverage

Bridge supports OpenAI, Anthropic, Gemini, xAI Grok, OpenRouter, and local OpenAI-compatible routes.

Provider/model allowlisting is owner-controlled via signed config:

- `.amc/bridge.yaml` (+ `.sig`)
- `.amc/model-taxonomy.yaml` (+ `.sig`)

Both files and their matching signatures are required for model requests through Bridge. AMC checks the signatures over the same bytes it reads to make a decision. Missing or invalid files stop the request. Restore the approved files and matching signatures together, then check the authorized models before retrying. The example model names shown before setup do not grant permission.

Bridge rechecks the owner’s model permissions after preparing a chat, before it passes the request to the gateway. For embeddings, images and speech, the gateway checks the Bridge permission again before sending the operation. Revoking permission cannot recall a request a provider has already received.

Unknown models/providers are denied by default and audited (`BRIDGE_MODEL_DENIED` / `BRIDGE_PROVIDER_DENIED`).
