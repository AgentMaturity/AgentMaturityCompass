let uid = 0;
export const letter = (l) => l.text.map((t) => `<p>${t}</p>`).join("");
/** Papers standing in the light with a glass pane in front. Decoration: say the same in words next to it. */
export const stack = (sheets, pane, o = {}) => `<div class="stack ${o.cls ?? ""}" data-lamp="1.3" aria-hidden="true">${sheets.map((s, i) => `<div class="ply" style="--i:${i}"><div class="paper">${s}</div></div>`).reverse().join("")}<div class="ply front"><div class="pane">${pane}</div></div></div>`;
/** The key picture of AMC. Left: what the agent did, one plate each. Green: your rule. White: the exact thing it asks about. Dashed: what has not happened. */
export function hall(o = {}) {
  const { did = 7, next = 6, sheet = "", pane = "", rule = "Asks first", cls = "" } = o;
  const plate = (i, kind, inner = "") => `<span class="plate ${kind}" style="--i:${i};--a:${Math.abs(i)}">${inner}</span>`;
  const past = Array.from({ length: did }, (_, n) => plate(n - did - 1, "past", "<i></i>")).join(""), later = Array.from({ length: next }, (_, n) => plate(next - n, "later")).join("");
  return `<div class="hall ${cls}" data-lamp="${o.lamp ?? 1}" aria-hidden="true"><div class="hall-in">${past}${later}${plate(-1, "rule", `<b>${rule}</b>`)}<div class="hall-paper paper">${sheet}</div><div class="hall-pane pane">${pane}</div></div></div>`;
}
/** Land: its own piece of ground for a card. */
export const land = (seed, zoom = 170) => `<canvas class="land" data-seed="${seed}" data-zoom="${zoom}" aria-hidden="true"></canvas>`;
/** Time that is left, as a ring. */
export const clock = (left, total, unit = "min") => { const r = 26, all = 2 * Math.PI * r; return `<span class="clock"><svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${r}"/><circle class="left" cx="32" cy="32" r="${r}" stroke-dasharray="${((left / total) * all).toFixed(1)} ${all.toFixed(1)}"/></svg><b>${left}</b><small>${unit}</small></span>`; };

/** The seal on a record. Broken: the record was changed after it was sealed. made: striped, for made-up data. */
export function seal(o = {}) {
  const { size = 260, broken = false, made = false, label = "" } = o, id = `s${++uid}`, words = size >= 180;
  const text = o.text ?? (made ? "MADE-UP DATA · NO AI RAN · 22 DEC 2026 · 14:02 ·" : "NORTH CLINIC · 22 DEC 2026 · RECORDED BY AMC ·");
  const N = 64, pts = Array.from({ length: N * 6 }, (_, i) => { const d = (i * 360) / (N * 6), r = 95 + 1.7 * Math.cos((d * N * Math.PI) / 180), a = ((d - 90) * Math.PI) / 180; return `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`; }).join("L");
  const crack = "M112 -4 96 38 110 64 90 98 106 128 94 160 104 204";
  const body = `<path d="M${pts}Z" fill="url(#${id}${made ? "h" : "a"})"/>${made ? `<path d="M${pts}Z" fill="none" stroke="var(--seal-2)" stroke-width="1.6"/><circle cx="100" cy="100" r="86" fill="var(--seal-band)"/>` : `<circle cx="100" cy="100" r="88.5" fill="none" stroke="#04140a" stroke-opacity=".24" stroke-width=".9"/>`}<circle cx="100" cy="100" r="66" fill="url(#${id}b)"/><circle cx="100" cy="100" r="66" fill="none" stroke="#dfffe8" stroke-opacity=".5" stroke-width=".9"/>
    <path d="M100 56 71 134 100 115.7Z" fill="#f2fff6"/><path d="M100 56 129 134 100 115.7Z" fill="#9ff0b8"/>${words ? `<text class="seal-t${made ? " made" : ""}"><textPath href="#${id}t" textLength="462">${text}</textPath></text>` : `<circle cx="100" cy="100" r="77" fill="none" stroke="${made ? "#c9ead5" : "#04140a"}" stroke-opacity=".5" stroke-width="3" stroke-dasharray=".1 9.6" stroke-linecap="round"/>`}`;
  return `<svg class="seal${broken ? " broken" : ""}${made ? " is-made" : ""}" width="${size}" height="${size}" viewBox="-6 -6 212 212" role="img" aria-label="${label || (broken ? "Broken seal: this record was changed after it was sealed" : "Whole seal: nothing was changed since it was sealed")}">
    <defs><linearGradient id="${id}a" x1=".1" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="var(--seal-1)"/><stop offset=".42" stop-color="var(--seal-2)"/><stop offset="1" stop-color="var(--seal-3)"/></linearGradient><linearGradient id="${id}b" x1=".2" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="var(--seal-4)"/><stop offset="1" stop-color="var(--seal-5)"/></linearGradient>
    <pattern id="${id}h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="var(--seal-band)"/><rect width="2.6" height="7" fill="var(--seal-2)"/></pattern><path id="${id}t" d="M100 24.5a75.5 75.5 0 1 1-.01 0"/><clipPath id="${id}l"><path d="${crack}H-40V-20Z"/></clipPath><clipPath id="${id}r"><path d="${crack}H240V-20Z"/></clipPath></defs>
    <g class="whole">${body}</g><g class="half l"><g clip-path="url(#${id}l)">${body}</g></g><g class="half r"><g clip-path="url(#${id}r)">${body}</g></g></svg>`;
}
