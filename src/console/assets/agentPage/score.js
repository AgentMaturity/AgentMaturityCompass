import { html } from "../look/html.js";
import { agentHead } from "../look/parts/agentHead.js";
import { btn, cmd } from "../look/kit.js";
import { blocked, notices, recordingKeyHelp, update } from "../home/common.js";
import { builder, stamp } from "../home/facts.js";
import { workLink } from "../home/routes.js";
import { plainCode } from "../plainError.js";
import { selected } from "./facts.js";
import { scoreControl, view } from "./view.js";
import { compareText, levelNames, scoreFacts } from "./scoreFacts.js";

const labels = ["People say how it works", "AMC sees its setup", "AMC sees it at work", "It holds over time", "Others check it"];
const pct = (n, of) => `${(100 * n / of).toFixed(2)}%`;
const x = i => 8 + 118 * i, y = i => 372 - i * 58;

function stairs(score) {
  const level = score === null ? -1 : Math.floor(score);
  const step = i => {
    const left = x(i), top = y(i), right = left + 118;
    return html`<g class="${i <= level ? "floor" : i === level + 1 ? "next" : ""}">
      <path class="top" d="M${left} ${top}l32 -24H${i === 5 ? right + 32 : right}${i === 5 ? "l-32 24" : "V" + top}Z"/>
      <path fill="url(#s-g)" d="M${left} 404V${top}H${right}V404Z"/>
      ${i === 5 && html`<path fill="url(#s-g)" d="M${right} ${top}l32 -24V380L${right} 404Z"/>`}
      ${i > 0 && html`<text x="${left + 16}" y="${top + 38}">${i}</text>`}</g>`;
  };
  return html`<div class="s-stairs"><div class="s-pic" data-lamp="1.02">
    <svg viewBox="0 0 756 412" aria-hidden="true"><defs>
    <linearGradient id="s-g" x1="0" y1="82" x2="0" y2="404" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="var(--s-hi)"/><stop offset="1" stop-color="var(--s-lo)"/></linearGradient>
    </defs>${[0, 1, 2, 3, 4, 5].map(step)}</svg>
    ${level >= 0 && html`<span class="s-here" style="--x:${pct(x(level) + 69, 756)};--y:${pct(y(level) - 8, 412)}"><b>${score.toFixed(2)}</b>●</span>`}
    </div><ol aria-label="Five levels">${labels.map((label, k) => html`<li class="${k < level ? "on" : k === level ? "next" : ""}"
      style="--x:${pct(x(k + 1), 756)};--y:${pct(y(k + 1), 412)};--w:${pct(118, 756)}">
      <b>${k + 1}</b><span>${label}${level >= 0 && html`<span class="sr">${k < level ? " · Reached" : k === level ? " · Next level" : ""}</span>`}</span></li>`)}</ol></div>`;
}

function area({ layerName, total, seen, reported }) {
  return html`<li><strong>${layerName}</strong><span class="s-ticks" aria-hidden="true">
    ${total <= 500 && Array.from({ length: total }, (_, i) => html`<i class="${i < seen ? "seen" : i < seen + reported ? "said" : ""}"></i>`)}
    </span><span class="small soft">${seen} recorded, ${reported} reported, ${total - seen - reported} open</span></li>`;
}

function knowledge(d, s) {
  const { coverage: c, row } = d;
  const evidence = q => html`<a href="./evidenceDrilldown?agent=${encodeURIComponent(s.id)}&run=${encodeURIComponent(row.runId)}&question=${encodeURIComponent(q.id)}">${q.title}</a>`;
  return html`<section><h2>${s.example ? "What AMC knows in the example" : "What AMC knows"}</h2>
    ${c ? html`<p>AMC has a record for ${c.matched} of ${c.total} questions.</p>` : html`<p>No question counts available for this score.</p>`}
    ${d.level !== null && !s.example && s.assessment?.layers?.map(r => html`<p>${r.name} · ${r.level.toFixed(2)}</p>`)}
    ${c?.areas && html`<div class="s-key"><span><i class="seen"></i>Recorded</span>
      <span><i class="said"></i>Reported or imported</span><span><i></i>Open</span></div>
      <ul class="s-areas">${c.areas.map(area)}</ul>`}
    ${row?.activity && html`<p>Recorded activity included ${row.activity.events} events across ${row.activity.sessions} sessions.</p>`}
    ${row?.evidence && html`<p>${row.evidence.observed} observed · ${row.evidence.attested} attested · ${row.evidence.selfReported} self-reported</p>`}
    ${c?.examples?.map(q => html`<p>${evidence(q)}</p>`)}
    ${c?.gap && html`<h3>What is missing</h3><p>${evidence(c.gap)}</p><p>AMC needs a record for this. An answer alone does not count. ${c.gap.hint}</p>`}
    ${!s.example && btn("See all questions", { to: "./diagnosticView?agent=" + encodeURIComponent(s.id) })}</section>`;
}

