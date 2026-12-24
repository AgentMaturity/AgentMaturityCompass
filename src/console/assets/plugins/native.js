import { apiGet, apiPost } from "../api.js";
import { quiet } from "../look/boxes.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { facts, group } from "../look/parts/facts.js";
import { change, get, writes } from "../mine/common.js";
import { takePassword } from "../skills/actions.js";
import { secret } from "../skills/view.js";
import { day, many } from "./facts.js";

/**
 * The add-ons for AMC itself, under Pro on the page Add-ons. Adding, a new version and removing are requests: people
 * decide in Approvals, and then somebody presses "Finish it" here. AMC asks the places only when a person presses.
 */
const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;
const open = (s, id) => s.native.requests.find(one => one.addon === id && (one.state === "waiting" || one.state === "ready"));
/** Another place or another maker may use the same short name. That is another add-on, and never an upgrade. */
const same = (one, have) => one.addon === have.id && one.place === have.place && one.key === have.key;
const offerOf = (s, have) => s.offers?.entries.find(one => same(one, have) && newer(one.version, have.version));

const DOES = { install: ["Add", "added"], upgrade: ["Upgrade", "upgraded"], remove: ["Remove", "removed"], off: ["Switch off", "switched off"], on: ["Switch on", "switched on"] };
const stateOf = ({ state, said, needed }) => state === "ready" ? "Enough people said yes. Finish it now." : state === "waiting" ? `${said} of ${many(needed, "person").replace("persons", "people")} said yes.`
  : state === "no" ? "Somebody said no, so nothing changed." : state === "late" ? "Nobody decided in time, so nothing changed. Ask again." : "Its records do not fit together, so AMC does not carry it out. Ask again.";

const request = (one, s) => html`<li class="pane p-card"><h3><span>${DOES[one.action][0]} ${one.name}${one.version && ["install", "upgrade"].includes(one.action) && ` ${one.version}`}</span></h3>
  <p>${stateOf(one)}</p>${one.changes.length > 0 && html`<p class="soft">${one.changes.join(" ")}</p>`}
  ${facts([["Asked", new Date(one.askedAt).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })]])}
  ${!s.readOnly && html`<div class="actions">${one.state === "ready" && btn("Finish it", { act: "n-finish", val: one.id })}${one.state === "waiting" && btn("Open Approvals", { to: "./approvals" })}</div>`}</li>`;

const toggle = one => html`<button type="button" class="s-sw" role="switch" data-act="n-switch" data-val="${one.id}" aria-checked="${String(!one.off)}" aria-label="Use ${one.name}"><i></i>${one.off ? "Off" : "On"}</button>`;

function card(one, s) {
  const next = offerOf(s, one), waits = open(s, one.id);
  return html`<li class="pane p-card" id="addon-${one.id}"><h3><span>${one.name}</span>${!s.readOnly && toggle(one)}</h3>
    ${one.off && html`<p>Switched off. AMC uses nothing of it. An older version of AMC would use it again.</p>`}${!one.off && !one.works && html`<p>AMC cannot read this add-on, or another one brings the same. So it uses nothing of it.</p>`}
    ${one.about && html`<p>${one.about}</p>`}${one.changes.length > 0 && html`<p class="soft">${one.changes.join(" ")}</p>`}
    ${facts([one.maker && ["Maker", one.maker], ["Version", one.version], ["Added", day(one.addedAt)], ["From", one.place ?? "A place that is not in the list any more"], ["Short name", one.id], ["Key of the maker", one.key]])}
    ${!s.readOnly && (waits ? html`<p class="soft">Something waits for this add-on already. It stands above.</p>`
      : html`<div class="actions">${next && btn(`Upgrade to ${next.version}`, { act: "n-ask", val: "upgrade " + one.id })}${btn("Remove it", { act: "n-ask", val: "remove " + one.id })}</div>`)}</li>`;
}

const offer = (one, s) => html`<li class="pane p-card"><h3><span>${one.name}</span></h3><p>${one.about}</p>
  ${facts([["Version", one.version], ["From", one.place], ["Risk, in the words of its maker", one.risk], ["Short name", one.addon], ["Key of the maker", one.key]])}
  ${!s.readOnly && (open(s, one.addon) ? html`<p class="soft">Somebody asked for it already. It stands above.</p>` : html`<div class="actions">${btn("Ask to add it", { act: "n-ask", val: `install ${one.id}` })}</div>`)}</li>`;

