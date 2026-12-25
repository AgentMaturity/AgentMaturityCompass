// What a person can do with a plan besides yes and no (plan.js): change its words and say yes to those, write remarks on
// single lines, copy it, save it, or begin a new chat with it. The changed words are the person's own message. The plan of
// the AI stays in the record as it was.
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { ask } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { now, openChat } from "./flow.js";
import { acts as menuActs, menu } from "./menus.js";
import { saveText } from "./save.js";
import { afterPlan, stillAsks } from "./ways.js";

/** The words of the plan. An AI that could not hand it over wrote it as its answer. */
const words = ({ task, turns }) => task.handed.text ?? turns.at(-1)?.say ?? "";
const planOf = ({ task }) => `${task.taskId} ${task.handed.turn}`;
/** How the card looks now: "edit", "remarks" or undefined. It belongs to one plan. */
const lookOf = (view) => (view.planLook?.of === planOf(view) ? view.planLook.as : undefined);
const look = (api, as) => api.draw({ planLook: { of: planOf(now(api.state)), as } });
const linesOf = (view) => words(view).split("\n").filter((one) => one.trim());

/** The card while the person works on the plan, or "". The id of a field holds its words over a redraw. */
export function planEditor(view) {
  const as = lookOf(view), { turn } = view.task.handed;
  if (as === "edit") return html`<label for="c-plan-text-${turn}">Your version of the plan</label>
    <textarea id="c-plan-text-${turn}" rows="${Math.min(18, words(view).split("\n").length + 2)}">${words(view)}</textarea>
    <div class="actions">${btn("Do it", { act: "plan-do-mine", go: true })}${btn("Back", { act: "plan-back", quiet: true })}</div>
    <p class="small">Your words go out as your message. ${stillAsks(view)}</p>`;
  if (as === "remarks") return html`<p>Press a line to write a remark on it.</p>
    ${linesOf(view).map((one, index) => html`<details class="c-remark" id="c-remark-${turn}-${index}"><summary><bdi>${one}</bdi></summary>
      <label class="sr" for="c-remark-text-${turn}-${index}">Your remark on this line</label>
      <input id="c-remark-text-${turn}-${index}" data-remark="${index}" autocomplete="off" placeholder="Your remark"></details>`)}
    <div class="actions">${btn("Send the remarks", { act: "plan-remarks-send", go: true })}${btn("Back", { act: "plan-back", quiet: true })}</div>
    <p class="small">The AI then makes a new plan. It changes nothing.</p>`;
  return "";
}

/** The message goes out in this way. When it cannot go, the way of before stays. */
export async function send(api, text, way) {
  const before = api.state.way;
  api.set({ way });
  if (!await ask(api, text)) api.draw({ way: before });
}

export const planEditActs = {
  "plan-edit"(_, __, api) {
    look(api, "edit");
    document.getElementById(`c-plan-text-${now(api.state).task.handed.turn}`)?.focus();
  },
  "plan-back": (_, __, api) => look(api, undefined),
  "plan-more": (_, button, api) => menu(api, button, "This plan", html`
    ${line("edit", "Remark on single lines", { act: "plan-remarks", text: "The AI makes a new plan from them." })}
    ${line("copy", "Copy", { act: "plan-copy" })}
    ${line("save", "Save as a file", { act: "plan-save" })}
    ${line("chat", "Do it in a new chat", { act: "plan-new", text: "The plan stands in the field there. Choose any AI and send it." })}`),
  "plan-remarks"(_, __, api) {
    api.shut();
    look(api, "remarks");
  },
  async "plan-copy"(_, __, api) {
    api.shut();
    if (await api.copy(words(now(api.state)))) api.toast("Copied.");
  },
  "plan-save"(_, __, api) {
    api.shut();
    saveText("Plan", `${words(now(api.state))}\n`);
  },
  "plan-do-mine"(_, __, api) {
    const view = now(api.state), mine = document.getElementById(`c-plan-text-${view.task.handed.turn}`)?.value.trim() ?? "";
    if (!mine) return api.toast("The plan is empty. Write something, or press No.");
    return send(api, mine === words(view).trim() ? "Do this plan." : `Do this plan. I changed it:\n\n${mine}`, afterPlan(api.state));
  },
  "plan-remarks-send"(_, __, api) {
    const lines = linesOf(now(api.state)), remarks = [...document.querySelectorAll("[data-remark]")].filter(({ value }) => value.trim());
    if (remarks.length === 0) return api.toast("Press a line and write a remark first.");
    return send(api, `Change the plan. These are my remarks:\n\n${remarks.map(({ dataset, value }) => `> ${lines[dataset.remark].trim()}\n${value.trim()}`).join("\n\n")}`, "plan");
  },
  /** Nothing is sent. The text begins with "Do this plan:", so the new chat can find it again. */
  async "plan-new"(_, __, api) {
    const plan = `Do this plan:\n\n${words(now(api.state))}`, { ai } = api.state, way = afterPlan(api.state);
    api.shut();
    await openChat(api, "new");
    if (api.state.open !== "new" || api.state.chat || api.state.sent || api.state.pending || api.state.signedOut) return;
    const text = [plan, api.state.typed].filter(Boolean).join("\n\n"); // words that waited there stay
    api.draw({ ai, way });
    menuActs.use("folder", null, api);
    write(text);
    keepDraft("new", text);
    api.set({ typed: text });
    field()?.focus();
  }
};
