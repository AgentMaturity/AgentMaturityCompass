// Fewer tools for one chat. The person ticks what the AI may use, and the choice goes out with the first message
// (startOptions in chat/send.js). It can only take tools away: which tools there are is decided by the signed rules.
import { html } from "../look/html.js";

const GROUPS = [
  ["Read files", ["fs.read", "memory_search"]],
  ["List or find files", ["ls", "glob", "grep"]],
  ["Write files", ["fs.write"]],
  ["Change files", ["fs.edit", "apply_patch"]],
  ["Run commands", ["bash", "job_start", "job_list", "job_output", "job_kill"]],
  ["Use the web", ["web_fetch", "web_search"]],
  ["Give work to another agent", ["acp_delegate"]]
];

/** What a person can recognize, of the tools of this folder: `{ label, names }` for each group that has one. */
export const toolGroups = (tools, chosen) => {
  const known = new Set(GROUPS.flatMap(([, names]) => names));
  // A tool that can change something and is new here gets a line with its own name, so nobody misses it.
  const others = tools.filter(({ name, actionClass }) => !known.has(name) && actionClass !== "READ_ONLY").map(({ name }) => [name, [name]]);
  return [...GROUPS, ...others].map(([label, names]) => ({ label,
    names: names.filter((name) => tools.some((tool) => tool.name === name) && (!chosen || chosen.includes(name))) }))
    .filter(({ names }) => names.length > 0);
};

/** Whether the finished Setup of the agent names the tools of its chats (src/a4/planTools.ts). */
export const planned = (can) => Boolean(can?.scope?.planned);
/** What such a chat can choose from. A plan without tools leaves no folder either. */
export const ofPlan = (can) => {
  const { tools, message } = can.scope?.planned ?? {};
  return tools ? { ...can, scope: { ...can.scope, ready: can.scope.ready && tools.length > 0, message: can.scope.ready || !tools.length ? message : can.scope.message, tools: can.scope.tools.filter(({ name }) => tools.includes(name)) } } : can;
};

/** What a chat with this set-up can choose from: a set-up with a list of its own has only those tools. */
export const ofSetup = (can, setup) => {
  const only = (names) => names?.filter((name) => setup.toolNames.includes(name));
  return setup?.toolNames ? { ...can, scope: { ...can.scope, tools: can.scope.tools.filter(({ name }) => setup.toolNames.includes(name)), chatTools: only(can.scope.chatTools) } } : can;
};

/** An approved agent has exactly the tools that somebody approved, so AMC takes none away here (src/studio/chatWay.ts). */
const mayPick = ({ chatTools, ways }) => Boolean(chatTools?.length && ways?.includes("plan"));

export function toolPicker({ scope }, task, settings) {
  const chosen = task?.toolNames ?? settings.toolNames;
  if (!task && !mayPick(scope)) return "";
  return html`<fieldset id="c-pick"><legend>Choose the tools</legend>
    <p>${task ? "Start a new chat to change this." : "Take away what this chat does not need."}${scope.tools.some(({ name }) => name === "todo") && " Its list, its plan and its questions always stay."}</p>
    ${toolGroups(scope.tools).map(({ label, names }) => html`<label><input type="checkbox" id="pick-${names[0]}" name="pick" value="${names.join(" ")}"
      ${task && html` disabled`}${(!chosen || names.some((name) => chosen.includes(name))) && html` checked`}>
      ${label}${names.includes("bash") && " · A command can also read and change files"}</label>`)}</fieldset>`;
}

/** The choice in this form: `{ toolNames }`, `{}` when nothing was taken away, or `{ why }` when it cannot start like this. */
export function pickedTools(form, { scope, validation }, { checkIds, detached }) {
  const boxes = [...form.querySelectorAll("#c-pick input:not(:disabled)")];
  const off = boxes.filter((box) => !box.checked).flatMap((box) => box.value.split(" "));
  if (!off.length) return {};
  if (off.length === boxes.flatMap((box) => box.value.split(" ")).length) return { why: "Choose at least one tool, or start with Only this chat." };
  if (detached) return { why: "Work in the background has all tools of the folder. Tick them all, or stay here." };
  const check = validation?.checks.find(({ id, requiredTool }) => checkIds.includes(id) && off.includes(requiredTool));
  if (check) return { why: `“${check.title}” needs ${check.requiredTool === "bash" ? "commands" : "to read files"}. Tick that too, or leave the check out.` };
  return { toolNames: scope.chatTools.filter((name) => !off.includes(name)) };
}