function offers(s) {
  if (!s.offers) return "";
  const { entries, unreachable } = s.offers, fresh = entries.filter(one => !s.native.addons.some(have => have.id === one.addon)),
    others = entries.filter(one => s.native.addons.some(have => have.id === one.addon && !same(one, have)));
  const better = s.native.addons.filter(one => offerOf(s, one)).length;
  return html`${unreachable.map(name => html`<p role="alert">AMC could not reach this place: ${name}.</p>`)}
    ${better > 0 && html`<p>There is a newer version for ${many(better, "add-on")}. The button is on its card above.</p>`}
    ${others.map(one => html`<p>${one.place} has an add-on with the short name ${one.addon} too, from another place or another maker than yours. To use that one, remove yours first.</p>`)}
    ${fresh.length > 0 ? html`<h3>What you can add</h3><ul class="p-cards">${fresh.map(one => offer(one, s))}</ul>`
      : (unreachable.length === 0 || entries.length > 0) && better === 0 && others.length === 0 && html`<p>There is nothing new.</p>`}`;
}

const places = s => group("n-places", `Places that add-ons may come from (${s.native.places.length})`, html`${s.native.places.length > 0 && html`<ul class="t-list">${s.native.places.map(one =>
  html`<li><div><strong>${one.id}</strong><span>${one.address}</span><small>Key: ${one.key}</small></div></li>`)}</ul>`}
  <p class="soft">You set the places in a terminal, from a file.</p>${cmd("amc plugin registries-apply --file <file>", "Set the places")}`);
const packs = s => s.packs ? group("n-packs", `Tests and rules that come with AMC (${s.packs.length})`, html`<ul class="t-list">${s.packs.map(one => html`<li><div><strong>${one.name}</strong><span>${one.description}</span></div></li>`)}</ul>`)
  : html`<div class="actions">${btn("Show what comes with AMC", { act: "n-packs" })}</div>`;

export function nativeSection(s) {
  const { broken, addons, requests, places: from } = s.native;
  return html`<section class="pro" id="p-native"><h2>Add-ons for AMC</h2>${s.told && html`<p data-result role="status">${s.told}</p>`}
    ${broken && html`<p role="alert">AMC cannot check its own list of add-ons, so it uses none of them. Run amc plugin workspace-verify in a terminal to see why.</p>`}
    ${!broken && html`<p class="soft">${addons.length > 0 ? "They change AMC itself. People decide about each one before anything changes." : from.length === 0
      ? "They change AMC itself. You have none, and no place is set that they may come from." : "They change AMC itself. You have none."}</p>`}
    ${requests.length > 0 && html`<h3>Requests</h3><ul class="p-cards">${requests.map(one => request(one, s))}</ul>`}
    ${addons.length > 0 && html`<h3>What you have</h3><ul class="p-cards">${addons.map(one => card(one, s))}</ul>`}
    ${from.length > 0 && html`<div class="actions">${btn(s.offers ? "Look again" : "Look for new ones", { act: "n-look" })}</div>${!s.offers && html`<p class="soft">AMC asks ${from.map(one => one.id).join(", ")} when you press this, not before.</p>`}`}
    ${offers(s)}${!broken && places(s)}${packs(s)}</section>`;
}

const ASK = { install: name => [`Ask to add ${name}`, "AMC fetches it and checks its signature. The request then says what it changes."], upgrade: name => [`Ask to upgrade ${name}`, "AMC fetches the new version and checks its signature."],
  remove: name => [`Ask to remove ${name}`, "AMC deletes its copy when this is finished."] };
/** One person can stop an add-on at once. Two decide when it brings rules or tests, and always about switching on. */
const confirmSwitch = one => {
  const go = one.off ? "on" : "off", people = one.off || one.offNeedsTwo;
  return html`<h2 tabindex="-1">Switch ${one.name} ${go}</h2><p>${!people ? "AMC loads nothing of it from now on. What runs already keeps it until it starts again. It stays here."
    : `${one.off ? "People decide about this as they do about adding one." : "This one brings rules or tests, or AMC cannot read what it brings."} Nothing changes before people said yes in Approvals. As a rule these are two people.`}
    ${!one.off && "An older version of AMC does not know this switch and would use it again."}</p>${secret("n-switched", one.id, people ? "Ask for it" : "Switch it off")}`;
};

