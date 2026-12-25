# Leased Access Tokens

A lease is a signed, temporary permission. It lets another program use your AMC gateway without receiving your provider key. Anyone who has the token can use it within its limits. Keep it private.

## Give one agent temporary access

You can run an A4 example without issuing a lease yourself. Use this page when a program outside AMC needs to send messages.

1. As an owner, select the agent. Open your picture menu and choose **Settings**, then **The workspace** and **Leases**. On **Passes**, review the agent name. Check the revocation list signature. Stop if AMC cannot verify it.
2. Choose the message format your program uses. Check the server address that appears, including the port. A service using the OpenAI format can run on another company's server. Enter the exact model ID. A local server must be reachable from the gateway. The Mac preview's private model is separate.
3. Start with five minutes. **Request limits** starts at six calls and 8,192 tokens per minute. Choose **Review access**. Changing a field cancels the review. No model call has happened yet.
4. Check the agent, server, model, time and limits. Choose **Grant access to** followed by the agent name. Save the pass ID so you can end access. Use **Copy token** once and give it to the authorized program through a private secret store. **Clear token** removes it from this page. A copied value may remain on your clipboard.
5. To end access early, enter the ID under **End a pass early**. Check the ID before choosing **End this pass**. AMC checks revocation on the next call. A request already delivered to a provider can still finish. If Studio reports a missing audit receipt, access has ended. Check the signed revocation list and investigate the missing receipt.

Use Studio or the [owner API](SDK.md) for text access. Both require a destination review. The general lease command directs you to this review.

The form grants `gateway:text` for one exact model and path on the selected gateway route. It allows plain text messages. It excludes files, tools, streaming, extra model settings and self-reports.

You see the first server's origin. The grant also covers the route and full base address, including any private path. A gateway using a different address will reject it. A proxy at the approved address can forward your messages. Ask whoever runs that server how it handles them.

This permission applies to calls through AMC. Other actions by your program remain outside this check. Verify the reply before acting on it. AMC checks recent recorded usage before each call. A long reply or simultaneous calls can exceed the threshold. For a hard spending limit, set one at the provider as well.

## Connect a program to that grant

The gateway normally listens on `http://127.0.0.1:3210`. Check your workspace settings. Send a JSON `POST` with `Content-Type: application/json`, `x-amc-agent-id` set to the selected agent and `x-amc-lease` supplied privately by the program. Include only the path below. Do not put the token or options in a URL.

| Service | Path | Required JSON fields |
| --- | --- | --- |
| Local OpenAI-compatible server | `/local/v1/chat/completions` | `model` and `messages` |
| OpenAI API | `/openai/v1/chat/completions` | `model` and `messages` |
| Anthropic API | `/anthropic/v1/messages` | `model`, `messages` and `max_tokens` |
| Gemini API | `/gemini/v1beta/models/{model}:generateContent` | `contents` with text parts. The path names the model. |

For a server with a model called `example-local-model`, this is a complete local request body.

```json
{"model":"example-local-model","messages":[{"role":"user","content":"Write a welcome note for a fictional library."}]}
```

Use this permission for small text requests up to 512 KiB of UTF-8 JSON. The gateway checks the allowed fields for each provider. It supplies upstream headers itself. Clients that add provider tools or other request options need a separate review. The `gateway:inference` permission used by [model-only adapters](ADAPTERS.md) allows additional provider options on a single model and path. It excludes AMC tools. The older `gateway:llm` permission can allow multiple paths or models.

## Give an application one speech, image or embedding operation

