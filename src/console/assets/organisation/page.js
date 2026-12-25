// "Rules for an organisation": a form that makes a draft of the signed file above every workspace (docs/MANAGED_POLICY.md).
// The page keeps nothing on this computer. The person saves the draft as a file and hands it to the administrator, and only
// a signature and a file of root make rules of it.
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { back, facts, lede, points } from "../look/parts/facts.js";
import { change, get, loadMine, notice, unavailable, writes } from "../mine/common.js";
import { collect, draftForm, firstValue } from "./form.js";

const GUIDE = "https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md";
export const loadDraft = ({ me }) => loadMine(me, "organisation", () => get("account/organisation/draft"));

const REFUSED = "AMC cannot use the rules that are on this computer now. So it compares the draft with no rules.";
const NOW = { active: "It begins with the rules that count on this computer now.", refused: "AMC cannot use the rules that are on this computer now, so the draft begins empty. Open the last file to go on with it.", none: "This computer has no rules of an organisation, so the draft begins empty." };

const openPart = html`<details class="o-open" id="o-open"><summary>Go on with a file</summary><div>
  <label class="field-in"><span>policy.json or managed-policy.json</span><input type="file" id="o-file" accept=".json,application/json"></label>${btn("Open this file", { act: "o-open" })}</div></details>`;

const form = (s) => html`${back("./settings#rules", "Settings")}${notice(s)}
  ${lede("Rules for an organisation.", "Write a draft.", `The rules stand above every workspace of a computer. An administrator signs them later. Nothing on this page changes this computer. ${s.result ? "" : NOW[s.state]}`)}
  ${openPart}${draftForm(s)}`;

const rule = ({ setting, words, note, is }) => html`<li>${is !== "same" && html`<b class="o-new">${is === "new" ? "New" : "Changed"}</b> `}${words}${note && html` <small>${note}</small>`} <code>${setting}</code></li>`;

/** What the draft says, and the way to the administrator. */
const looked = ({ checked: { policy, warnings, rules, gone, changes, state } }) => html`<div class="actions o-back">${btn("Change the draft", { act: "o-back" })}</div>
  ${lede("This is only a draft.", "Nothing changed on this computer.", `${policy.policyId}, number ${policy.sequence}${policy.expiresAt ? `, until ${new Date(policy.expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}` : ", without a last day"}.`)}
  ${warnings.map((words) => html`<p class="o-warn" role="alert">${words}</p>`)}
  <section><h2>What it would change here</h2>${state === "refused" && html`<p class="soft">${REFUSED}</p>`}
    ${changes.length > 0 ? points(changes) : html`<p>Nothing that AMC can see on this computer.</p>`}<p class="soft">AMC looks at tools, tool servers, sites, AIs, settings, programs and who may say yes. It does not work out the other rules. Another computer can have other ones.</p></section>
  <section><h2>What it says</h2>${rules.length > 0 ? html`<ul class="o-rules">${rules.map(rule)}</ul>` : html`<p>No rule yet.</p>`}
    ${gone.length > 0 && html`<h3>What falls away</h3><ul class="o-rules o-gone">${gone.map(({ setting, words }) => html`<li>${words} <code>${setting}</code></li>`)}</ul>`}</section>
  <section class="pane o-hand"><h2>Hand it to your administrator</h2>
    <p>Save the draft as policy.json. The administrator reads it and signs it with the key of the organisation:</p>
    <div class="actions" data-lamp>${btn("Save the draft as a file", { act: "o-save", go: true, icon: "save" })}</div>
    ${cmd("amc managed sign policy.json --key org-key.pem --out managed-policy.json", null)}
    <p>Then the administrator puts managed-policy.json into this folder as root, beside managed-roots.json. AMC never writes there.</p>
    ${facts([["On a Mac", html`<code>/Library/Application Support/AMC/managed</code>`], ["On Linux", html`<code>/etc/amc/managed</code>`]])}
    <p>Update AMC on every computer first. An older AMC refuses the whole file when it finds a rule that it does not know, and then no AI works there.</p>
    <p><a class="link" href="${GUIDE}" target="_blank" rel="noreferrer">Read the guide</a></p></section>`;

export function draftView(s) {
  return unavailable(s, "Rules for an organisation") ?? (s.checked ? looked(s) : form(s));
}

const top = () => { scrollTo(0, 0); document.querySelector("#main h1")?.focus(); };
/** A closed part can hide a field that does not fit. This opens it and lets the browser say what is wrong. */
function misfit() {
  const wrong = document.querySelector("#o-form input:invalid"), part = wrong?.closest("details");
  if (part) part.open = true;
  wrong?.reportValidity();
  return Boolean(wrong);
}
const now = (api) => collect(document.getElementById("o-form"), api.state);

export const draftActs = {
  "o-back": (_, __, api) => { api.draw({ checked: null }); top(); },
  "o-more": (_, __, api) => api.draw({ draft: now(api), blank: 2 }),
  "o-add": (_, __, api) => {
    const draft = now(api), one = api.state.settings.find(({ id }) => id === document.getElementById("o-form").elements.namedItem("add").value);
    if (!one) return;
    const person = draft.floor.person ?? {};
    api.draw({ draft: { ...draft, floor: { ...draft.floor, person: { ...person, startSettings: { ...person.startSettings, [one.id]: firstValue(one) } } } } });
    api.say(`${one.title} is in the draft.`);
  },
  "o-save": async (_, __, api) => {
    const { saveText } = await import("../chat/save.js");
    api.toast(`Saved as ${saveText("policy", `${JSON.stringify(api.state.checked.policy, null, 2)}\n`, "json")} with your downloads.`);
  },
  ...writes({
    "o-look": async (_, __, api) => {
      if (misfit()) return;
      const draft = now(api), checked = await change(api, "account/organisation/draft", draft);
      api.draw({ draft, blank: 1, checked }); // not before: the fields on the page belong to the draft that they were drawn from
      top();
    },
    "o-open": async (_, __, api) => {
      const [file] = document.getElementById("o-file").files;
      if (!file) { api.toast("Choose a file first."); return; }
      const { draft } = await change(api, "account/organisation/draft/open", { text: await file.text() });
      api.draw({ draft, blank: 1, result: `This is ${draft.policyId}, number ${draft.sequence}.` });
      top();
    }
  })
};
