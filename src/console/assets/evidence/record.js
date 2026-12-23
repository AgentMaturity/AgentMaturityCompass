// The page of one record: an open folder. The cover says it, the papers hold the facts, the seal hangs on the edge.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { workspaceName } from "../look/places.js";
import { seal } from "../look/parts/seal.js";
import { sign } from "../look/parts/signs.js";
import { mark, strengthName, strengthText } from "../look/parts/strength.js";
import { back, facts, lede, link, points } from "../look/parts/facts.js";
import { askCheck, askRecord } from "./ask.js";
import { TEXTS, checkWords, clock, day, dayAndYear, dayInside, exactClock, factWords, inked, notShown, sealOf } from "./words.js";

const recordLink = (id) => `./evidence?record=${encodeURIComponent(id)}`;

/** The pages of AMC that a record can lead to. A page that does not exist yet has no line here, so no link leads nowhere. */
const SUBJECTS = {
  users: () => ["./users", "Open the list of people"],
  approvals: ({ id, agentId }) => [`./approvals?agent=${encodeURIComponent(agentId ?? "default")}&approval=${encodeURIComponent(id)}`, "Open the request"],
  a4Project: ({ id }) => [`./a4Project?project=${encodeURIComponent(id)}`, "Open the project"],
  memory: ({ agentId }) => [`./memory?agent=${encodeURIComponent(agentId ?? "default")}`, "Open the memory of this agent"],
  "native-tasks": ({ id, agentId }) => [`./native-tasks?agent=${encodeURIComponent(agentId ?? "default")}&task=${encodeURIComponent(id)}`, "Open the chat or the task"],
  agent: ({ agentId }) => [`./agent?agent=${encodeURIComponent(agentId ?? "default")}`, "Open the agent"]
};
export function subjectLink(subject) {
  if (!subject || !Object.hasOwn(SUBJECTS, subject.page)) return null;
  return SUBJECTS[subject.page](subject);
}

const step = (other, label, none) => (other
  ? html`<a class="e-step" href="${recordLink(other.id)}"><span class="e-mark">${mark(other.strength, 30)}</span><span><span class="soft">${label}, ${
    dayInside(other.at)}, ${clock(other.at)}</span><strong>${other.sentence}</strong></span></a>`
  : html`<p class="e-step"><span class="e-mark">${mark("none", 30)}</span><span class="soft">${none}</span></p>`);

function hanging({ record, signed, text }, check) {
  const fits = sealOf({ signed, text }, check);
  // A whole seal says that nothing changed. That stands only on a check (seal.js), never on the stored record alone.
  const state = fits === "whole" && !check ? "grey" : fits;
  if (state === "none") return html`<p class="e-unsigned glass">AMC made this record while signing was switched off. It has no seal.</p>`;
  const made = record.strength === "made";
  const label = state === "broken" ? "Broken seal: this record does not fit" : check ? "Whole seal: AMC checked it now" : "Grey seal: AMC has not checked this record yet";
  return seal({ size: 216, state, made, label, words: `${(made ? "MADE-UP DATA" : workspaceName().toUpperCase().slice(0, 28))} · ${inked(record.at)} · ${clock(record.at)} · SIGNED BY AMC ·` });
}

const answer = (check, text) => {
  const { good, title, lines } = checkWords(check, text);
  return html`<div class="e-answer${good === false ? " bad" : ""}" data-result>${ico(good === false ? "close" : good ? "check" : "unknown", 22)}<p><strong>${title}</strong> ${lines.join(" ")}</p></div>`;
};

const cover = ({ record, text }, check) => html`<section class="e-cover deep"><span class="e-ear">${record.agentName ?? record.agentId ?? workspaceName()}</span>
  ${lede(`${day(record.at)}, ${clock(record.at)}.`, record.sentence)}
  <div class="e-know">${mark(record.strength, 48)}<p><strong>${strengthName(record.strength)}</strong><span>${strengthText(record.strength)}</span></p></div>
  <div class="actions">${check && answer(check, text)}${btn(check ? "Check it once more" : "Check it again", { act: "check", go: !check })}</div></section>`;

