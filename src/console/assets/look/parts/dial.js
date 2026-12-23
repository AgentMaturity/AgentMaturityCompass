// The dial: 32 ticks for the 32 recorded steps of one agent (4 quarters of 8). The needle points at the next step.
// Ticks: done (solid), next (green), todo (thin), wait (amber, split: a person decides), off (dots: not possible on this computer).
import { html } from "../html.js";
export const QUARTERS = ["Job", "Setup", "Rules", "Go live"];
const pol = (r, d, c) => { const a = ((d - 90) * Math.PI) / 180; return [c + r * Math.cos(a), c + r * Math.sin(a)]; };
const at = (r, d, c) => pol(r, d, c).map((n) => n.toFixed(2)).join(" ");
/** Middle of tick i, clockwise from north; every quarter keeps a small gap at its edge. */
export const angleOf = (i) => Math.floor(i / 8) * 90 + 8 + ((i % 8) * 74) / 7;

/**
 * @param {{id:string,done:number,next?:number|null,wait?:number[],off?:number[],size?:number,labels?:boolean,title?:string,look?:""|"stopped"|"gone",cls?:string}} o
 * next: the tick the needle points at. null: all done, the needle points north.
 */
export function dial(o) {
  const { done, wait = [], off = [], size = 360, labels = false, title = "", look = "", cls = "" } = o;
  const next = o.next === undefined ? (done > 31 ? null : done) : o.next, c = 200, big = size > 120, id = `dial-${o.id}`;
  const ticks = Array.from({ length: 32 }, (_, i) => {
    const a = angleOf(i), edge = i % 8 === 0;
    const state = off.includes(i) ? "off" : wait.includes(i) ? "wait" : i === next && !look ? "next" : i < done ? "done" : "todo";
    const [r1, r2] = state === "next" ? [136, 172] : edge ? [144, 170] : [150, 168];
    if (state === "off") return html`<g class="tk off" data-i="${i}">${[152, 164].map((r) => { const [x, y] = pol(r, a, c); return html`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.4"/>`; })}</g>`;
    if (state === "wait") return html`<path class="tk wait" data-i="${i}" d="M${at(138, a, c)}L${at(149, a, c)}M${at(159, a, c)}L${at(171, a, c)}"/>`;
    return html`<path class="tk ${state}" data-i="${i}" d="M${at(r1, a, c)}L${at(r2, a, c)}"/>`;
  });
  const point = next === null ? 360 : angleOf(wait.length ? wait[0] : next), asks = wait.length > 0;
  const here = next === null ? 3 : Math.floor(next / 8);
  const names = labels ? QUARTERS.map((s, i) => { const [x, y] = pol(192, i * 90 + 45, c); return html`<text class="qn${here === i ? " on" : ""}" x="${x.toFixed(1)}" y="${(y + 5).toFixed(1)}" text-anchor="${i < 2 ? "start" : "end"}">${s}</text>`; }) : "";
  const n = big ? { t: 70, w: 32, b: 256, k: 232 } : { t: 60, w: 48, b: 268, k: 236 };
  const half = (s) => `M200 ${n.t} ${200 + s * n.w} ${n.b} 200 ${n.k}Z`, whole = `M200 ${n.t} ${200 + n.w} ${n.b} 200 ${n.k} ${200 - n.w} ${n.b}Z`;
  const needle = look === "stopped" ? html`<path d="${whole}" fill="var(--stop)" fill-opacity=".15" stroke="var(--stop)" stroke-width="${big ? 7 : 15}" stroke-linejoin="round"/>`
    : look === "gone" ? html`<path d="${whole}" fill="var(--ink-3)" fill-opacity=".55"/>` : html`<path d="${half(-1)}" fill="var(--needle-l)"/><path d="${half(1)}" fill="url(#${id}n)"/>`;
  return html`<svg class="dial${big ? " big" : ""}${look ? ` is-${look}` : ""} ${cls}" width="${labels ? Math.round(size * 1.2) : size}" height="${size}" viewBox="${labels ? "-40 0 480 400" : "14 14 372 372"}" ${title ? html`role="img" aria-label="${title}"` : html`aria-hidden="true"`}>
<defs><radialGradient id="${id}f" cx=".5" cy=".28" r=".85"><stop offset="0" stop-color="var(--dial-1)"/><stop offset=".62" stop-color="var(--dial-2)"/><stop offset="1" stop-color="var(--dial-3)"/></radialGradient>
<linearGradient id="${id}r" x1="0" y1="0" x2=".5" y2="1"><stop offset="0" stop-color="var(--rim-1)"/><stop offset=".45" stop-color="var(--rim-2)"/><stop offset="1" stop-color="var(--rim-3)"/></linearGradient>
<linearGradient id="${id}n" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--lume-hi)"/><stop offset="1" stop-color="var(--needle-lo)"/></linearGradient>
<radialGradient id="${id}g"><stop offset="0" stop-color="${asks ? "var(--wait-mark)" : "var(--lume)"}" stop-opacity="var(--halo)"/><stop offset="1" stop-color="${asks ? "var(--wait-mark)" : "var(--lume)"}" stop-opacity="0"/></radialGradient></defs>
<circle cx="200" cy="200" r="181" fill="url(#${id}f)" stroke="url(#${id}r)" stroke-width="${big ? 3 : 8}"/>
${big ? html`<circle cx="200" cy="200" r="126" fill="none" stroke="var(--line)"/><circle cx="200" cy="200" r="82" fill="none" stroke="var(--line)"/>` : ""}
${look || next === null ? "" : html`<g class="needle" style="--to:${point}deg"><circle cx="200" cy="${asks ? 46 : 56}" r="${asks ? 50 : 46}" fill="url(#${id}g)"/></g>`}
<g class="ticks">${ticks}</g><g class="needle" style="--to:${point}deg">${needle}</g>${big ? html`<circle cx="200" cy="200" r="4.5" fill="var(--dial-3)"/>` : ""}${names}</svg>`;
}
