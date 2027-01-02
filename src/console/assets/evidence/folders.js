// The drawer of glass folders on the page Evidence: one folder for each case file, the newest in front.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { address, btn } from "../look/kit.js";
import { clock, count, day, exactClock, midnight } from "./words.js";

const SHAPE = "M1.5 21C1.5 10 10 1.5 21 1.5H92C112 1.5 116 29.5 138 29.5H239C250 29.5 258.5 38 258.5 49V241C258.5 252 250 260.5 239 260.5H21C10 260.5 1.5 252 1.5 241Z";
/** Where each folder stands: across, towards you, turned. Empty glass goes on to both sides. */
const SPOTS = [[-318, 90, 22], [-26, 6, 35], [178, 4, 38], [366, 0, 41]];
const place = ([x, z, turn]) => `--x:${x}px;--near:${z}px;--r:${turn}deg`;

/** The colours of the glass. They stand once in the page, and every folder takes them by name. */
const INKS = html`<svg class="e-inks" width="0" height="0" aria-hidden="true"><defs>
  <linearGradient id="e-green" x1=".2" y1="0" x2=".5" y2="1"><stop offset="0" stop-color="rgb(59 203 111)"/><stop offset=".44"
    stop-color="rgb(24 122 60)"/><stop offset="1" stop-color="rgb(13 90 44)"/></linearGradient>
  <linearGradient id="e-glass" x1="0" y1="0" x2="0" y2="1"><stop class="g1" offset="0"/><stop class="g2" offset=".35"/><stop class="g3" offset="1"/></linearGradient>
  <linearGradient id="e-clear" x1="0" y1="0" x2="1" y2=".6"><stop class="c1" offset="0"/><stop class="c2" offset=".5"/><stop class="c1" offset="1"/></linearGradient>
</defs></svg>`;
const shape = (ink) => html`<svg class="e-shape" viewBox="0 0 260 262" preserveAspectRatio="none" aria-hidden="true"><path
  d="${SHAPE}"${ink && html` fill="url(#${ink})"`} vector-effect="non-scaling-stroke"/>${ink && ink !== "e-clear" && html`<path d="M9 27V239C9 247 14 252.5 23 252.5" opacity=".5" vector-effect="non-scaling-stroke"/>`}</svg>`;

const leaf = (side, spot, at, later) => html`<i class="e-leaf ${side}${later ? " later" : ""}" style="${place(spot)};--i:${at}">${shape(!later && "e-clear")}</i>`;
const leaves = (side, from, many) => Array.from({ length: many }, (_, at) => leaf(side,
  [(side === "l" ? -1 : 1) * (from + at * 44), -at * 4, (side === "l" ? 1 : -1) * Math.min(76, 60 + at * 2)], at));

export const fileTitle = (file, names = {}) => (file.scopeType === "WORKSPACE" ? "The whole workspace" : names[file.scopeId] ?? file.scopeId);
export function sealedAt(at, now = Date.now()) {
  return midnight(at) === midnight(now) ? `Sealed today at ${clock(at)}` : `Sealed on ${day(at, now)}`;
}
const fileLink = (file) => `./auditBinder?binderId=${encodeURIComponent(file.binderId)}`;

function folderFacts(file, at) {
  const index = file.caseFile ?? file;
  const reader = index.reader?.name;
  const number = index.paperCount ?? index.papers?.length;
  const atTime = midnight(file.generatedTs) === midnight(Date.now()) ? "Sealed today" : `Sealed on ${day(file.generatedTs)}`;
  return html`<span>${atTime} at ${exactClock(file.generatedTs)} · File ${at + 1}</span>
    ${reader && html`<span class="e-reader">For ${reader}</span>`}
    ${Number.isInteger(number) && html`<span>${count(number, "paper")}</span>`}`;
}

const folder = (names) => (file, at) => html`<a class="e-folder${at === 0 ? " on" : ""}" href="${address(fileLink(file))}" style="${place(SPOTS[at])}">
  <span class="e-sheets" aria-hidden="true"><i></i><i></i><i></i></span><span class="e-front">${shape(at === 0 ? "e-green" : "e-glass")}<strong>${
  fileTitle(file, names)}</strong>${folderFacts(file, at)}</span></a>`;

/** Without a case file one line stands here, and the records begin right below it. */
const empty = (files, owner) => files === "failed" ? html`<p class="e-tag" role="alert"><strong>AMC could not load the case files.</strong> ${btn("Try again", { act: "files", quiet: true })}</p>`
  : html`<p class="e-tag">${files === undefined ? "Looking for case files…" : html`<strong>No case file yet.</strong> <span>${owner ? "The first one lies here when you make it." : "An owner can make the first one."}</span>`}</p>`;

/** A sealed file that does not open any more is said, never left out: somebody may still hold a copy of it. */
export const damagedWords = (many) => `${count(many, "case file")} ${many === 1 ? "does" : "do"} not open. ${many === 1 ? "It was" : "They were"} changed or damaged. Do not rely on ${many === 1 ? "it" : "them"}.`;
const lost = (damaged) => html`<div class="e-lost" role="note"><p>${ico("close", 22)}<strong>${damagedWords(damaged.length)}</strong></p>${
  damaged.map((file) => html`<code class="pro">${file}</code>`)}</div>`;

/** The words that this part needs from `state`: files (undefined while it loads), damaged, names, owner. */
export function drawer({ files, damaged = [], names, owner }) {
  const list = Array.isArray(files) ? files : [];
  const front = list.slice(0, SPOTS.length);
  return html`${front.length > 0 ? html`<div class="e-drawer" role="region" aria-label="Case files">${INKS}<div class="e-stage"><i class="e-lamp" data-lamp></i>
    ${leaves("l", 474, 9)}${leaf("mid", [-152, -10, 44], 0)}${SPOTS.slice(front.length).map((spot) => leaf("mid", spot, 0, true))}
    ${front.map(folder(names))}${leaves("r", 494, 11)}</div></div>` : damaged.length === 0 && empty(files, owner)}
    ${damaged.length > 0 && lost(damaged)}
    ${list.length > front.length && html`<details class="group e-all"><summary>All ${count(list.length, "case file")}</summary><ul data-group>${list.map((file, at) =>
    html`<li><a href="${address(fileLink(file))}"><strong>${fileTitle(file, names)}</strong>${folderFacts(file, at)}</a></li>`)}</ul></details>`}`;
}
