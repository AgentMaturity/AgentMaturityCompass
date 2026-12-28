// The newest version of a skill that came from an address: ask there, see what is different, take it. A page of its own, reached from the skill.
import { day } from "../look/dates.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { back, facts, lede } from "../look/parts/facts.js";
import { pairsOf, rowsOf } from "../changes/lines.js";
import { get, loadMine, notice, unavailable, writes } from "../mine/common.js";
import { hostOf, short } from "../plugins/facts.js";
import { takePassword } from "./actions.js";
import { detailPath, skillLink, titleOf } from "./facts.js";
import { step, toTop } from "./take.js";
import { secret } from "./view.js";

export const newerLink = card => "./skills?newer=" + encodeURIComponent(card.name);
export const loadNewer = name => ({ me }) => loadMine(me, "skills", async () => ({ name, from: (await get(detailPath(name))).cameFrom }));

const HOW = { new: "new", changed: "changed", gone: "not there any more" };
/** What is different in a list of files. Also for the plugins of the page Add-ons. */
export const changedFiles = changed => changed?.length > 0 && html`<section class="n-part"><h2>What is different</h2>${facts(changed.slice(0, 40).map(({ path, how }) => [path, HOW[how]]))}
  ${changed.length > 40 && html`<p class="soft">And ${changed.length - 40} more.</p>`}</section>`;

const cell = (line, kind) => html`<td class="${line?.kind === kind && `n-${kind}`}">${line?.words}</td>`;
const beside = text => text && html`<section class="n-part"><h2>The instructions, side by side</h2><div class="n-scroll" tabindex="0" role="region" aria-label="The instructions, side by side"><table class="n-beside">
  <thead><tr><th scope="col">The one you have</th><th scope="col">The newest one</th></tr></thead>
  <tbody>${pairsOf(rowsOf(text.split("\n").slice(2).join("\n"))).map(([left, right]) => left?.kind === "gap" ? html`<tr><td colspan="2" class="soft">…</td></tr>` : html`<tr>${cell(left, "old")}${cell(right, "new")}</tr>`)}</tbody></table></div></section>`;

const asking = ({ name, from }) => html`${lede("Look for a newer version.", titleOf(name) + ".", "AMC asks only the address that this skill came from, once. It starts nothing from there.")}
  ${facts([["Address", from.address], from.ref && ["Branch or tag", from.ref]])}
  <div class="actions">${btn(`Ask ${hostOf(from.address)}`, { act: "n-look", go: true })}</div>`;
const found = ({ found: one, name }) => one.digest === null ? html`${lede("You have the newest version.", titleOf(name) + ".")}${facts([["Address", one.address], ["Version", short(one.version)], one.date && ["Made on", day(one.date)]])}
    <div class="actions" data-lamp>${btn("Back to the skill", { to: skillLink({ name }), go: true })}</div>`
  : html`${lede("There is a newer version.", titleOf(name) + ".")}
  ${facts([["Address", one.address], ["Version", short(one.version)], one.date && ["Made on", day(one.date)]])}
  ${one.notes.length > 0 && html`<section class="n-part"><h2>Look at this first</h2><ul>${one.notes.map(note => html`<li>${note}</li>`)}</ul></section>`}
  ${changedFiles(one.changed)}${beside(one.text)}
  <section class="pane p-decide n-part"><div><h2>Take it</h2><p>The one you have goes among the stopped skills, and you can go back to it. Your AIs use the new one after you read and accept it.</p></div>
    <div class="actions">${btn("Take the newer version", { act: "n-take", go: true })}</div></section>`;

export function newerView(s) {
  const fallback = unavailable(s, "Skills");
  if (fallback) return fallback;
  const way = back(skillLink({ name: s.name }), titleOf(s.name));
  if (s.readOnly) return html`${way}${notice(s)}${lede("Look for a newer version.", "Not now.")}`;
  if (!s.from) return html`${way}${lede("AMC does not know its address.", "Take it once more.", "Then AMC remembers where it came from.")}<div class="actions">${btn("Get one from an address", { to: "./skills?take=address", go: true })}</div>`;
  if (s.fetching) return html`${way}${lede("One moment.", "AMC fetches the files.", "This can take up to two minutes.")}`;
  return html`${way}${s.found ? found(s) : asking(s)}`;
}

export const newerActs = {
  "n-look": (_, b, api) => api.show(html`<h2 tabindex="-1">Ask ${hostOf(api.state.from.address)}</h2><p>AMC writes down that you asked, then it fetches the files.</p>${secret("n-looked", "", "Ask there")}`, { label: "Confirm your decision", look: "ask" }),
  "n-take": (_, b, api) => api.show(html`<h2 tabindex="-1">Take the newer version</h2>${facts([["Skill", api.state.name], ["Version", short(api.state.found.version)]])}${secret("n-taken", "", "Take it")}`, { label: "Confirm your decision", look: "ask" }),
  ...writes({
    "n-looked": async (_, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      const one = await step(api, encodeURIComponent(api.state.name) + "/newer", { password });
      api.draw({ fetching: false, found: one });
      toTop();
    },
    "n-taken": async (_, form, api) => {
      const password = takePassword(form), { name, found: { version, digest } } = api.state;
      if (!password) return;
      const { taken, left } = await step(api, encodeURIComponent(name) + "/renew", { version, digest, password });
      if (taken.length === 0) return api.draw({ fetching: false, found: null, failure: left[0]?.why });
      location.href = skillLink(taken[0]);
    }
  })
};
