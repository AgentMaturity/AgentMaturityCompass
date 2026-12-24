// How the AI works in a chat with a folder. A way counts for the next message and can only make AMC stricter than the rules
// of the folder (src/studio/chatWay.ts). The names are the ones that /mode has in the terminal.
import { html } from "../look/html.js";
import { line } from "../look/kit.js";
import { field, keepDraft, pill, write } from "./bar.js";
import { now } from "./flow.js";
import { menu, notReady } from "./menus.js";

/** `name`: in the menu. `short`: on the button. `under`: what stands below the field. */
const WAYS = [
  { way: "usual", icon: "person", name: "Ask as usual", text: "The AI asks you before it changes something.",
    under: "It may use the folder of this workspace, and asks before it changes something." },
  { way: "plan", icon: "list", name: "Plan first, change nothing", short: "Plan first", text: "The AI only reads, shows you a plan and stops.",
    under: "It only reads in the folder of this workspace and shows you a plan." },
  { way: "read", icon: "eye", name: "Only read", text: "The AI looks around and answers. It changes nothing.",
    under: "It only reads in the folder of this workspace and changes nothing." },
  { way: "ask-all", icon: "lock", name: "Ask before everything", short: "Ask always", text: "The AI asks you before every step, also before it reads a file.", pro: true,
    under: "It asks you before every step in the folder of this workspace, also before it reads." }
];
const wayOf = (way) => WAYS.find((one) => one.way === (way ?? "usual"));
export const underField = (way) => `${wayOf(way).under} `;

/** Why nobody can choose another way in this chat, or "". */
export function noWays({ task, settings }) {
  if (settings?.detached) return "Work in the background cannot wait for your yes.";
  return task?.validationSelection || settings?.validation ? "This chat checks its work after each answer, and the checks can run commands. Use a chat without them for this." : "";
}
/** The ways that AMC takes here. The server decides the same again. */
export const canWork = (view, way) => way === "usual" || (!noWays(view) && Boolean(view.can?.scope?.ways?.includes(way)));

export function wayPill(view) {
  const { name, short = name } = wayOf(view.way);
  return pill("way", short, `Way of working: ${name}`, { icon: wayOf(view.way).icon,
    off: view.busy && "“Send it now” goes to the answer that is being written, and that one keeps its way." });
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
    api.draw({ typed: text, way: "plan" });
    field()?.focus();
  },
  way(_, button, api) {
    const view = now(api.state), { way = "usual" } = view, why = noWays(view), ways = view.can.scope.ways ?? [];
    const pro = document.documentElement.dataset.depth === "pro";
    return menu(api, button, "Way of working", html`${WAYS.filter((one) => !one.pro || way === one.way || (pro && ways.includes(one.way))).map((one) =>
      line(one.icon, one.name, { act: "use-way", val: one.way, on: way === one.way, off: !canWork(view, one.way), text: one.text }))}
      ${why || !view.can.scope.ways ? html`<p>${why || notReady(api.state)}</p>` : !ways.includes("plan") ? html`<p>Somebody approved this agent with exactly its tools. Two of these ways take some away, so they are not there.</p>`
        : !ways.includes("ask-all") && html`<p>The rules of this folder ask before every step.</p>`}
      <p>This counts from your next message. The rules of this folder stay as they are.</p>`, "c-ways");
  },
  "use-way"(way, _, api) {
    api.shut();
    api.draw({ way: way === "usual" ? undefined : way });
    field()?.focus();
  }
};
