// Which web sites commands may reach: ready groups, one site, and what a command wanted and did not get.
import { html } from "../look/html.js";

const change = (value, words, name = words) => html`<button type="button" class="btn quiet" data-act="switch" data-val="${JSON.stringify({ reach: value })}" aria-label="${name}">${words}</button>`;

/** @param {any} s @param {any} one the row @param {boolean} may an owner reads the page, and the list can change now */
export function commandSites(s, one, may) {
  const { commands, reach } = s.rules;
  if (one.id !== "commands" || commands?.state !== "on" || !reach) return "";
  const { own, sets, refusal } = reach, wanted = s.wanted ?? [], open = sets.filter(({ on }) => on).length + own.length;
  // What the folder uses comes first. The rest is for Pro, unless it is open.
  const line = set => html`<li class="${set.on || set.fits ? "" : "pro"}"><span><strong>${set.title}</strong><br>${set.text}<br><small dir="auto">${set.sites.join(", ")}</small></span>${
    may && change({ sets: [set.id], on: !set.on }, set.on ? "Close" : "Open", `${set.on ? "Close" : "Open"}: ${set.title}`)}</li>`;
  return html`<details class="i-which" id="which-reach"${(s.which === "reach" || globalThis.location?.hash === "#reach") && html` open`}><summary>Web sites for commands</summary>
    ${refusal ? html`<p>${refusal}</p>` : open === 0 && html`<p>Commands reach no web site, so npm install and git fetch do not work.</p>`}
    ${wanted.length > 0 && html`<h3>Commands wanted to reach</h3><ul class="i-list">${wanted.map(name => html`<li><code dir="auto">${name}</code>${may && change({ name, on: true }, "Open", `Open: ${name}`)}</li>`)}</ul>
      <p>A command chose these names. Open only a site that you know.</p>`}
    <h3>For packages and Git</h3><ul class="i-list i-sets">${[...sets].sort((a, b) => Number(b.on || b.fits) - Number(a.on || a.fits)).map(line)}</ul>
    ${own.length > 0 && html`<h3>Also open</h3><ul class="i-list">${own.map(name => html`<li><code dir="auto">${name}</code>${may && change({ name, on: false }, "Close", `Close: ${name}`)}</li>`)}</ul>`}
    ${may && html`<form data-act="addReach" class="i-add"><label class="i-wide" for="reach-name">Another site<input id="reach-name" name="name" required maxlength="300" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="registry.npmjs.org" aria-describedby="reach-hint"></label>
      <button class="btn" type="submit">Open</button><p id="reach-hint">A command can also send something to a site that is open.</p></form>`}</details>`;
}

/** The groups that this folder uses, as ticks in the form that switches commands on. None is ticked. */
export const siteTicks = (sets = []) => sets.some(({ fits }) => fits) && html`<fieldset><legend>May commands load from these web sites?</legend>${sets.filter(({ fits }) => fits).map(set => html`<label class="y-pick"><input type="checkbox" id="set-${set.id}" name="sets" value="${set.id}"><span>${set.title}<br><small>${set.text}</small></span></label>`)}</fieldset>`;
