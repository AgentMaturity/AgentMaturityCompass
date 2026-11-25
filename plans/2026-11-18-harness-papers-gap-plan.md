# AMC against two harness papers: gaps and plan (2026-11-18)

Sources read in full:

- Seong et al., "The Last Harness You'll Ever Build" (arXiv 2604.21003v3). A Harness Evolution Loop
  (worker, adversarial evaluator, evolution agent, always evolving from the best harness with the
  full history) and a Meta-Evolution Loop that tunes the loop itself across tasks.
- Barbaste et al., "Harness Engineering: Anatomy, Architecture, and Evolution of Coding Agents"
  (arXiv 2609.00006v1). A source study of eleven harnesses and one meta-harness: seven subsystems,
  13 observations, 29 patterns, 18 recommendations.

AMC was audited against both by three read-only passes on `c5cbb8892` (same tree as `origin/main`
`4f7423b37`). Each finding below was checked in source by the auditor; none was re-checked by a
second reader.

## Where AMC already leads

Signed hash-chained evidence per action with offline verification, Rekor and RFC 3161 anchoring,
KMS and PKCS#11 key custody, approval quorum with separation of duties, kill switch and freeze,
truncation guard, read-before-edit enforced in code, concurrency-partitioned tool batches, deferred
tool loading, byte-stable cached prompt prefix, no yolo mode, default-deny network sandbox on macOS
and Linux, env allowlist, SSRF guards, OIDC/SAML/SCIM, S3 Object Lock export, ACP server, signed
plugin packs, no agent framework and no code RAG (the survey's two "do not build" items).

The survey reports append-only logs in two systems (Pi's session tree, OpenHands' event log) and
signing in none. Signed evidence is AMC's position; every lane below must write its decisions to
the evidence spine.

## Gaps

Keys are stable; lanes cite them.

### Loop (survey D1, R1, R18)
- HP-01 No stuck detection: no repeated-call hash, no malformed-response cap. Only `maxStepsPerTurn` 64.
- HP-02 Corrected after a source check: a dollar limit exists as the signed budget, which refuses a
  model request before it is sent (`AMC_NATIVE_BUDGET_REFUSED`). What is missing is a per-run cost
  limit and a default wall-clock limit for runs without a signed budget.
- HP-03 Turn policies are branches in `agentDriver.ts`, not composable.
- HP-04 Verification after a file-changing turn is opt-in (`--validate`); no verify-on-stop.
- HP-05 Context overflow is terminal; no compact-and-retry; summaries are not merged; no required
  sections; no file restore after compaction.
- HP-06 No file checkpoint or rewind, although the log holds file hashes.
- HP-07 Chat, SDK, ACP and the Studio API can steer the active turn through the signed inbox. The Console control is handed to its owner.
- HP-08 Plan mode has no structural exit and is missing from native chat.

### Model integration (D2, R2)
- HP-09 One pinned route per run, no failover chain.
- HP-10 No shared reasoning-effort scale; OpenAI reasoning refused; Anthropic thinking only without tools.
- HP-11 No model-family prompt or tool variants for the native loop.
- HP-12 GenAI spans are exported after the fact, not live.

### Tools (D3, R5)
- C3 covers the ToolHub HTTP file executors. `fs.write` uses the native pinned-folder writer on macOS and Linux. Windows retains its in-process writer. `fs.read` checks the opened file's identity. See [ToolHub filesystem calls](../docs/TOOLHUB.md#filesystem-calls).
  C11 keeps large read results intact for callers, signs a size and digest when the redacted result exceeds the ledger event limit, and reports filesystem errors without reporting host paths from the parent path check.
- HP-13 Edit tool has no Unicode/whitespace canonicalization and no closest-match hint.
- HP-14 No argument coercion for schema drift.
- HP-15 No lint or LSP diagnostics after edits.
- HP-16 Native bash uses regex argv patterns; the tokenizer in `shellCommandPlan.ts` is not used there;
  no grants scoped by command arity.
- HP-17 No remoting seam for native tools (container, SSH, micro-VM). Windows sandbox is a disabled prototype.
  Lane `hosts` (2026-11-25), implemented, NOT TESTED (compiled only): the seam and one inert backend.
  `src/sandbox/remoteExecution.ts` holds the contract (request: admitted script, workspace-relative workdir, env
  allow-list, signed writable folders, network rule, limits, cancel signal, no file transfer; result: exit facts,
  bounded output, a containment receipt with the backend's claim and `provenByAmc: false`) and `noop-refuse`, which
  refuses every call with "remote execution is not configured". Only `bash.nativeSandbox.remote.backend` in the signed
  tools policy selects it, at the one backend choice in `src/sandbox/nativeSandboxBinding.ts`; an unknown name refuses;
  no key leaves the local backend unchanged. Jobs reach it through bash; `terminal_open` is refused while it is set.
  No remote backend, no network code. Seam left: the shell outcome has no claimed/proven split
  (`// lane-hosts: seam needed`). Docs: docs/REMOTE_EXECUTION_SEAM.md. Tests owed.
  Lane `hp-container` (2026-11-25), implemented, NOT TESTED; never run against a real container runtime: the first real
  backend, `container` (`src/sandbox/containerBackend.ts`), selected only by `remote.backend: container` with a signed
  `remote.container` block (absolute docker or podman path, checked like signed hook programs; image by digest). Fixed
  flags (no network, read-only root, all capabilities dropped, no new privileges, non-root user, pids, memory and CPU
  limits, `--pull=never`), workdir and writable folders mounted through the no-symlink workspace helper, denied paths
  masked, script by read-only file, env by name only, kill by name then confirmed removal, receipt with program path,
  version, image and argv. Refuses egress lists, root, unsafe mount paths and missing images. Tests owed.

### Memory and context (D4, R6, R7)
- HP-18 C13 adds bounded, person-run native session search. Lane `hp-rights2` (2026-11-25), implemented, NOT TESTED (compiled only): new reasoning memory writebacks are held pending and never retrieved until a person accepts them (`amc memory show <id> --accept|--reject <digest>`, signed ledger row with the item digest); the status field is not trusted, and items written before load only after a person signs the one-time list (`amc memory retrieve --record-existing`). Correction lessons and agent-edited instruction files are not gated by it. Docs: docs/REVIEWED_MEMORY.md. Tests owed.
- HP-19 `GEMINI.md` and `.cursorrules` not read; no folder-trust gate; context files not scanned.

### Safety (D5, R10, R11)
- HP-20 MCP results and skill text are fenced. The shared scan of context files, skills and MCP descriptions now checks bounded character and decoded views, records the matching rule and reports incomplete scans. Limits are documented in [Agent Loop Continuity](../docs/AGENT_LOOP_CONTINUITY.md#how-the-shared-text-scan-works).
- HP-21 Policies have no inline match/not_match examples checked at parse time.
- HP-22 No managed (organisation) config layer above the workspace; a cloned workspace can sign its own floor.
  Built (lane `managed`): a signed organisation floor in a root-owned system folder, tighten-only, hard denies only
  (tools, execute classes, approval classes, models, shell egress, unconfined shell, signing, person consent); the
  key pin is the system folder only (D1). Budgets, quorums, run-integrity and retention floors are phase 2.
  docs/MANAGED_POLICY.md.
- HP-23 No denial tracking per agent.
- HP-56 From an independent review of the integration line (2026-11-25): on a store with no witness and no
  anchor, removing the newest session, or cutting a session's tail and stripping its seal, passed `verify`
  and `agent-loop verify`. Lane `anchor` (2026-11-25, NOT TESTED): a machine-local head anchor, recorded per
  session seal and per native turn seal, detects the end cut off or an older copy restored on the machine that
  wrote the evidence (exit 1); with no record on the machine the result says so and keeps its exit code, or
  exits 3 under `--require-head-anchor`; `amc session accept-head --reason` is the signed, person-run way to
  accept an older copy. Marks are keyed by path and monitor-key identity; evidence that verifies under another
  identity than this machine anchored at the path (replaced store, new key, rotated key, re-created over old
  evidence, re-created with `amc init`) exits 3 (`head-anchor-identity-changed`) whatever the flags, until a
  signed `accept-head` moves the path record; init writes the record only for a first workspace at a path.
  Still undetected: records after the last seal or turn end, another machine, and a
  same-user attacker who also edits the AMC home (only an outside witness, `time.tsa` with
  `transparency.anchors`, covers that).
- HP-24 No LLM approval reviewer. Kept out on purpose as an approver; see "Not building".

- HP-49 Person-presence: AMC recognises an agent by markers and a terminal check. A program running
  as the same user that hides the markers and drives a pseudo-terminal passes as a person for every
  owner-only action (shown in a sandbox on 2026-11-18: it made itself owner of a coding setup and
  approved its own command). Needs a lane: a parent-process or OS-level presence check, or an
  approval factor a same-user process cannot hold (hardware key, second device, second person).

- HP-50 Source stops one-shot native shell leftovers in the original process group and signs the cleanup
  observation, with unresolved groups rechecked at turn end and shutdown. The record distinguishes a stop
  request from observed group exit. macOS cannot detect processes outside that group. Linux Bubblewrap
  also uses a private PID namespace. After a crash, the survivor state is unknown. See [Sandbox Mode](../docs/SANDBOX.md#processes-left-running-after-a-shell-call).
- HP-51 From the console session, 2026-11-20, in the lane 0b code: the sessions list fails for the whole
  workspace when one session's lifecycle record is missing; Records for one agent can list another
  agent's sessions; the Governor outcomes read is slow under load. Repair lane `repair3`.

- HP-52 A workspace that already holds an orphan session refuses export of intact sessions and
  `--continue`; there is no targeted repair (found in `repair3`, 2026-11-23).
- HP-53 Claude thinking blocks are omitted when history is sent back, because AMC does not record
  their signature (D-01). Anthropic requires them back within a tool-use turn. Behaviour of the
  always-on models (Fable, Mythos, Opus 5.5) with tools is not verified against the API. Needs a
  lane: record the signature, send blocks back unchanged within a tool-use turn (found in `routes`).
  Status: implemented, NOT TESTED (lane `thinking`, branch `rtd/hp-thinking-1125`): signature and redacted data
  recorded, `anthropic-messages@6`/`@7`, history rule 2; not verified against the live API.
- HP-54 An aborted partial assistant reply is replayed as history on a same-route retry. The fix
  changes re-derived request bytes, so it needs a versioned projection rule (found in `routes`).
  Status: implemented, NOT TESTED (lane `thinking`, branch `rtd/hp-thinking-1125`): history rule 2 leaves a
  retried attempt's partial reply out of the retry; `amc session show` labels it as cut off.
- HP-55 Session export returns 409 with verification guidance when the session store fails its checks and 404 when verified history has no such session.
  Oversight assessment uses the named agent's evidence-backed diagnostic scores, reports missing evidence explicitly, and returns 404 for an unknown agent in the API.
  The native agent refuses invalid inbox targets before queuing or waking any work. It records up to ten individual refusals, one overflow notice, and the suppressed count at session close.
  Memory assessment uses the named agent's verified diagnostic, preserves measured zero, and reports missing evidence with a null score.
  Diagnostic and assurance report reads check the directory chain and accept only bounded regular files before using their contents.
  C11 applies the diagnostic read limit to temporal freshness, Studio agent status, and the public leaderboard. Passport lock discovery and publication snapshots use bounded reads.
  The alignment-index command reports an unevaluated result because it has no measured inputs. Checkpoint overflow attempts and successful writes have distinct audit phases.

### Orchestration and protocols (D6, R12, R13)
- HP-25 Sub-agent definitions lack model, permission-mode and skills fields, scopes and fork modes.
  Lane `hooks` (2026-11-24): `model` (inherit, or the parent's own model as a check), `permissionMode` (equal or
  stricter, composed on the parent's gate), `skills` (narrows `skill.load`), `fork: fresh` only; home/project scope,
  project wins a clash and records the home file it shadows.
- HP-26 No ACP client/host role; only `claude-cli` as a foreign delegate; no cross-vendor review rule.
  Lane `hosts` (2026-11-25), implemented, NOT TESTED (compiled only; the ACP client was not run against any real
  foreign agent). ACP client in `src/acp/client/`: signed `.amc/hosts.yaml` (delegates with reviewed command, MCP
  executable pin or acknowledged launcher, declared vendor, capabilities off by default, wall-clock and output limits);
  `amc acp sign-hosts`; the client drives the vendored schema 0.18.0 over the existing `createAcpConnection`
  (initialize, session/new with no MCP servers, session/prompt, session/cancel, session/update text only), scratch cwd,
  allow-listed env without AMC or provider keys, permission requests answered allow_once only on a person's signed
  approval (sub-call `acp_delegate_permission`, WRITE_HIGH), fs and terminal requests as `fs.read`/`fs.write`/`bash`
  sub-calls, reply redacted, fenced, scanned and escaped. Native tool `acp_delegate` (DATA_EXPORT, approval required in
  the body) and `amc acp delegate`. Refused under any managed floor, with `.amc/hooks.json`, in an untrusted folder,
  on Windows. Cross-vendor review: `src/eval/crossVendorReview.ts` (provider family table, refusal on same or unknown
  family, reviewer via `runJudge` or an ACP delegate, advisory rows that cannot approve) and `amc eval cross-review`.
  The signed `review.crossVendor` rule is read by that command and by the suite evaluator (step `suite-judge`: the
  judge runs on the attempt's own route, so it is `not-run: judge-not-cross-vendor`; only tightens); nothing reviews
  tool calls of named action classes as they happen. `acp_delegate` declares its effect (applied once the prompt was
  sent) and refuses with a definite failure before that, so the action journal never blocks the agent on it; its signed
  entry needs `bindingFields: { destination: delegate }`. Seam left: `.amc/hosts.yaml` is signed with the workspace's
  own key and the folder trust record does not bind its digest. Docs: docs/ACP_DELEGATES.md. Tests owed.
- HP-27 C23 adds scripted live turn, tool call, stream, interrupt, model override and policy denial probes.
  Claude Code 2.1.296 and 2.1.325 doubles each pass seven turn, tool and policy cases. Pi 1.0.2, 1.0.4 and
  1.5.2 doubles each pass five tool, guard and floor cases. Pi has no turn pair or AMC approval round trip.
  Both integrations lack stream, active-work cancellation and model-switch observation. The native reference
  with a scripted provider passes 10 cases and fails the stream check because it emits labelled provisional
  text before the signed record. Installed foreign host probes are `not-run` by default. The existing hook
  qualification is separate.

### Extensibility and platform (D7, R14, Obs. 12)
- HP-28 Hooks: 4 of 9 parsed events fire; deny only; no PermissionRequest, SubagentStart/Stop, PostCompact.
  Lane `hooks` (2026-11-24): all 12 events fire; PermissionRequest denies or asks, never allows; allow answers are
  recorded as ignored; malformed JSON denies; one signed row per hook run, listed by `amc session show`.
- HP-29 Skills: `~/.claude/skills` not read; no `paths` activation; no registry, trust tiers, scan,
  quarantine or provenance; no agent-authored skill inbox.
  Lane `skills` (2026-11-24): home and project `.claude/skills` read below AMC's own roots; tiers signed (trust list,
  `release` purpose), reviewed (person, exact tree digest), unreviewed; new roots and marked skills (agent-written,
  changed in session, imported, plugin) load only signed or reviewed; scan findings quarantine; same-session changes
  never load; `paths` activation; `amc skills list|inbox|review|sign`; floor `extensions.unreviewedSkills`.
  Lane `plugin-git` (2026-11-25): a fetched plugin's skills carry their source (URL and commit) in `amc skills list`
  and the signed discovery row. Implemented, NOT TESTED; never fetched from a real remote. `paths` activation across
  turns not changed: the session's existing touched-path reader (createSessionTouchedPaths) reduces each file to its
  folder for instruction discovery, so a file-level reader would be new code.
- HP-30 Plugins: `.claude-plugin` not read; no git or URL marketplace add.
  Lane `skills` (2026-11-24): `amc skills add-plugin <local folder>` reads the manifest; skills held as
  `<plugin>:<skill>` until reviewed; hooks, MCP servers, commands, agents listed only. Git/URL add not built
  (follow-up: pin by commit, no install scripts, quarantine until reviewed).
  Lane `plugin-git` (2026-11-25): `amc skills add-plugin --git <https url> --commit <40-hex>`: person at a terminal types
  the host, https only, full commit pinned and checked against `FETCH_HEAD`, hardened git (no hooks, filters, LFS, links,
  submodules, credentials, redirects), tree checked before checkout, no install step, then the local-folder path; source
  shown in `amc skills list` and the signed discovery row. Implemented, NOT TESTED; never fetched from a real remote.
- HP-31 MCP: bounded prompt listing and explicit operator use, plus signed opt-in sampling through the approved session model on POSIX initialize-era stdio. The organisation floor can disable sampling. Signed prompt and sampling decisions are visible in `amc session show`. C22 adds signed executable entry-file and catalog review pins, explicit acknowledgement for indirect launchers, and a pin state in the harness record. An organisation floor for unpinned launchers is a managed-policy follow-up.
- HP-32 No agent-as-model endpoint; no TypeScript SDK. Checked 2026-11-25 (Codex task C21): `/api/v1/chat/completions`
  is not handler-less; it answers 308 to the model bridge (`/bridge/openai/v1/chat/completions`), which existing model
  clients use, so it cannot be repurposed. Part a is blocked on two decisions: a per-person API credential (the native
  task routes accept only a tracked person session with Origin, intent header and CSRF proof; an OpenAI-compatible tool
  can carry only a bearer key), and a task-service operation that runs a named agent with its signed preset. Findings
  and design: `work/lanes-1118/codex/c21-agent-endpoint/REPORT.md`. Part b, checked 2026-11-25: "no TypeScript SDK" is
  wrong. `agent-maturity-compass/sdk/native` (`src/sdk/nativeAgentClient.ts`) is a documented TypeScript SDK with a
  semver policy (`docs/sdk/TYPESCRIPT_SDK.md`, `docs/NATIVE_SDK.md`), a CI-checked API snapshot
  (`sdk/api/native.api.md`, `npm run check:sdk-api`) and a quickstart (`examples/sdk/quickstart.mjs`). It starts a
  governed `amc acp` child and covers new, fork and resume sessions, text, image and audio prompts, a committed-update
  stream, steering, cancellation (also by `AbortSignal`), pending approvals and approve, MCP status, session pages and
  signed history, and `verifySession`/`closeAndVerify`. The package root also exports the bridge client
  `createAMCClient`, the TypeScript counterpart of the Python and Go bridge clients. What is true: there is no separately
  published, separately versioned client package. The SDK ships inside the full `agent-maturity-compass` package at its
  version, and whether it gets its own npm name is an open decision for Sid (`docs/sdk/TYPESCRIPT_SDK.md`, "Open
  decision"). Compared with the Python native SDK (`sdk/python/amc_sdk`), the TypeScript entry has no wrappers for
  the session proof commands (`anchor_session`, `export_proof`, `verify_proof` run `amc session anchor|proof`) or for
  the industry pack commands (`AmcIndustry`; the package root exports only the deep industry question library); Python
  has no steering. Compared with the Go bridge client, the TypeScript bridge client has no lease or diagnostic calls. Part c adds workspace-trusted VS Code commands and an evidence-gated suite mode to `amc-action/`.
- HP-33 Importers bring transcripts only, not settings, skills or config.
  Lane `skills` (2026-11-24): `amc import <folder> --skills-and-settings` reports by default; `--write` copies skills
  as imported (unreviewed); settings never applied (allow rules reported, deny rules printed as candidates).
- HP-34 Connectors: Jira Cloud, ServiceNow, Teams Workflows, Splunk HEC and HTTPS JSON share the signed retry queue. Connector credentials are scoped to a channel and origin, and outdated signed connector configurations are refused. The queue receives notifications from the existing approval lifecycle, incident open and close, native guard denials, native verification failures, native update-policy refusals, and Studio passport verification. Direct native approval creation remains outside the existing notification flow. GRC remains a file export.

### Harness evolution (paper 1)
- HP-35 The harness of one agent is split across the Enforce resource manifest, `AgentVersionManifest`
  and A4 digests; skills and hooks are not fields.
  Lane `harness-manifest` (2026-11-24): one harness record (`amc.harness-record/v1`, canonical JSON, SHA-256) that
  references the existing digests and adds hooks, skills, instruction files, policy files, MCP, sub-agents, floor rules,
  folder trust and provider settings; a signed `HARNESS_RECORD` row at each composition when it changed; `amc harness
  show | diff | verify`; `session show`, `agent-loop verify` and A4 Review name it. Composition digest (resume),
  `AgentVersionManifest` (lifecycle) and A4 build digests unchanged. See docs/HARNESS_RECORD.md.
- HP-36 Evaluator: LLM judge off in suites (D-12); no state verification beyond files; no LLM-time
  versus tool-time split; no time tiebreaker; not a separate adversarial agent.
  Lane `evaluator` (2026-11-24): a separate evaluator pass after the attempt session closes, recorded as its own sealed
  session naming the harness digests it graded; named criteria with `file`, `evidence`, `json` checks and grader-only
  files (`graderFixture`); per-criterion `pass | fail | error | not-run` with reason codes and evidence references;
  wall, model, tool and approval-wait time from the rows (unknown when a row is missing); `rankVariants` and
  `amc eval suite rank` (criteria first, model+tool time only as a tiebreaker); `amc eval suite calibrate`. The
  evaluator is a separate pass, not a separate adversarial model agent. After an independent review: runs compare only
  under equal grading conditions (a grading manifest in results and baselines), the newest calibration decides, label sets
  need a person's acceptance or a trust-list signature, 50+ items with a Wilson lower bound of 0.80. See docs/EVALUATOR.md.
- HP-37 `runImprovementLoop` has no model-backed editor and no CLI or Studio caller;
  `amc experiment optimize` ranks estimates and never runs a candidate.
  Lane `evolve` part A (2026-11-24): `amc evolve run | show`, a thin persona-only loop (src/evolve/) with a tool-less
  editor that sees only a TRAIN projection, safety suite required, signed `amc.evolve-receipt/v1` with
  `isolation: "same-user"`. `runImprovementLoop` and `experiment optimize` unchanged. Part B (2026-11-25): `amc evolve
  export | trust | propose` land an IMPROVED persona as a new preset through version approval, with the review content
  digest bound into the request.
  Only stub workflows are verified. See docs/AGENT_EVOLUTION.md.
- HP-38 The held-out cases also pick the winner; there is no untouched test split; no
  IMPROVED/REGRESSED verdict per variant.
  Lane `evolve` part A: content-digest case identity with `family:` grouping; train/select/test drawn with
  `buildHoldoutPartition`; SELECT exploratory; one frozen winner; an atomic TEST claim spends the test cases for good
  (unsealed claims count); one-sided exact sign test; verdicts IMPROVED, NOT_IMPROVED, INCONCLUSIVE, ABSTAIN,
  SAFETY_FAILED, TEST_SPENT.
- HP-39 Nothing meta-level.
  Lane `meta-evolve` (2026-11-25): implemented, NOT TESTED. `amc evolve meta --packs <list> --holdout-packs <list>`
  tunes one shared persona over search packs through ordinary pack loops (editor loops and given-candidate loops that
  stop after SELECT with `SELECT_ONLY`), picks the winner by mean SELECT pass rate, and measures the frozen winner once
  on held-out packs with the existing claim, TEST and sign test. Signed `amc.evolve-meta-receipt/v1` with
  `experimental: true`; `evolve show | export` verify every pack receipt and recompute the outcome; landing only
  through `evolve propose --meta-receipt`, per agent, bound to the meta receipt digest. Run although lane 13 has shown
  no gain on real suites (none exists): experimental and unproven. See docs/AGENT_EVOLUTION.md, "Meta-evolve".

### Regulated depth
- HP-40 No 21 CFR Part 11 / EU Annex 11 electronic signature (meaning, re-authentication, manifest).
  Lane `esign` parts A and B: implemented, NOT TESTED. Opt-in signed `.amc/esign-policy.yaml` (journal and anti-rollback
  mark); `amc.esignature/v1` ESIGNATURE rows in sealed sessions; requirement fixed on the request; unsigned required
  approvals refused at write and skipped by the quorum, unsigned DENY always recorded; `approvals approve|deny --sign`;
  `amc esign sign|verify|manifest|policy`; manifest in the audit packet, package signatures beside `validation verify
  --against`, an `esign-signatures` check in `amc verify`. See docs/ELECTRONIC_SIGNATURES.md.
- HP-41 Source adds signed evidence packages for IQ/OQ/PQ, historical SR 11-7 and EU AI Act Annex IV,
  per-control GRC evidence and a printable HTML binder. Installed-release binding (`validation build --release`,
  three outcomes: bound, not a qualified installation, failed) and provider records (served models from signed
  session rows, signed processor and residency registers labelled as workspace declarations, named gaps):
  implemented, NOT TESTED. Native module identity is not recorded (AMC computes none). See docs/VALIDATION_EVIDENCE.md.
- HP-42 Production monitoring: C12 adds signed native update-policy admission and a signed post-market
  monitoring report. Lane prod-monitor part 2 adds a signed version canary (owner plan, deterministic signed assignment
  at session start that refuses only off-arm candidate sessions, automatic hold on a tripped stop condition, owner promote
  and rollback), signed traffic-level drift reports from verified session evidence, and a shadow run preflight. NOT
  TESTED. Shadow execution remains open (the candidate composition cannot be rebuilt outside its run path), as does a
  canary under a block update policy.
- HP-43 Offline deterministic replay is implemented for supported sealed native traces through `session replay-request --run`. Spilled tool results (read back through the verified spill reader, preview re-derived), same-route request retries (decision checked per attempt), a composition refusal naming the parts this build cannot reproduce, and named trace bounds are implemented, NOT TESTED (2026-11-25, lane `rtd/hp-replay2-1125`). Still refused by name: failover, overflow compact-and-retry, partial replies before a retry, digest-only retry policies, spilled inputs. Not built: streaming a session through replay (bounded instead), recomputing the whole composition digest offline. Live-model comparison is not offered: a live call is not a replay and costs money.
- HP-44 C13 adds a signed data subject request workflow and eligible approved spill erasure.
  Subject-selective erasure of primary ledger payloads remains open. Lane `hp-ledger-erasure` (2026-11-25), NOT BUILT, blocked: no native primary blob is deleted; hits stay `manual-action` / `signed-row-retained`. Blockers: (1) the full ledger verifiers fail the whole workspace on any missing primary blob (`src/ledger/retentionVerification.ts:71-74`, `src/persistence/sessionStoreVerification.ts:157-160`) and have no signed explanation they admit; resume, compaction, retention, backup, bundle, audit packet, assurance, `amc verify` (`src/cli.ts`) and `agent-loop verify` (ledger check at `src/agent/runReport.ts:306` before any erasure lookup) each need a policy for a third outcome; (2) the erasure lookup takes only an attachment spill binding (`src/vault/dsarErasure.ts:410`); (3) unencrypted `<sha>.txt` blobs are deduplicated and written with no lock (`src/persistence/sessionEventRows.ts:56-61`, `src/ledger/ledger.ts` `storeBlob`), so exclusivity cannot be held through the unlink; (4) existing retention pruning is the only admitted blob removal and it rewrites the row, which the native session verifier refuses (`src/persistence/sessionStoreVerification.ts:141-145`). Inline payload erasure needs a row format change (out of scope). Docs: docs/SUBJECT_RIGHTS.md "Primary payloads stay in place". Lane `hp-rights2` (2026-11-25), implemented, NOT TESTED: offline TSA certificate revocation from a signed `timestampRevocations` block in the trust list (three outcomes, `amc cert verify` exit 0/1/3); no CRL or OCSP parser. Docs: docs/TRUSTED_TIME.md. Tests owed.

## What makes AMC the reference harness

Paper 1's loop has no governance: the evolution agent edits the harness and the best score wins.
In a regulated setting that is an uncontrolled change to a validated system. AMC already has the
missing half (signed manifests, regression gate, approvals with separation of duties, rollback).
The plan joins them: a governed evolution loop in which every variant, evaluator report, score and
verdict is a signed record, the winner is confirmed on a test split the loop never saw, and no
variant reaches a running agent except through version approval (a quorum approves the exact new version). That is a
change-control record produced by the loop itself, which neither paper describes.

## Recorded decisions these gaps touch

Some gaps are earlier decisions, not omissions. A lane that touches one reads the recorded reason
first, then either keeps the decision or writes here why it changes.

- Context overflow is terminal on purpose ("do not silently drop history or automatically retry",
  `src/agent/nativeFailureGuidance.ts`). HP-05 keeps the rule's intent: a retry happens only after a
  signed compaction receipt, once, and the turn's record shows it. Nothing is dropped.
- File rewind is deferred (`docs/AGENT_LOOP_CONTINUITY.md`, "Not in this slice") until four things
  exist: a checkpoint store that works without vault blob keys, a conflict check against the last
  recorded `afterSha256`, a live-writer fence on fork, and a truthful child identity. HP-06 builds
  those four, in that order, or stops.
  Lane rewind (2026-11-19) changed the first condition and met the other three. The checkpoint store uses
  the vault-backed blob key, because the only store without it is plaintext, which would repeat the
  ADR-0010 defect (plaintext, invisible to retention and erasure); the copies are spill objects, so the
  existing spill lifecycle covers them, and without the key a file is recorded as not kept. The conflict
  check uses the last `afterSha256`; the live-writer fence is a check of the signed writer meta of every
  session (not a lock); the child is opened only by the composed `--fork-from` path, which cites the rewind.
- The LLM judge in suites is deferred (D-12). HP-36 turns it on only with a calibration record and
  never as the only grader of a criterion.
  Lane `evaluator` (2026-11-24) keeps D-12's stated reason ("a judge must run as a signed, budgeted native session") and
  meets it: a judge runs as its own governed native session (agent `eval-judge`, no tools, one step). It is used only
  with a signed calibration for exactly its provider, model, judge prompt, rubric and labelled set (at least 10 items, 3
  of each label, agreement >= 0.85, kappa >= 0.6; after review: 50 items, 10 of each label, 95 % Wilson lower bound of
  agreement >= 0.80, kappa >= 0.6, the newest calibration decides, and the labelled set needs a person's acceptance or a
  trust-list signature); a judge-only criterion is advisory and cannot be required; without a
  calibration the check is `not-run: judge-uncalibrated`. The repo holds D-12's uses, not its own text (no decision
  record defines it); the reason above is the one the code and docs give.
  Lane `hosts` (HP-26, 2026-11-25) keeps D-12 for suites and adds one uncalibrated use outside them: the
  cross-vendor reviewer (`amc eval cross-review`) runs through `runJudge` with no calibration record. It is allowed
  because its result is advisory evidence only (`advisory: true`, `canApprove: false`), never a gate, a score or an
  approval, and the docs say it is one model's uncalibrated opinion.
- Sub-agent `model` must be `inherit`; "auto" and "on-failure" approval modes are refused; OpenAI
  reasoning output is refused; `scimAdapter` is unmounted. HP-10 and HP-25 read each reason first.
  Lane `hooks` (HP-25, 2026-11-24) keeps the reason (a child runs on its parent's pinned route; route policy,
  residency, the floor's model list, the lease and the composition digest are all bound to it) and changes only
  the spelling: `model` may also name a model, which must equal the parent's or the delegation is refused. No child
  runs on another model. `permissionMode` uses the same parser, so "auto", "on-failure" and the bypass names stay
  refused.
- Keys here use the prefix HP- so they do not collide with G1 to G12 in `plans/amc-superharness.md`
  or the rows of `plans/amc-gap-register*.md`.

## How lanes run

Every lane's first step is to confirm its gaps in source and against the gap registers, and to drop
or correct any that are wrong. Lanes with real design choices (8, 13, 14, 15, 17) get a written
design read by zero-context reviewers before code, as the EGM standing order asks; Sid asked for
"plan and then start executing" on 2026-11-18, which is taken as the go for the work, not as
approval of the three items under "For Sid".

## Lanes

One lane at a time, Opus 5.5 medium, directed and signed off by Fable, each through implement,
review, fix, integrate with the gate on `rtd/integ-1115`. Nothing is pushed without Sid.

Wave 0, from the UX walk of 2026-11-18 (report: `work/lanes-1118/ux-audit/REPORT.md`, UX-01 to UX-31).
These run before the rest of wave 1 because a new person cannot reach a working agent and an
auditor cannot export and verify unaided.
0a. `first-run` HP-46, UX-01 UX-28 UX-29 UX-02: bare `amc` leads to a workspace that can really act;
    a plain sentence works in chat; a folder whose `.amc` was removed can start fresh; a skill turn
    does not end the chat.
0a merged 2026-11-18 (`4dc58dd42`); UX-29 kept as is (anti-rollback), a start-fresh command is Sid's call.
0b. `auditor-path` UX-03 UX-04 UX-05 UX-06 UX-30: hook decision before the person's approval; chat
    actions and approval content visible in the console; export of a session closed with `/exit`;
    `amc-verify` reads the session export; one truthful verification result; Governor page states
    what really runs; idle Studio stops writing an aborted-run record every minute.

Wave 1, loop floor (lane 1 `loop-guards` merged 2026-11-18, `03e864173`)
1. `loop-guards` HP-01 HP-02 HP-03 HP-23: turn policies as a small ordered list (step cap, token cap,
   dollar cap, wall clock, repeated-call signature, malformed cap, denial count). Repetition asks the
   person; in headless runs it stops. Every trip is an evidence event.
2. `overflow` HP-05: compact-and-retry once on overflow, previous summary merged, fixed sections,
   files restored after compaction.
3. `verify-stop` HP-04 HP-15: a turn that changed files and produced no fresh check result is continued
   once, then sealed as "unverified"; on by default for A4 and regulated projects.
4. `rewind` HP-06 HP-08: content-addressed pre-image store per turn, `amc session rewind`, signed;
   plan-mode exit tool; plan mode in chat.
5. `routes` HP-09 HP-10 HP-11 HP-12: signed failover chain that respects residency, one effort scale,
   thinking with tools, live spans.

Wave 2, content-borne threats and governance
6. `untrusted` HP-19 HP-20: fences for MCP results and skill bodies, scan of context files, skills and
   MCP descriptions, folder trust, neighbours' context files.
7. `shell` HP-16 HP-21: tokenizer in the native bash guard, arity-scoped grants, inline policy
   examples checked at load.
7b. `edit` HP-13 HP-14: edit canonicalization and closest-match hints, bounded argument coercion.
8. `managed` HP-22: signed organisation layer above the workspace, pinned out of band, tighten-only.
9. `hooks` HP-28 HP-25: all events fire, PermissionRequest (deny or ask, never allow), sub-agent events
   and fields.
10. `skills` HP-29 HP-30 HP-33: discovery, `paths` activation, trust tiers, scan, quarantine, signatures,
    review inbox for agent-authored skills, `.claude-plugin` read, settings and skills import.

Wave 3, governed harness evolution
11. `harness-manifest` HP-35: one content-addressed harness record with skills and hooks.
12. `evaluator` HP-36: separate evaluator run, state checks, per-criterion verdicts, LLM versus tool
    time, two-tier score, calibrated judge.
13. `evolve` HP-37 HP-38: model-backed editor, `amc evolve`, history with verdicts, evolve from best,
    train/select/test split, landing only through version approval (not Enforce, not A4 TUNE; lane design 12.1).
14. `meta-evolve` HP-39: blueprint tuning across packs with held-out packs; last, and only if 13
    shows gains on real suites.

Wave 4, regulated depth
15. `esign` HP-40: opt-in signed policy; signature meaning, re-authentication, manifest bound to the record.
16. `validation` HP-41: IQ/OQ/PQ, SR 11-7 and Annex IV packages built from evidence, evidence bound to
    controls, PDF binder.
17. `prod-monitor` HP-42 HP-43: version canary and shadow, traffic drift, enforced update policy,
    post-market report, record and replay.
18. `subject-rights` HP-44 HP-18: per-subject erasure, DSAR workflow, TSA revocation, session search,
    reviewed memory.

Wave 5, platform
19. `hosts` HP-26 HP-27 HP-17: ACP client role, live conformance probes, cross-vendor review rule,
    container remoting for native tools.
20. `service` HP-32 HP-07: agent-as-model endpoint, TypeScript SDK, steering from chat, SDK, ACP and
    Studio.
20b. `mcp-more` HP-31: MCP prompts and sampling.
20c. `editor-ci` HP-32 part c: VS Code harness, session, suite and approval views, plus signed suite gates in CI.
21. `connectors` HP-34: Jira, ServiceNow, Teams, live SIEM push.

Wave 6, experience (each walked in a browser, 1440 and 390 px)
22. `ux-audit` HP-45: a read-only walk of first run, console, A4 and chat by a tester, producing
    keyed findings; seeded with the open lists below. Run early, right after lane 1, so its
    findings shape the later lanes.
23. `first-run` HP-46: a new workspace reaches a working governed task without hand-signing configs.
24. `console-new` HP-47: pages for evolve, harness diff, rewind, signatures, validation package and
    monitoring; pictures before text.
25. `console-debt` HP-48: light theme (C-28), codes and plan keys still shown to people, pack
    remembered per browser, Activate page load time, the rest of C-27.
26. `anchor` HP-56: machine-local ledger head anchor at verify, `--require-head-anchor`, `amc session
    accept-head`. NOT TESTED (implementation only by the owner's instruction; tests owed are listed in the
    lane result).

UX gaps
- HP-45 No audit of the experience was part of this comparison.
- HP-46 A fresh workspace denies tools until configs are signed; bare `amc` folders only simulate.
- HP-47 The capabilities in waves 1 to 4 have no pages.
- HP-48 Open items from 2026-11-17: C-28, visible codes, per-browser state, slow Activate page,
  Activate never completed with a real deployment.

## Not building, with reasons

- Vector retrieval over code and agent frameworks: 0 of 11 systems use them (survey R15, R16).
- A2A: one adopter, demand unproven (R13).
- A yolo mode.
- An LLM reviewer that can approve. `ToolGuard` has no allow value by design; a reviewer may only
  deny or escalate to a person, and that is part of lane 9, not a new approver.
- A multi-agent swarm. Sub-agents stay in process (R12).

## For Sid

- Lane 15 adds a place where a second person types a password on the first person's screen. It is
  built opt-in behind a signed policy and stays off until he turns it on.
- Lane 8 needs a decision on where the organisation key pin lives on managed machines.
- Windows confinement stays a stated limit in this plan.
