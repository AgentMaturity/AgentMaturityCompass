/** Fleet: all agents of this folder in one line each: who works, who waits, who is stopped. */
import { nameOf, quietWeek, many, type Answer, type Look } from "./look.js";

export function readFleet(look: Look): Answer {
  const agents = look.agents(), week = look.week(), open = { label: "Open all agents", page: "./fleet", command: "fleet status" }, add = { label: "Connect an agent", page: "./connect?what=agent", command: "agent add" };
  const rows = agents.map((id) => ({ id, ...(week?.get(id) ?? quietWeek()), waiting: look.waiting(id), stopped: look.stopped(id) }));
  const working = rows.filter((row) => row.working && !row.stopped), waiting = rows.filter((row) => row.waiting > 0), stopped = rows.filter((row) => row.stopped);
  // Only its members, an owner and an auditor may read about an agent in the making (assertVisible in src/a4/a4Router.ts).
  const closed = new Set(look.sees === "all" ? [] : (look.projects() ?? []).filter((row) => row.deployed_release_id === null).map((row) => row.agent_id));
  const named = (id: string): string => closed.has(id) ? "One in the making" : nameOf(look.workspace, id);
  const names = (some: typeof rows): string => look.ownAgentOnly ? String(some.length) : some.length === 0 ? "Nobody" : `${some.slice(0, 3).map(({ id }) => named(id)).join(", ")}${some.length > 3 ? ` and ${some.length - 3} more` : ""}`;
  const busy = rows.filter(({ steps, chats }) => steps + chats > 0).length;
  return { state: waiting.length + stopped.length > 0 ? "look" : "good", at: null,
    brief: waiting.length > 0 ? `${waiting.length} ${waiting.length === 1 ? "waits" : "wait"} for you` : working.length > 0 ? `${working.length} of ${agents.length} work` : many(agents.length, "agent"),
    says: look.ownAgentOnly ? "These counts cover this agent only." : `${agents.length === 1 ? "You have one agent." : `You have ${agents.length} agents.`} ${working.length === 0 ? "Nobody works right now." : `${working.length} ${working.length === 1 ? "works" : "work"} right now.`}${waiting.length > 0 ? ` ${waiting.length} ${waiting.length === 1 ? "waits" : "wait"} for a person.` : ""}`,
    facts: [{ label: "Agents", value: `${agents.length}` }, { label: "At work now", value: names(working) }, { label: "Wait for a person", value: names(waiting) }, { label: "Stopped", value: names(stopped) },
      { label: "Worked in the last 7 days", value: `${busy} of ${agents.length}` }],
    steps: waiting.length > 0 ? [{ label: "Answer the questions", page: "./approvals", command: "approvals" }, open] : [open, add] };
}
