/** Enforce: what happens to each kind of step, in the words of the rules page, and how often AMC said no in the last seven days. */
import { planTools } from "../../a4/planTools.js";
import { toolName } from "../../rules/ruleWords.js";
import { rulesView } from "../../rules/listView.js";
import { readAgentRules } from "../../governor/agentRules.js";
import { many, type Answer, type Look } from "./look.js";

export function readEnforce(look: Look): Answer {
  const { workspace, agentId } = look, change = { label: "Change what it may do", page: `./agent-rules?agent=${encodeURIComponent(agentId)}`, command: "rules show" };
  const { problem, rows } = rulesView(workspace), refused = look.week()?.get(agentId)?.refused ?? 0;
  const stop = look.stopped(agentId), own = readAgentRules(workspace, agentId);
  const no = [{ label: "AMC said no in the last 7 days", value: many(refused, "time") }];
  if (stop) return { state: "look", brief: "Stopped", says: "This agent is stopped. It can do nothing until a person lets it go on.", facts: no, steps: [{ label: "See the stop", page: "./stop-all" }, change], at: null };
  if (own.state === "refused") return { state: "look", brief: "Everything is refused", says: "AMC cannot check this agent's own rules, so it refuses every step. An owner has to save them again.", facts: no, steps: [change], at: null };
  if (rows.length === 0) return { state: "look", brief: "Everything is refused", says: problem ?? "AMC cannot read the rules of this folder, so it refuses every step.", facts: no, steps: [change], at: null };
  const plan = rows.some(({ sentence }) => sentence.includes("could not check the rules")) ? null : planTools(workspace, agentId);
  if (plan !== null) return ofSetup(look, plan, [...(own.state === "none" ? [] : [{ label: "Stricter rules of its own", value: "Yes" }]), ...no], change);
  if (rows.some(({ sentence }) => sentence.includes("could not check the rules"))) return { state: "look", brief: "Rules need a look", says: "AMC could not check the rules of this folder, so it refuses every step. An owner has to look at them.", facts: no, steps: [change], at: null };
  const free = rows.filter(({ on, sentence }) => on && sentence.startsWith("Yes, without a question")), asks = rows.filter(({ on, sentence }) => on && sentence.startsWith("Yes, after a yes"));
  const never = rows.filter((row) => !free.includes(row) && !asks.includes(row)), list = (some: typeof rows): string => some.map(({ title }) => title).join(", ");
  const parts = [...(free.length > 0 ? [`${free.length} without a question`] : []), ...(asks.length > 0 ? [`${asks.length} after your yes`] : []), ...(never.length > 0 ? [`${never.length} not at all`] : [])];
  return { state: free.length + asks.length > 0 ? "good" : "look", brief: asks.length > 0 ? `Asks before ${many(asks.length, "kind")}` : free.length > 0 ? "Asks before nothing" : "May do nothing", at: null,
    says: `Of the ${rows.length} kinds of steps, it may do ${parts.join(", ")}.`,
    facts: [...(free.length > 0 ? [{ label: "Without a question", value: list(free) }] : []), ...(asks.length > 0 ? [{ label: "Asks first", value: list(asks) }] : []),
      ...(never.length > 0 ? [{ label: "Not allowed", value: list(never) }] : []), ...(own.state === "none" ? [] : [{ label: "Stricter rules of its own", value: "Yes" }]), ...no], steps: [change] };
}

/** An agent with a finished Setup has the tools that its plan names, and no other. The rules of the folder say when it asks. */
function ofSetup(look: Look, tools: readonly string[], more: Answer["facts"], change: Answer["steps"][number]): Answer {
  // Only its members, an owner and an auditor may read a project, as on the card of A4.
  const project = look.sees === "counts" ? undefined : look.projects()?.find(({ agent_id, stage }) => agent_id === look.agentId && stage !== "retired");
  return { state: "good", brief: tools.length === 0 ? "Uses no tools" : many(tools.length, "tool"), at: null,
    says: tools.length === 0 ? "The Setup of this agent gives it no tools. It gives advice only." : `The Setup of this agent gives it ${many(tools.length, "tool")} and no other.`,
    facts: [...(tools.length === 0 ? [] : [{ label: "Its tools", value: tools.map(toolName).join(", ") }]), ...more],
    steps: [...(project ? [{ label: "Open its plan", page: `./a4Project?project=${encodeURIComponent(project.project_id)}`, command: "a4 list" }] : []), change] };
}
