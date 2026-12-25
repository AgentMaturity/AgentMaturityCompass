import { fill, html } from "../look/html.js";
/* ---------- one shape for each icon ---------- */
export const SHAPE = {
  key: "M43 14a7 7 0 0 1 14 0v2h10a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H57v6h7a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3h-7v7.6a24 24 0 1 1-14 0Z",
  person: "M50 9a20 20 0 1 0 0 40 20 20 0 0 0 0-40ZM50 55c-22 0-37 12-37 29a7 7 0 0 0 7 7h60a7 7 0 0 0 7-7c0-17-15-29-37-29Z",
  server: "M21 14h58a10 10 0 0 1 10 10v13a10 10 0 0 1-10 10H21a10 10 0 0 1-10-10V24a10 10 0 0 1 10-10ZM21 53h58a10 10 0 0 1 10 10v13a10 10 0 0 1-10 10H21a10 10 0 0 1-10-10V63a10 10 0 0 1 10-10Z",
  terminal: "M21 18h58a11 11 0 0 1 11 11v42a11 11 0 0 1-11 11H21a11 11 0 0 1-11-11V29a11 11 0 0 1 11-11Z",
  folder: "M19 18h19a9 9 0 0 1 6.4 2.6l5 5A9 9 0 0 0 55.8 28H81a9 9 0 0 1 9 9v36a9 9 0 0 1-9 9H19a9 9 0 0 1-9-9V27a9 9 0 0 1 9-9Z",
  bell: "M50 8c-17 0-27.5 12.6-27.5 29v16c0 2-.6 3.9-1.8 5.5L15 66.5c-2.2 3 0 7 3.7 7H38a12 12 0 0 0 24 0h19.3c3.7 0 5.9-4 3.7-7l-5.7-8c-1.2-1.6-1.8-3.5-1.8-5.5V37C77.5 20.6 67 8 50 8Z",
  box: "M18 15h64a8 8 0 0 1 8 8v9a8 8 0 0 1-8 8H18a8 8 0 0 1-8-8v-9a8 8 0 0 1 8-8ZM15 46h70v30a9 9 0 0 1-9 9H24a9 9 0 0 1-9-9Z",
  computer: "M19 14h62a10 10 0 0 1 10 10v38a10 10 0 0 1-10 10H19a10 10 0 0 1-10-10V24a10 10 0 0 1 10-10ZM38 78h24l3 6h4a3 3 0 0 1 0 6H31a3 3 0 0 1 0-6h4Z",
  globe: "M50 10a40 40 0 1 0 0 80 40 40 0 0 0 0-80Z",
  tool: "M42 8.6V25a8 8 0 0 0 16 0V8.6A21 21 0 0 1 59 47v23.6a13 13 0 1 1-18 0V47A21 21 0 0 1 42 8.6Z"
};
const SIGN = { key: "M50 70.5a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z", person: "", server: "M27 30.5h.01M27 69.5h.01M43 30.5h30M43 69.5h30", terminal: "m27 38 13 12-13 12M50 63h22", folder: "M10 42h80", bell: "M37 62h26", box: "M40 59h20", computer: "M25 57h50", globe: "M11 50h78M50 11c-23 22-23 56 0 78M50 11c23 22 23 56 0 78", tool: "M50 80h.01" };
/** The plug with its sign. */
export const solid = (kind) => { const id = `l-s${kind}`; return html`<svg class="l-solid" viewBox="0 0 100 100"><linearGradient id="${id}" x1=".1" x2=".75" y2="1"><stop offset="0" stop-color="var(--l-top)"/><stop offset="1" stop-color="var(--l-bot)"/></linearGradient><path class="l-thick" d="${SHAPE[kind]}"/><path d="${SHAPE[kind]}" fill="url(#${id})"/><path class="l-shine" d="${SHAPE[kind]}"/><path class="l-sign l-s-${kind}" d="${SIGN[kind]}"/></svg>`; };
/** A plug in front of its hole in the wall. It hangs below the hole, so you see that it is not in yet. */
export const outlet = (kind) => { const id = `l-h${kind}`; return html`<span class="l-art" aria-hidden="true"><svg class="l-hollow" viewBox="0 0 100 100"><clipPath id="${id}"><path d="${SHAPE[kind]}"/></clipPath><path class="l-lip" d="${SHAPE[kind]}"/><path class="l-deep" d="${SHAPE[kind]}"/><g clip-path="url(#${id})"><path class="l-edge" d="${SHAPE[kind]}"/></g></svg>${solid(kind)}</span>`; };
/* ---------- two boxes, drawn: the skills, and the things from another assistant ---------- */
const mix = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t), P = (list) => `M${list.map((p) => p.map((v) => v.toFixed(1)).join(" ")).join("L")}Z`;
const [BA, BB, BC, BD] = [[6, 150], [252, 214], [420, 90], [184, 40]], LOW = [[12, 224], [252, 302], [415, 149]];
/** An open box, seen from its corner. cards: what stands in it, the front one first. "": plain, "wait": read it, "stop": stopped, "none": an empty place. */
const crate = (cards, cls = "") => {
  const n = cards.length, id = `l-c${cls || "skills"}`;
  const card = (k, i) => {
    const t = 0.1 + i * Math.min(0.23, 0.78 / Math.max(n, 1)), a = mix(mix(BA, BD, t), mix(BB, BC, t), 0.07), b = mix(mix(BA, BD, t), mix(BB, BC, t), 0.93), h = 112 * (1 - 0.3 * t), ta = [a[0] - 5, a[1] - h], tb = [b[0] + 2, b[1] - h * 1.05], from = [0.04, 0.4, 0.62, 0.14][i % 4], u = mix(ta, tb, from), v = mix(ta, tb, from + 0.27);
    const line = (y, to) => { const l = mix(ta, a, y), r = mix(tb, b, y); return `M${mix(l, r, 0.07).map((x) => x.toFixed(1)).join(" ")}L${mix(l, r, to).map((x) => x.toFixed(1)).join(" ")}`; };
    return html`<g class="l-card ${k || "l-plain"}"><path class="l-tab" d="${P([[u[0], u[1] + 6], [u[0] + 1, u[1] - 15], [v[0] - 1, v[1] - 15], [v[0], v[1] + 6]])}"/><path class="l-leaf" d="${P([a, ta, tb, b])}"/>${k === "none" ? "" : html`<path class="l-lines" d="${line(0.22, 0.72)}${line(0.38, 0.9)}${line(0.54, 0.82)}"/>`}</g>`;
  };
  return html`<g class="l-crate ${cls}"><linearGradient id="${id}" x1=".2" x2=".34" y2="1"><stop offset="0" stop-color="var(--c1)"/><stop offset=".5" stop-color="var(--c2)"/><stop offset="1" stop-color="var(--c3)"/></linearGradient><path class="l-in-box" d="${P([BA, BB, BC, BD])}"/>${cards.map(card).reverse()}<path d="${P([BA, BB, LOW[1], LOW[0]])}" fill="url(#${id})"/><path d="${P([BB, BC, LOW[2], LOW[1]])}" fill="url(#${id})"/><path class="l-side-b" d="${P([BB, BC, LOW[2], LOW[1]])}"/><path class="l-rand" d="M${[BA, BB, BC].map((p) => p.join(" ")).join("L")}"/><path class="l-kante" d="M${BB.join(" ")}L${LOW[1].join(" ")}"/></g>`;
};
export const skillBox = (list) => html`<svg class="l-pic" viewBox="0 0 426 304" aria-hidden="true">${crate(list.length ? list.slice(0, 6).map((k) => ({ waiting: "wait", changed: "stop" })[k.state] ?? "") : ["none"])}</svg>`;
/** Left the other assistant, right AMC. What has not come along yet is dashed. */
export const twoBoxes = (here) => html`<svg class="l-pic l-move" viewBox="0 0 426 304" aria-hidden="true"><g transform="translate(0 118) scale(.52)">${crate(["", "", ""], "l-source")}</g><g transform="translate(212 118) scale(.52)">${crate(here ? ["", ""] : [], "l-amc")}</g><path class="l-arc" d="M96 116C122 4 292 -14 322 150"/>${[[126, 52, -26], [202, 16, -2], [282, 48, 27]].map(([x, y, r]) => html`<rect class="${here ? "l-came" : "l-to-come"}" x="${x - 31}" y="${y - 21}" width="62" height="42" rx="4" transform="rotate(${r} ${x} ${y})"/>`)}</svg>`;

