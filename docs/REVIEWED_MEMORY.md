# Reviewed reasoning memory

Reasoning memory (`amc memory writeback`, `POST /api/v1/memory/reasoning/writeback`) stores a short lesson taken from an agent's episode record, for later readers to load for a named consumer (`score`, `recommendation`, `fixer` or `studio`) through `amc memory retrieve`, `GET /api/v1/memory/reasoning` and the Studio memory panel. Text that an agent's run produced and later readers load is a path for injected instructions and for personal data to stay around. Since HP-18 a person reviews each new lesson before anything reads it.

## How the gate works

- Every new writeback is stored with `status: "pending"`, whoever runs it (a person at the CLI, Studio, or an API client), because the text comes from the agent's episode either way. Its receipt says `decision: "held-for-review"`.
- Retrieval returns only `status: "active"` items. A pending or rejected item never reaches a consumer, the Studio memory panel or the API list.
- A writeback that repeats an existing lesson merges into it and keeps that item's status, so repeating a lesson cannot promote a pending or rejected item.
- `amc memory retrieve --pending` lists the items waiting for review, with their text on one line.
- `amc memory show <id>` shows one item in full.
- `amc memory show <id> --accept` makes the item active: it loads from then on.
- `amc memory show <id> --reject` marks the item rejected and removes its summary text. Its fingerprint stays, so the same lesson written again merges into the rejected item and stays out of retrieval.

Accept and reject are person-only. They refuse in agent mode, in a shell that carries a coding agent's marker, without a terminal on stdin and with `AMC_NO_SIGN=1`. Before changing the item, AMC writes a signed ledger row (audit type `REASONING_MEMORY_REVIEW`) with the decision, the agent and memory IDs, the item's SHA-256 digest, its fingerprint and the SHA-256 of its summary, never the text. If that row cannot be written, the item is not changed. AMC also refuses an item whose stored digest does not match its own fields (it was edited after it was written), and an item that changed between the signed row and the update. There is no API route for accept or reject.

## Existing memory

Items written before this change keep `status: "active"` and keep loading as before; nothing that loaded without review stops loading. Only new writebacks are held. To review an old item, there is no command: it was accepted when it was written.

## Limits, stated plainly

- The gate covers reasoning memory only. Correction lessons (`amc memory-extract`, `memory-advisories`, prompt-pack lesson transfer) are written by a person from verified corrections and are not gated here. Instruction files an agent edits (`AMC.md`, `AGENTS.md` and the others) are covered by folder trust and the shared text scan ([AGENT_LOOP_CONTINUITY.md](AGENT_LOOP_CONTINUITY.md)), not by this review.
- AMC's native agent loop does not inject reasoning memory into model prompts. Its readers today are `amc memory retrieve`, the API and the Studio memory panel; the consumer names are labels a caller passes, and no scoring or fixer code reads the store itself.
- Items are files under the agent's `.amc` folder. Someone who can write that folder can still edit an item or set its status by hand; under the coding setup the native file tools cannot reach `.amc`. A later edit to an accepted item is not detected at retrieval.
- Review records who reviewed only as "a person at a terminal"; it does not name a signed-in user and does not use the two-reviewer approval chain.
- Pending items expire at their TTL like any other item. An expired pending item keeps its text until it is removed by hand.

## Subject requests

The signed subject request workflow ([SUBJECT_RIGHTS.md](SUBJECT_RIGHTS.md)) does not search or erase memory stores; it lists them under `compaction-and-memory` as manual action. Pending items live in the same store as accepted ones and fall under the same manual action. To remove a pending item that holds a subject's data, run `amc memory show <id> --reject`, which deletes its summary text and keeps a signed record of the decision. Evidence references and an accepted item's text are removed by hand.
