/** Watch: the last seven days of one agent in numbers. The last step is only for who may see everything. */
import { toolName } from "../../rules/ruleWords.js";
import { many, quietWeek, seeRefused, type Answer, type Look } from "./look.js";

export function readWatch(look: Look): Answer {
  const { agentId, sees } = look, week = look.week(), waiting = look.waiting(agentId), see = { label: "See what it did", page: `./agent-runs?agent=${encodeURIComponent(agentId)}`, command: `sessions list --chats --agent ${agentId}` };
  const decide = { label: "Answer its question", page: "./approvals", command: "approvals" };
  if (week === null) return { state: "empty", brief: "Nothing yet", says: "There is no record in this folder that AMC can read yet. It begins with the first chat.", facts: [], steps: [{ label: "Open a chat", page: "./chat?chat=new", command: "chat" }], at: null };
  const { chats, steps, changes, commands, pages, refused, last, working } = week.get(agentId) ?? quietWeek();
  if (chats === 0 && steps === 0 && waiting === 0) return { state: "empty", brief: "Quiet for 7 days", says: "This agent did nothing in the last 7 days.", facts: [], steps: [{ label: "Open a chat", page: "./chat?chat=new", command: "chat" }, see], at: null };
  const did = [...(changes > 0 ? [many(changes, "change to files", "changes to files")] : []), ...(commands > 0 ? [many(commands, "command")] : []), ...(pages > 0 ? [many(pages, "web page")] : [])].join(", ");
  return { state: waiting > 0 ? "look" : "good", brief: waiting > 0 ? `${many(waiting, "question")} for you` : working ? "Works now" : many(chats, "chat"), at: null,
    says: `${working ? "It works now. " : ""}In the last 7 days it worked in ${many(chats, "chat")} and took ${many(steps, "step")}.${waiting > 0 ? ` ${waiting === 1 ? "One question waits" : `${waiting} questions wait`} for a person.` : ""}`,
    facts: [{ label: "Chats", value: `${chats}` }, { label: "Steps", value: `${steps}` }, ...(did === "" ? [] : [{ label: "Among them", value: did }]), { label: "Refused", value: `${refused}` },
      ...(waiting > 0 ? [{ label: "Waits for a person", value: `${waiting}` }] : []),
      ...(sees === "all" && last !== null ? [{ label: "Last step", value: `${toolName(last.tool)}, ${new Date(last.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` }] : [])],
    steps: [...(waiting > 0 ? [decide] : []), see, ...(refused > 0 ? [seeRefused(look)] : [])] };
}
