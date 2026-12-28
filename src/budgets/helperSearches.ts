/** What the web searches of the helpers of a chat cost. Their prices stand in the records of the helpers, not in the one of the chat. */
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import type { EvidenceEvent } from "../types.js";
import { searchesUsd } from "./searchCost.js";

const helpersIn = (rows: readonly EvidenceEvent[]): string[] => rows.filter(({ event_type }) => event_type === "agent_delegation_started")
  .map(({ meta_json }) => String((JSON.parse(meta_json) as { childSessionId?: unknown }).childSessionId));

/** In dollars. `chat` holds the rows of the chat itself. Only the records of its helpers are read, and those of theirs. */
export function helperSearchesUsd(workspace: string, chat: readonly EvidenceEvent[]): number {
  const helpers = new Set(helpersIn(chat));
  if (helpers.size === 0) return 0;
  const store = openSessionEventStore(workspace, undefined, { readOnly: true });
  try {
    let usd = 0;
    for (const id of helpers) {
      const rows = store.readSessionEvents(id).map(row => evidenceWithOpenedMetadata(workspace, row));
      for (const one of helpersIn(rows)) helpers.add(one); // this loop comes to them as well
      usd += searchesUsd(rows, session => session === id);
    }
    return usd;
  } finally { store.close(); }
}
