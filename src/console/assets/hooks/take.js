// Hooks of Claude Code and Codex: what each would do in AMC. The person ticks some, and goes on as with a new hook (form.js).
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { back, facts, lede, link } from "../look/parts/facts.js";
import { change, get, loadMine, notice, unavailable, writes } from "../mine/common.js";
import { takePassword } from "../skills/actions.js";
import { secret } from "../skills/view.js";
import { MOMENTS } from "./facts.js";
import { asCheck, look, newHookActs, newHooksAreHere } from "./form.js";

export const loadTake = ({ me }) => loadMine(me, "hooks", async () => ({ ...await get("hooks/import"), typed: {} }));

/** What runs then can be a check too. */
const AFTER = ["PostToolUse", "Stop"];
const SAYS = { fits: "It fits", changed: "It fits with a change", no: "It does not fit" };
/** What becomes of it, for a listener too: the tick is the name of the hook, the rest stands below it. */
function card(hook, may, ticked) {
  const words = MOMENTS.find(([event]) => event === hook.event)?.[1] ?? hook.event, id = "t-" + hook.id;
  return html`<li class="pane k-card"><h3>${!may || hook.verdict === "no" || hook.taken ? html`<span>${words}</span>`
    : html`<label class="k-tick"><input type="checkbox" name="ids" value="${hook.id}" aria-describedby="${id}"${ticked.includes(hook.id) && html` checked`}><span>${words}</span></label>`}</h3>
    <div id="${id}"><p><strong>${hook.taken ? "AMC has a copy of it already" : SAYS[hook.verdict]}.</strong> ${hook.notes.join(" ")}</p></div>
    <pre class="k-out" tabindex="0" aria-label="What it runs">${hook.line ?? "AMC does not show this line. It looks as if it holds a key."}</pre>
    ${facts([["From", `${hook.program}, ${hook.place}`], hook.tools && ["Tools there", hook.tools]])}
    ${hook.ready && AFTER.includes(hook.event) && html`<p>${asCheck}</p>`}
    ${hook.ready && html`<p>${link("./hooks?new=1", "Make the ready hook for changed files instead")}</p>`}</li>`;
}
const undo = (last, where, val) => last && html`<section class="pane k-decide"><div><h2>${last.hooks === 1 ? "You took over 1 hook" : `You took over ${last.hooks} hooks`} for ${where}</h2>
  <p>AMC can set the copies aside and use the file from before again.</p></div>${btn("Take it back", { act: "t-back", val })}</section>`;
/** One place with its own yes: the hooks of the person count in all folders, the others only here. */
const group = (title, says, hooks, where, may, ticked) => hooks.length > 0 && html`<section><h2>${title}</h2><p class="soft">${says}</p>
  <form data-act="n-look" data-val="import" data-where="${where}"><ul class="k-cards">${hooks.map(hook => card(hook, may, ticked))}</ul>
    ${may && hooks.some(hook => hook.verdict !== "no" && !hook.taken) && html`<div class="actions"><button type="submit" class="btn go">Look at what I ticked</button></div>`}</form></section>`;

export function takeView(s) {
  const fallback = unavailable(s, "Hooks");
  if (fallback) return fallback;
  const way = back("./hooks", "Hooks");
  if (s.added) return html`${way}${newHooksAreHere(s)}`;
  if (s.shown) return html`${way}${look(s)}`;
  const { hooks, closed, notEverywhere } = s, fit = hooks.filter(hook => hook.verdict !== "no").length, ticked = s.typed.ids ?? [];
  const mine = hooks.filter(hook => hook.everywhere && !notEverywhere), here = hooks.filter(hook => !mine.includes(hook)), away = hooks.some(hook => hook.everywhere) && notEverywhere;
  const asks = (mine.length === 0 && s.not) || (hooks.length ? "They stay as they are over there. AMC makes copies. Nothing ran while AMC looked." : "AMC looked in Claude Code and Codex, for you and for this folder.");
  return html`${way}${notice(s)}${lede(hooks.length ? "Your other hooks." : "No other hooks.", mine.length === 0 && s.not ? "Not now." : hooks.length ? `${fit} of ${hooks.length} fit.` : "There is nothing to take over.", asks)}
    ${group("Yours, in all folders", "They stand in your home folder, so they count in every folder there. In AMC they do the same.", mine, "all", !s.readOnly, ticked)}
    ${group("Only in this folder", `${away ? `Your own ones can count here only for now. ${notEverywhere}` : "They come with this folder, or they need something that stands in a project."}${mine.length > 0 && s.not ? ` ${s.not}` : ""}`, here, "", !s.not && !s.readOnly, ticked)}
    ${!s.readOnly && [undo(s.lastEverywhere, "all your folders", "all"), undo(s.last, "this folder", "")]}
    ${closed.length > 0 && html`<section><h2>AMC did not look in here</h2><ul class="points">${closed.map(({ place, why }) => html`<li><strong>${place}</strong> ${why}</li>`)}</ul></section>`}`;
}

export const takeActs = {
  ...newHookActs,
  "t-back": (where, b, api) => api.show(html`<h2 tabindex="-1">Take it back</h2><p>${where === "all" ? "The copies are set aside in AMC's own folder" : "The copies go into .amc/hooks-aside in this folder"}. Nothing is deleted.</p>${secret("t-undone", where, "Take it back")}`, { label: "Confirm your decision", look: "ask" }),
  ...writes({
    "t-undone": async (where, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      await change(api, "hooks/import/undo", { password, everywhere: where === "all" });
      api.shut();
      api.draw({ ...await get("hooks/import"), result: "The hooks are as they were before." });
    }
  })
};