function history({ comparison: c, level }) {
  if (!c) return "";
  return html`<section><h2>Since the previous score</h2><p>${compareText(c, level)}</p>
    ${c.kind === "comparable" && level !== null && c.areas?.filter(a => Number.isFinite(a?.previous) && Number.isFinite(a.current)).map(a =>
      html`<p>${a.name} · ${a.previous.toFixed(2)} → ${a.current.toFixed(2)}</p>`)}
    ${c.coverageChange && html`<p>${c.previousMatched} questions had records before. ${c.coverageChange.gained} gained records and ${c.coverageChange.lost} lost them.</p>`}</section>`;
}

export function scoreView(s) {
  const problem = blocked(s, "Score");
  if (problem) return problem;
  const a = selected(s);
  if (a.unknown) return view(s);
  const d = scoreFacts(s);
  const tools = [["score.html", "Scoring commands"], ["compass", "Five areas"], ["equalizer", "Target levels"],
    ["drift", "Changes"], ["forecast", "Forecast"], ["outcomes", "Outcomes"]];
  const head = agentHead("score", s, s.example ? { ...a, mayStop: false } : a);
  if (a.watched && ["setup", "empty"].includes(s.assessment?.state)) return html`${head}${notices(s)}<section class="s-hero"><div><h1>AMC only watches ${a.name}.</h1>
    <p>${d.text}</p><p>Build an agent of your own so AMC can record its work and score it.</p>
    ${builder(s) && btn("Start with its job", { go: true, to: "./a4?new=1" })}</div>${stairs(null)}</section>`;
  return html`<div class="score">${head}${notices(s)}
    <section class="s-hero"><div><h1>${d.title}</h1>${d.text && html`<p>${d.text}</p>`}${!s.example && recordingKeyHelp(s)}
    ${d.row && html`<p class="soft">${d.row.label} · ${stamp(d.row.ts)}</p>
    ${Number.isFinite(d.row.windowStartTs) && Number.isFinite(d.row.windowEndTs) && html`<p>Records from ${stamp(d.row.windowStartTs)} to ${stamp(d.row.windowEndTs)}.</p>`}
    ${d.row.reasons?.map(reason => html`<p>${plainCode(reason)}</p>`)}
    ${d.row.suggestions?.map(t => html`<p>${t}</p>`)}`}
    <div class="actions">${s.example ? btn(`Back to ${a.name}`, { go: true, act: "example" }) : a.watched
      ? btn("See what it did", { to: workLink("agent-runs", s.id), go: true }) : scoreControl(s, a, true)}</div>
    ${!s.example && !s.writing && btn("See an example with a level", { act: "example", quiet: true, cls: "s-open" })}
    </div>${stairs(d.level)}</section>
    ${(s.example || d.row) && knowledge(d, s)}${history(d)}
    <section class="s-count"><div><h2>What counts</h2>
    <p>Even level 1 needs a record AMC can accept. A self-reported record can reach at most level 1. ${d.limit}</p>
    <p>Each question gets a level from 0 to 5. AMC averages the five areas. A level does not certify the agent.</p></div>
    <div>${levelNames.map((name, i) => html`<p class="pro">${i} · ${name}</p>`)}
    ${!s.example && !a.watched && html`<div class="actions">${btn("See what it did", { to: workLink("agent-runs", s.id) })}
    ${btn("Open tests", { to: workLink("tune", s.id) })}</div>`}</div></section>
    ${!s.example && html`<div class="pro"><div class="actions">${tools.map(([path, label]) =>
      btn(label, { to: `./${path}?agent=${encodeURIComponent(s.id)}` }))}</div>
      ${!a.watched && cmd(`amc --agent ${s.id} run --window 14d`, "Work it out again from the last 14 days")}</div>`}
    ${update(s)}</div>`;
}
