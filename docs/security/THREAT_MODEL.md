# AMC threat model, channel map and failure policy

**Reviewed source** • `e6e4a4c67057e0c4e7e87299f8c6067f0238449a` • 14 December 2026 UTC. This is a local engineering review. Platform qualification, deployment configuration and independent review are separate. The release check requires a reviewed ancestor and a review date within 30 UTC calendar days of release. Run `node scripts/check-threat-model.mjs --release` from a full Git checkout. Review the implementation and tests before changing either field. See [incident response](../INCIDENT_RESPONSE_READINESS.md#four-containment-playbooks) for the recovery checks.

This document replaces the February 2026 threat model, which is kept at [`docs/archive/THREAT_MODEL-2026-02.md`](../archive/THREAT_MODEL-2026-02.md). AMC claims enforcement only at a boundary it controls. Every path by which an agent, a tool or an attacker can cause an effect or change evidence is listed below as a channel, with its enforcement point, its evidence and its known gaps.

The channel table and failure policy have a [machine-readable map](channel-map.json) and [schema](channel-map.schema.json). `npm run check:threat-model` checks the review date, owner identifiers, paths and symbol references. These checks establish traceability. Behavioral tests supply the evidence about enforcement.

## How to read the status column

- `enforced`: code at the named point refuses the effect in the default composition. Opt-outs and known paths around it are listed as bypasses, and enforcement holds only at that point.
- `observed`: the effect is recorded but not refused.
- `advisory`: the control depends on a trusted operator or on a caller choosing to use it.
- `none`: nothing at this point refuses or records the effect.

A signature on a row proves who wrote the row and that it has not changed since, not that its content is true. Missing evidence means "not evaluated".

## Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Signing keys and the vault | `.amc/keys`, `src/crypto/keys.ts`, `src/vault/vault.ts` | Whoever holds them can sign evidence, policies and approvals as the workspace. |
| Evidence ledger and session store | `.amc/evidence.sqlite` (`src/ledger/ledger.ts`, `src/ledger/ledgerVerification.ts`), the JSONL session store (`src/persistence/jsonl/`) | Every score, gate and report reads them. Tampering or loss changes results. |
| Signed policies | `.amc/tools.yaml`, the runtime firewall policy, budgets, `.amc/action-policy.yaml`, `amc.config.yaml` | They decide what the tool pipeline allows. |
| Approvals and leases | `src/approvals/approvalEngine.ts`, `src/leases/` | They authorize effects that policy holds for a human. |
| Provider and MCP credentials | `src/credentials/`, MCP server env and header references | Disclosure lets an attacker spend money or act as the operator on other systems. |
| Protected data in prompts, tool output and spill | model context, tool results, `src/session/spill/` | PHI, PII and customer data can leave through providers, logs, exports or tools. |
| Customer systems | reached through tools, MCP servers and adapters | The effects AMC exists to govern happen here. |
| Trust lists | pinned issuer keys (P0-09) | They decide whose signatures verifiers accept. |
| Release artifacts | the npm package, container images, the Helm chart | A tampered artifact compromises every installation. |

## Actors

| Actor | Capability assumed |
| --- | --- |
| Malicious content | Prompt injection through files, web pages, tool results, MCP results and imports. It controls text the model reads, not code. |
| Compromised tool or MCP server | Returns hostile results; an MCP stdio server also runs as a local process with the user's rights. |
| Insider operator | Holds the vault passphrase and local file access, so can sign as the workspace and edit any local store. |
| Malicious extension | Code the operator installed that runs inside AMC's extension runtime. |
| Network attacker | On the path to providers or MCP HTTP servers; can observe or alter unprotected traffic. |
| The model itself | Acts outside its instructions: calls tools it should not, or reports work it did not do. |
| Co-tenant on a shared host | Another user or process on the same machine that can read world-readable files or reach local ports. |

## Channel table

Statuses follow the rule above. Owners are plan keys that own the open gaps; a control that a landed plan issue established is named in the gaps column.

| Id | Channel | Enforcement points (file, symbol) | Evidence | Status | Gaps and owners |
| --- | --- | --- | --- | --- | --- |
| `tool-pipeline` | Tool pipeline | `src/tools/toolPipeline.ts` `ToolPipeline`, `askApproval`; guards composed in `src/agent/agentToolset.ts` `agentToolset`; `src/actions/authorize.ts` `bindAuthorization`, `recheckAuthorization`; `src/tools/toolEvidence.ts` `toolEvidenceFor`; `src/tools/guards/compiledPolicyGuard.ts` `compiledPolicyGuard`; `src/catalog/compiler/activate.ts` `loadActiveCompiledPolicy`; `src/policy/effectivePolicyReceipt.ts` `writeEffectivePolicyReceipt` | Tool evidence rows (audit, metric, stdout descriptor) carrying `authorizationId` and `authorizationDigest`; an `AUTHORIZATION_RECORD` row per authorized call; one `EFFECTIVE_POLICY` row and signed receipt per native session and guard set, cited in each record's `evidenceRefs` | enforced (in-process) | A completed external effect can outlive a failed receipt. Review it before retrying. Other limits include tenant and deployment ids unregistered; no active plan runs without compiled policy, recorded `no_compiled_policy`; compiled egress and deletion rules not enforced (P2-01); the kernel tool service writes no receipt |
| `native-shell` | Native shell | `src/sandbox/nativeShellGate.ts` `nativeShellReadiness`; `src/sandbox/nativeSandboxBinding.ts` `createNativeSandboxBash`; `src/sandbox/bwrapBackend.ts` `bwrapBackend`; `src/sandbox/seatbeltNativeShell.ts` `seatbeltNativeShell`; `src/tools/builtin/bashTool.ts` `bashTool` | `NATIVE_SHELL_CONFINEMENT` rows naming `boundary` and `network`; `NATIVE_SHELL_EGRESS` rows; an audit row before each opted-in unconfined command | enforced on Linux (Bubblewrap) and macOS (Seatbelt, P1-05); elsewhere the shell is absent, and on macOS without Seatbelt it is unconfined only with the operator's opt-in | macOS reads outside the deny-list stay open, five Mach services are reachable, and System V segments can be created empty (not attached); Linux shell egress relay (ADR-008, P1-05); escape suite in CI (P1-05); Windows runner (P2-14) |
| `fs-tools` | fs tools | `src/tools/builtin/fsTools.ts` `insideWorkspace`; `src/tools/builtin/readBeforeEdit.ts` `ReadBeforeEditLedger`; `src/toolhub/toolhubValidators.ts` `validateToolRequest` | Tool evidence rows; `fileChange` before and after SHA-256 on `fs.write` and `fs.edit` audit rows | enforced (in-process; literal edits landed in P0-05; the re-read before writing and `fileChange` in P1-36) | The shell and MCP servers reach the same files without these checks; diff redaction misses a secret split across lines (P1-36) |
| `network-egress` | Network egress | `src/tools/guards/policyGuards.ts` `networkEgressGuard` (NETWORK_EXTERNAL tools only); `src/enforce/egressAllowlist.ts` `decideEgress`, `resolveAndCheck`; `src/gateway/server.ts` `hostAllowed`, `createProxyServer`; `src/sandbox/egress/shellEgressProxy.ts` `startShellEgressProxy`; `src/tools/builtin/nativeToolBreadth/governedFetch.ts` `governedGet` (web tools, P1-43); `src/gateway/requestFieldGuard.ts` `prepareFieldGuard` (field guard, P1-24), `checkUpstreamEgress` (upstreams, P1-66) | Gateway `NETWORK_EGRESS_BLOCKED` rows for proxy refusals (requesting agent, reason and resolved addresses), `UNSAFE_PROVIDER_ROUTE` rows for refused upstreams (reason, resolved addresses, `upstreamId`, `agentId`) and proxy rows recording the resolved addresses (and the address a tunnel reached); `NATIVE_SHELL_EGRESS` rows for every shell proxy decision; `NATIVE_WEB_EGRESS` rows for every web tool egress decision | enforced for declared network tools, gateway traffic, proxied or to an upstream (`resolveAndCheck` for every connection or upstream request, then a connection pinned to a checked address, P1-66), the native shell (no network, or the signed allowlist proxy on macOS) and the native web tools (signed origins, then `decideEgress` with one resolution and a connection to the checked address) | Linux shell egress relay (ADR-008, P1-05); no workspace-wide egress allowlist shared by in-process tools (P2-13); `src/enforce/egressProxy.ts` is not a proxy (proposed follow-up) |
| `native-tool-breadth` | Native web and session tools | `src/agent/nativeToolCapabilities.ts` `NATIVE_BUILTIN_CAPABILITIES`; `src/tools/builtin/nativeToolBreadth/originPolicy.ts` `loadOriginPolicy`; `governedFetch.ts` `governedGet`, `labelUntrusted`; `nativeReceipt.ts` `receiptedBody`; `sessionListTool.ts` `readSessionList`; `src/tools/builtin/askUserTool.ts` `askUserTool` | One `NATIVE_WEB_FETCH`, `NATIVE_WEB_SEARCH`, `NATIVE_ASK_USER`, `NATIVE_TODO` or `NATIVE_PLAN` receipt (allow, deny or fail) per executed call; `NATIVE_WEB_EGRESS` rows; tool evidence rows for every call | enforced: registered (P1-43) and denied until a signed tools policy lists each tool | Profiles that enable them, an `ask_user` answerer and a search provider (P2-13); the todo and plan ledger check does not see deletion of the newest rows of an open session until the writer next appends |
| `mcp-stdio` | MCP stdio | `src/mcp/nativeMcpClient.ts` `mountNativeMcpServer` (catalog digest pin); `src/mcp/nativeMcpStdioLaunch.ts` `createNativeMcpStdioTransport` spawn (`NativeMcpStdioTransport` on POSIX, `StdioClientTransport` on Windows) | Tool evidence rows; mount refusals | enforced for calls; the server process is unconfined | Containment (proposed follow-up). 2026-07-28 negotiation landed in P1-39; the completed-call report was corrected in P0-13 |
| `mcp-http` | MCP HTTP | `src/mcp/nativeMcpHttpTransport.ts` `nativeMcpHttpEndpoint` (origin pin), `NativeMcpHttpTransport` (redirect refusal, stateless 2026-07-28 requests); `src/mcp/nativeMcpClient.ts` `negotiate` (version in the reviewed digest); `src/mcp/oauth/discovery.ts` `discoverNativeMcpAuthorizationServer` (issuer equality, S256); `src/mcp/oauth/authorize.ts` `validateNativeMcpAuthorizationResponse` (state, `iss`); `src/mcp/oauth/tokenStore.ts` `NativeMcpOAuthTokenStore` (grants keyed by issuer and resource) | Tool evidence rows; mount receipt (protocol, OAuth issuer) | enforced by origin pin; OAuth landed in P1-39 | A broken 2026-07-28 `tools/call` is reported as `TOOL_OUTCOME_UNKNOWN`, not replayed; the authorization-server issuer is not pinned in config (proposed follow-up); fixture tests owed (P1-39) |
| `provider-calls` | Provider calls | `src/llm/adapter/llmRuntime.ts` `reserveNativeModelBudget`; `src/llm/adapter/providerCapabilities.ts` `assertRequestCapabilities`; `src/llm/adapter/adapterRegistry.ts` `PinnedRoute` | Signed `request/header` and settlement rows | enforced before spend | Residency (P2-01) |
| `imports` | Imports | `src/ledger/trustTierValidation.ts` `assertTrustTierProvenance`; `src/importers/piSessionImport.ts`; `src/importers/dshSessionContract.ts`; `src/eval/evalImporters.ts`; `src/ingest/ingest.ts` `attestIngestSession` | Import receipts; imported rows are `SELF_REPORTED` unless a pinned third-party attestation binds them | enforced (tiers come from provenance since P0-18) | Original bytes not preserved, DSH v4 (P1-24) |
| `studio` | Studio API and UI | `src/studio/studioServer.ts` `authenticate`; `src/studio/nativeAdmission.ts` `nativeCsrfTokenForSession`, `nativeAllowedBrowserOrigins`, `isNativeStudioPath`, `assertNativeBrowserAdmission`; `src/a4/a4Identity.ts` `resolveA4Principal`; `src/a4/a4Router.ts` `a4PreviewEnabled`, `handleA4Route`. Trace admission uses `src/studio/otlpIngress.ts` `otlpIngress` and `src/watch/otlpReceiver.ts` `handleOtlpHttp` | Native task events and self-reported project trace receipts | enforced at HTTP | Claim-kind labels (P0-23); D-06 |
| `cli` | CLI | `src/cli/initPassphrase.ts` `generatedPassphraseForInit`, `src/vault/vaultCli.ts` `changeVaultPassphraseInteractive`, `src/residency/deletionGate.ts` `withDeletionGate` | Commands that write to the ledger leave entries there. | advisory at the machine account | Protect credential storage and recovery copies. P0-22 |
| `cli-bridge` | Studio command bridge | `src/studio/cliBridge.ts` `cliExecRefusal` and `cliBatchRefusal`, `src/studio/studioServer.ts` `isCliBridgePath`, `src/utils/providerKeys.ts` `bridgedCliChildEnv` | HTTP result and each command’s own records | enforced at Studio dispatch | Confirm effects separately. T-002, T-094, T-096 |
| `pack-registry` | Pack registry | `src/packs/packRegistry.ts` `PackRegistryServer` and `src/packs/packPublication.ts` `publishRequest` | Publication response, package metadata and hashes | enforced at publication | Rotate and scope publisher access. T-095 |
| `plugin-registry` | Plugin registry | `src/plugins/pluginRegistry.ts` `servePluginRegistry`, `src/registry/staticRegistry.ts` `resolveRegistryRequest` | Signed index and published files | enforced for file selection | Pin the publisher key separately. T-093 |
| `bench-registry` | Benchmark registry | `src/bench/benchRegistryServer.ts` `serveBenchRegistry`, `src/registry/staticRegistry.ts` `resolveRegistryRequest` | Signed benchmark index and published files | enforced for file selection | Review who can reach public artifacts. T-093 |
| `sdk-acp` | SDK and ACP | `src/acp/acpAgentServer.ts` `createAcpAgent` (`amc acp` defaults to `--tools none`); `src/sdk/nativeAgentClient.ts` `AMCNativeClient` | The same session spine | enforced through the same toolset | One execution API (P2-13) |
| `extensions` | Extensions | `src/extensions/nativeExtensionRuntime.ts` `loadNativeExtensions`; `src/plugins/nativeExecutableRunner.ts` `NativeExecutableRunner` (Bubblewrap only) | Extension load receipts | enforced; executables refused outside Linux | Installed acceptance (P0-31) |
| `managed-hooks` | Managed hooks | `src/adapters/managedHookLease.ts` `verifyManagedLease`; `src/bridge/hookControl.ts` `evaluateProviderHookControl`; `src/standards/acs/acsGuardianHttp.ts` `handleAcsGuardianHttp` (OWASP ACS, P2-19) | Hook control results | enforced at the hook | Security mutation batch (P0-30) |
| `notary` | Notary | `src/notary/notaryAuth.ts` `verifyNotaryRequestAuth` (HMAC over time, method, path and body hash); `src/notary/notaryServer.ts` `startNotaryServer`; `src/notary/notaryLog.ts` `appendNotaryLogEntry` | Notary log | enforced | P0-30; key providers (P2-08) |
| `helm-compose` | Helm and Compose | `deploy/helm/amc/templates/secret.yaml` `createSecret`, `deploy/compose/docker-compose.yml` `AMC_VAULT_PASSPHRASE_FILE`, `Dockerfile` `NODE_IMAGE` | Template validation and local deployment probes | advisory beyond render | Check deployed secrets and resolved image digests. P0-35, P0-37 |

## STRIDE per channel

Each block names the threat, the control today and the gap. "Not applicable" carries its reason.

### Tool pipeline

- Spoofing: a model or sub-call claims another agent's identity. Control: the pipeline takes `agentId` from the composed session and Code Mode sub-calls carry a parent token. Under a compiled plan whose `identity-binding` requires a lease (`L0-IDN-01`), a Studio native task's calls bind the lease Studio minted for that runtime alone (agent, task id, the pinned tools' action classes, at most one hour), verified per call by the pipeline's lease verifier and revoked at stop, after a resumed runtime claims the session, and at archive (P1-67). Under a plan that also requires a principal, CLI agent runs, schedule passes, SDK native sessions, ACP sessions with workspace tools and `openAgentSession`/`resumeAgentSession` each carry a run lease (P1-79): a session keeps the lease its caller passed (Studio's, for a native task) or mints one, for at most one hour, naming the active `users.yaml` user whose username is the OS account; when neither is possible it is refused `PRINCIPAL_UNRESOLVED` before any session row is written or a resumed session is recovered. A run that could spawn in-process children without a lease is refused (`LeasePrincipalRefused`) before its session opens. In-process delegated children (from `delegate`, `workflow` and schedule passes) reuse the parent's lease: the same token, root agent id, expiry and revocation, with each call's action classes narrowed to the child's delegation scope when it has one. A session without a verified lease is still denied by `identity-binding`. Gap: no workload identity or delegation chain (P2-25): a child has no lease of its own, so it acts as the parent run's human principal, its expiry is not clamped separately, and the lease records no delegation chain; out-of-process (foreign) children do not inherit the lease; the OS-account binding is local, so whoever runs as that account and can unlock the vault's lease key acts as that user; lease v1 cannot carry the signed-config digests (the authorization record binds them); since P1-08 the lease revocation list is one signed, sequenced file anchored in the workspace transparency log and this machine's high-water file, so deleting it or restoring an older copy refuses every lease instead of un-revoking; a same-user process that also rewrites the transparency log and AMC home can still roll it back on this machine, which public log anchoring (P1-26) closes.
- Tampering: a filter or guard launders a denial into an allow. Control: stage order is fixed (approval, then guards, then body, then filters) and filters rewrite output only. A compiled plan is enforced by the `compiled-policy` guard, which runs first, fails closed on any rule it does not implement and on any change to the active plan during the session, and loads the plan from a signed control journal verified whole, with the plan's own digest and signature checked in the same read (P1-12). Gap: other guard and policy files are trusted once loaded.
- Repudiation. In `src/tools/toolPipeline.ts` the first failed evidence write sets `recorderFailure`. Further calls through that pipeline stop. The external effect may already exist. Preserve the session and reconcile with the receiving system before retrying. See `tests/toolEvidenceRecording.test.ts`.
- Information disclosure: tool output carries secrets into the model or the ledger. Control: evidence rows hold an output hash, not the output; provider keys are scrubbed from the shell environment. Gap: no redaction of protected data before the model (P2-02).
- Denial of service: a call that never ends. Control: the turn's cancellation signal reaches the tool body; the shell and MCP calls have timeouts. Gap: no general per-call time limit in the pipeline.
- Elevation of privilege: an approval authorizes a different effect than the one reviewed. Control: approval is asked before guards and a guard denial is final; the approval binds the call's authorization intent, and the authorization record is rechecked after the guards and its approvals consumed before the body (P1-02). Gap: exceptions and break-glass are not part of the record (P2-24); a freeze incident that fails to parse or verify is ignored rather than reported.

### Native shell

- Spoofing: not applicable; the shell runs as the operator's user and claims no identity of its own.
- Tampering: a command writes outside the workspace. Control: Bubblewrap mounts only the writable roots on Linux; the Seatbelt profile allows writes only to the signed roots, a private TMPDIR and `/dev/null` on macOS; both refuse grants holding preexisting hard links, and Seatbelt denies creating hard links. Gap: an opted-in unconfined shell on macOS without Seatbelt can write anywhere the user can.
- Repudiation. Confinement and egress decisions have separate records. If evidence fails after dispatch, reconcile the command and its outputs before continuing.
- Information disclosure: a command reads keys or sends data out. Control: provider keys are stripped from the environment; on Linux only the workspace and runtime are mounted and sockets are denied; on macOS credential stores, `.amc` and `readDeny` are denied, and networking is denied except the signed allowlist proxy. Gap: on macOS other files stay readable; Mach lookups are limited to five system services (the temporary-directory helper, logging, notifications, user and group lookups); named POSIX shared memory, System V attachment and IOKit user clients are denied, though an empty System V segment can still be created; a host allowlist cannot stop domain fronting through a listed host.
- Denial of service: a fork bomb or runaway process. Control: timeouts, process-tree exit checks and an RLIMIT_NPROC cap of the user's charged count plus `maxProcesses` (P1-05; on macOS the count is measured from the kernel and the shell refuses to run if the kernel does not enforce the limit). Gap: no memory, CPU-time, file-size or open-file limits; RLIMIT_NPROC counts all of the user's charged processes.
- Elevation of privilege: escape from the sandbox. Control: Bubblewrap with a seccomp socket filter on Linux; Seatbelt on macOS, applied before the command starts and measured by an in-profile probe, which also denies opening apps, AppleEvents, launchd job creation, Mach lookups outside five system services, and signals to and inspection of processes outside the shell's group; the shell is absent elsewhere. Gap: `sandbox-exec` is deprecated and the escape suite does not run in CI yet (P1-05); no Windows runner (P2-14).

### fs tools

- Spoofing: not applicable; file tools act for the composed agent and do not authenticate a peer.
- Tampering: an edit escapes the workspace through `..` or a symlink. Control: `insideWorkspace` resolves paths inside the workspace; edits require a prior read (`ReadBeforeEditLedger`). Gap: the shell and MCP servers bypass these checks.
- Repudiation. Tool evidence records the decision. If the recorder fails, compare the resulting files with an independently retained snapshot.
- Information disclosure: reading secrets inside the workspace, such as `.amc/keys`. Control: `validateToolRequest` applies path patterns on the ToolHub, managed-hook and confined-shell paths; the native fs tools rely on `insideWorkspace`. Gap: whether native `fs.read` can read `.amc` was not re-verified in this review.
- Denial of service: very large reads or writes. Control: output byte accounting. Gap: no recorded size policy.
- Elevation of privilege: writing a signed policy file to widen the agent's rights. Control: policies are signature-checked when loaded, so an unsigned edit is refused. Gap: a holder of the vault passphrase can re-sign.

### Network egress

- Spoofing: a DNS or host-header trick makes a blocked host look allowed. Control: the gateway, the shell proxy and the native web tools share `decideEgress`; the gateway proxy (`resolveAndCheck`, for every connection), the shell proxy and the web tools resolve a listed name once per connection, refuse non-public addresses unless the IP literal is listed, refuse a name that does not resolve (in the gateway proxy, HTTP 502 and an `egress_unresolved` gateway row for the requesting agent, not an egress refusal), and connect only to a checked address, so a DNS change between the check and the socket cannot redirect it (P1-66 for the gateway); without `denyByDefault` the gateway still applies the address rule; the web tools refuse redirects. Once a route sets `refuseRequestFields`, the gateway resolves the guarded upstreams again for every request and every proxied connection, refuses any proxy target sharing a name, subdomain or address with a guarded upstream (and every host while a guarded upstream does not resolve), and decides each request's refused fields on the addresses its upstream check resolved (P1-24, P1-66). The gateway checks every request to an upstream the same way (`checkUpstreamEgress`, P1-66) and pins the connection to the checked addresses: the upstream's name passes by name, and its addresses meet the non-public rule unless `gateway.yaml` opts in with the IP literal written as the baseUrl host (no environment template), `allowNonPublicAddresses` (only while `gateway.yaml` is validly signed), or `allowLocalhost` (127.0.0.1 and ::1); a baseUrl expanded from an environment variable opts nothing in, because the configuration signature does not cover the variable. A refused upstream records `UNSAFE_PROVIDER_ROUTE` for the requesting agent; an upstream that does not resolve is a transport failure (HTTP 502, `request_error`), not an egress refusal. A loopback literal passes the check, but the diagnostic reports `UNSAFE_PROVIDER_ROUTE` for a 127.0.0.1, localhost or [::1] upstream without `allowLocalhost`. Gap: the gateway still runs on an unsigned or invalid `gateway.yaml` (recording `CONFIG_UNSIGNED`); `allowNonPublicAddresses` is ignored then, but the literal baseUrl host, `allowLocalhost` and IP literals in `proxy.allowlistHosts` are still honoured, so those opt-ins are only as trustworthy as that file.
- Tampering: an attacker alters traffic to a provider. Control: TLS to providers. Gap: none known at this boundary.
- Repudiation: egress with no record. Control: `NETWORK_EGRESS_BLOCKED` rows for gateway proxy refusals and `UNSAFE_PROVIDER_ROUTE` rows for refused upstreams; `NATIVE_SHELL_EGRESS` rows for every shell proxy decision; `NATIVE_WEB_EGRESS` rows before every web tool connection, where a decision that cannot be recorded is a refusal. Gap: allowed egress through an MCP server leaves no row.
- Information disclosure: exfiltration through a tool that opens its own socket. Control: `networkEgressGuard` for NETWORK_EXTERNAL tools; the native shell has no direct network. Gap: MCP stdio servers and extensions are not routed through a proxy.
- Denial of service: a tool floods an external host. Control: none specific. Gap: no egress rate policy.
- Elevation of privilege: an undeclared network tool. Control: tools declare an action class at registration. Gap: `checkEgressRequest` in `src/enforce/egressProxy.ts` looks like a control but enforces nothing (proposed follow-up).

### Native web and session tools

- Spoofing: an `ask_user` answer that no human gave. Control: the answer must verify against the workspace auditor key, which the agent process does not hold, and bind the question id, digest and session; a monitor-signed answer is refused. Gap: the signature identifies the key holder, not the human.
- Tampering: an older, validly signed `todo` or `plan` record is put back in place. Control: each write records the record's digest in the session ledger before the file is written, and each read compares the file with the latest receipt from the verified chain. Gap: deleting the newest rows of an open session as well is caught only when the session writer next appends.
- Repudiation. The native tools require a receipt before returning content. Private search also records the bound authorization before releasing a credential. Receipt failure leaves any dispatched network effect subject to review.
- Information disclosure: data sent out in a fetched URL. Control: granted origins only, no caller headers, URLs with credentials or secret-looking values refused, `decideEgress` before every connection. Gap: anything in the path or query to a granted origin.
- Denial of service: a large or slow response. Control: a byte cap counted as bytes arrive, a 20 s default timeout and at most 3 provider requests per search. Gap: none known.
- Elevation of privilege: fetched text steers the agent. Control: content reaches the model in a random fence labelled untrusted data, never instructions or evidence; receipts carry digests, not content; every effect still passes the guards. Gap: labelling reduces but does not remove prompt injection.

### MCP stdio

- Spoofing: a server presents a different catalog than the one reviewed. Control: `mountNativeMcpServer` refuses a catalog whose digest differs from the pinned one and re-checks it per call. Gap: none known for calls.
- Tampering: a server changes tool schemas after review. Control: per-tool schema pins and the catalog digest. Gap: none known for calls.
- Repudiation: a call without a record. Control: tool evidence rows. Gap: actions the server process takes on its own leave no row.
- Information disclosure: the server reads workspace files or environment secrets. Control: server secrets are scrubbed from results. Gap: the process runs with the user's rights, the workspace as cwd and the default environment (proposed follow-up).
- Denial of service: a hung server. Control: call timeouts (1 to 300,000 ms) and a 4 MiB buffer limit. Gap: none known.
- Elevation of privilege: the server acts outside any granted tool. Control: none; only calls are governed. Gap: containment (proposed follow-up).

### MCP HTTP

- Spoofing: a redirect or an endpoint change points AMC at another server. Control: `nativeMcpHttpEndpoint` requires a pinned HTTPS origin (loopback HTTP for development) and the transport refuses redirects. A downgrade forced by breaking the protocol probe changes the reviewed catalog digest, which covers the negotiated version, so the mount is refused. Gap: none known.
- Tampering: a network attacker alters results. Control: HTTPS. Gap: none known at this boundary.
- Repudiation. A broken `tools/call` response can leave `TOOL_OUTCOME_UNKNOWN`. Reconcile the remote result before retrying. A later evidence error also stops the affected pipeline.
- Information disclosure: credentials sent to the wrong origin. Control: URL credentials, queries and fragments are refused and requests are sent with `credentials: "omit"`. OAuth tokens go only in the `Authorization` header to the pinned endpoint, and only when the server's current protected-resource metadata names this endpoint and the issuer the grant is stored under. Gap: none known.
- Denial of service: a slow server. Control: timeouts and session-expiry refusal. Gap: none known.
- Elevation of privilege: a server steers OAuth to an authorization server of its choosing or widens scopes. Control: OAuth runs only from `mcp-catalog --authorize`, where the operator approves in the browser; issuer equality, S256 PKCE, `state`, `iss` and the resource indicator are checked; scope step-up is bounded to two rounds; runs never re-authorize. Gap: the issuer is not pinned in config (proposed follow-up).

### Provider calls

- Spoofing: a route resolves to a different adapter than configured. Control: `PinnedRoute` holds the adapter object, not its id. Gap: none known.
- Tampering: usage or cost figures are edited after the fact. Control: signed request and settlement rows; budget reservations are chained. Gap: none known.
- Repudiation: a model call with no record. Control: the signed `request/header` row precedes dispatch. Gap: none known.
- Information disclosure: protected data sent to a provider in a region it may not leave. Control: none at the route. Gap: residency (P2-01); `bridgeResidencyHook` is unused.
- Denial of service: spend exhaustion. Control: `reserveNativeModelBudget` refuses before dispatch when the budget or its ledger cannot be read; a ledger that fails verification is reported as `AMC_EVIDENCE_INTEGRITY`, not QUOTA (P0-27), and a budget refusal as `AMC_NATIVE_BUDGET_REFUSED`, never provider QUOTA (P0-59). Gap: none known.
- Elevation of privilege: a request uses a capability the provider route was not admitted for. Control: `assertRequestCapabilities`. Gap: none known.

### Imports

- Spoofing: an import claims to be observed or third-party attested. Control: `assertTrustTierProvenance` refuses `OBSERVED` for imported evidence and `ATTESTED` without a pinned third-party attestation. Gap: none known.
- Tampering: imported files are altered before import. Control: format and size limits (`DSH_IMPORT_LIMITS`, `PI_SESSION_SUPPORTED_VERSION`) and import receipts. Gap: original bytes are not preserved (P1-24).
- Repudiation: an operator denies having imported data. Control: import receipts in the ledger. Gap: none known.
- Information disclosure: imports bring protected data into the workspace. Control: none specific. Gap: redaction (P2-02).
- Denial of service: oversized imports. Control: byte, line, event and depth limits. Gap: none known.
- Elevation of privilege: imported text injects instructions into later model turns. Control: imported rows are `SELF_REPORTED`, which no regulated result treats as positive. Gap: context poisoning is not filtered (P1-37, P1-24).

### Studio API and UI

- The [remote trace route](../OTLP_REMOTE_TRACES.md) requires explicit enrollment. Studio checks the allowed client, the named proxy chain and its TLS assertion. `verifyBridgeLease` checks scope, signature, binding and revocation. Remote exports require a project-specific observation lease valid for at most ten minutes. Logs and metrics remain local. The workspace router checks for a direct local connection before replacing headers. See `tests/otlpRemoteTraces.test.ts` and `tests/hostedTraceRead.test.ts`.
- The proxy operator must protect the connection, replace forwarding headers and keep credentials out of logs. Studio relies on that operator's account of the client and transport. A self-reported receipt can be false even with a valid signature. Optional conversation links use a scoped HMAC. Protect the workspace key, aliases and backups. Matching aliases cannot establish a person's identity. See `tests/otlpSessionLinks.test.ts`.

- Spoofing: a forged `X-Forwarded-For` or another origin impersonates an allowlisted client. Control: forwarded IPs are trusted only from an allowlisted peer (`tests/studioIpAllowlistProxyTrust.test.ts`); native task routes require the CSRF token and an allowed origin. Gap: none known.
- Tampering: a cross-site request mutates approvals. Control: `nativeCsrfTokenForSession` and the native intent header. Gap: none known.
- A4 Forge (`/api/v1/a4`): since P1-56, `isNativeStudioPath` admits `/api/v1/a4` and every path under it unconditionally, through the same native Studio admission (`assertNativeBrowserAdmission`); identity is parsed from `NativeTaskApiContext.principalId` by `resolveA4Principal`, which re-reads the live user record. Since P1-57 slice A the route family is registered and its entry, `handleA4Route`, refuses before any dispatch: 401 without native admission, 403 `DEMO_REFUSED` for the demo session on every method, 404 `A4_PREVIEW_DISABLED` when the process runs with `AMC_A4_PREVIEW=0` (`a4PreviewEnabled`; on by default since 2026-11-14; no signed setting exists, D-20), then the live principal (the admin token reads only, `NATIVE_READ_ONLY` on mutations, the route's role class on live roles). Since P1-57 slice B the routes of design §12.1 except releases are dispatched behind that entry: request-changes resolves to APPROVER, AUDITOR or OWNER (`isA4ReviewPath`), approve and deny to the approve class (`isA4ApprovalPath`), owner actions to the owner class (`isA4OwnerPath`), retire to the operate class with the owner-or-draft-creator rule enforced in `retireProject`, comments and presence to the read roles with project membership checked in the router (`isA4MemberPath`); since P1-59 Aspire's build is an owner action too (it signs the agent's config, target profile and Enforce manifest, so it also takes the owner-mode gates of `agent add`, `target set` and `snapshot`, and verifies the agent's existing signed files before any write), and creating a project for an agent whose config, context graph or target profile exists takes OWNER; a body naming `userId`, `roles`, `approver`, `author`, `approved`, `approvalId`, `token` or a trust field is 400; project reads need membership (workspace OWNER and AUDITOR read all); every mutation carries a `clientRequestId` the store deduplicates inside its write transaction. Gap: release routes land with P1-62 and answer 404 `A4_ROUTE_NOT_FOUND` until then; the hosted router's host-mode audit (`appendHostAudit`) waits for P2-33.
- Repudiation: an operator action without a record. Control: native task events. Gap: not verified for every legacy route in this review.
- Information disclosure: an unauthenticated caller reads workspace data. Control: `authenticate` and the CIDR allowlist. Gap: none known.
- Denial of service: request floods. Control: rate limits on auth, write and pairing routes. Gap: none known.
- Elevation of privilege: Studio's CLI bridge enables an unconfined shell. Control: refused on the HTTP bridge since P0-06. Gap: output still lacks claim-kind labels (P0-23).

### Studio command bridge

- Spoofing. Commands require a permitted principal. A copied bootstrap credential still has broad authority until rotation or expiry.
- Tampering. `cliExecRefusal` checks commands and `cliBatchRefusal` checks batches. Recheck aliases and option parsing after command changes.
- Repudiation. Keep the actor, process outcome and the command’s own evidence. A successful response alone cannot establish the effect.
- Information disclosure. `bridgedCliChildEnv` restricts what a child inherits. Operators must separately review output before sharing it.
- Denial of service. Studio limits timeouts and batch length. Limit aggregate demand at the gateway too.
- Elevation of privilege. Studio rejects the bridge on host-routed workspaces and limits standalone operators to approved commands. Reassess the set when roles change.

### Pack registry

- Spoofing. `publisherDigest` identifies the publishing credential. A shared credential does not distinguish individual operators.
- Tampering. `publishRequest` accepts a bounded new version. Compare the package hash with a separately approved copy before activation.
- Repudiation. Preserve publisher identities in the access log. A package name alone gives no attribution.
- Information disclosure. Keep the service private. Anyone with read access can learn the contents of a pack.
- Denial of service. Publication has a size bound. Limit repeated uploads and reads at the gateway.
- Elevation of privilege. The registry is read-only until an operator enables authenticated publication on loopback. A downloaded questionnaire cannot authorize a regulated action.

### Plugin registry

- Spoofing. Check the publisher against a signer pinned independently. A key received with the download can come from the wrong publisher.
- Tampering. Validate the artifact signature and contents before use. A valid signature cannot establish safe behavior.
- Repudiation. Record the reviewed digest and signer at installation. A download by itself does not identify the installer.
- Information disclosure. `servePluginRegistry` uses `resolveRegistryRequest` to limit reads. `storeRegistryKey` keeps signing material outside the served directory. Protect copies separately.
- Denial of service. Restrict read volume and storage at the deployment boundary. The published file list does not bound concurrent demand.
- Elevation of privilege. Review plugin permissions before activation. Serving a signed package places no limits on the code after installation.

### Benchmark registry

- Spoofing. Require the approved signer for each benchmark. Check the fingerprint through a separate channel.
- Tampering. Check signatures and contents. Review the methodology separately because even an intact benchmark can mismeasure an agent.
- Repudiation. Retain the signed version and evaluation run together. A public download leaves the evaluator’s identity unresolved.
- Information disclosure. `serveBenchRegistry` limits requests to published files. Treat these files as visible to everyone who can reach the listener. Keep private cases and customer evidence elsewhere.
- Denial of service. Bound download rates and storage externally. The artifact selection rule alone cannot ensure availability.
- Elevation of privilege. Loading a benchmark gives no approval to act on its results. Keep execution permissions separate from distribution.

### CLI

- Spoofing: not applicable; the CLI acts as the local operator, who is trusted by design.
- Tampering: an operator edits local stores directly. Control: signatures and hash chains make edits detectable by verification. Gap: the operator holds the passphrase and can re-sign.
- Repudiation: a command leaves no trace. Control: ledger rows for the commands that write them. Gap: no per-command record in general.
- Information disclosure. `amc init --skip-vault` uses `skipVaultPassphrase` in `src/cli/initPassphrase.ts`. When it needs a new secret, `generatedPassphraseForInit` uses 18 cryptographically random bytes. Protect saved copies and recovery output. `tests/initSkipVaultPassphrase.test.ts` covers this path.
- Denial of service: not applicable; a local operator can always stop their own tool.
- Elevation of privilege: output is read as a stronger claim than it is. Control: truth rules in output text. Gap: claim-kind labels (P0-22).

### SDK and ACP

- Spoofing: an ACP client poses as another agent. Control: the ACP process is local and its credential source is fixed when it starts. Gap: no workload identity (P2-25).
- Tampering: a client changes the tool policy mid-session. Control: `--expected-tools-digest` refuses calls after the signed policy digest changes. Gap: the flag is optional.
- Repudiation: an SDK call without a record. Control: the same session spine as the native runtime. Gap: none known.
- Information disclosure: tools exposed to an ACP client by default. Control: `amc acp` defaults to `--tools none`. Gap: none known.
- Denial of service: a client floods prompts. Control: none specific. Gap: one execution API with shared limits (P2-13).
- Elevation of privilege: `AMCNativeClient` turns a bridge lease into execution authority. Control: it spawns the governed ACP runtime and does not. A native task lease reaches `amc acp` only over an inherited pipe on fd 3 (`AMC_NATIVE_TASK_LEASE_FD` names the fd, never the token), which the process reads and closes before anything runs and scrubs from tool output, and it covers only `toolhub:execute` for the task's agent and pinned classes (P1-67). The token is never in the child's environment, so a same-user process cannot read it there while the runtime lives.

### Extensions

- Spoofing: an extension impersonates a pinned one. Control: `loadNativeExtensions` loads snapshots pinned by manifest digest. Gap: not re-tested against a forged pin in this review.
- Tampering: extension code changes after install. Control: pins and load receipts. Gap: none known.
- Repudiation: an extension acts without a record. Control: extension load receipts. Gap: actions inside an executable extension are recorded only as its run.
- Information disclosure: an extension reads `.amc`. Control: the Bubblewrap runner masks `.amc` in its read-only workspace mount. Gap: none known on Linux.
- Denial of service: a runaway executable. Control: run deadlines in `NativeExecutableRunner`. Gap: none known.
- Elevation of privilege: an executable escapes confinement. Control: Bubblewrap only; refused on other platforms. Gap: installed acceptance on the release candidate (P0-31).

### Managed hooks

- Spoofing: a forged hook call. Control: `verifyManagedLease` checks the lease. Gap: none known.
- Tampering: a provider response rewritten to allow. Control: `evaluateProviderHookControl` and response validation. Gap: none known.
- Repudiation: a hook decision without a record. Control: hook control results. Gap: none known.
- Information disclosure: hook payloads carry prompts and tool arguments. Control: a 256 KiB body limit; payload handling not re-reviewed here. Gap: redaction (P2-02).
- Denial of service: the hook endpoint is slow or down. Control: the harness's own hook timeout. Gap: fail-open or fail-closed behaviour depends on the harness.
- Elevation of privilege: the harness runs without the hook. Control: none from AMC's side. Gap: enforcement holds only while the hook is called (P0-30).

### Notary

- Spoofing: a forged signing request. Control: `verifyNotaryRequestAuth` checks an HMAC over time, method, path and body hash. Gap: none known.
- Tampering: a replayed request. Control: a replay guard on authenticated requests. Gap: none known.
- Repudiation: a signature with no log entry. Control: `appendNotaryLogEntry` writes a signed log. Gap: none known.
- Information disclosure: the notary key leaks. Control: a sealed key file or an external signer command. Gap: no native KMS, HSM or PKCS#11 provider (P2-08).
- Denial of service: request floods. Control: requests are authenticated before signing. Gap: no rate limit verified in this review.
- Elevation of privilege: a notary signature read as proof of truth. Control: the truth rule that a signature proves origin and integrity only. Gap: not every verifier output states this; claim-kind labels (P0-22, P0-23).

### Helm and Compose

- Spoofing: not applicable at deploy time; identity is set by the secrets below.
- Tampering. `Dockerfile` and `docker/Dockerfile.quickstart` set `NODE_IMAGE` to a SHA-256 digest pin. Build overrides or separate deployment tags require their own provenance check.
- Repudiation: the manifests produce no evidence. `helm test` and `scripts/deploy-verify.mjs` write results the operator keeps; a workspace-key result is a local audit trail.
- Information disclosure: default secrets. Control: chart 0.2.0 renders no Secret by default and refuses `change-me` values at render (template and `values.schema.json`); Compose reads operator-created secret files. Gap: a workspace bootstrapped by chart 0.1.0 used the published `change-me` values (P0-37); Compose secret files are unchecked.
- Denial of service: not evaluated at deploy time in this review.
- Elevation of privilege. An upgraded workspace can retain a previous secret. `amc vault passphrase` invokes `changeVaultPassphraseInteractive` in `src/vault/vaultCli.ts`. Re-encrypting a vault leaves signing keys unchanged. Review any possible key exposure, mounted files, credential unlocks and backup copies separately. See `tests/vaultPassphraseChange.test.ts`.

## Control review and remaining limits

These source references identify the control boundary. The status index below distinguishes tests on this checkout from deployment responsibilities.

1. Closed by P1-12: `applyDomainToAgent` (`src/domains/domainApply.ts`) used to write `domainRules` booleans marked enabled that nothing read. It now writes `domainRuleProposals` with `enforcement: "none"` and converts legacy booleans into proposals; the effective-policy receipt lists them as not enforced with the downgrade `unenforced_domain_rules`. Only a compiled, activated plan is enforced.
2. MCP stdio servers are spawned unconfined with the user's rights: `src/mcp/nativeMcpStdioLaunch.ts` (`nativeMcpLaunchInput`, `createNativeMcpStdioTransport`) launches the server with the workspace as `cwd` and the default environment plus the server's env. Only the calls are governed. Owner: proposed follow-up.
3. `bridgeResidencyHook` in `src/ops/productionWiring.ts` compares caller-supplied regions and is only re-exported from `src/index.ts`; nothing calls it. Owner: P2-01.
4. Guard events go to `process.cwd()/.amc/guard_events.sqlite` (`guardEventsDbPath` in `src/enforce/evidenceEmitter.ts`, overridable by `AMC_GUARD_EVENTS_DB_PATH`), not to the workspace, and `pruneGuardEvents` deletes across every agent in that file. Owner: P2-01.
5. A failed recorder stops later dispatch on the affected pipeline through `recorderFailure`. A downstream system can still have completed the earlier action. Check its receipt before resuming.
6. `src/enforce/egressProxy.ts` (`checkEgressRequest`) is not a proxy, is called only by `tests/enforce-full.test.ts`, allows every host when its list is empty, and logs every decision as `agentId: 'system'`. The enforcing forward proxy is the gateway's (`hostAllowed`, `createProxyServer` and the CONNECT handler in `src/gateway/server.ts`). Owner: proposed follow-up.
7. Closed by P1-07: strict evidence binding used to turn off when `STRICT_EVIDENCE_BINDING` was `0`, `false`, `off` or `no`. The opt-out is removed; the variable now only prints a deprecation warning (`selectRelevantEvents` in `src/diagnostic/runner.ts`), and untagged evidence never counts toward a level.
8. Automatic setup uses a random vault passphrase when generating one. The recovery location remains an operator responsibility.
9. `runRetentionSync` in `src/ops/retention/retentionRun.ts` checks deletion admission under the hold lock using `withDeletionGate` in `src/residency/deletionGate.ts`. Inspect refusal and skip results for each executor. Changes made outside AMC are beyond this guard.

Corrected since the plan snapshot: break-glass overrides are no longer saved as `"unsigned"` without a key. `activateOverride` in `src/governor/emergencyOverride.ts` signs the override digest and throws before writing when it cannot.

## Failure policy

The implementation column describes the reviewed source. A listed test covers the named path. A status or signed record alone cannot establish the result of an external effect.

| Id | Failure | Required behaviour | Evidence state | Reviewed implementation | Tests | Owners |
| --- | --- | --- | --- | --- | --- | --- |
| `authority-store-unavailable` | Authority or mandatory evidence store unavailable before a protected effect | No new protected effects | Denied, with the reason | Budget admission refuses when its ledger cannot be read or its chain is broken (`reserveNativeModelBudget`); no general rule | `tests/nativeBudgets.test.ts` | P1-03; fault test P1-04 |
| `recorder-fails-after-effect` | Recorder unavailable after dispatch | Stop dependent calls and reconcile | Evidence incomplete | `recorderFailure` prevents further calls on that pipeline. Preserve the earlier state until the external result is reconciled. | `tests/toolEvidenceRecording.test.ts` | P1-03, P1-04 |
| `process-dies-before-receipt` | Process dies between dispatch and receipt | No automatic replay; reconcile by idempotency key | Outcome unknown until reconciled | Recovery appends tool results with outcome UNKNOWN and re-executes nothing (`recoverSession` in `src/session/sessionRecovery.ts`); no idempotency keys | `tests/sessionRecovery.test.ts` | P1-04, P2-12 |
| `approval-stale-or-changed` | Approval stale, revoked, or bound to a different amount or recipient | Re-evaluate; the old approval cannot authorize the changed effect | Denied | Met for the native tool pipeline (P1-02): the approval binds the authorization intent (argument digest, amount, recipient, destination, resource, deployment digest), and `recheckAuthorization` re-verifies it with `expectedIntentHash` and denies with the changed field before the body. ToolHub binds by intent id and consumes before the tool runs | none (tests paused) | P1-02 |
| `residency-route-unsupported` | Residency route unsupported | Block the protected export; make no residency claim | Not evaluated for residency | No interception; `bridgeResidencyHook` is unused | none | P2-01 |
| `legal-hold-unknown` | Hold state unavailable | Refuse deletion | Denied | `withDeletionGate` checks retention publication and pruning against protected records. | `tests/compliance/dataResidencyPersistence.test.ts`, `tests/keys/asyncRetentionPublication.test.ts` | P2-01 |
| `model-or-provider-outage` | Model or provider outage | Stop new effects; use a hazard-reviewed safe state where an abrupt stop is unsafe | Recorded as an incident | Failures are recorded with codes and a retry policy (`src/llm/retryPolicy.ts`); no safe state and no incident link | none | P2-26, P1-17 |
| `telemetry-exporter-down` | Telemetry exporter or dashboard down | Execution continues; mandatory evidence persists locally; dropped telemetry is reported | Unaffected | A throwing exporter or an unreachable collector neither fails a governed tool call nor drops its ledger row (`queueEvidenceEventSpan` in `src/observability/otelExporter.ts` catches); dropped telemetry is not reported | `tests/telemetryExporterFailure.test.ts` | P2-18 (reporting) |

A4 Forge under `approval-stale-or-changed` (P0-54; enforced in `src/a4/a4Gates.ts` since P1-57 slice A and reachable over HTTP since slice B, behind the A4 preview entry (on unless `AMC_A4_PREVIEW=0`); native admission has covered `/api/v1/a4` unconditionally since P1-56): A4 stage gates: a decision whose `requestDigestSha256` differs from the gate's `binding_digest`, or whose rebuilt intent hash differs from the request's, is refused (409 `A4_GATE_STALE`); a vote violating separation of duties is refused at write (400 `SOD_VIOLATION`); the admin token never decides and never mutates, `POST /projects` included (`ADMIN_TOKEN_REFUSED` at the router entry); a mutation on a stale head is refused (409 `A4_STALE_HEAD`). The enforced controls are the agent/lease refusal in `src/studio/apiDelegation.ts`, the per-route role class re-run against live roles and the router-entry refusals; `assertOwnerMode` (a 0644 `.amc/mode.json`, owner when missing) is defence in depth only.

A4 Forge under `authority-store-unavailable` (P0-54; `src/a4/a4Effects.ts` since P1-57 slice A, reachable through `…/complete` and `…/effects/:effectId/retry` since slice B; no stage registers an effect before P1-60): A4 effects that throw after a gate is consumed are journaled as `EFFECT_FAILED` (blocker `effect_failed`) and the project stays at the step; an active compiled plan denies native sessions until the runtime passes a lease (`PLAN_DENIES_NATIVE_SESSION`, fix keyed P1-67).

## OWASP Top 10 for Agentic Applications (2026)

The titles below come from the program's research (published 9 December 2025) and are marked "re-verify" until someone checks them against <https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/>. This mapping is agent-drafted and experimental; it is evidence of where AMC's controls sit, not a statement of conformity with the OWASP list.

| Id | Title (re-verify) | Channels | Controls today | Owners |
| --- | --- | --- | --- | --- |
| ASI01 | Agent Goal Hijack | `tool-pipeline`, `imports`, `native-tool-breadth` | Guards and approvals refuse effects regardless of what the model was told; imported text is `SELF_REPORTED` | P1-02, P1-48 |
| ASI02 | Tool Misuse | `tool-pipeline`, `native-shell`, `fs-tools`, `network-egress`, `native-tool-breadth`, `mcp-stdio`, `mcp-http`, `sdk-acp`, `managed-hooks`, `cli-bridge` | Signed tools policy, guards, approval before guards, catalog pins | P1-02, P1-12 |
| ASI03 | Identity and Privilege Abuse | `studio`, `cli`, `notary`, `cli-bridge` | Studio authentication, notary HMAC, signed approvals | P1-02, P2-25 |
| ASI04 | Agentic Supply Chain | `mcp-stdio`, `mcp-http`, `provider-calls`, `extensions`, `helm-compose`, `pack-registry`, `plugin-registry`, `bench-registry` | MCP catalog digests, pinned routes, extension pins, pinned issuer keys (P0-09) | P1-38, P1-39, P2-15 |
| ASI05 | Unexpected Code Execution | `native-shell`, `network-egress`, `mcp-stdio`, `extensions` | Bubblewrap on Linux and Seatbelt on macOS; the shell absent elsewhere without an opt-in; executable extensions refused outside Linux | P0-06, P1-05 |
| ASI06 | Memory and Context Poisoning | `imports`, `native-tool-breadth` | Provenance-derived trust tiers; import limits | P1-37, P1-24 |
| ASI07 | Insecure Inter-Agent Communication | `sdk-acp` | In-process session binding only | P2-25 |
| ASI08 | Cascading Failures | `provider-calls`, failure policy rows | Budget admission before spend; recovery records UNKNOWN and replays nothing | P1-03, P1-04 |
| ASI09 | Human-Agent Trust Exploitation | `studio`, `cli` | Truth rules in output; CSRF and origin checks on approval routes | P0-22, P0-23, P2-24 |
| ASI10 | Rogue Agents | `tool-pipeline`, `managed-hooks`, `network-egress` | `killSwitchDenial` in `src/runtime/killSwitch.ts` stops matching new effects at participating boundaries. Already completed or independent work needs separate containment. See `tests/runtime/killSwitchEnforcement.test.ts`. | P2-26 |

## Control status index

The [pull-request checks](PULL_REQUEST_CHECKS.md) exercise these controls. Run `node scripts/security-control-tests.mjs` after building AMC to see the result for each identifier.

Each identifier names one review item. **Checked locally** means a source-level control has a repeatable local check. The test names below are relative to `tests/`. They do not qualify a hosted deployment. **By design** identifies an explicit product boundary. **Partial** and **operational** items require a deployment decision or additional evidence. An owner must record any exceptions and a review date before production use.

| ID | Control and local check | Status | Accountable role | Boundary or follow-up |
| --- | --- | --- | --- | --- |
| S1 | Command roles • `cliBridgeLeastPrivilege.test.ts` | checked locally | Studio owner | Review allowed operations with the service account. |
| S2 | Tenant command boundary • `security/tenant-isolation.test.ts` | checked locally | Host operator | Keep host control outside tenant routes. |
| S3 | Password replacement • `userPassword.test.ts` | checked locally | Identity owner | Require authenticated proof and revoke displaced access. |
| S4 | Child environment • `cliBridgeChildEnv.test.ts` | checked locally | Studio owner | Keep operator secrets out of caller-selected commands. |
| S5 | Command validation • `cliBridgeLeastPrivilege.test.ts` | checked locally | Studio owner | Recheck the allowed set when commands change. |
| S6 | Pack publication • `packRegistryWrites.test.ts` | checked locally | Pack publisher | Maintain private access and a bounded upload path. |
| S7 | Plugin distribution • `registryKeyNotServed.test.ts` | checked locally | Plugin publisher | Protect the independent trust anchor. |
| S8 | Benchmark distribution • `registryKeyNotServed.test.ts` | checked locally | Benchmark publisher | Validate artifacts against the approved signer. |
| S9 | Bootstrap token and named approvals • `studioAdminTokenApprovals.test.ts` | checked locally | Studio owner | Rotate access and use named reviewers for approvals. |
| S10 | Agent token verification • `studioAgentTokenIndex.test.ts` | partial | Credential owner | Reissue older tokens and protect existing copies. New entries use digests. |
| S11 | Audit actor • `audit/auditRequestCliAuthentication.test.ts` | checked locally | Audit lead | Verify membership and the decision identity. |
| S12 | Custom assertion boundary • `customAssertionEngine.test.ts` | checked locally | Evaluation lead | Run only the supported declarative checks. |
| S13 | Public badge response • `standaloneApi.test.ts` | by design | API owner | A missing result conveys no grade. |
| S14 | Expiry of compact assertions • `identity/compactAssertionExpiry.test.ts` | checked locally | Identity owner | Confirm provider format, audience and clock policy. |
| S15 | Detector health • `incidents/detectorWiring.test.ts` | checked locally | Incident lead | Follow up on warnings even when the audit store fails. |
| S16 | Request limits • `cliBridgeLeastPrivilege.test.ts` | checked locally | Studio owner | Apply upstream concurrency limits too. |
| S17 | Agent lookup • `studioAgentTokenIndex.test.ts` | checked locally | Credential owner | Rebuild using trusted operator tools when changing credentials. |
| S18 | Ingestion order • `outcomeIngestTrust.test.ts` | checked locally | Ingestion owner | Signed webhooks require bounded bytes before signature verification. |
| S19 | Approval defaults • `approvalModeCli.test.ts` | by design | Policy owner | Confirm the selected profile and actual gates before each release. |
| S20 | Login and write limits • `loginThrottle.test.ts`, `loginHardening.test.ts`, `rateLimiter.test.ts` | operational | Deployment owner | Password failure windows persist on one volume. Write and signing limits remain process-local. Enforce a shared limit across replicas. |

## Proposed follow-ups

These items require a separately scoped decision before changing the execution boundary.

- Review confinement and operator isolation before admitting additional MCP stdio servers.

- Review the remaining advisory egress helpers before relying on any new network path.

## Residual risk

The insider operator who holds the vault passphrase can sign anything AMC can sign; signatures and chains make their edits detectable by an independent verifier, not impossible. The native shell is confined on Linux and macOS; macOS confinement leaves reads outside a deny-list, five Mach services and empty System V segment creation open. Outside Linux there is no process confinement for MCP stdio servers or executables, and on other platforms none for the shell; AMC refuses or records those paths but cannot contain them. Residency and legal-hold rows are not met on main, so AMC makes no residency or hold claim. An open ledger session (the running gateway's own, a request in flight, a running tool) is judged by its signed tail within a 15-minute window; what that rule cannot see, such as rows of a still-open session removed by a workspace writer or a whole-workspace rollback without external anchoring, is listed under "Open sessions and what verification cannot see" in [the deployment checklist](../DEPLOYMENT_CHECKLIST.md#open-sessions-and-what-verification-cannot-see).