/** The three facts of one request, from what the page shows. */
function meant(s, value) {
  const at = value.indexOf(" "), action = value.slice(0, at), id = value.slice(at + 1);
  if (action === "install") { const one = s.offers.entries.find(each => each.id === id); return { action, name: one.name, addon: one.addon, place: one.place, version: one.version }; }
  const have = s.native.addons.find(each => each.id === id), next = action === "upgrade" ? offerOf(s, have) : null;
  return { action, name: have.name, addon: id, place: next?.place, version: next?.version };
}
const confirmAsk = (s, value) => {
  const { action, name } = meant(s, value), [title, text] = ASK[action](name);
  return html`<h2 tabindex="-1">${title}</h2><p>${text} Nothing changes before people said yes in Approvals. As a rule these are two people.</p>
    <div class="actions">${btn("Ask for it", { act: "n-asked", val: value, go: true })}${btn("Not now", { act: "amc-shut" })}</div>`;
};

/** These addresses answer with words for a terminal. The page says what a person can do. */
const REFUSED = [[/another place or another maker/, "The add-on that you have comes from another place or another maker. Remove it first, then add this one."], [/not allowlisted/, "Your settings do not allow this maker for this place."], [/risk category not allowed/, "Your settings do not allow an add-on with this much risk from this place."],
  [/not executable|already consumed/, "This cannot be finished now. Not enough people said yes, or the time ran out. Look at the request again."],
  [/signature|sha256|sha mismatch|fingerprint|not admitted|verification failed/, "The signature of this add-on does not fit, so AMC did not take it."],
  [/fetch failed|registry f|timeout|aborted/i, "AMC could not reach this place."], [/not installed/, "This add-on is not here any more."]];
async function send(route, body) {
  try { return await apiPost(route, body); } catch (error) {
    const words = REFUSED.find(([pattern]) => pattern.test(error.message))?.[1];
    if (words && error.status !== 401) error.code = "ADDON_REFUSED", error.message = words;
    throw error;
  }
}
const search = async query => (await apiGet("/api/v1/marketplace/search?limit=100&" + query)).data;

export const nativeActs = {
  "n-ask": (value, _, api) => api.show(confirmAsk(api.state, value), { label: "Confirm your request", look: "ask" }),
  "n-switch": (id, _, api) => api.show(confirmSwitch(api.state.native.addons.find(one => one.id === id)), { label: "Confirm your decision", look: "ask" }),
  ...writes({
    "n-switched": async (id, form, api) => {
      const password = takePassword(form), { name, version, off, offNeedsTwo } = api.state.native.addons.find(one => one.id === id);
      if (!password) return;
      const list = await change(api, "addons/native/switch", { decision: off ? "on" : "off", id, version, password });
      api.shut();
      api.draw({ ...list, result: "", told: off || offNeedsTwo ? `You asked to switch ${name} ${off ? "on" : "off"}. It waits in Approvals.` : `${name} is off.` });
    },
    "n-look": async (_, b, api) => {
      api.toast("One moment. AMC asks the places.", { stay: true });
      const { entries, unreachable } = await search("source=registry");
      quiet();
      api.draw({ offers: { unreachable, entries: entries.map(one => ({ id: one.id, addon: one.pluginId, name: one.name, about: one.description, version: one.version, place: one.registryId, risk: one.riskCategory.toLowerCase(), key: one.publisher.fingerprint })) } });
    },
    "n-packs": async (_, b, api) => {
      const first = await search("source=builtin"), rest = [];
      for (let from = 100; from < first.total; from += 100) rest.push(...(await search("source=builtin&offset=" + from)).entries);
      api.draw({ packs: [...first.entries, ...rest] });
      document.getElementById("n-packs").open = true;
    },
    "n-asked": async (value, _, api) => {
      const { action, name, addon, place, version } = meant(api.state, value);
      api.shut();
      api.toast("One moment.", { stay: true });
      await send(`/plugins/${action}`, action === "install" ? { registryId: place, pluginRef: `${addon}@${version}` } : action === "upgrade" ? { registryId: place, pluginId: addon, to: version } : { pluginId: addon });
      quiet();
      api.draw({ ...await get("addons"), result: "", told: `You asked to ${action === "install" ? "add" : action} ${name}. It waits in Approvals.` });
    },
    "n-finish": async (id, _, api) => {
      const { action, name } = api.state.native.requests.find(one => one.id === id);
      api.toast("One moment.", { stay: true });
      await send("/plugins/execute", { approvalRequestId: id });
      quiet();
      api.draw({ ...await get("addons"), result: "", told: `${name} is ${DOES[action][1]}. What runs already keeps the old state until it starts again.` });
    }
  })
};
