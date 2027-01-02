// How the AI works in a chat with a folder. A way counts for the next message and can only make AMC stricter than the rules
// of the folder (src/studio/chatWay.ts). The names are the ones that /mode has in the terminal.
import { html } from "../look/html.js";
import { line } from "../look/kit.js";
import { commandsRun, endWide, letSmall, smallRuns } from "./allowed.js";
import { field, keepDraft, pill, write } from "./bar.js";
import { now } from "./flow.js";
import { menu, notReady } from "./menus.js";
import { startWith } from "./start.js";

/** `name`: in the menu. `short`: on the button. `under`: what stands below the field, with what the AI may use. */
const WAYS = [
  { way: "usual", icon: "person", name: "Ask as usual", text: "The AI asks you before it changes something.",
    under: (may) => `It may use ${may}, and asks before it changes something.` },
  { way: "small", icon: "edit", name: "Small changes without a question", short: "Small changes", text: "The AI makes small changes to files without asking you. Everything else needs a yes as usual. It ends with the chat, after 8 hours, or when the AI read something from the web.",
    under: (may) => `It may use ${may}. Small changes to files run without a question.` },
  // Only a question about a command offers this one, so the menu shows it while it counts.
  { way: "commands", icon: "computer", name: "Commands without a question", short: "Commands", text: "The AI runs commands in this folder without asking you. Deleting, moving and sending still ask. It ends with the chat, after 8 hours, or when the AI read something from the web.",
    under: (may, small) => `It may use ${may}. ${small ? "Small changes and commands" : "Commands"} run without a question.` },
  { way: "plan", icon: "list", name: "Plan first, change nothing", short: "Plan first", text: "The AI only reads, shows you a plan and stops.",
    under: (may) => `It only reads in ${may} and shows you a plan.` },
  { way: "read", icon: "eye", name: "Only read", text: "The AI looks around and answers. It changes nothing.",
    under: (may) => `It only reads in ${may} and changes nothing.` },
  { way: "ask-all", icon: "lock", name: "Ask before everything", short: "Ask always", text: "The AI asks you before every step, also before it reads a file.", pro: true,
    under: (may) => `It asks you before every step in ${may}, also before it reads.` }
];
/** What the set-up of the chat says about asking: "plan", "untrusted" or nothing. */
const asking = ({ setup, task }) => setup?.asking ?? task?.asking;
/** Whether nothing that this chat has can change something. The tools of a chat are its own list (the person, a set-up or a copy gave it fewer),
 *  or the list of the folder and its agent. That one also has the two tools for questions and for the end of a plan. They have no class. */
const onlyReads = ({ can, task, settings, setup, mcp }) => {
  const { tools = [], chatTools = [], digest } = can?.scope ?? {}, here = !task || task.toolsDigest === digest ? chatTools : [];
  const names = (task ? task.toolNames : settings?.toolNames ?? setup?.toolNames) ?? here, classOf = (name) => tools.find((tool) => tool.name === name)?.actionClass;
  return !mcp?.names.length && names.length > 0 && names.every((name) => (classOf(name) ?? (chatTools.includes(name) && "READ_ONLY")) === "READ_ONLY");
};
/** The line of the menu that counts now. A set-up and a yes for small changes or for commands count as long as nobody chose a way. */
const wayOf = (view) => {
  const way = view.way ?? "usual", signed = asking(view);
  const counts = signed === "plan" ? "read" : way !== "usual" ? way : signed === "untrusted" ? "ask-all" : onlyReads(view) ? "read" : commandsRun(view) ? "commands" : smallRuns(view) ? "small" : way;
  return WAYS.find((one) => one.way === counts);
};
/** `may`: what the AI may use, in words. */
export const underField = (view, may) => {
  const way = wayOf(view), { earlier, stricter } = view.can ?? {};
  return way.way === "usual" && view.folder && (earlier || stricter) ? `${earlier ? "The earlier" : "Stricter"} rules apply to ${may}.` : way.under(may, smallRuns(view));
};
/** Tool programs have a way too, also without a folder. */
export const hasWay = ({ folder, mcp }) => Boolean(folder) || mcp?.names.length > 0;
export const wayFor = (view) => (hasWay(view) ? view.way : undefined);
/** What the button says. */
export const wayWords = (view) => { const { name, short = name } = wayOf(view); return short; };

/** The way that counts once a plan is done: whoever wanted a question before every step gets it, also when they chose it after the plan and from the usual start of a new chat. */
export const afterPlan = (state) => [state.way, state.beforePlan, startWith(state, state.ai).way].find((way) => way === "ask-all");
/** Whether the yes to a plan can take all small changes along: an owner allowed that for the folder, and nobody asked for more questions. */
export const offersSmall = (view) => Boolean(view.folder && view.task?.sessionId) && !asking(view) && !onlyReads(view) && !afterPlan(view) && !smallRuns(view) && !noSmall(view);
/** Under "Do it" at a plan. */
export const stillAsks = (view) => {
  if (onlyReads(view)) return "This chat can only read, so it cannot change files.";
  const runs = [smallRuns(view) && "small changes", commandsRun(view) && "commands"].filter(Boolean).join(" and ");
  return runs ? `${runs[0].toUpperCase()}${runs.slice(1)} run without a question, as you allowed.` : "It still asks you before each change.";
};
const planning = ({ way }) => ({ way: "plan", ...(way !== "plan" && { beforePlan: way }) });