An owner first reviews the [signed operation policy](PROMPT_POLICY.md#allow-one-operation-without-a-chat-prompt). A separate, short-lived `gateway:inference` grant is required for each exact path and model in the [operation table](SDK.md#speech-image-and-embedding-requests). For example, an owner using the Studio API can submit this body to `POST /agents/default/lease` after replacing the example model ID.

```json
{
  "ttl": "5m",
  "scopes": "gateway:inference",
  "routes": "/openai/v1/audio/speech",
  "models": "reviewed-speech-model",
  "rpm": 3,
  "tpm": 4096
}
```

Store the returned lease in a secret manager. Keep the lease ID separately for revocation. The signed `inferenceOperation` field distinguishes this grant from earlier tokens. Send a bounded JSON POST to the Bridge. The gateway accepts the grant only with a one-use check from the Bridge in the same Studio process. For a custom gateway URL, use the local listener’s literal IP address and port. It excludes streams, tools, reports and every other route. These grants do not bind a reviewed destination digest. Check the gateway configuration and provider before use. A broader `gateway:llm` credential allows other requests, so restrict which applications can obtain one.

## Token Format

`<base64url(payload)>.<base64url(signature)>`

Payload fields include:
- `leaseId`, `issuedTs`, `expiresTs`
- `agentId`
- `principal`, only on a lease issued for a user: that user's ID
- `scopes` (for example `gateway:llm`, `toolhub:intent`, `hook:observe`)
- `routeAllowlist`, `modelAllowlist`
- `maxRequestsPerMinute`, `maxTokensPerMinute`, `maxCostUsdPerDay`
- `nonce`

Signed with Studio lease signing key (Ed25519, vault-backed).

## Leases issued for a user

Some leases name the user they were issued for. Chats and runs that use tools, scheduled workflows, the A4 connect step and the A4 release and deployment steps ask AMC for one. AMC names the signed-in user; for a run started in the terminal it names the user whose username is the name of the computer account. It names a user only when that user is active in the workspace's signed user list.

Such a lease ends with its user. On every use AMC reads the signed user list and checks its signature. It refuses the lease when the user is not active, or when the list does not verify. This holds for the gateway, the proxy, the Bridge, hooks, tools, the wire and the workspace router. `amc lease verify` gives the same answer. A change of role does not end the lease.

`amc lease issue`, the Leases form in Studio and pairing codes make leases that name no one. Switching a user off does not end those. Revoke each one by its lease ID.

An A4 release holds a lease that names the owner who ran the step. The release and deployment steps are the only ones that issue it, so a finished release gets no second lease. Before you switch that owner off, have another active owner make a new release.

## Commands

```bash
amc lease issue --agent <id> --ttl 60m --scopes gateway:llm,toolhub:intent --routes /openai --models "gpt-*" --rpm 60 --tpm 200000
amc lease issue --agent hook-agent --ttl 30m --scopes hook:observe --routes /hooks --models "*" --rpm 60
amc lease verify <token>
amc lease revoke --lease-id <leaseId> --reason <reason> [--token <lease>]
amc lease resign-revocations --expect-digest <sha256>
```

Since P1-08 revocations are one signed, sequenced file:
- `.amc/studio/leases/revocations.signed.json` (an `amc.revocation-list`, listId `leases:<workspaceId>`; see `docs/KEY_LIFECYCLE.md`)

Its signature (revocation-list purpose) covers the whole list, including a strictly increasing `sequence` and the
previous list's digest. Each write is also appended to the workspace transparency log and recorded in this machine's
high-water file (`<AMC home>/state/high-water.json`). Every consumer refuses every lease when the list is older than an
accepted sequence (`ROLLBACK_DETECTED`), differs from the accepted list at the same sequence (`FORK_DETECTED`), or is
missing after a list was anchored: restoring an old copy or deleting the store never un-revokes a lease, and the next
revoke cannot make such a rollback permanent.

Upgrading from 1.x: a workspace with `revocations.json` and `revocations.json.sig` keeps working until the first write.
That write signs the pair's content as sequence 1 with `previousSha256` set to the old list's digest, replaces the old
signature with a tombstone and removes the old list, so a 1.x binary that reads the workspace afterwards finds a
signature without its list and refuses every lease instead of reading an empty store. A 1.x pair restored beside the new
file is ignored for every decision and named in the reason of the store's signature check
(`verifyLeaseRevocationsSignature`). A half pair (the
list or the signature missing) with no new file refuses every lease. Downgrading is unsupported.

Ordinary `amc lease revoke` authenticates the exact existing list before appending an ID. A tampered, unsigned,
malformed, rolled-back or partially missing store is refused without rewriting its evidence; revoking another lease is
not a repair. `revokeLease` takes an optional `expiresTs` from the verified lease payload, and `amc lease revoke --token`
passes the lease's own signed expiry; the next write prunes rows whose lease expired more than five minutes ago, so the
list stays below its 64 MiB cap. Rows without an expiry are kept.

Store files are reached only through real directories below the workspace, without following a symbolic link, and must
be regular files with one link (at most 64 MiB for a list). A symlink, FIFO, device, hard link or oversized file in their
place is an unverifiable store: every lease is refused, and no reader blocks on it.

`amc lease resign-revocations --expect-digest <sha256>` is the deliberate repair. It signs only the reviewed bytes and,
under the revocations lock, refuses when the digest differs, the list is missing, or it fails the revocation schema.
For the signed file it re-signs, as the next sequence, only the content the transparency log last anchored: it can mend a
broken signature (for example after a key rotation dropped the old key) but never un-revoke. For a 1.x list it signs the
reviewed content as sequence 1, and only while nothing was anchored. If only an older copy survives, every lease stays
refused; restore the newest list.

The first-store bootstrap (`amc lease issue`, managed hooks, the demo) publishes an empty sequence 1, only while no store
file exists when checked under the lock, and never once a list was anchored.

How a list is published (revoke, resign and bootstrap share one path, serialized by one lock):

1. The next list is signed, and the signature is verified against the revocation-list key history (the auditor key history before the workspace migrated) before anything is written.
   A locked vault, `AMC_NO_SIGN=1` or a key that does not match the history refuses here.
2. The signed list is staged as `revocations.signed.json.pending`, appended to the transparency log, then written in
   place with its anchor and recorded in the high-water file; the stage is removed.
3. A crash after the log entry rolls forward on the next read or write; a crash before it discards the stage.

## Enforcement

- Gateway requires `x-amc-lease` for agent-attributed traffic.
- Proxy requires lease for CONNECT.
- ToolHub requires lease for intent/execute endpoints.
- Provider-neutral Bridge hooks require `hook:observe`, an allowed `/hooks` route, and the lease request budget. Budget consumption is a cross-connection SQLite transaction performed before body parsing, so concurrent and malformed authenticated attempts count and fail closed if quota storage is unavailable.
- Denials generate audit events such as:
  - `LEASE_INVALID_OR_MISSING`
  - `LEASE_AGENT_MISMATCH`
  - `LEASE_SCOPE_DENIED`
  - `LEASE_ROUTE_DENIED`
  - `LEASE_MODEL_DENIED`
  - `LEASE_RATE_LIMITED`
- A lease that AMC signed and refuses anywhere else leaves a `LEASE_REFUSED` row in the ledger of the workspace that signed it. This covers Studio's tool and agent routes, the Bridge's hook and report routes, the wire and the workspace router. The row names the agent, the lease ID, the path and the reason. One lease writes at most ten such rows a minute. When that minute is over, or when AMC closes, one more row counts the others. A token that the workspace did not sign leaves no such row.
