// How a case file looks: words at the left, the folder with its list at the right, and below what the file does not say.
import { damagedWords, fileTitle, sealedAt } from "../evidence/folders.js";
import { count, dayAndYear, exactClock, inked } from "../evidence/words.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";

import { seal } from "../look/parts/seal.js";
import { back, facts, lede, link } from "../look/parts/facts.js";
import { askedWords, linesOf, sealWords, READERS, WHOLE, PAPERS, optional, paperFacts, sequence, strengths, who } from "./words.js";
import { mark, strengthName } from "../look/parts/strength.js";
import { sign } from "../look/parts/signs.js";

const BACK = "M2 26C2 12 12 2 26 2H190C222 2 222 40 258 40H514C528 40 538 50 538 64V558H2Z";
/* ---- the folder ---- */

const part = ({ name, text, notes, codes = [] }) => html`<li><p><span>${name}</span>${text && html`<strong>${text}</strong>`}</p>${notes.map((note) => html`<p class="soft">${note}</p>`)}${
  codes.map((code) => html`<p class="soft pro">${code}</p>`)}</li>`;
const line = ({ title, text, parts }) => (parts.length ? html`<li><details><summary><strong>${title}</strong><span>${text}</span></summary><ul>${parts.map(part)}</ul></details></li>`
  : html`<li class="f-flat"><strong>${title}</strong><span>${text}</span></li>`);

const HOLDS = ["The agent and its job", "Its rules", "Who decided", "Test runs and actions", "The required results and the score", "What is missing", "The list of fingerprints"]
  .map((title) => ({ title, text: "", parts: [] }));

const folder = ({ sealed, lines, hidden, front, content }) => html`<section class="f-case${sealed && " yes"}" data-lamp="1.05" aria-label="The case file">
  <svg class="f-back" viewBox="0 0 540 560" preserveAspectRatio="none" aria-hidden="true"><path d="${BACK}" vector-effect="non-scaling-stroke"/></svg>
  <div class="paper f-list"><h2>${sealed || lines || content ? "In this file" : "What will be in it"}</h2>${hidden ? html`<p class="soft">AMC does not show what is in it.</p>`
    : content ?? html`<ul>${(lines ?? HOLDS).map(line)}</ul>`}</div>
  <div class="f-front">${front}</div></section>`;

/* ---- below the folder ---- */

const below = (more) => html`<section class="f-out">
  <div><h2>What stays out</h2><p>Keys and passwords stay out. AMC stops if it finds private text. Required results stay in, even when you leave a paper out.</p></div>
  <div><h2>Names of people</h2><p>Names stay out by default. The signed privacy settings decide. The reader’s label and people’s IDs go out. Check them.</p></div>
  <div><h2>Why two ways?</h2><p>Give the code through a contact the reader knows. Someone who replaces both the file and the code can fool the reader.</p></div>
  <div><h2>What it does not show</h2><p>This file does not show that the agent’s work is right or that every record is here.</p>${link("./auditRequests", "Open the requests")}</div></section>
  <section class="pro f-pro"><h2>Look closer</h2>${more}<p class="f-links">${link("./audit", "All controls")}${link("./compliance", "Rules and laws")}${link("./validation", "Validation")}
    ${link("./review-packet", "Papers for a review")}${link("./assuranceCert", "Record of the attack tests")}${link("./passport", "Passport of an agent")}</p></section>`;

const commands = (scope) => html`<div class="f-commands">${cmd(scope === WHOLE ? "amc audit binder create --scope workspace --out case.amcaudit"
  : `amc audit binder create --scope agent --id ${scope} --out ${scope}.amcaudit`, "Makes a separate file for the last 30 days.")}
  ${cmd("amc audit binder verify <file> --pubkey <key file>", "Checks it with the key of the sender.")}</div>`;

/* ---- a new file ---- */

const options = (entries, current) => entries.map(([id, name]) => html`<option value="${id}"${id === current && html` selected`}>${name}</option>`);