/** Why nobody can choose another way in this chat, or "". */
export function noWays({ task, settings }) {
  if (settings?.detached) return "Work in the background cannot wait for your yes.";
  return task?.validationSelection || settings?.validation ? "This chat checks its work after each answer, and the checks can run commands. Use a chat without them for this." : "";
}
/** The ways that AMC takes here. The server decides the same again. */
const canWork = (view, way) => way === "usual" || (!noWays(view) && Boolean(view.can?.scope?.ways?.includes(way)));

/** Why small changes cannot run without a question in this chat, or "". An owner allows it for the folder first. */
const noSmall = (view) => noWays(view) || (view.can.scope.smallChanges ? "" : view.can.scope.noSmallChanges ?? "AMC cannot offer this here.");

export function wayPill(view) {
  const { icon, name } = wayOf(view);
  return pill("way", wayWords(view), `Way of working: ${name}`, { icon,
    off: view.busy ? "“Send it now” goes to the answer that is being written, and that one keeps its way." : asking(view) === "plan" && "The set-up of this chat only reads and plans. It changes nothing." });
}

const TALK = "Ask me what you need to know, one question at a time with choices. Then make a plan.";
/** The first idea of a new chat with a folder. Without the tool for questions the AI could not ask, so it is not there. */
export const talkFirst = ({ can, settings }) => Boolean(can.scope.questions) && canWork({ can, settings }, "plan") &&
  html`<button type="button" class="pill" data-act="talk-first">Ask me first, then plan</button>`;

export const wayMenuActs = {
  /** Fills the field and chooses "Plan first". Nothing is sent: the person adds the task. */
  "talk-first"(_, __, api) {
    const typed = field().value.trim(), text = typed.includes(TALK) ? typed : [typed, TALK].filter(Boolean).join("\n\n");
    write(text);
    keepDraft(api.state.open, text);
    api.draw({ typed: text, ...planning(api.state) });
    field()?.focus();
  },
  way(_, button, api) {
    const view = now(api.state), why = noWays(view), ways = view.can.scope.ways ?? [], counts = wayOf(view).way, signed = asking(view);
    const pro = document.documentElement.dataset.depth === "pro", each = signed === "untrusted", reads = !each && onlyReads(view), gone = each ? ["usual", "small", "ask-all"] : reads ? ["usual", "small"] : [];
    const lines = WAYS.filter(({ way }) => way === counts || way !== "commands" && (view.folder || way !== "small") && !gone.includes(way) && (way === "small" ? ways.includes("ask-all") : way !== "ask-all" || (pro && ways.includes(way))));
    return menu(api, button, "Way of working", html`${lines.map(({ way, icon, name, text }) => {
      const usual = way === "usual" || (each && way === "ask-all") || (reads && way === "read"), not = way === "small" && way !== counts && !smallRuns(view) ? noSmall(view) : "";
      return line(icon, name, { act: "use-way", val: usual ? "usual" : way, on: way === counts, off: Boolean(not) || !usual && way !== "small" && way !== "commands" && !canWork(view, way), text: not || (way === "usual" && view.folder && (view.can.earlier ?? view.can.stricter)) || text });
    })}
      ${why || !view.can.scope.ways ? html`<p>${why || notReady(api.state)}</p>` : !ways.includes("plan") ? html`<p>Somebody approved this agent with exactly its tools. Two of these ways take some away, so they are not there.</p>`
        : each ? html`<p>The set-up of this chat asks before every step.</p>` : reads ? html`<p>None of the tools of this chat changes something.</p>` : !ways.includes("ask-all") && html`<p>The rules of this folder ask before every step.</p>`}
      <p>This counts from your next message. The rules of this folder stay as they are.</p>`, "c-ways");
  },
  /** With a key, while the person writes. It goes only through the ways that ask as usual or allow less: "Small changes" needs the menu. */
  async "next-way"(_, button, api) {
    const view = now(api.state), reads = onlyReads(view), counts = reads && wayOf(view).way === "read" ? "usual" : wayOf(view).way, all = ["usual", "plan", ...(reads ? [] : ["read"]), ...(document.documentElement.dataset.depth === "pro" && asking(view) !== "untrusted" ? ["ask-all"] : [])].filter((way) => canWork(view, way));
    if (all.length < 2) return api.toast(noWays(view) || notReady(api.state));
    const next = all[(all.indexOf(counts) + 1) % all.length];
    await wayMenuActs["use-way"](next, button, api);
    return api.say(`Way of working: ${wayOf(now(api.state)).name}.`);
  },
  async "use-way"(way, button, api) {
    const { task } = api.state.chat ?? {}, view = now(api.state), runs = smallRuns(view);
    api.shut();
    if (way === "usual" && (runs || commandsRun(view))) await endWide(button, api);
    if (way === "small" && task?.sessionId && !runs) await letSmall(api);
    // A yes for small changes or for commands is no way of the next message: AMC reads it from its own record.
    api.draw(way === "plan" ? planning(api.state) : { way: ["usual", "commands"].includes(way) || (way === "small" && task) ? undefined : way, beforePlan: undefined });
    field()?.focus();
  }
};
