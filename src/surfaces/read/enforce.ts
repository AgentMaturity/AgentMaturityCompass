/** Enforce: what happens to each kind of step, in the words of the rules page, and how often AMC said no in the last seven days. */
import { rulesView } from "../../rules/listView.js";
import { readAgentRules } from "../../governor/agentRules.js";
import { settingsOf } from "../../settings/settingsStore.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { many, seeRefused, type Answer, type Look } from "./look.js";

/** The rules allow helpers, and a person switches them on: for this chat, or for the new ones. */
function hasHelpers({ helpers, workspace, person }: Look): boolean {
  if (helpers !== undefined) return helpers;
  try { return settingsOf(person === undefined ? terminalPerson(workspace) : person).get("chat.helpers") === true; } catch { return false; }
}

export function readEnforce(look: Look): Answer {
  const { workspace, agentId } = look, change = { label: "Change what it may do", page: "./ai-rules", command: "rules show" };
  const { problem, rows } = rulesView(workspace), refused = look.week()?.get(agentId)?.refused ?? 0;
  const stop = look.stopped(agentId), own = readAgentRules(workspace, agentId);
  const no = [{ label: "Refused in the last 7 days", value: many(refused, "step") }];
  if (stop) return { state: "look", brief: "Stopped", says: "This agent is stopped. It can do nothing until a person lets it go on.", facts: no, steps: [{ label: "See the stop", page: "./stop-all" }, change], at: null };
  if (own.state === "refused") return { state: "look", brief: "Everything is refused", says: "AMC cannot check this agent's own rules, so it refuses every step. An owner has to save them again.", facts: no, steps: [change], at: null };
  if (rows.length === 0) return { state: "look", brief: "Everything is refused", says: problem ?? "AMC cannot read the rules of this folder, so it refuses every step.", facts: no, steps: [change], at: null };
  if (rows.some(({ sentence }) => sentence.includes("could not check the rules"))) return { state: "look", brief: "Rules need a look", says: "AMC could not check the rules of this folder, so it refuses every step. An owner has to look at them.", facts: no, steps: [change], at: null };
  const alone = rows.filter(({ id, on, sentence }) => id === "helpers" && on && sentence.startsWith("Yes") && !hasHelpers(look));
  const free = rows.filter((row) => row.on && row.sentence.startsWith("Yes, without a question") && !alone.includes(row)), asks = rows.filter(({ on, sentence }) => on && sentence.startsWith("Yes, after a yes"));
  const never = rows.filter((row) => !free.includes(row) && !asks.includes(row) && !alone.includes(row)), list = (some: typeof rows): string => some.map(({ title }) => title).join(", ");
  const parts = [...(free.length > 0 ? [`${free.length} without a question`] : []), ...(asks.length > 0 ? [`${asks.length} after your yes`] : []), ...(never.length > 0 ? [`${never.length} not at all`] : [])], off = look.helpers === undefined ? "Off in new chats" : "Off in this chat";
  return { state: free.length + asks.length > 0 ? "good" : "look", brief: asks.length > 0 ? `Asks before ${many(asks.length, "kind")}` : free.length > 0 ? "Asks before nothing" : "May do nothing", at: null,
    says: `Of the ${rows.length} kinds of steps, it may do ${parts.join(", ")}.${alone.length > 0 ? ` Helpers are ${off.toLowerCase()}.` : ""}`,
    facts: [...(free.length > 0 ? [{ label: "Without a question", value: list(free) }] : []), ...(asks.length > 0 ? [{ label: "Asks first", value: list(asks) }] : []),
      ...(never.length > 0 ? [{ label: "Not allowed", value: list(never) }] : []), ...(alone.length > 0 ? [{ label: off, value: list(alone) }] : []), ...(own.state === "none" ? [] : [{ label: "Stricter rules of its own", value: "Yes" }]), ...no], steps: [change, { label: own.state === "none" ? "Give it stricter rules" : "Its stricter rules", page: `./agent-rules?agent=${encodeURIComponent(agentId)}#own` }, ...(refused > 0 ? [seeRefused(look)] : [])] };
}