function chooser({ form, agents }) {
  const subjects = agents.map(({ id, name }) => [id, name && name !== id ? `${name} (${id})` : id]);
  return html`<form id="f-choose" data-act="look">
    ${!form.scope && html`<p role="alert">AMC does not know an agent with this name. Choose one from the list.</p>`}
    <label class="labelled">About<select id="f-scope" name="scope" required>
      ${!form.scope && html`<option value="" selected disabled>Choose an agent</option>`}
      ${options([...subjects, [WHOLE, "The whole workspace"]], form.scope)}</select></label>
    <label class="labelled">For<select id="f-kind" name="kind">${options(Object.entries(READERS), form.kind)}</select></label>
    <label class="labelled">Reader’s name<input id="f-name" name="name" value="${form.name}" maxlength="80" required></label>
    <label class="labelled">Which days<select id="f-range" name="range">
      ${options([["recent", "Last 30 days"], ["custom", "Two dates"]], form.range)}</select></label>
    ${form.range === "custom" && html`<div class="f-dates">
      <label class="labelled">From<input id="f-from" name="from" type="date" value="${form.from}" required></label>
      <label class="labelled">Through<input id="f-through" name="through" type="date" value="${form.through}" required></label></div>
      <p class="soft">Both days count in your time zone. Today ends at the time you look.</p>`}
    <label class="f-tick"><input type="checkbox" id="f-share" name="externalShare"${form.externalShare && html` checked`}>
      <span>Someone who is not at this computer must be able to load it here.</span></label>
    ${form.externalShare && html`<p>Two other people must agree, including an owner. AMC sends no email.</p>`}
    ${form.omit.map(kind => btn("Put back " + kind, { act: "toggle", val: kind }))}
    <button type="submit" class="btn go">Read the papers</button></form>`;
}

const busy = html`<p id="f-busy" class="soft" role="status"></p>`;
const feedback = ({ error, privateParts = [] }) => error && html`<div class="f-note" role="alert" data-result>${error}
  ${privateParts.map(kind => btn("Leave this paper out", { act: "toggle", val: kind }))}</div>`;
const subject = (state) => state.form.scope === WHOLE ? "The whole workspace" : state.agents.find(a => a.id === state.form.scope)?.name || "Choose an agent";
const front = (about, reader) => html`<p><strong>${about}</strong><span>For ${reader}</span></p><span class="f-place" aria-hidden="true"></span>`;
const title = (more) => lede("One file for one reader.", "Check what goes out.", more);

export function newFile(state) {
  const { form, owner, locked, readOnly, held } = state;
  const why = !owner ? "Only an owner at this computer can make a case file."
    : locked ? "AMC is locked. An owner opens it with amc vault unlock."
    : readOnly ? "AMC cannot check its own settings, so it writes nothing now. An owner can run amc verify all." : "";
  return html`${back("./evidence", "Evidence")}<div class="f-two"><div class="f-words">${title("")}
    ${held && html`<p class="f-note" role="alert">The kept copy does not fit its seal. Make a new file.</p>`}
    ${feedback(state)}${why ? html`<p class="f-note">${why}</p><div class="actions">${btn("See the case files", { to: "./evidence", go: true })}</div>` : chooser(state)}${busy}</div>
    ${folder({ front: owner ? front(subject(state), form.name) : html`<p>Case file</p>` })}</div>
    ${below(owner && form.scope && commands(form.scope))}`;
}

/* ---- a question to two people ---- */

export function askedFile(state) {
  const { asked, owner } = state;
  const words = askedWords(asked.status, owner);
  const yes = asked.decisions?.find(d => d.decision === "APPROVE_EXECUTE");
  return html`${back("./evidence", "Evidence")}<div class="f-asked" data-lamp>${lede(words.title, "", words.text)}
    ${asked.status === "PENDING" && asked.quorum?.received === 1 && html`<p>${yes?.username || "One person"} said yes, one is missing.</p>`}
    ${state.answered && html`<p data-result>${state.answered}</p>`}${feedback(state)}
    <div class="actions">
    ${words.ready && owner && btn("Make the file", { act: "agreed", go: true })}
    ${asked.status === "CONSUMED" ? btn("See the case files", { to: "./evidence", go: true }) : words.over && owner && btn("Start again", state.form ? { act: "edit", go: true } : { to: "./auditBinder", go: true })}
    ${!words.ready && !words.over && btn("Look again", { act: "again", go: true })}
    ${btn("Open the question", { to: decisionLink(asked.id) })}</div>${busy}</div>`;
}

