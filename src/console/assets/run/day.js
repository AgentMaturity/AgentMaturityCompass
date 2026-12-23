import { clock, stamp } from "../home/facts.js";
import { html } from "../look/html.js";
import { get, enc } from "./common.js";
import { gap } from "./facts.js";

export async function dayOf(id, now) {
  const from = now - 86400000;
  const day = await get(`/api/v1/agents/${enc(id)}/day?from=${from}&to=${now}`);
  return { ...day, from, to: now };
}

export function line(day, watched, opened, empty = "") {
  if (!Array.isArray(day?.marks)) return html`<p>AMC could not read the last 24 hours.</p>`;
  const x = t => Math.max(0, Math.min(1,(t - day.from) / (day.to - day.from)));
  const last = day.last;
  const quiet = watched && day.complete && Number.isFinite(last);
  const marks = day.marks.filter(m => Number.isFinite(m.ts));
  const shown = new Set(marks.map(m => Math.round(x(m.ts)*1000)/1000));
  return html`<section class="r-night ${!watched && "pane"}" aria-label="Last 24 hours">
    <div class="r-line"><b class="r-seen" data-lamp="1.6" style="--x:${quiet ? x(last) : 1}"></b>
    <b class="r-was" style="--x:${quiet ? x(last) : 1}"></b>
    ${[...shown].map(pos => html`<i style="--x:${pos}"></i>`)}
    ${quiet && html`<div class="r-gone" style="--x:${x(last)}"></div><p class="r-last" style="--x:${x(last)}">
      <strong>${clock(last)}</strong>Last record</p>`}
    ${opened >= day.from && opened <= day.to && html`<div class="r-flag" style="--x:${x(opened)}"><p><strong>${clock(opened)}</strong>Opened</p></div>`}
    ${empty && html`<div class="r-empty-day">${empty}</div>`}</div>
    <p class="r-hours num">${[0,1,2,3,4,5,6].map(n => html`<span style="--x:${n/6}">${clock(day.from + n*14400000)}</span>`)}</p>
    <p>${day.complete ? html`${day.count} ${day.count === 1 ? "mark" : "marks"} in 24 hours ending ${stamp(day.to)}.` :
      "AMC could only read part of the day."} ${quiet && gap(last,day.to)}</p>
    ${watched && html`<p>Another program said so. AMC did not see it itself.</p>`}</section>`;
}
