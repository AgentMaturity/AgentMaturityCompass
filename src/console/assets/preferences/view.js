import { apiGet } from "../api.js";
import { readApi } from "../hpKit.js";
import { store } from "../shell.js";
import { html } from "../look/html.js";
import { btn, cmd, initials, seg } from "../look/kit.js";
import { ico, word } from "../look/icons.js";
import { table } from "../look/parts/table.js";
import { keepMyWork } from "../look/parts/account.js";
import { lead, command, close, waiting } from "../self/parts.js";
import { backup, checks, canMeasure, locations, space } from "./facts.js";

const make = "amc backup create --workspace . --out copy.amcbackup";
const verify = "amc backup verify copy.amcbackup";
const trust = "An unknown signing key can leave an unchanged copy marked untrusted. Use --pubkey with a key you trust.";
const onOff = [["on", "On"], ["off", "Off"]];

const look = (theme, name) => html`<div class="y-look" data-theme="${theme}" aria-hidden="true">
  <div class="y-bartop"><i></i><i></i><i></i>${word(14)}
  <span>${["Home", "Chat", "Agents", "Approvals", "Evidence", "Connections"].map(x => html`<b>${x}</b>`)}</span>
  <em>${initials(name) || ico("person", 18)}</em></div><p><span>An agent does the work.</span>You decide what it may do.</p>
  <div class="y-row">${[-6,-5,-4,-3,-2,2,3,4,5,6,-1].map(i => html`<i class="${i > 0 ? "new" : i === -1 ? "on" : ""}" style="--i:${i};--n:${Math.abs(i)}"></i>`)}
  <div class="y-sheet"><p>Dear colleague,</p><p>The consent form is missing. Could you check the file?</p></div>
  <div class="y-ask"><strong>Save this letter?</strong><span>The agent asks you first.</span></div></div></div>`;

function preview({ me, theme = "auto" }) {
  const name = me.thisComputer ? "" : me.username;
  return html`<div class="y-win" data-lamp="1.1" role="group" aria-label="Look">${look("dark", name)}${look("light", name)}
    ${[["dark","Dark"],["light","Light"],["auto","Auto"]].map(([key, name]) => html`
    <button type="button" class="y-side" data-theme="${key}" data-act="amc-look" data-val="${key}" aria-pressed="${String(theme === key)}">
    <span>${ico("computer")}${ico("check")}${name}</span></button>`)}</div>
    <p class="y-now"><span>Always dark.</span><span>Always light.</span><span>Dark or light, like your computer.</span>
    ${me && "This browser remembers it if storage is available."}</p>`;
}

function controls(s) {
  const rows = [
    ["How much you see", "Simple shows what you need now. Pro adds tables, files and commands.",
      seg("amc-detail", s.depth ?? "simple", [["simple", "Simple"], ["pro", "Pro"]], "How much you see")],
    ["See-through panels", "Off makes the panels solid. Some people read that more easily.", seg("glass", s.glass ?? "on", onOff, "See-through panels")],
    ["Pictures may move", "Your computer can also turn movement off.", seg("motion", s.motion ?? "on", onOff, "Pictures may move")]
  ];
  if (!s.me.thisComputer) rows.push(
    ["Copies", html`${canMeasure(s.me) ? s.copy === undefined ? "Looking for a copy…" : backup(s.copy) : "An owner or operator can check the last copy."} Keep one on another computer.`,
      btn("How to make a copy", { act: "backup" })],
    ["Version", html`${s.version && `AMC ${s.version}. `}AMC does not look for a newer one.`, btn("Where to get AMC", { to: "https://agentmaturity.co/" })],
    ["Check this AMC", "The check covers the set-up, the keys and the running parts.", btn("Check this AMC", { act: "doctor", go: true })]
  );
  if (!s.me.thisComputer && canMeasure(s.me)) rows.push(["Space for records", "This reads the stored files and can take a while.", btn("Measure space", { act: "measure" })]);
  return html`<ul class="y-lines">${rows.map(([title, text, control]) => html`<li><h2>${title}</h2><p>${text}</p>${control}</li>`)}</ul>`;
}

export function view(s) {
  const pending = waiting(s, "Preferences");
  if (pending) return pending;
  const own = html`${lead("Dark or light.", "Press the side you like.")}${preview(s)}${controls(s)}`;
  if (s.me.thisComputer) return html`${own}${keepMyWork(s.me)}`;
  return html`${own}
    ${s.message && html`<p data-result>${s.message}</p>`}
    ${s.result?.length > 0 && html`<div class="pro block"><h2>What AMC checked</h2>
      ${table(["Result", "Check", "What to do"], s.result.map(row => [row?.status, row?.message, row?.fixHint]))}</div>`}
    <section class="block"><h2>Workspace settings</h2><div class="actions">
    ${[["users","People and roles"],["trust","Trust"],["integrations","Connections"],["ops","Maintenance"],
      ["budgets","Budgets"],["leases","Leases"]].map(([path, label]) => btn(label, { to: `./${path}` }))}</div></section>
    <section class="block pro"><h2>Where things are</h2><div class="card">${table(["What","Where","Details"], locations(s.config, s.origin, s.studio))}</div>
    ${s.config === null && html`<p>AMC cannot read the workspace settings now.</p>`}
    ${btn("Show gateway address", { act: "gateway" })}</section>
    ${cmd("amc doctor", "Checks the set-up, the keys and the running parts.")}${cmd("amc logs --lines 200", "The last 200 lines AMC wrote about itself.")}
    ${cmd(make, "Makes a locked copy. AMC_BACKUP_PASSPHRASE_FILE names the file with its password.")}
    ${cmd(verify, `Checks that copy with the same password. ${trust}`)}
    ${cmd("amc maintenance stats", "How much space AMC uses.")}`;
}

function preference(key, attr, value, api) {
  document.documentElement.toggleAttribute(attr, value === "off");
  store(`amc-${key}`, value);
  api.draw({ [key]: value });
  api.say(`${key === "glass" ? "See-through panels" : "Movement"} ${value}.`);
}

export const acts = {
  glass: (value, _, api) => preference("glass", "data-solid", value, api),
  motion: (value, _, api) => preference("motion", "data-calm", value, api),
  backup(_, button, { ask }) {
    ask("Make a copy", "This works only in the terminal, on the computer where AMC runs. First write a password into a private file outside the workspace. Keep it away from the copy. Without it, nobody can open the copy.",
      html`${command("export AMC_BACKUP_PASSPHRASE_FILE=password.txt", "Replace password.txt with the path to that file.")}
      ${command(make, "Run in the workspace. This makes a locked copy.")}${command(verify, trust)}${close()}`);
  },
  async doctor(_, button, api) {
    api.say("Checking this AMC…");
    const result = await readApi("/api/v1/config/doctor").then(v => Array.isArray(v?.checks) ? v.checks : null, () => null);
    api.draw({ result, message: checks(result) });
  },
  async measure(_, button, api) {
    api.say("Measuring space…");
    api.draw({ message: space(await apiGet("/ops/maintenance/stats").catch(() => null)) });
  },
  async gateway(_, button, api) {
    const studio = await apiGet("/status").then(v => v?.studio, () => null);
    api.draw({ studio, message: studio?.gatewayPort ? "The gateway address is in the table." : "AMC cannot read the gateway address now." });
  }
};
