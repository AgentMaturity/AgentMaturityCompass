# Reviewed reasoning memory

Reasoning memory (`amc memory writeback`, `POST /api/v1/memory/reasoning/writeback`) stores a short lesson taken from an agent's episode record, for later readers to load for a named consumer (`score`, `recommendation`, `fixer` or `studio`, with `native` available separately) through `amc memory retrieve`, `GET /api/v1/memory/reasoning` and the Studio memory panel. Text that an agent's run produced and later readers load is a path for injected instructions and for personal data to stay around. A person reviews each new lesson before anything reads it.

## Withdrawal and older clients

After the first signed native withdrawal, older clients that do not recognize the withdrawal record may refuse all reviewed memory in that workspace. Upgrade other readers before removing a grant. A failed file refresh can leave old text on disk even though future recall checks reject that grant. Keep the file private and run `amc memory retrieve --agent <id> --rebuild-native` to refresh it. Withdrawal keeps the source lesson and earlier signed sessions.

## How the gate works

- Every new writeback is stored with `status: "pending"`, whoever runs it (a person at the CLI, Studio, or an API client), because the text comes from the agent's episode either way. Its receipt says `decision: "held-for-review"`.
- The `status` field is not trusted: anyone who can write the agent's `.amc` folder can edit it. An item loads only when all of these hold:
  1. its fields hash to the `itemSha256` it stores;
  2. when it has an artifact signature (`<item>.json.sig`, written when the workspace has signing keys), the signature verifies against the workspace key;
  3. the newest signed, sealed ledger decision about this agent and memory ID approves exactly this digest: a person's accept (audit type `REASONING_MEMORY_REVIEW`, decision `accept`) or an entry in the one-time list of pre-gate items (audit type `REASONING_MEMORY_BASELINE`, below). Rows are applied in ledger order, so a later reject, or a later accept of another digest, cancels every earlier approval of that memory ID, a list entry included. A list entry never changes a memory ID that has any review row. The rows are checked through the ledger chain up to the newest of them, and a malformed row holds every active item.
- Anything else is held, not loaded: a pending item, an active item no signed row names, an item whose digest or signature does not check out, a file that cannot be read or parsed (item files are read without following a link and only up to 1 MiB), an item whose ID or agent does not match its file name and folder (for example a copy of an accepted item under another name), and every active item when the signed rows cannot be verified. A misplaced item is also never merged into, expired or saved again.
- Only the review command can start a ledger session whose name begins `memory-review-` or `memory-baseline-`; the ledger refuses any other writer there (an agent naming such a session through the bridge, for example), and only rows from sessions the review command started count. `amc memory retrieve --pending` lists each held item with the reason, its digest and its text on one line. Rejected and expired items are never loaded and are not listed.
- A writeback that repeats an existing lesson merges into it. A pending or rejected item keeps its status; an accepted item changes, so it goes back to pending and needs review again.
- `amc memory show <id>` shows one item in full with its digest.
- `amc memory show <id> --accept <digest>` makes the item active and signs the decision (it also accepts, one by one, an active item that does not load, such as an old item without a verifying signature); `--reject <digest>` marks it rejected, removes its summary text and signs the decision. The digest is the one `show` printed, and is required. The fingerprint of a rejected item stays, so the same lesson written again merges into it and stays out of retrieval.

Accept and reject refuse in agent mode, in a shell that carries a coding agent's marker, without a terminal on stdin and with `AMC_NO_SIGN=1`, and take the vault passphrase typed at their own hidden prompt (refused while `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE` is set), or an owner sign-in with `--session-token-file`. That shows an interactive terminal and knowledge of the passphrase, not that a person is there: a process running as you that can type into a pseudo-terminal and knows the passphrase passes too (plan item HP-49). The signed row records how the vault was unlocked and what was checked (`actor`). They refuse when the item on disk is neither pending nor active, its digest is not the one given, its fields do not match its digest, or its artifact signature does not verify. The signed row carries the decision, the agent and memory IDs, the digest reviewed, the digest of the resulting item, the fingerprint and the SHA-256 of the summary, never the text. It is written first; the item is then written only if the file still holds the reviewed item, so an item swapped after `show` is never accepted. There is no API route for accept or reject.

