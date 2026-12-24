/** Which project a person gave each of their chats, by the numbers of the signed records: for `amc usage --by project`. */
import { earlierParts } from "../studio/nativeTaskDelete.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { LOCKED, listChats, type ChatRowOptions } from "./chatRows.js";

export const NO_PROJECT = "no project";
export interface ProjectsOfChats {
  /** The project of every record of the person's chats: also of the part before another AI took over, and of the helpers that a chat started. */
  readonly bySession: ReadonlyMap<string, string>;
  readonly notes: readonly string[];
}

export function projectsOfChats(workspace: string, agentIds: Iterable<string>, options: ChatRowOptions = {}): ProjectsOfChats {
  const bySession = new Map<string, string>(), notes = new Set<string>(), started: (readonly [parent: string, child: string])[] = [];
  let kept: readonly NativeTaskDescriptor[] = [];
  try { kept = [...new NativeTaskDescriptors(workspace).scan()]; } catch { /* the list says so in its notes */ }
  for (const agentId of new Set(agentIds)) {
    const list = listChats(workspace, agentId, options);
    // The names of the chats are not in the report, so it does not need an open vault.
    for (const note of list.notes) if (note !== LOCKED) notes.add(note);
    for (const row of list.rows) for (const session of [row.sessionId, ...earlierParts(kept, row.number).map(part => part.sessionId)])
      if (session !== null) bySession.set(session, row.project ?? NO_PROJECT);
    if (started.length === 0) for (const { session_id, meta_json } of list.history.events) {
      if (!meta_json.includes('"childSessionId"')) continue;
      const { childSessionId } = JSON.parse(meta_json) as { childSessionId?: unknown };
      if (typeof childSessionId === "string") started.push([session_id, childSessionId]);
    }
  }
  for (let before = -1; before !== bySession.size;) {
    before = bySession.size;
    for (const [parent, child] of started) if (bySession.has(parent) && !bySession.has(child)) bySession.set(child, bySession.get(parent)!);
  }
  return { bySession, notes: [...notes] };
}
