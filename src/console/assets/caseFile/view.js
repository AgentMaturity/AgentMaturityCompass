// How a case file looks: words at the left, the folder with its list at the right, and below what the file does not say.
import { damagedWords, fileTitle, sealedAt } from "../evidence/folders.js";
import { inked } from "../evidence/words.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { workspaceName } from "../look/places.js";
import { seal } from "../look/parts/seal.js";
import { back, facts, lede, link } from "../look/parts/facts.js";
import { askedWords, linesOf, sealWords } from "./words.js";

const BACK = "M2 26C2 12 12 2 26 2H190C222 2 222 40 258 40H514C528 40 538 50 538 64V558H2Z";
const PLACE = "The file lies on the computer where AMC runs.";
const WHOLE = "*";

/* ---- the folder ---- */

const part = ({ name, text, notes, codes = [] }) => html`<li><p><span>${name}</span>${text && html`<strong>${text}</strong>`}</p>${notes.map((note) => html`<p class="soft">${note}</p>`)}${
  codes.map((code) => html`<p class="soft pro">${code}</p>`)}</li>`;
const line = ({ title, text, parts }) => (parts.length ? html`<li><details><summary><strong>${title}</strong><span>${text}</span></summary><ul>${parts.map(part)}</ul></details></li>`
  : html`<li class="f-flat"><strong>${title}</strong><span>${text}</span></li>`);

/** What every case file holds. It stands on the paper until a person looks at the file. */
const HOLDS = ["Which controls passed, failed or are open", "The score", "People, approvals, permissions", "AI connections, limits, answer checks", "The last attack tests",
  "Plugins, releases, backups", "How often AMC checks", "The list of fingerprints"].map((title) => ({ title, text: "", parts: [] }));

const folder = ({ sealed, lines, hidden, front }) => html`<section class="f-case${sealed && " yes"}" data-lamp="1.05" aria-label="The case file">
  <svg class="f-back" viewBox="0 0 540 560" preserveAspectRatio="none" aria-hidden="true"><path d="${BACK}" vector-effect="non-scaling-stroke"/></svg>
  <div class="paper f-list"><h2>${sealed || lines ? "In this file" : "What will be in it"}</h2>${hidden ? html`<p class="soft">AMC does not show what is in it.</p>`
    : html`<ul>${(lines ?? HOLDS).map(line)}</ul>`}</div>
  <div class="f-front">${front}</div></section>`;

/* ---- below the folder ---- */

const below = (binderId) => html`<section class="f-out"><div><h2>What stays out</h2><p>The texts that the agent read and wrote. Keys and passwords.</p>
    <p>If AMC finds a mail address or a file path in it, it does not make the file.</p></div>
  <div><h2>Names of people</h2><p>AMC cannot find every name. Read the file before you send it.</p></div>
  <div><h2>What it does not show</h2><p>This file does not show that the agent's work is right.</p></div>
  <div><h2>Did somebody ask you for proof?</h2><p>They can say exactly what they need. AMC then puts only that into a file.</p>${link("./auditRequests", "Open the requests")}</div></section>
  <section class="pro f-pro"><h2>Look closer</h2>${binderId}<p class="f-links">${link("./audit", "All controls")}${link("./compliance", "Rules and laws")}${link("./validation", "Validation")}
    ${link("./review-packet", "Papers for a review")}${link("./assuranceCert", "Record of the attack tests")}${link("./passport", "Passport of an agent")}</p></section>`;

const commands = (scope) => html`<div class="f-commands">${cmd(scope === WHOLE ? "amc audit binder create --scope workspace --out case.amcaudit"
  : `amc audit binder create --scope agent --id ${scope} --out ${scope}.amcaudit`, "Makes the file. It covers the last 30 days.")}
  ${cmd("amc audit binder verify <file> --pubkey <key file>", "Checks it with the key of the sender.")}</div>`;

/* ---- a new file ---- */

const chooser = ({ agents, scope }) => html`<label class="labelled f-for"><span>About</span><select id="f-scope">${agents.map(({ id, name }) =>
  html`<option value="${id}"${id === scope && html` selected`}>${name === id ? id : `${name} (${id})`}</option>`)}<option value="${WHOLE}"${scope === WHOLE && html` selected`}>The whole workspace</option></select></label>`;

const blocked = ({ locked, readOnly }) => (locked ? "AMC is locked. An owner opens it with the passphrase."
  : readOnly ? "AMC cannot check its own settings, so it writes nothing now. An owner can look at this in the workspace folder with amc verify all." : "");