/* ---- a file that is there ---- */

export const missingFile = (damaged = 0, error = "") => html`${back("./evidence", "Evidence")}<div class="f-asked" data-lamp>${error ? lede("AMC could not open this page.", "", error) : damaged
  ? lede("AMC cannot open this file.", "", `It may be a damaged one: ${damagedWords(damaged)}`)
  : lede("AMC does not have this file any more.", "", "It may lie in another workspace, or somebody moved it.")}
  <div class="actions">${btn("See all case files", { to: "./evidence", go: true })}${btn("Make a new file", { to: "./auditBinder" })}</div></div>`;

const verifyCommand = () => cmd("amc audit binder verify <file> --pubkey <key file>", "Checks it with the key of the sender.");
const details = ({ file, verify }) => html`${facts([file.file && ["Lies here", html`<code>${file.file}</code>`],
  ["Fingerprint", html`<code>${verify?.fileSha256 ?? file.sha256}</code>`], ["Name in AMC", html`<code>${file.binderId}</code>`]])}
  ${verifyCommand()}
  ${verify && html`<details class="f-raw"><summary>What the check says</summary><pre>${JSON.stringify(verify.report ?? verify.errors ?? [], null, 2)}</pre></details>
  ${sealWords(verify, file.binderId).whole && html`<details class="f-raw"><summary>Everything in this file</summary><pre>${JSON.stringify(verify.binder, null, 2)}</pre></details>`}`}`;

function delivery(state, broken, code) {
  const allowed = state.owner || state.auditor;
  return html`${code && allowed ? html`<ol class="f-steps"><li>${btn("Save the file", { act: "save", icon: "save", go: !broken })}</li>
      ${!broken && html`<li>${copyCode()}</li>`}</ol>`
    : html`<p class="soft">${allowed ? "Ask the owner to get two approvals before you save this file here." : "An owner or auditor can save an approved file."}</p>`}
    <div class="actions">${btn("Check it again", { act: "check", go: broken || !code })}
      ${state.owner && btn("Make a new file", { to: "./auditBinder" })}</div>
    <h2>What the reader does</h2><p>Open the checker, choose the saved file and enter the code. The reader needs no AMC and no account.</p>
    <a class="link" href="./assets/check-evidence.html">Check it in a browser</a>${busy}`;
}

export function savedFile(state) {
  const { file, names, verify, again, fresh } = state;
  const result = verify ? sealWords(verify, file.binderId) : { whole: true, state: "whole" };
  const broken = result.state !== "whole";
  const code = (state.owner || state.auditor) && file.checkCode;
  const binder = verify ? verify.binder : file.binder;
  const index = result.whole && binder?.caseFile;
  const words = `CASE FILE · ${(state.workspace ?? "Local workspace").toUpperCase().slice(0, 28)} · ${inked(file.generatedTs)} ·`;
  const showTag = code && !broken;
  return html`${back("./evidence", "Evidence")}<div class="f-two${showTag && " f-with-tag"}${fresh && " f-now"}"><div class="f-words">
    <div${fresh && html` data-result`}>${lede(`${sealedAt(file.generatedTs)}.`, broken ? "Do not send it." : code ? "Now send two things." : "Read it before you send it.",
      index && `${dayAndYear(index.fromTs)} through ${dayAndYear(index.throughTs)}`)}</div>
    ${verify && html`<div class="f-answer${broken && " bad"}"${again && html` data-result`}>${ico(broken ? "close" : "check", 22)}
      <p><strong>${result.title}</strong> ${result.lines.join(" ")}</p></div>`}
    ${feedback(state)}${delivery(state, broken, code)}</div>
    ${folder({ sealed: !broken, hidden: !result.whole, lines: result.whole ? linesOf(binder) : [], front: html`<p><strong>${fileTitle(file, names)}</strong>
      <span>${index ? `For ${index.reader.name}` : sealedAt(file.generatedTs)}</span></p>
      <span class="f-stamp">${seal({ size: 184, state: result.state, made: index?.example, label: broken ? "Broken seal" : "The seal of this file", words })}</span>` })}
    ${showTag && tag(code)}</div>${below(details(state))}`;
}

