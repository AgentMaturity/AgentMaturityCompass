import { day } from "../look/dates.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { lede } from "../look/parts/facts.js";
import { table } from "../look/parts/table.js";

const STATES = { closed: "Nothing goes out", open: "Open", asked: "Only when you ask", unknown: "Not known" };
const KINDS = { ai: "An AI", site: "A site", message: "A place for messages" };
const times = (count) => count === 1 ? "Once" : count === 0 ? "Never" : `${count} times`;

const way = ({ me }) => ({ id, title, state, text, places, page }) => html`<li class="s-row" id="way-${id}"><div><h3>${title}</h3><p>${text}</p>
  ${places.length > 0 && html`<p class="s-note">${places.join(", ")}</p>`}
  ${state === "open" && places.length === 0 && !me.roles?.includes("OWNER") && html`<p class="s-from">${me.thisComputer ? "With an account you see the names." : "An owner sees the names."}</p>`}</div>
  <div class="l-state"><strong class="${state}">${STATES[state]}</strong>${page && !me.thisComputer && btn(me.roles?.includes("OWNER") && state !== "asked" ? "Change" : "Open", { to: `./${page}`, quiet: true })}</div></li>`;

function went({ reads, went: list }) {
  if (!reads) return null;
  const inside = list === undefined ? html`<p role="status">AMC checks its records and counts.</p>`
    : !list.known ? html`<p>AMC could not check its records, so it does not say what went out.</p>${cmd("amc doctor", null)}`
      : list.places.length === 0 ? html`<p>No record says that something went out in the last 30 days.</p>`
        : html`${table(["Where to", "What it is", "Sent", "Refused", "Last on"], list.places.map((one) =>
          [one.place, KINDS[one.kind], times(one.times), one.refused === 0 ? "" : times(one.refused), day(one.last)]))}
          ${list.more > 0 && html`<p class="soft">And ${list.more} more.</p>`}`;
  return html`<section class="block" id="went"><h2>What went out</h2><p class="soft">In the last 30 days, as the signed records say. A record names the place, not the words. An add-on that you took from an address, a try of the way out and a look for a newer version are not counted here.</p>${inside}</section>`;
}

export const render = (s) => html`${lede("AMC sends nothing to its maker.", "What leaves goes where you send it.", "It looks for a new version by itself only when you chose that. Your chats, records, keys and settings lie on this computer.")}
  <section class="block"><h2>Ways out</h2><ul class="s-rows">${s.ways.map(way(s))}</ul></section>
  ${went(s)}
  <section class="block"><h2>What AMC does not see</h2><p>Programs beside AMC send on their own, for example Claude Code or a tool program on this computer. An AI company keeps what it got by its own rules.</p>
    ${cmd("amc leaves", "The same in the terminal.")}</section>`;