function making(state) {
  const { owner, operator, preview, read } = state;
  const why = blocked(state);
  if (why) return html`<p class="f-note" role="alert">${why}</p>`;
  if (!operator) return html`<p class="f-note">An owner can make a case file.</p><div class="actions">${btn("See the files that are there", { to: "./evidence", go: true })}</div>`;
  return html`<div class="actions">${btn(preview ? "Look at it once more" : "Look at it first", { act: "look", go: !preview })}</div>
    ${preview && html`<p class="soft" data-result>This is what AMC would put in now. When you make the file, AMC looks again. The codes for its reasons show with Pro.</p>`}
    ${owner ? html`<label class="f-tick"><input id="f-read" type="checkbox"${read && html` checked`}${!preview && html` disabled`}><span>I read what goes out</span></label>
      <div class="actions"><button type="button" class="btn${read && " go"}" data-act="make"${!(preview && read) && html` disabled`}>Make the file</button>
        ${preview && read && btn("Ask to send it outside", { act: "share", quiet: true })}</div>
      <p class="soft">${PLACE}${preview && read && " To send it outside, two other people must agree first, one of them an owner."}</p>` : html`<p class="f-note">An owner makes the file.</p>`}
    <p id="f-busy" class="soft" role="status"></p>`;
}

export const newFile = (state) => html`${back("./evidence", "Evidence")}<div class="f-two"><div class="f-words">
    ${lede(state.scope === WHOLE ? "One file about the workspace." : "One file about one agent.", "Read it before you send it.", "From the last 30 days.")}
    ${state.held && html`<p class="f-note" role="alert">The kept copy does not fit its seal. Make a new file.</p>`}${making(state)}</div>
  ${folder({ sealed: false, lines: state.preview && linesOf(state.preview), front: html`${chooser(state)}<span class="f-place" aria-hidden="true"></span>` })}</div>
  ${below(commands(state.scope))}`;

/* ---- a question to two people ---- */

export function askedFile({ asked, owner }) {
  const words = askedWords(asked.status, owner);
  return html`${back("./evidence", "Evidence")}<div class="f-asked" data-lamp>${lede(words.title, "", words.text)}<div class="actions">
    ${words.ready && owner && btn("Make the file", { act: "agreed", go: true })}
    ${words.over && btn("Start again", { to: "./auditBinder", go: true })}
    ${!words.ready && !words.over && btn("Look again", { act: "again", go: true })}
    ${btn("Open the question", { to: `./approvals?agent=default&approval=${encodeURIComponent(asked.id)}` })}</div>
    <p id="f-busy" class="soft" role="status"></p></div>`;
}

/* ---- a file that is there ---- */

export const missingFile = (damaged = 0) => html`${back("./evidence", "Evidence")}<div class="f-asked" data-lamp>${damaged
  ? lede("AMC cannot open this file.", "", `It may be a damaged one: ${damagedWords(damaged)}`)
  : lede("AMC does not have this file any more.", "", "It may lie in another workspace, or somebody moved it.")}
  <div class="actions">${btn("See all case files", { to: "./evidence", go: true })}${btn("Make a new file", { to: "./auditBinder" })}</div></div>`;

const details = ({ file, verify }) => html`${facts([["Lies here", html`<code>${file.file}</code>`], ["Fingerprint", html`<code>${verify.fileSha256 ?? file.sha256}</code>`],
  ["Name in AMC", html`<code>${file.binderId}</code>`]])}
  ${cmd("amc audit binder verify <file> --pubkey <key file>", "Checks it with the key of the sender.")}
  <details class="f-raw"><summary>What the check says</summary><pre>${JSON.stringify(verify.report ?? verify.errors ?? [], null, 2)}</pre></details>
  ${sealWords(verify, file.binderId).whole && html`<details class="f-raw"><summary>Everything in this file</summary><pre>${JSON.stringify(verify.binder, null, 2)}</pre></details>`}`;

export function savedFile(state) {
  const { file, names, verify, owner, again } = state;
  const { whole, state: look, title, lines } = sealWords(verify, file.binderId);
  const about = fileTitle(file, names);
  const words = `CASE FILE · ${workspaceName().toUpperCase().slice(0, 28)} · ${inked(file.generatedTs)} ·`;
  const broken = look !== "whole";
  return html`${back("./evidence", "Evidence")}<div class="f-two"><div class="f-words">
    ${lede(`${sealedAt(file.generatedTs)}.`, broken ? "Do not send it." : "Read it before you send it.", "From the last 30 days.")}
    <div class="f-answer${broken && " bad"}"${again && html` data-result`}>${ico(broken ? "close" : "check", 22)}<p><strong>${title}</strong> ${lines.join(" ")}</p></div>
    <p class="soft">${"Records made after that are not in this file. "}${PLACE} A person without AMC can <a class="link" href="./assets/check-evidence.html">check it in a browser</a>.</p>
    <div class="actions">${btn("Check it again", { act: "check", go: true })}${owner && btn("Make a new file", { to: "./auditBinder" })}</div></div>
  ${folder({ sealed: !broken, hidden: !whole, lines: whole ? linesOf(verify.binder) : [], front: html`<p><strong>${about}</strong><span>${sealedAt(file.generatedTs)}</span></p>
    <span class="f-stamp">${seal({ size: 184, state: look, label: broken ? "Broken seal" : "The seal of this file", words })}</span>` })}</div>
  ${below(details(state))}`;
}
export { WHOLE };