/** One wire from each plug to the hub. The farther it goes, the nearer to the hub it turns, so no two cross. */
export function wires(root) {
  const board = root.querySelector(".l-board");
  if (!board) return;
  const svg = board.querySelector(".l-wires"), hub = board.querySelector(".l-hub"), plugs = [...board.querySelectorAll(".l-plug")];
  const draw = () => {
    if (!svg.getClientRects().length) return;
    // In the board's own pixels: a large window zooms the page.
    const b = board.getBoundingClientRect(), z = b.width / board.offsetWidth, circle = (el) => { const c = el.getBoundingClientRect(), r = c.width / 2; return [c.x + r - b.x, c.y + r - b.y, r].map((v) => v / z); }, [cx, cy, r] = circle(hub);
    const ends = plugs.map((p) => { const [x, y, r] = circle(p.querySelector(".l-jack")), d = p.dataset.side === "in" ? 1 : -1; return { p, d, x: x + d * (r + 3), y }; });
    for (const d of [-1, 1]) {
      const mates = ends.filter(m => m.d === d), groups = [[], []];
      mates.forEach((m, i) => {
        const near = cy + (i - (mates.length - 1) / 2) * Math.min(38, 1.7 * r / mates.length);
        m.hy = Math.abs(near - m.y) < 14 ? m.y : near;
        m.up = m.y < m.hy;
        m.same = groups[Number(m.up)];
        m.i = m.same.push(m) - 1;
      });
    }
    fill(svg, html`${ends.map(({ p, d, x, y, hy, up, same, i }) => {
      const hx = cx - d * Math.sqrt(Math.max(0, r * r - (hy - cy) ** 2)) - d * 11;
      const far = same.length < 2 ? 0.5 : 0.28 + (0.44 * (up ? same.length - 1 - i : i)) / (same.length - 1);
      const mid = x + (hx - x) * far, k = Math.min(18, Math.abs(hy - y) / 2), v = Math.sign(hy - y) * k;
      const path = `M${hx} ${hy}H${mid + d * k}Q${mid} ${hy} ${mid} ${hy - v}V${y + v}Q${mid} ${y} ${mid - d * k} ${y}H${x}`;
      const one = p.classList.contains("first");
      return html`<g class="${p.className.replace("l-plug", "l-wire")}"><path class="l-core"${/\b(on|wait)\b/.test(p.className) ? html` pathLength="1"` : ""} d="${path}"/>${one ? html`<path class="l-lit" d="${path}" transform="translate(0 -1.4)"/>` : ""}<circle cx="${hx}" cy="${hy}" r="${one ? 9 : 6.5}"/></g>`;
    })}`);
  };
  draw();
  // Drawn in once. A redraw shows them finished.
  let seen; const redraw = () => { board.classList.remove("l-grow"); draw(); };
  const lit = (e) => { const n = e.type === "focusout" ? -1 : plugs.indexOf(e.target.closest(".l-plug")); [...svg.children].forEach((g, i) => g.classList.toggle("now", i === n)); };
  const ro = new ResizeObserver(() => { if (seen) redraw(); seen = true; }); ro.observe(board);
  for (const k of ["pointerover", "pointerleave", "focusin", "focusout"]) board.addEventListener(k, lit);
  addEventListener("amc-fonts", redraw);
  return () => { ro.disconnect(); removeEventListener("amc-fonts", redraw); };
}
