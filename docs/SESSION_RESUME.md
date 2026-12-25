# Native session resume and recovery

## Reading long histories in Studio

Studio checks the stored history on each page request. A cursor identifies
a position and grants no permission to read it. During replay AMC reads a
message's text once per projection and checks those bytes against the
committed digest. It keeps no payload cache between page requests.

The local regression test in `tests/studioNativeTaskPages.test.ts` allows
15 seconds for 520 messages across nine pages of up to 64 rows. The timer
excludes fixture creation. This budget applies to the SQLite test fixture.
Larger stores, attachments and concurrent writes can increase read time.

## Resuming a session

AMC can continue an eligible unsealed native SQLite or JSONL session using `amc agent-loop run --session <id>`. End the previous run with `--keep-open` to record a signed handover. Both backends require the original agent, execution composition and policy: provider/model, tool scope, step/token limits, approval and validation selection. Changing those settings is not a resume of the original execution contract. A closed session can be used as the parent of a new run with `--fork-from <id>`.

The original process owns its session from `session/open` until signed release or close. Completing a turn does not release ownership. A second process receives `LIVE_WRITER` while that owner is alive, including between sealed turns. The writer identity comes from the actual local process; caller-provided claimant fields are retained only as audit information.

SQLite checks the signed writer token, exact preceding event ID/hash/sequence, next envelope and closed state in the same immediate transaction as each native append. A stale writer or losing claim cannot append a row or materialize a payload. The session persistence API writes one native event at a time; batches containing owned native session writes are refused before any batch payload is written, including mixed legacy/native batches.

Governed workspace tools and delegated children record their audits through that same owning writer. CLI composition binds the tool recorder after a new, resumed or forked session is selected, so a fork's evidence follows its actual session ID. Supplying a session ID alone does not grant raw-ledger write authority.

After a demonstrably dead local owner, recovery acknowledges a pending unsealed turn before resume. A recorded `turn/end` without its `turn/seal` still needs this acknowledgement; the existing end and tool outcomes are preserved. Unanswered tool calls receive synthetic unknown-outcome results and are never dispatched again. Recovery seals its acknowledgement and releases its claim. A failed recovery attempts a token-checked release so a retry in the same process can continue safely. If storage also prevents that release, AMC reports the combined failure instead of claiming recovery succeeded.

`force` and a zero staleness window can bypass the recovery age wait; they cannot bypass a live or unknown owner. Dropping a service/database handle, including the test helper `simulateCrash()`, is not proof that its process died. A foreign-host owner and an owner whose local liveness cannot be established are refused unless an operator takes the session over explicitly (below). PID reuse may conservatively require waiting for that process to exit.

## Starting a new session from a handoff note (HL-22)

`amc agent-loop run --continue-from <id> --note <file> <task>` opens a new child of session `<id>` that copies none of
its conversation. The child's signed open row names the parent, and `amc session show <child>` prints it as
`Parent session: <id>`. The note becomes the child's first conversation row, inside a fence labelled "handoff note"
that says to read it as information about earlier work, not as instructions; text in the note that imitates the
fence's closing line is rewritten. A signed `HANDOFF_NOTE_ATTACHED` row records the note's sha256 and the parent id.
The note is read once, when the child opens; later turns resume the child with `--session` and do not need the file.
The two flags go together, and they are refused with `--session`, `--fork-from` or `--continue`. Under the default
ops policy a note may be at most 65283 bytes (one session row less the fence); a note with text that looks like AMC's
markers holds less, because that text is rewritten longer. A note that is too long, a symbolic link, a file with more
than one name, not valid UTF-8, holds a NUL byte, or is not a regular file is refused before any session is opened.
A parent that a parent or hook stopped is refused, as a conversation fork refuses it; a parent whose writer is still
running is refused, as resume refuses it; and so is a parent that is not a session of this workspace.

`amc session note-draft <id> --provider <id> [--model <model>] [--out <file>] [--force]` drafts a note without
writing to `<id>`. It needs a route: without `--provider` it is refused and runs nothing (`--provider stub` runs the
synthetic stub, which writes no summary). Before the model turn, it checks the output path (default
`.amc/handoff/<id>.md`): the path must be inside the workspace, with no symbolic link on the way or at the file, not a
directory, not a file with more than one name, and not an existing file unless `--force`. It then prints the route and
runs one turn in a new fork of `<id>` (`amc agent-loop run --fork-from <id> --tools none`) that asks for the six
sections of the compaction summary, and writes every text block of that turn's reply, in order, with mode 0600;
`--force` writes a new file and renames it over the old one. In a workspace that redacts protected data, the draft is
redacted as `amc session compact` text is. The session named gets no row. Each draft leaves its fork session in the
workspace's session history. When the fork refuses the parent, the refusal is printed and nothing is written; a
session the fork cannot copy (for example one with spilled output) needs a note written by hand. Read and edit the
draft before you use it.

