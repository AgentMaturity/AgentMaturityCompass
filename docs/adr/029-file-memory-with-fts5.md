# ADR 029. Search reviewed lessons from a native session

Implemented locally on 13 December 2026 for owner review. The local implementation uses the existing per-agent memory review and signed tool policy. Granting the tool does not share earlier lessons.

## Share a lesson

1. For an existing episode, run `amc memory writeback <episode> --agent <id> --consumer native`. Include any other intended consumers in the comma-separated list. The default list excludes native recall.
2. Run `amc memory show <memory-id> --agent <id>`. Read the summary and source references. The summary may reach the agent's model, so exclude private data. To approve those exact bytes from an operator terminal, use `amc memory show <memory-id> --agent <id> --accept <digest>`.
3. To permit queries, add `{ name: memory_search, actionClass: READ_ONLY }` under `tools.allowedTools` in `.amc/tools.yaml`. Review the policy and run `amc tools sign`. A compiled policy must also expose the tool.
4. Start a later run with workspace tools enabled. Ask the agent to use `memory_search` with a query such as `{"query":"release manifest"}`. The query matches every word. It accepts 1 to 16 words within 256 characters and returns five matches by default, at most ten. Only the current agent's lessons are eligible.

## Verify or remove an entry

Each result links to the signed acceptance through `reviewEventId`. The memory ID locates the original episode references through `amc memory show`. The review attests which summary was accepted. A claim within it can still be wrong. AMC labels results as untrusted data and escapes embedded AMC fence markers.

To delete a lesson from recall, show the item again and use the current digest with `amc memory show <memory-id> --agent <id> --reject <digest>`. This signs a rejection, returns its audit event ID, clears the stored summary and rewrites the Markdown view. Prior sessions, backups, the source episode and the audit trail keep their own retention rules.

## Storage and limits

The agent's `memory/reasoning/native.md` lives under its AMC root, alongside the signed item store. The default root is usually `.amc`. The Markdown file contains one indented JSON record per entry. Each line must match the current item and signed individual review exactly. A historical bulk approval cannot enable recall. Restoring a stale Markdown file cannot restore a rejected lesson against the current ledger.

Studio’s Held memory page shows the item ID, signed review event, expiry and file status. A signed-in owner can withdraw native recall for one specific review. This preserves the original item and any other consumers. The API lists metadata through `GET /api/v1/memory?agentId=<id>`. Studio submits the selected `memoryId` and `reviewEventId` to `DELETE` at the same URL, with the current session’s same-origin proof. The response contains the signed removal event ID and whether the file was refreshed. A stale selection cannot cancel a later acceptance.

The view holds up to 32 entries and 64 KiB per agent. A 33rd acceptance evicts the oldest acceptance in ledger order. Removing a newer entry does not reverse that eviction. Within this window, the file includes the newest sequence of eligible lines that fits in 64 KiB including JSON escapes and line endings. Older lines omitted for space can fit again on a later rebuild. The underlying reviewed items keep their own retention period.

Expiry takes effect at query time. A malformed item is excluded without returning its contents. If the file is missing, stale or damaged, run `amc memory retrieve --agent <id> --rebuild-native`. The rebuild uses current signed grants and valid unexpired items. It neither grants access nor signs a new review. A failed refresh can leave old text on disk. The signed decision still governs recall.

Each query rebuilds a small in-memory SQLite FTS5 database from verified, unexpired rows. This implementation differs from the proposed persistent side database. The 32-item limit keeps rebuilding bounded, avoids storing another copy of private text and prevents a stale index after withdrawal. The cost is a ledger check on every call.

Run `pnpm exec vitest run tests/nativeMemorySearch.test.ts tests/reasoningMemoryGate.test.ts` to exercise the native path and the review checks.