const legend = marks => html`<div class="f-legend">${marks.map(m => html`<span>${mark(m, 18)}${strengthName(m)}</span>`)}</div>`;
const toggle = (kind, out) => html`<button class="link" type="button" data-act="toggle" data-val="${kind}">${out ? "Put back" : "Leave this out"}<span class="sr"> ${PAPERS[kind]}</span></button>`;
function paperRow(p, editable) {
  const out = p.state === "omitted";
  const marks = p.kind === "prints" ? ["seen"] : strengths(p);
  return html`<li class="f-row ${p.kind === "missing" && "f-missing"}">
    ${out ? html`<span>${who(p.omittedBy)} left out “${PAPERS[p.kind]}”.</span>` : html`<button type="button" class="f-open" data-act="paper" data-val="${p.kind}">
      <span>${marks.map(m => mark(m))}</span><span>${PAPERS[p.kind]}<span class="sr"> ${marks.map(strengthName).join(", ")}. Entries</span>
      ${p.state === "unavailable" && html`<small>Unavailable</small>`}</span><span>${p.rows.length}</span>${sign("open", 18)}</button>`}
    ${editable && optional(p.kind) && toggle(p.kind, out)}</li>`;
}

const papers = (preview, editable) => html`<ol>${preview.papers.map(p => paperRow(p, editable))}
  ${paperRow({ kind: "prints", rows: preview.files }, false)}</ol>
  ${legend([...new Set([...preview.papers.filter(p => p.state !== "omitted").flatMap(strengths), "seen"])])}`;

const close = html`<button class="icon-btn" type="button" data-act="amc-shut" aria-label="Close">${ico("close", 22)}</button>`;
export function sheet(preview, kind) {
  const order = sequence(preview);
  const i = order.indexOf(kind);
  const paper = preview.papers.find(p => p.kind === kind);
  const next = order[i + 1];
  return html`<article class="paper f-exact"><h2 tabindex="-1">${PAPERS[kind]}</h2>${close}
    <p class="soft">${kind === "prints" ? "Fingerprints of all the files" : `${i + 1} of ${count(order.length - 1, "paper")}`}</p>
    ${kind === "prints" ? html`<ul>${preview.files.map(f => html`<li>${fileTitleFor(f)}<code>${f.sha256}</code></li>`)}</ul>`
    : html`${!paper.rows.length && html`<p>${kind === "missing" ? "AMC lists no gaps here." : "No entry is available. Read “What is missing”."}</p>`}
      ${paper.rows.map(row => html`<section>${facts([...paperFacts(kind, row.facts), ["When", `${dayAndYear(row.at)}, ${exactClock(row.at)}`]])}
        ${row.refs.map(ref => html`<p>${mark(ref.strength, 18)} ${strengthName(ref.strength)}<code>${ref.id} · ${ref.sha256}</code></p>`)}</section>`)}`}
    <div class="actions">${next ? btn("Next paper", { act: "paper", val: next }) : btn("Done", { act: "amc-shut" })}</div></article>`;
}

function fileTitleFor(file) {
  const kind = file.path.match(/^papers\/(\w+)\.json$/)?.[1];
  if (file.path === "binder.json") return "The required results and index";
  return Object.hasOwn(PAPERS, kind) ? PAPERS[kind] : file.path;
}
export function fileSheet(file) {
  const bytes = Uint8Array.from(atob(file.contentBase64), c => c.charCodeAt(0));
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { text = file.contentBase64; }
  return html`<article class="paper f-exact"><h2 tabindex="-1">${file.path}</h2>${close}
    <p>${count(file.bytes, "byte")}</p><code>${file.sha256}</code><pre>${text}</pre></article>`;
}

const members = preview => html`<p>AMC will add its seal and pack these files.</p>
  <ul class="f-members">${preview.files.map((f, i) => html`<li><code>${f.path}</code>${count(f.bytes, "byte")}${btn("Show the file", { act: "member", val: i })}</li>`)}</ul>`;