## Writer fencing, leases and takeover (P2-12)

Every native row's signed writer meta is version 2: `{ v: 2, token, pid, hostId, state, epoch, leaseMs }`. It is the session's fencing token, signed with the row by the workspace `ledger-row` key and chained to the head it follows.

- **Epochs.** `session/open` claims epoch 1. Every later claim (`session/resume`, `session/recovery-claim`) must raise the epoch of the signed row it follows by exactly one; the store checks this inside the same immediate transaction (SQLite) or writer mutex (JSONL) as the append. A row written by a version-1 writer reads as epoch 0.
- **Fence at append.** An append whose writer is no longer the one the last signed row names is refused `STALE_EPOCH` ("a newer writer claimed this session; no further effects are dispatched by this process") before anything is written. An unreadable writer meta (an unknown token version) is refused `UNSUPPORTED_OWNER`. A version-1 row after a version-2 writer is refused `INVALID_FENCE`: the epoch cannot be downgraded.
- **Fence at dispatch.** Before every model request (`src/agent/stepRunner.ts`) and before every governed tool body (the toolset's writer check, after any approval wait), the writer re-reads the session's last signed row and refuses `STALE_EPOCH` unless it still names this writer at its own epoch. A paused process that wakes after a takeover dispatches nothing and appends nothing.
- **Refusals are recorded.** A fence refusal at dispatch, and a `STALE_EPOCH` or `UNSUPPORTED_OWNER` refusal at append, writes a signed `SESSION_WRITER_FENCE_REFUSED` audit row (session, code, stage, both writers' tokens and epochs) in its own sealed ledger session, because the refused writer cannot append to the session. If that row cannot be written, the refusal still stands and its message says so.
- **Leases.** A writer's lease (`leaseMs`, default 60,000 ms) is live while the session's last signed row is younger than it. An idle live writer appends a signed `session/heartbeat` row at half the lease, only between turns. A writer inside a long turn writes no heartbeat; its lease can lapse, and only an explicit takeover can then replace it.
- **Takeover.** A released owner, or a local owner whose process is demonstrably dead, is claimed as before. A remote owner, a local owner whose liveness cannot be established, or a live but unresponsive local owner is claimed only with `amc agent-loop run --session <id> --takeover-expired-writer "<reason>"`, and only once its lease has been expired for one more lease by the claimant's clock (one full lease of grace for clock skew). The claim row records the reason, the replaced owner, its epoch, its last row's time (its own clock) and the lease expiry; the claim row's own time is the claimant's clock. The store re-derives the takeover from the row it replaces and refuses a claim whose recorded takeover does not match. Without the option the refusal is `LIVE_WRITER` and names the time after which a takeover is possible. JSONL sessions keep their process-lifetime writer mutex and are not taken over.
- **Anti-rollback.** A passing dispatch check, and a resume, raise this machine's high-water mark for the session journal (`session-journal:<sessionId>@<workspace scope>` in `<AMC home>/state/high-water.json`, the P1-08 store outside every workspace). Resume and recovery refuse a journal whose head is older than the mark (`ROLLBACK_DETECTED`, recovery reports `TAMPERED`) or whose row at the marked sequence holds other bytes (`FORK_DETECTED`). The mark is per machine: a fresh machine starts at none.
- **Migration receipt.** The first version-2 claim on a session whose last writer meta is version 1 is followed by one signed `session/migration` row: `fromVersion` 1, `toVersion` 2, the source head's event id and hash, and the reason. Earlier rows are never rewritten.

Signatures are checked against the workspace's own keys: a local audit trail, not a portable verdict.

## Resume rules for interrupted calls (P2-12)

Resume never runs a tool call again. After recovery has answered each unanswered call with a synthetic `TOOL_OUTCOME_UNKNOWN` result, `reconcileInterruptedCalls` (run by `runComposedTurn` before the resumed turn's first request) applies `resumeRuleFor` (`src/session/resumeRules.ts`) to each such call and appends one signed `tool/reconciled` row with the rule and the result (`completed`, `denied`, `not-found` or `unknown`).

| Call | Rule | On resume |
| --- | --- | --- |
| `READ_ONLY`, not MCP | `may-repeat` | Not reconciled; nothing blocks a new call |
| `fs.write` / `fs.edit` (`WRITE_LOW`, `WRITE_HIGH`) whose file still has its recorded `beforeSha256` (P1-36), read from the call's audit payload while it still matches the signed row's payload digest | `repeat-with-same-idempotency-key` | Not reconciled; a journaled execution stays blocking until settled |
| `NETWORK_EXTERNAL`, `FINANCIAL`, `DEPLOY`, `DATA_EXPORT`, `IDENTITY`, `SECURITY`, every MCP tool, any other write, an unknown class | `reconcile-first` | An `outcome_unknown` execution is asked of its system of record through `reconcile()` (P1-04) |

The class and execution come from the call's verified receipt chain (P1-03), never from the journal's index row. A crash between an effect and its receipt leaves the execution `started`; recovery records it `outcome_unknown` (`process_died`), never as not run. While any journaled outcome stays unknown the action journal blocks the agent's later consequential calls (`blocked_by_unreconciled`) until `reconcile()` settles it or an operator resolves it with `amc action resolve`. `amc agent-loop run` composes no reconcile adapters, so there an interrupted `reconcile-first` call stays `unknown` and blocking; SDK callers pass `resume.reconcileAdapters`. A `tool/reconciled` row is recorded again on a later resume until the call is settled. A call AMC did not journal has no receipt to reconcile against and is reported `not-found`; under a compiled policy every class is journaled. The model still sees the recovery's unknown-outcome result for an interrupted call.

## Compatibility

The native ACP/SDK/Studio factory reconstructs its own approval and validation
bindings, rechecking the current signed configuration and using the original
accounting journal. It does not infer arbitrary external callbacks or restore an
absent parent's abort subscription. Both backends refuse standalone continuation
of delegated children, parent/hook-stopped sessions and parents with unresolved
children before acquiring a writer or appending crash recovery. A normal user
cancellation does not carry that permanent external-controller refusal.

`AMCNativeClient.processClosed` is a read-only observation of its actual ACP child
close event, not a successful signed release or proof about uncertain effects.
Studio can discard an exited child's obsolete handles after its in-flight work
has settled, without restarting Studio. Refresh only reads original history;
explicit **Resume** reopens an eligible same-session writer, and a **new explicit
turn** is still required before any model or tool request. A live/unknown child
or unsettled preparation/cleanup is never replaced on a timeout assumption.

| Session state/backend | Read and verify | Resume/recovery | Fork |
| --- | --- | --- | --- |
| SQLite with supported signed ownership | Supported | Signed release, confirmed dead local owner, or an explicit recorded takeover after lease expiry required | Supported |
| Legacy native SQLite without signed ownership | Supported; original bytes unchanged | Refused; no implicit ownership migration | Supported with verified parent hash |
| Closed SQLite session | Supported | Resume refused; recovery is a read-only no-op | Supported |
| JSONL with supported signed ownership and complete original evidence | Supported | Explicit release or confirmed dead local owner, original settings, authentic accounting and exclusive local writer required | Verified parent with available JSONL workspace writer |
| Closed or archived JSONL session | Supported | Resume refused; a fully closed native session is a read-only recovery no-op | Explicit fork, never an implicit replacement session |
| JSONL with incomplete tail, incompatible native state or missing original accounting | Available metadata may remain inspectable | Refused without trimming, rewriting or resetting evidence | Only where the original parent authenticates |

## Sessions with incomplete records

An orphan session has signed events or lifecycle records that are incomplete. For example, a start record may have no
signed opening, or a signed close may have no closing seal. The text output of `amc sessions list` shows damaged
sessions. Use `amc session verify --orphans --json` for each finding's reason and quarantine status in JSON.
`amc sessions list --json` returns the observability session summaries, and `amc sessions list --chats --json` your chats.
`docs/CHATS.md` explains the names in the list and the commands that open, name and sort a chat.

AMC can export an HTML viewer or continue a different, intact session if the event chain and the selected session pass
their checks. The command reports how many sessions failed and tells you how to list them. Unsafe history, including a
broken signature or an unreadable log, still blocks these checks. Exporting a sealed JSON bundle checks the selected
session's signed events and closing seal. Run `amc session verify` to check the whole workspace.

A workspace owner can acknowledge a specific finding from a terminal.

```sh
amc session verify --quarantine SESSION_ID
```

This appends a signed acknowledgment and keeps the original evidence in place. The confirmation explains what AMC
could determine about that session. AMC cannot tell whether a missing lifecycle record was lost, removed, or already
damaged before removal. A JSONL start record with no signed events looks the same as an unsealed JSONL session whose
signed events were deleted. `amc agent-loop verify SESSION_ID` still fails for that session. If the finding changes,
the acknowledgment stops applying and the workspace check fails again.

With a trusted monitor key and no other failures, `amc session verify` reports that the workspace verified with
quarantined sessions and exits with code 3. If this machine has a matching quarantine checkpoint, add
`--accept-quarantined` to allow exit 0. When this machine has no matching checkpoint, JSON reports
`rollbackChecked: false`. The `rollbackChecked` field covers only the quarantine journal. It records whether this
machine checked for a missing later quarantine change, while the quarantined session's verification still fails.
Use both `--accept-quarantined` and `--accept-unanchored-quarantine` to allow exit 0 without that journal check.
In both cases JSON still reports `ok: false` and `status: "verified-with-quarantine"`.

To lift quarantine, run `amc session verify --unquarantine SESSION_ID` from an owner's terminal. AMC appends a second
signed record and reports any remaining damage in the workspace check.

## JSONL recovery boundary

After upgrading, JSONL verification may flag an older sealed session with no events. The old seal attests to a fixed
empty value shared by all sessions. AMC cannot tell an always-empty session from one whose rows were deleted before
this version. Verification fails for that session. Export and `--continue` still work on intact sessions and show a notice.
Run `amc session verify --orphans` to review the finding. If you choose to acknowledge it, run
`amc session verify --quarantine SESSION_ID` from the owner's terminal. Quarantine preserves the original evidence
and leaves that session's verification failed. The workspace reports the quarantined session using the exit codes
described above.

The new seal signs the session ID and either its last event hash or an explicit empty value. A legacy seal signs
only the event hash, using the same signature as the event row. SQLite may accept an authentic legacy empty seal
when its global chain and local checkpoint verify. Links in the chain detect missing rows before later rows.
Removal of the newest rows is detected on the machine that wrote them by the head anchor described below.

The first successful new-format seal on this machine establishes a local seal checkpoint in the operator's AMC
home. If this machine wrote the session from its start, AMC marks the position immediately before its first event.
Otherwise AMC marks the current durable tail. Failure to save the mark never prevents sealing.
A new-format seal written earlier by another machine does not create or move this machine's mark.

On the machine that has the mark, replacing a new seal with an old-format one is detected. AMC refuses a legacy seal
in verification, history reads, writer preflight, and workspace exports when the session has an authenticated event
at or after the mark. On any other machine, and for sessions older than the mark, old-format seals are accepted as
before and cannot be told from forged ones. Verify reports the legacy count as `legacySeals` and whether it checked
the mark as `sealDowngradeChecked`. This is informational and leaves the default exit code unchanged. Use
`amc session verify --require-seal-check` where this guarantee matters. It exits 3 with `ok: false` and
`status: "seal-check-unavailable"` if the local mark is missing or an accepted legacy seal has no authenticated
position before the mark. Evidence that fails verification still exits 1.

## Head anchor: removal of the newest evidence

A hash chain shows that the records present fit together. It cannot show that nothing was cut off after the last
one. Deleting the newest session, or cutting the end of a session and stripping its seal, leaves a chain that
still fits together. So each time this machine seals a session, and each time a native agent turn ends with its
turn seal, AMC writes down in the operator's AMC home (outside the workspace) how many events the store held and the
hash of the last one. This is the head anchor. On SQLite it covers the evidence ledger; on JSONL it covers the
session event log (and the evidence ledger beside it). Both keep one chain across sessions, so removing a whole
session shortens that chain like any other cut.

`amc verify`, `amc verify all`, `amc evidence verify`, `amc session verify` and `amc agent-loop verify` compare
the store with that record. The store may have grown since; it may not be shorter, and it must still hold the same
event at the recorded position. If it does not, verification fails with exit 1 and says so in a sentence: this
machine recorded evidence up to position N; the store now ends at M, so evidence after M was removed or the store
was replaced by an older copy. JSON output reports `headAnchor: { checked, position, status }`,
and `newer` with the number of records after position N when there are any. The check follows this
machine's records, not the workspace's own files: a store this machine recorded must still be present and verified,
so deleting the evidence ledger or switching the workspace to another storage backend also fails.

The record belongs to one workspace identity: the fingerprint of the monitor key that verification checks the
evidence against (the value `--expect-monitor` pins). This machine also remembers which identity it anchored at each
path. When the evidence at a path now verifies under a different identity (the store was replaced by one signed with
another key, the workspace was re-created over old evidence, or the monitor key was rotated), verification exits 3
with `ok: false` and `status: "head-anchor-identity-changed"`, and says: this machine anchored a different
workspace identity at this path; the store was replaced or the workspace was re-created. No flag on the verify
commands changes this. Only `amc session accept-head --reason "<why>"`, run yourself in a terminal, clears it: it
adds a signed record, under the new identity, naming the old identity and your reason, and then moves this
machine's record.

A key rotation you run yourself carries the record forward without that step. `amc keys rotate --purpose
ledger-row` and `amc vault rotate-keys` have the old ledger key sign
a transition record naming the new key, the current end of each store and this machine's current record; the
record is added to the evidence ledger, and only then does this machine move its record to the new identity. The
command prints "Head anchor: carried to the new key". Verification accepts the change only when that record is in
the evidence ledger, is signed by the key this machine had recorded (never a key the store alone supplies), names
store ends that are still in the evidence, and every record this machine kept under the old identity still holds;
a cut made together with the rotation is still reported. Anything else (no record, a record signed by the new key,
a crash before this machine moved its record) stays `head-anchor-identity-changed`, exit 3. When the old key
cannot sign (a `key-compromise` rotation, a lost key, a provider-held key), and for the first bind of a provider key
for ledger-row (the record would use a row of the new delegation's quota), the change still completes, no record is
written, the command says so, and `amc session accept-head --reason "<why>"` is the step to take.

`amc init` records the identity only for the first workspace this machine sees at a folder with
no evidence store. Deleting `.amc` and running `amc init` again is open to anyone who can write the folder, so it
does not clear the outcome; init prints a line saying verification will report an identity change until you run
`amc session accept-head`.

What it detects: the end of the evidence cut off, or the store replaced by an older copy, on the machine that
wrote the evidence. Records written after the last session seal or turn end are not yet covered: a session that is
still open, or that stopped without a seal, can lose its newest rows unnoticed until something on this machine is
sealed again. Stripping a seal while leaving every event in place does not change the head; the seal checks
above cover that.

What it does not detect: anything on another machine, in CI, for an auditor, or after the AMC home was restored or
replaced, because none of those holds this machine's record. Anything that runs as your user outside a confined
shell can write the AMC home, and so can move or delete this machine's record together with the evidence: trusted
command hooks, MCP stdio servers, a session started with `--unsafe-unconfined-shell`, and any other process running
as you. The agent's confined shell cannot (on macOS the Seatbelt profile denies the AMC home and `.amc`; the
Bubblewrap and container backends were not reviewed for this). The head anchor gives no protection against a writer
of the AMC home. Only a record kept outside the machine gives you something to compare with: configure
signed ledger checkpoints with an RFC 3161 timestamp authority (`time.tsa`, see [Trusted time](TRUSTED_TIME.md)) and publish them to a public log
(`transparency.anchors`, see [Public anchoring](PUBLIC_ANCHORING.md)).

A signed checkpoint that stays in the workspace is not such a record, and it still narrows what can go unnoticed.
On any machine, with or without a head record, the verify commands fail when the ledger no longer holds the head of
its newest signed checkpoint. Rows removed after that head, or removed together with the checkpoint files that name
them, are not detected without a head record or a public log entry that someone compares.
[What verify can show, and what it cannot](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/security/verify-limits.md) lists these cases.

A path is read as the file system stores it, so a different-case spelling of the same folder, or a symlink to it,
reads the same record, and writes through either raise it. This machine also remembers, for each store it anchored
(by the hash of its first evidence-ledger row), the paths it anchored it at. A folder that has no record of its own
but holds a store this machine anchored elsewhere is one of two things:

- **A copy**, when the anchored path still holds that store, the store there fully verifies (signed chain and seals,
  under the same trust the verification uses and the identity recorded for that path), and it still holds every mark
  this machine recorded for that path (a snapshot handed to an auditor, an export or backup unpacked to look at).
  Checking it changes nothing and fails nothing on its own: verification reports
  `headAnchor.status: "copy"`, names the original (`copyOf`) and says whether the copy ends before the original's
  record (an older snapshot, not a cut), at it, or after it, with the exit code of "no record" (0, or 3 with
  `--require-head-anchor`). Evidence in the copy that differs from the original at or before that record is a fork:
  exit 1. Writes in a copy raise nothing. A session started in a copy is refused with the next step: run
  `amc session accept-head --reason "<why>"` there to make it its own store; the signed record names the split, and
  from then on the two do not check each other while the split copy's own record holds and the original stays
  live. A split copy still checks every other anchored path (an original that has since moved, for example), and a
  person re-anchoring it, or dropping the path it split from, ends the split.
- **The store moved**, when the anchored path is gone or holds something else (a moved folder, a cut copy put in
  its place behind a symlink, or a store there that no longer verifies or no longer holds its record; such a path is
  named in `headAnchor.anchorLost`, with a note that it no longer holds the evidence recorded there). The old path's record is checked (a cut is caught, exit 1), and until a person runs
  `amc session accept-head` at the new path, verification reads `head-anchor-reanchor-needed` (exit 3), because
  rows written there are not covered yet. After that the new path builds its own record and the old one stays
  checked beside it.

Telling a copy from a moved store costs one full verification of the store at each anchored path that still holds
this store, once per command (verification, `amc session accept-head`, or a session start in a folder without its own
record). A workspace at its own anchored path pays it only for a path it was split from.

Verification names other paths in `headAnchor.otherPaths`. Nothing is ever pushed out of this list: at its limit of 16
paths a new one is refused, and only `amc session accept-head` drops a path whose record no longer holds (it shows it
and signs it).

When this machine has no record (a new machine, CI, an auditor, a restored AMC home, or a path this machine has not
written at yet), verification says that
removal of the newest evidence cannot be detected here, reports `headAnchor.checked: false`, and keeps its exit
code. Add `--require-head-anchor` to any of the commands above to make that case exit 3 with `ok: false` and
`status: "head-anchor-unavailable"`. Writing the record never fails a write: if it cannot be saved, nothing is
recorded and verification reports the anchor as not checked. The head anchor never stops a session from being
read, continued or written. It changes verification results, and it stops the calls of agents while the store does not
hold the recorded place: AMC then cannot tell whether an owner made the rules of an agent stricter (see
[Stricter rules for one agent](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#stricter-rules-for-one-agent)).

Exported session bundles and the standalone verifier carry no machine record, so they behave as before; see
[Standalone verifier](STANDALONE_VERIFIER.md).

Evidence retention archives or removes payloads, never event rows, so it does not shorten the chain and needs no
change to the record. If you restore an older copy on purpose, or `amc verify --repair --apply` moved a failing
store aside, run `amc session accept-head --reason "<why>"` yourself in a terminal. It refuses agent mode, an
agent marker and a session without a terminal; it takes the vault passphrase typed at its own hidden prompt (it
refuses while `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE` is set, and asks even when the vault is open), or
an owner sign-in from `amc approvals login` with `--session-token-file`; it shows what will be accepted, asks you to
type `accept`, and needs the owner's signing key. That establishes an interactive terminal and knowledge of the
passphrase, not that a person is there: any process running as you that can type into a pseudo-terminal and knows the
passphrase passes it too. A factor such a process cannot hold (a passkey or hardware key) is not built (plan item
HP-49). The same rule applies to `amc session verify --quarantine` and `--unquarantine`, `amc memory show --accept`
and `--reject`, `amc memory retrieve --record-existing` and `amc skills review`. It adds a signed
`LEDGER_HEAD_ACCEPTED` record naming who accepted which older end and why, how the vault was unlocked and what was
checked (`actor.how`, `actor.checked`), and every cut it accepts under an earlier identity: after key changes,
accept-head lists, for each earlier identity verification still compares, which store was cut and by how many events,
and a key rotation refuses while any such record fails, so a cut is never carried across a key change unseen. The ends it accepts, and the place its own record takes in the evidence ledger, are part of
the signed record and are checked again while AMC holds the writer locks. Only after that record is saved does AMC
move this machine's record, to exactly those ends, and only if the evidence still holds them. Verification then
requires every such move on this machine to have its signed acceptance in the evidence ledger: the owner signature
must verify, the record must name this workspace and its identity, and for the evidence ledger the record must sit
at the position it signed. A record that fails any of these is ignored, and verification fails.

The same acceptance also covers this machine's session seal format cutover (the point after which a seal in the older,
unbound format is refused). When the accepted store no longer holds that point, because it ends before it or differs
there, the cutover would refuse every session start for good. Accept-head then says, before you type `accept`, that
accepting lowers seal protection for the evidence you accept: seals already in it, including older-format ones (which
anyone holding the ledger key can make, since one is the same bytes as a row signature), are no longer checked
against the old cutover. The signed record names the restart (`sealCutoverRestart`), and the new cutover is recorded
at the accepted end in the same step, so every later session still needs a current-format seal. A store that still
holds the cutover keeps it.

Any new JSONL session can start when the signed chain verifies and every remaining lifecycle finding is an eligible
orphan. A strict history read of an intact session isolates eligible orphan findings from other sessions. Reading
the session with the legacy empty seal still reports that finding. Workspace-wide history skips an eligible finding
only while its signed quarantine matches the evidence. Operations that need the complete history, such as
continuation outside a scoped native resume, rewind and schedule recovery, still refuse a quarantined session. Review unresolved findings with `amc session verify --orphans`
and use `amc session verify --quarantine SESSION_ID` to acknowledge one. AMC shows the existing orphan notice when native
start, export, or continuation can proceed. PostgreSQL writes session-bound seals with no local seal checkpoint in
this release.

## Session start authentication

Before a new session starts, AMC authenticates the existing history under the workspace's own keys, as the JSONL and
PostgreSQL writers do. On SQLite this covers the hash chain, the row signatures, receipts, session chains, seals and
lifecycle. A start refuses with the code `AMC_EVIDENCE_INTEGRITY`. The message names the first finding (the failing
row id when a row failed) and tells you to run `amc verify` to see every finding. The JSONL writer refuses with the
same code. Each distinct first finding is recorded at most once per hour per workspace, as a `SESSION_START_REFUSED`
ops audit row, so a retry loop does not grow the ledger without bound. A key the operator distrusts, and an AMC home
trust list that has expired or cannot be read, also refuse the start (see "Keep the AMC home trust list current" in
[TRUST_LIST.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TRUST_LIST.md)).

After a SQLite start authenticates the history, this machine records how far it got in its high-water store
(`session-start-verified:...` in `<AMC home>/state/high-water.json`). The record holds three things: the row count with
a digest of the last row, a digest of the session records sealed by then, and the time of the last full pass. The next
start checks that the marked row and the sealed records are unchanged. It authenticates the marked row again in full
(payload, event hash, link to the previous row, signature, receipt and its session's seal), then the rows written
since, and judges again only the sessions that can have changed. A pass raises the mark only when it authenticated
everything the mark covers. If the marked row is gone or different, or its content no longer hashes to its own event
hash, the start refuses and names that row.

The full check runs instead in these cases:

- the workspace's signed `.amc/amc.config.yaml` sets `sessions: { startAuthentication: full }`;
- the organisation floor sets `sessions: { startAuthentication: full }`;
- the last full pass on this machine is older than `FULL_START_MAX_AGE_MS`, which is 24 hours, or is recorded in the
  future (see below);
- there is no mark, the record of sealed sessions changed, or the store has another first row;
- a trust pin, distrust or revocation changed, or `amc session accept-head` ran;
- `AMC_EXPECTED_MONITOR_FINGERPRINT` does not match the workspace's monitor key;
- for a provider-bound `ledger-row` key: a delegation the record has not seen starts before the recorded position, a
  session to judge again holds a compaction, or the store has JSONL session rows;
- the fast path hit an error.

Choosing `full` needs no signature, because it only adds checks. A config whose signature exists but no longer
verifies, or a `sessions` value AMC cannot read, also gives `full`. The workspace setting binds only while the config
stays signed: someone who can write the workspace can delete both the setting and its signature, and an unsigned config
without the setting means `incremental`. Where that matters, set it in the organisation floor, which a workspace cannot
change.

Measured on a 50,001-row synthetic store on a shared 12-core development machine. A full start took 8.1 s when the
machine was lightly loaded and 9.4 to 11.8 s at a load average of about 22. One incremental authentication took a
median of 23 ms lightly loaded and 60 ms under load, and a whole incremental session open took 40 ms and 98 ms.

A workspace whose `ledger-row` key is held by a key provider (KMS) gets the incremental start too. The record then also
holds what the delegation checks accumulate: each stream's position and every delegation use number seen. A start
checks the rows written since against it, exactly as a full pass would: a reused or out-of-quota use number, a row
signed outside the delegation, a forged delegation marker and a receipt mismatch refuse the same way.

The record also lists every session record and every sealed session at the recorded point. If one of those has since
lost its record, or its seal, the start refuses and names it, as `amc verify` does. Without such a record (a first start
on this machine), a session whose seal or record is missing looks like a crash leftover. The start then proceeds past
it and names it in the orphan notice ("Sessions with incomplete records" above), while `amc verify` reports it.

A record dated in the future (the clock was ahead when it was written) takes the full check. When that check passes
under the current clock, the start records everything again and prints once that the old record was dated in the
future. No person needs to act.

The trade is deliberate. An incremental start does not notice a change to rows before the mark (other than the marked
row), or to a session record sealed before it. A session opened before the mark and sealed after it carries a fresh,
valid seal over its last row; a change to its earlier rows is not noticed by an incremental start either. Such a change is found by `amc verify` or `amc agent-loop verify`, which
always check everything. It is also found by the next full start, which happens at least every 24 hours on each
machine, or at once when `sessions.startAuthentication` is `full`. The mark is per machine, so a store copied to
another machine gets one full check there.

JSONL has one writer per workspace, not one per session. All current JSONL writers
hold a process-lifetime exclusive kernel mutex. AMC uses its existing SQLite
binding for the separate `writer.lock.coordination.sqlite` mutex file beside the
JSONL logs. That file is **not a session backend, usage journal or permission
record**. An empty coordinator or operations database cannot supply lost JSONL
history. Do not remove coordination files to try to make a live writer resumable.
The mutex is released by actual process exit; no elapsed timeout authorizes takeover.
Concurrent older binaries that do not implement this mutex, distributed/network
filesystems and cross-host takeover are outside this local-writer contract.

Before append descriptors open, resume authenticates the whole selected store,
native session identity, trust root and complete line boundaries, then repeats
the checks under the mutex. The signed per-session owner and expected head fence
must also permit transfer. The same checks protect CLI, ACP and SDK loading;
Studio adds its authenticated task owner, revision, intent, origin and CSRF rules.
Metadata inspection remains read-only and never grants append permission.

An interrupted turn is closed with signed synthetic recovery facts. An original
successful tool result remains successful evidence; an unanswered call remains
`TOOL_OUTCOME_UNKNOWN`. Outstanding model usage and tool reservations retain their
original identities and amounts. Missing original budget evidence is a refusal,
not a new allowance. An unresolved model reservation can still block the next
turn under the unchanged signed budget policy. Recovery does not fabricate usage,
approve a pending request, rerun an acknowledged side effect, or reinterpret an
unpriced request as free.

Continuation starts only when the operator submits a **new explicit turn**.
Original admitted inputs and pending inbox IDs remain in the signed history and
the recovery-boundary audit, but are not automatically replayed. A released
normally completed turn or user-cancelled turn can accept that new turn. A session
stopped by a parent or policy hook cannot be promoted to an uncontrolled standalone
agent. A delegated child requires its original parent controller; unresolved child
sessions also block standalone parent recovery. Restore or finish the original
controlling workflow rather than dropping its grants, abort signals or stop rules.

Original JSONL bytes are never truncated or silently rewritten. Even a parseable
last record without its newline is not an append-safe boundary. Restore complete
original evidence before trying again. Existing local signing and filesystem
authority do not prove that an entire valid snapshot was never rolled back;
independent saved head/checkpoint evidence remains necessary for that assertion.
Power-loss durability is unchanged. Retained-output decryption is still a
separate authorized operation, not part of metadata eligibility.

In the Node SDK, use `inspectJsonlSessionRecovery({workspace, sessionId, agentId})`
from `agent-maturity-compass/sdk/native` for read-only eligibility, and use the
existing `client.resumeSession(sessionId)` for actual ownership transfer. Readiness
can change before transfer; handle its refusal and refresh rather than falling
back to `newSession()`. Studio shows the same eligible recovery state and requires
**Refresh status** after lost observation or a lost control response.

This document describes the implementation contract. Qualification is recorded
separately in the [writer-resume](https://github.com/AgentMaturity/AgentMaturityCompass/tree/main/AMC_OS/RESEARCH/2026-09-10-native-jsonl-writer-resume) and
[recovery-control-gap](https://github.com/AgentMaturity/AgentMaturityCompass/tree/main/AMC_OS/RESEARCH/2026-09-10-native-recovery-control-gap) receipts; source authoring alone is
not a passed restart, installed-package, browser or platform test.
