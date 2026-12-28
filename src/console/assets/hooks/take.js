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
function card(hook, ticked) {
  const words = MOMENTS.find(([event]) => event === hook.event)?.[1] ?? hook.event, id = "t-" + hook.id;
  return html`<li class="pane k-card"><h3>${hook.verdict === "no" ? html`<span>${words}</span>`
    : html`<label class="k-tick"><input type="checkbox" name="ids" value="${hook.id}" aria-describedby="${id}"${ticked.includes(hook.id) && html` checked`}><span>${words}</span></label>`}</h3>
    <div id="${id}"><p><strong>${SAYS[hook.verdict]}.</strong> ${hook.notes.join(" ")}</p></div>
    <pre class="k-out" tabindex="0" aria-label="What it runs">${hook.line ?? "AMC does not show this line. It looks as if it holds a key."}</pre>
    ${facts([["From", `${hook.program}, ${hook.place}`], hook.tools && ["Tools there", hook.tools]])}
    ${hook.ready && AFTER.includes(hook.event) && html`<p>${asCheck}</p>`}
    ${hook.ready && html`<p>${link("./hooks?new=1", "Make the ready hook for changed files instead")}</p>`}</li>`;
}
const undo = ({ last, readOnly }) => last && !readOnly && html`<section class="pane k-decide"><div><h2>${last.hooks === 1 ? "You took over 1 hook" : `You took over ${last.hooks} hooks`}</h2>
  <p>AMC can set the copies aside and use the file from before again.</p></div>${btn("Take it back", { act: "t-back" })}</section>`;

export function takeView(s) {
  const fallback = unavailable(s, "Hooks");
  if (fallback) return fallback;
  const way = back("./hooks", "Hooks");
  if (s.added) return html`${way}${newHooksAreHere(s)}`;
  if (s.shown) return html`${way}${look(s)}`;
  const { hooks, closed } = s, fit = hooks.filter(hook => hook.verdict !== "no").length, may = fit > 0 && !s.not && !s.readOnly;
  const asks = s.not || (hooks.length ? "They stay as they are over there. AMC makes copies for this folder. Nothing ran while AMC looked." : "AMC looked in Claude Code and Codex, for you and for this folder.");
  return html`${way}${notice(s)}${lede(hooks.length ? "Your other hooks." : "No other hooks.", s.not ? "Not now." : hooks.length ? `${fit} of ${hooks.length} fit.` : "There is nothing to take over.", asks)}
    ${hooks.length > 0 && html`<form data-act="n-look" data-val="import"><ul class="k-cards">${hooks.map(hook => card(hook, s.typed.ids ?? []))}</ul>
      ${may && html`<div class="actions"><button type="submit" class="btn go">Look at what I ticked</button></div>`}</form>`}
    ${undo(s)}
    ${closed.length > 0 && html`<section><h2>AMC did not look in here</h2><ul class="points">${closed.map(({ place, why }) => html`<li><strong>${place}</strong> ${why}</li>`)}</ul></section>`}`;
}

export const takeActs = {
  ...newHookActs,
  "t-back": (_, b, api) => api.show(html`<h2 tabindex="-1">Take it back</h2><p>The copies go into .amc/hooks-aside in this folder. Nothing is deleted.</p>${secret("t-undone", "", "Take it back")}`, { label: "Confirm your decision", look: "ask" }),
  ...writes({
    "t-undone": async (_, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      await change(api, "hooks/import/undo", { password });
      api.shut();
      api.draw({ ...await get("hooks/import"), result: "The hooks are as they were before." });
    }
  })
};
