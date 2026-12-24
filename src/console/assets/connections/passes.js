// Passes for programs of the owner's own. Such a pass can only read. AMC shows it once, right after it was made.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { when } from "./facts.js";
import { again, back, command, lede } from "./parts.js";
import { canManage } from "./review.js";

const PATH = "/api/v1/program-passes";
/** The list, or the words why there is none: the server says what helps, and without an answer nothing is known about the passes. */
export const readPasses = async () => {
  try { return { programs:(await apiNativeRequest(PATH)).passes, programsWhy:"" }; }
  catch (error) { return { programs:null, programsWhy:error.status ? error.message : "" }; }
};
const day = ts => new Date(ts).toLocaleDateString("en-GB", { day:"numeric", month:"long", year:"numeric" });

const shown = ({ name, pass, lastTs, page }) => html`<section class="block" data-result><h2>Your new pass “${name}”</h2>
  <p>AMC shows it only now. Keep it in a private place. It ends on ${day(lastTs)}.</p>
  ${command(pass, "Copy the pass")}
  <p>${page ? "The web page" : "Your program"} sends it in the header <code>x-amc-program-pass</code>.</p>
  ${!page && html`<p>For curl, write the line <code>x-amc-program-pass: </code> with the pass behind it into a file that only you can read.</p>
  ${cmd(`curl -H @"$HOME/${name}.header" ${location.origin}/api/v1/score/latest`, `With that line in the file ${name}.header in your home folder`)}`}</section>`;

const form = html`<form class="block pane l-teams" data-act="makePass" autocomplete="off"><h2>Let my program read</h2>
  <p>It can read scores, records and what runs now. It cannot change anything, and it cannot read your chats or your settings.</p>
  <label for="pass-name">Name of the program</label>
  <input class="l-input" id="pass-name" name="name" required maxlength="40" pattern="[a-z0-9][a-z0-9\\-]*" title="Small letters, digits and hyphens" placeholder="report">
  <label for="pass-days">How many days it holds</label>
  <input class="l-input" id="pass-days" name="days" type="number" required min="1" max="90" value="30">
  <label for="pass-from">Address of a web page that uses it</label>
  <input class="l-input" id="pass-from" name="from" type="url" maxlength="300" placeholder="http://localhost:5173" aria-describedby="pass-from-why">
  <p id="pass-from-why">Leave this empty when your program is not a web page.</p>
  <label for="pass-word">Your password in AMC</label>
  <input class="l-input" id="pass-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
  <button type="submit" class="btn go">Make the pass</button></form>`;

export function passes(s) {
  if (!canManage(s)) return html`${back}${lede("Passes for your programs.")}<p>Only the owner on the computer running AMC can give a program a pass.</p>`;
  const list = s.programs;
  return html`${back}${lede("Passes for your programs.")}
    ${s.made && shown(s.made)}
    ${!list ? html`<p role="status">${s.programsWhy || "AMC could not read the list of passes."}</p><div class="actions">${again()}</div>` : list.length > 0 && html`<section class="block"><h2>Your passes</h2>
      ${table(["Program", "How long", "Last use", "Web page", "End"], list.map(p => [p.name, p.ended ? "Ended" : `Until ${day(p.lastTs)}`,
        p.usedTs === null ? "Never used" : when(p.usedTs, s.now), p.from.join(", ") || "None", p.ended ? "" : btn(`End the pass ${p.name}`, { act:"endPass", val:p.name })]))}</section>`}
    ${form}`;
}

const send = (api, path, body) => apiNativeRequest(path, { method:"POST", nativeCsrfToken:api.me.nativeCsrfToken, body });

async function makePass(_, form, api) {
  const value = key => form.elements.namedItem(key).value.trim(), name = value("name"), page = value("from").replace(/\/$/, "");
  const field = form.elements.namedItem("password"), password = field.value;
  field.value = "";
  const made = await send(api, PATH, { name, days:Number(value("days")), from:page ? [page] : [], password });
  const list = await readPasses();
  form.reset();
  if (!api.me) return;
  api.draw({ made:{ ...made, name, page }, ...list, now:Date.now(), result:"" });
  // Takes the place of an earlier note, for example about a wrong password.
  api.toast(`The pass ${name} is ready. Copy it now.`);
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
