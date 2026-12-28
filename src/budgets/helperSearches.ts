/** What the web searches of the helpers of a chat cost. Their prices stand in the records of the helpers, not in the one of the chat. */
import type { EvidenceEvent } from "../types.js";
import { readDisplayEvents } from "./displayEvents.js";
import { searchesUsd } from "./searchCost.js";

/** In dollars, with the helpers of a helper. `chat` holds the rows of the chat itself, so a chat without a helper costs no second look. */
export function helperSearchesUsd(workspace: string, sessionId: string, chat: readonly EvidenceEvent[]): number {
  if (!chat.some(({ event_type }) => event_type === "agent_delegation_started")) return 0;
  const rows = readDisplayEvents(workspace), helpers = new Set<string>();
  for (const { event_type, session_id, meta_json } of rows) if (event_type === "agent_delegation_started" && (session_id === sessionId || helpers.has(session_id)))
    helpers.add(String((JSON.parse(meta_json) as { childSessionId?: unknown }).childSessionId));
  return searchesUsd(rows, id => helpers.has(id));
}
