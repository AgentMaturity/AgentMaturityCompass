// Add a plugin by its address, in two steps: AMC fetches it and shows what is in it, and after a second yes it fetches the same again and keeps it.
import { day } from "../look/dates.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { back, facts, lede } from "../look/parts/facts.js";
import { get, loadMine, notice, unavailable } from "../mine/common.js";
import { changedFiles } from "../skills/newer.js";
import { secret } from "../skills/view.js";
import { hostOf, many, short } from "./facts.js";

export const loadAdd = ({ me }) => loadMine(me, "plugins", async () => {
  const { plugins } = await get("addons"), of = plugins.find(one => one.name === new URLSearchParams(location.search).get("of"));
  return { plugins, of: of?.address ? of : null, typed: { address: of?.address ?? "", version: of?.ref ?? "" } };
});

export const field = (id, name, label, value, hint, required) => html`<label class="field-in" for="${id}"><span>${label}</span><input id="${id}" name="${name}" type="text" maxlength="2200" spellcheck="false" autocapitalize="off" autocomplete="off"
  aria-describedby="${id}-hint" value="${value}"${required && html` required`}><small id="${id}-hint">${hint}</small></label>`;

const form = ({ typed, of }) => html`${lede(of ? `A newer version of ${of.name}.` : "Add a plugin.", of ? "Look there?" : "Where is it?",
  "AMC asks only the address that you type. It starts nothing from there, and every skill waits until you read it.")}
  <form class="p-form" data-act="p-look">
    ${field("p-address", "address", "Address", typed.address, "It begins with https://.", true)}
    ${field("p-version", "version", "Version", typed.version, "Leave it empty for the newest one. Or name a branch, a tag or a whole commit.")}
    <div class="actions"><button type="submit" class="btn go">Look at it</button></div></form>`;

const instead = ({ instead, name }) => instead && html`<p>You have ${name} already, ${instead.version ? `version ${short(instead.version)} from ${instead.address}` : `from the folder ${instead.folder}`}. This one takes its place, and its skills wait again.</p>`;
const found = ({ found: one }) => html`${lede(`This is ${one.name}.`, one.skillCount === 0 ? "It has no skills." : `It brings ${many(one.skillCount, "skill")}.`, one.leaves)}
  ${instead(one)}
  ${facts([["Address", one.address], ["Computer that answers", one.host], ["Version", one.version], one.date && ["Made on", day(one.date)], ["Files", String(one.files)]])}
  ${changedFiles(one.changed)}
  ${one.skillCount > 0 && html`<section><h2>What it brings</h2>${facts(one.skills.map(skill => [skill.name, skill.about]))}${one.skillCount > one.skills.length && html`<p class="soft">And ${one.skillCount - one.skills.length} more.</p>`}</section>`}
  <section class="pane p-decide"><div><h2>Add ${one.name}</h2><p>AMC fetches exactly this version once more and keeps it. No skill works before you accept it.</p></div>
    <div class="actions">${btn("Change the address", { act: "p-back" })}${one.skillCount > 0 && btn("Add it", { act: "p-add", go: true })}</div></section>`;

export function addView(s) {
  const fallback = unavailable(s, "Add-ons");
  if (fallback) return fallback;
  const way = back("./plugins", "Add-ons");
  if (s.added) return html`${way}${lede(`${s.added.name} is here.`, s.added.wait ? "Now read its skills." : s.added.state === "off" ? "It is still switched off." : "", s.counts)}<div class="actions" data-lamp>${btn(s.added.wait ? "Read its skills" : "Open Add-ons", { to: s.added.wait ? "./skills" : "./plugins", go: true })}</div>`;
  if (s.readOnly) return html`${way}${notice(s)}${lede("Add a plugin.", "Not now.")}`;
  if (s.fetching) return html`${way}${lede("One moment.", "AMC fetches the files.", "This can take up to two minutes.")}`;
  return html`${way}${s.found ? found(s) : form(s)}`;
}

/** The person sees the whole address and who answers there before AMC asks anybody. */
export const confirmLook = ({ address, version }) => html`<h2 tabindex="-1">Ask ${hostOf(address)}</h2>
  ${facts([["Address", address], ["Version", version || "The newest one, or the one in the link"]])}<p>AMC writes down that you asked, then it fetches the files.</p>${secret("p-looked", "", "Fetch it")}`;
export const confirmAdd = one => html`<h2 tabindex="-1">Add ${one.name}</h2>${facts([["Address", one.address], ["Computer that answers", one.host], ["Version", one.version]])}${secret("p-added", "", "Add it")}`;