const decisionLink = id => `./approvals?agent=default&approval=${encodeURIComponent(id)}`;
const reminder = (to) => to && html`<div class="f-note f-wait">${mark("none")}<div>A decision is still open.
  <p>Later answers will stay out of this copy.</p>${link(to, "Read the request and decide")}</div></div>`;

function controls(state, n) {
  const { preview, opened, read, asked, expired, warning } = state;
  const ready = !expired && !state.blocked && sequence(preview).every(k => opened.includes(k));
  const go = ready && read && !state.blocked;
  return html`${feedback(state)}${!asked && reminder(state.pending)}
    ${warning && html`<p role="status">${warning} ${btn("Look again", { act: asked ? "again" : "look" })}</p>`}
    <div class="actions">${btn(n === 1 ? "Read the paper" : `Read the ${count(n, "paper")}`, { act: "paper", val: sequence(preview)[0], go: !go && !expired })}</div>
    ${!expired && !state.blocked && html`<p id="f-read-hint" class="soft">Read each paper and the list of fingerprints, then tick the box to continue.</p>`}
    <label class="f-tick"><input id="f-read"${!expired && !state.blocked && html` aria-describedby="f-read-hint"`} name="read" type="checkbox"${go && html` checked`}${!ready && html` disabled`}>I read what goes out</label>
    ${asked && state.blocked ? html`<p class="f-note">Work is stopped or AMC could not check it. Look again before deciding.</p>
      ${btn("Look again", { act: "again" })}` : asked ? html`<label class="labelled">Reason<input id="f-reason" name="reason" maxlength="1000"></label>
      <div class="actions">${btn("Say yes", { act: "yes", off: !go, go })}${btn("Say no", { act: "no", off: expired })}</div>
      ${link(decisionLink(asked.id), "Open the question")}`
    : html`<div class="actions">${btn(preview.externalShare ? "Ask to send it outside" : "Make the file", { act: "make", off: !go, go })}</div>
      ${btn("Change the choices", { act: "edit", quiet: true })}`}${busy}`;
}

export function reading(state) {
  const { preview, asked } = state;
  const { selection: s, binder } = preview;
  const n = sequence(preview).length - 1;
  const days = s.fromTs == null ? "the last 30 days" : `${dayAndYear(s.fromTs)} through ${dayAndYear(s.throughTs)}`;
  const reader = READERS[s.reader.kind] === s.reader.name ? s.reader.name : `${READERS[s.reader.kind]} · ${s.reader.name}`;
  const about = asked ? s.scopeType === "WORKSPACE" ? "The whole workspace" : s.scopeId : subject(state);
  return html`${back("./evidence", "Evidence")}<div class="f-two f-with-tag"><div class="f-words">
    <div${!state.error && html` data-result`}>${title(`${count(n, "paper")} from ${days}.`)}</div>
    ${binder.caseFile?.example && html`<p class="f-note">Includes made-up data.</p>`}
    ${preview.externalShare && html`<p class="soft">Two other people must agree before someone away from this computer can save the file. One must be an owner.</p>`}
    ${asked && binder.caseFile && html`<p class="soft">Prepared by ${who(binder.caseFile.preparedBy)}. Your answer stays in the record.</p>`}
    ${controls(state, n)}</div>
    ${folder({ content: papers(preview, !asked), front: front(about, reader) })}${tag()}</div>
    <section class="f-results"><h2>The required results</h2><p>These stay in the file even if you leave a paper out.</p>
      <div class="paper f-list"><ul>${linesOf(binder).map(line)}</ul></div></section>
    ${below(members(preview))}`;
}

const copyCode = () => btn("Copy the code", { icon: "copy", act: "copyCode" });
function tag(code) {
  return html`<p class="f-apart">Send these two in different ways</p>
    <section class="f-key glass${code && " ready"}"><i aria-hidden="true"></i>${ico("key", 30)}<h2>Check code</h2>
      ${code ? html`<code>${code.split("-").map((part, i) => html`${i > 0 && html`-<wbr>`}${part}`)}</code>${copyCode()}`
      : html`<p class="soft">It appears here when you make the file.</p>`}</section>`;
}