function papers(detail) {
  const { record, text } = detail;
  const words = detail.facts.map(factWords);
  const subject = subjectLink(record.subject);
  return html`<section class="e-inside deep"><i class="paper e-under" aria-hidden="true"></i><div class="paper e-facts"><h2>What it says</h2>
      ${facts([...words.filter(([, , closer]) => !closer), ["When", `${dayAndYear(record.at)}, ${exactClock(record.at)}`]])}
      ${TEXTS[text] && html`<p class="e-text">${TEXTS[text]}</p>`}
      ${record.kind === "chat" && text === "kept" && html`<p class="e-text soft">AMC signs both your words and the answer. The words can be removed later. The record stays.</p>`}
      ${subject && link(...subject)}</div>
    <div class="paper e-not"><h2>What it does not show</h2>${points(notShown(record))}</div></section>`;
}

const long = (name, value) => value && [name, html`<span class="e-long"><code>${value}</code><button type="button" class="icon-btn" data-act="amc-copy" data-val="${value}"
  aria-label="Copy: ${name}">${ico("copy", 18)}</button></span>`];

function closer({ record, facts: list, stored, signingKey, words, metadata }) {
  const ids = list.map(factWords).filter(([, , more]) => more);
  return html`<section class="pro e-pro"><div><h2>Fingerprints and key</h2>${facts([long("This record", stored.event_hash),
    stored.prev_event_hash !== "GENESIS" && long("The one before it", stored.prev_event_hash), long("Signing key", signingKey), ["Kind", record.type], ...ids])}
      ${cmd("amc verify --json", "Checks every record. The answer says what does not fit.")}</div>
    <div><h2>As AMC stores it</h2><pre>${JSON.stringify(stored, null, 2)}</pre>
      ${metadata && html`<h3>What AMC noted with it</h3><pre>${JSON.stringify(metadata, null, 2)}</pre>`}
      ${words !== undefined && html`<h3>The stored words</h3><pre>${words}</pre>`}</div></section>`;
}

const missing = html`${back("./evidence", "Evidence")}<div class="e-missing" data-lamp>${lede("AMC does not have this record.", "",
  "It may belong to another workspace, or the address is not complete.")}<div class="actions">${btn("See all records", { to: "./evidence", go: true })}</div></div>`;

/** What stands on the cover: the check that a person asked for, or at once the one that found something. */
const told = ({ detail, check, opened }) => check ?? (opened && checkWords(opened, detail.text).good === false ? opened : null);

export const render = ({ detail, check, opened }) => (detail ? html`${back("./evidence", "Evidence")}<div class="e-open${check && " now"}">${cover(detail, told({ detail, check, opened }))}${papers(detail)}
  <section class="e-hang" aria-label="The records before and after this one">${step(detail.before, "Before", "This is the first record of the chain.")}
    <span class="e-wax" data-lamp="2.1">${hanging(detail, check ?? opened)}</span>${step(detail.after, "After", "Nothing after it yet.")}</section></div>
  <p class="e-why soft">${sign("link", 24)}<span>Every record holds the fingerprint of the one before it. Take one out of the middle and the chain breaks.
    If someone cuts off the newest records, the chain alone cannot tell.</span></p>${closer(detail)}` : missing);

export const load = (id) => async () => {
  try {
    // AMC checks the record as it opens it. Without an answer the seal stays grey, and a press asks again.
    const [detail, opened] = await Promise.all([askRecord(id), askCheck(id).catch(() => null)]);
    return { id, detail, opened, check: null };
  } catch (error) {
    // 400: the address does not hold an id that AMC could have given.
    if (error.status === 404 || error.status === 400) return { id, detail: null, check: null };
    throw error;
  }
};

export const acts = {
  async check(_, __, api) {
    api.draw({ check: await askCheck(api.state.id) });
  }
};
