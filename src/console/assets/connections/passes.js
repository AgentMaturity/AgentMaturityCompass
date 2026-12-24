// Passes for programs of the owner's own. Such a pass can only read. AMC shows it once, right after it was made.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { when } from "./facts.js";
import { back, command, lede } from "./parts.js";
import { canManage } from "./review.js";

const PATH = "/api/v1/program-passes";
export const readPasses = async () => (await apiNativeRequest(PATH)).passes;
const day = ts => new Date(ts).toLocaleDateString("en-GB", { day:"numeric", month:"long", year:"numeric" });

const shown = ({ name, pass, lastTs, page }) => html`<section class="block" data-result><h2>Your new pass “${name}”</h2>
  <p>AMC shows it only now. Keep it in a private place. It ends on ${day(lastTs)}.</p>
  ${command(pass, "Copy the pass")}
  <p>${page ? "The web page" : "Your program"} sends it in the header <code>x-amc-program-pass</code>.</p>
  ${!page && cmd(`curl -H "x-amc-program-pass: $(cat ${name}.pass)" ${location.origin}/api/v1/score/latest`, `With the pass in the file ${name}.pass`)}</section>`;

const form = html`<form class="block pane l-teams" data-act="makePass" autocomplete="off"><h2>Let my program read</h2>
  <p>It can read scores, records and what runs now. It cannot change anything, and it cannot read your chats or your settings.</p>
  <label for="pass-name">Name of the program</label>
  <input class="l-input" id="pass-name" name="name" required maxlength="40" pattern="[a-z0-9][a-z0-9\-]*" title="Small letters, digits and hyphens" placeholder="report">
  <label for="pass-days">How many days it holds</label>
  <input class="l-input" id="pass-days" name="days" type="number" required min="1" max="90" value="30">
  <label for="pass-from">Address of a web page that uses it</label>
  <input class="l-input" id="pass-from" name="from" type="url" maxlength="300" placeholder="http://localhost:5173" aria-describedby="pass-from-why">
  <p id="pass-from-why">Leave this empty when your program is not a web page.</p>
  <button type="submit" class="btn go">Make the pass</button></form>`;

export function passes(s) {
  if (!canManage(s)) return html`${back}${lede("Passes for your programs.")}<p>Only the owner on the computer running AMC can give a program a pass.</p>`;
  const list = s.programs;
  return html`${back}${lede("Passes for your programs.")}
    ${s.made && shown(s.made)}
    ${!list ? html`<p>AMC could not check the passes. It refuses all of them until it can.</p>` : list.length > 0 && html`<section class="block"><h2>Your passes</h2>
      ${list.map(p => html`<div class="block"><h3>${p.name}</h3>
        <p>${p.ended ? "Ended" : `Until ${day(p.lastTs)}`} · ${p.usedTs === null ? "Never used" : `Last used ${when(p.usedTs, s.now)}`}${p.from.length > 0 && ` · For ${p.from.join(", ")}`}</p>
        ${!p.ended && html`<div class="actions">${btn(`End the pass ${p.name}`, { act:"endPass", val:p.name })}</div>`}</div>`)}</section>`}
    ${form}`;
}

const send = (api, path, body) => apiNativeRequest(path, { method:"POST", nativeCsrfToken:api.me.nativeCsrfToken, body });

async function makePass(_, form, api) {
  const value = key => form.elements.namedItem(key).value.trim(), name = value("name"), page = value("from").replace(/\/$/, "");
  const made = await send(api, PATH, { name, days:Number(value("days")), from:page ? [page] : [] });
  const programs = await readPasses().catch(() => null);
  form.reset();
  if (api.me) api.draw({ made:{ ...made, name, page }, programs, now:Date.now(), result:"" });
}

function endPass(name, _, api) {
  api.ask(`End the pass “${name}”?`, "The program that uses it cannot read from AMC any more.", html`${btn("Cancel", { act:"amc-shut" })}${btn("End this pass", { act:"passEnds", val:name })}`);
}

async function passEnds(name, _, api) {
  api.shut();
  const { passes: programs } = await send(api, `${PATH}/end`, { name });
  if (api.me) api.draw({ programs, made:api.state.made?.name === name ? null : api.state.made, now:Date.now(), result:`The pass ${name} has ended.` });
}

export const passActs = { makePass, endPass, passEnds };