## Existing memory

Items written before this change were never reviewed, and an item planted by hand can claim to be old, so `status: "active"` alone no longer loads anything. Run once, as a person, right after upgrading:

```bash
amc memory retrieve --pending                       # read what is held, including the old active items
amc memory retrieve --record-existing               # print the list it would sign, and its list digest
amc memory retrieve --record-existing <listSha256>  # sign exactly that list
```

Without a digest, `--record-existing` only prints: each item's ID, digest and written time, and in full (escaped, never shortened) every field a consumer loads: lesson type, consumers, affected resource, evidence references and the whole summary. Then come the items left off the list with the reason, and the SHA-256 of the list (the sorted IDs and digests; each digest covers every field of its item, so the list digest binds exactly what was shown). With the digest it signs one ledger row carrying the list and its digest, under the same person-at-a-terminal rules as accept, and only when the items on disk still give that digest. It refuses a second time for the same agent, so no later item can join the list.

Only active items whose digest checks out and whose artifact signature verifies against the workspace key go on the list. An item a person already accepted or rejected is left off: a list entry never overrides a per-item decision, and when records are read, a list entry is ignored for any memory ID a review row decided, whatever their order. An item without a verifying signature (for example one written while the workspace had no signing keys, or one planted by hand) is left off and needs its own `amc memory show <id> --accept <digest>`.

**What signing vouches for:** that you read every listed item and want each to load for every consumer it names. The signature check shows that AMC's own writer, with this workspace's key, wrote the item; it does not show that the text is harmless, and someone who held the key could have signed a planted item. **Until a person signs the list, items written before this change are held and do not load** (they are listed by `--pending` with the reason). This is a deliberate break from "nothing that loaded before stops loading": the moment the gate first applies cannot be made safe automatically, because an agent could have created items before any list existed.

## Limits, stated plainly

- The gate covers reasoning memory only. Correction lessons (`amc memory-extract`, `memory-advisories`, prompt-pack lesson transfer) are written by a person from verified corrections and are not gated here. Instruction files an agent edits (`AMC.md`, `AGENTS.md` and the others) are covered by folder trust and the shared text scan ([AGENT_LOOP_CONTINUITY.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AGENT_LOOP_CONTINUITY.md)), not by this review.
- The native agent can search only lessons explicitly shared with `native` and individually accepted. It needs a signed `memory_search` tool grant. Results carry the review event ID and are treated as untrusted data. Studio owners can remove an individual grant under Held memory. See `docs/adr/029-file-memory-with-fts5.md` in the source repository for expiry, receipts and rebuilding. The other consumer labels do not establish that scoring or fixer code reads the store.
- Someone who holds the workspace signing keys can write rows and signatures that pass these checks. The gate stops an agent that can write item files, not a key holder.
- Each retrieval verifies the ledger chain up to the newest review row, so it costs a ledger verification. Workspaces without signing keys write items without artifact signatures; those items rely on the digest and the signed row alone.
- The review screens print an item ID only in the form AMC writes (`mem_` and 16 hex characters) and a digest only as 64 hex characters, otherwise `(invalid)`; every other text from an item file is shown with control and direction characters escaped. `--json` output is JSON with DEL, C1 controls and direction marks also written as `\uXXXX` escapes (plain JSON encoding leaves those raw), so it stays valid JSON and a terminal acts on none of them.
- Review records who reviewed only as "a person at a terminal"; it does not name a signed-in user and does not use the two-reviewer approval chain.
- Pending items expire at their TTL like any other item. An expired pending item keeps its text until it is removed by hand.

## Subject requests

The signed subject request workflow ([SUBJECT_RIGHTS.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SUBJECT_RIGHTS.md)) does not search or erase memory stores; it lists them under `compaction-and-memory` as manual action. Pending items live in the same store as accepted ones and fall under the same manual action. To remove a pending item that holds a subject's data, run `amc memory show <id> --reject <digest>`, which deletes its summary text and keeps a signed record of the decision. Evidence references and an accepted item's text are removed by hand.
