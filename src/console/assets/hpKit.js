import { stamp } from "./home/facts.js";
// The shared pieces of the HP-47 pages (evolve, harness, rewind, signatures, validation, monitoring, held memory). Every
// value that came from a record becomes a text node (textContent), never markup, so stored content cannot inject HTML.
// Pictures are inline SVG built with createElementNS and coloured by the console's tokens, so light and dark follow.
// Each page gets the four states: loading, signed out, no permission (403) and error, and its own empty state.
import { apiGet, applyRoleGates, showSignIn, whoami } from "./api.js";
import { plainErrorText } from "./plainError.js";

/** "1 turn", "3 turns". */
export { count } from "./evidence/words.js";

const SVG_NS = "http://www.w3.org/2000/svg";
export const TONE = { ok: "var(--mark-2)", wait: "var(--wait)", stop: "var(--stop)", none: "var(--line-strong)", ink: "var(--ink)", muted: "var(--muted)" };

/** An element: `props` sets class, id, text, and any other attribute; children are nodes or strings (as text). */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else if (key === "on") for (const [type, handler] of Object.entries(value)) node.addEventListener(type, handler);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false).map((child) => (typeof child === "object" ? child : String(child))));
  return node;
}

/** An SVG element; `style` values may be token expressions such as var(--accent). Text children become text nodes. */
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    if (key === "style") Object.assign(node.style, value);
    else node.setAttribute(key, String(value));
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined).map((child) => (typeof child === "object" ? child : String(child))));
  return node;
}

/** Replaces `node`'s children; null, undefined and false are left out (replaceChildren alone would print "null"). */
export function fill(node, ...children) {
  node.replaceChildren(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

// Bidi overrides and isolates, and C0/C1 controls other than tab and newline: shown as [U+XXXX] so stored text cannot
// reorder what is drawn around it or hide characters.
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
/** Record text as a person should see it: every hidden or reordering character written out as [U+XXXX]. */
export const visible = (text) => String(text ?? "").replace(HIDDEN, (ch) => `[U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}]`);
/** At most `max` characters, with an ellipsis when cut. */
export const clip = (text, max) => { const value = String(text); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };

export const card = (title, ...children) => el("section", { class: "card" }, el(document.body?.dataset?.look === "new" ? "h2" : "h3", { text: title }), ...children);
export const note = (text, cls = "muted") => el("p", { class: cls, text });
const code = (text) => el("code", { text });
/** A sentence with one command in it: "lead", the command, "tail". */
export const commandLine = (lead, command, tail = "") => el("p", { class: "muted" }, lead, code(command), tail);
export const when = (ts) => {
  const date = new Date(typeof ts === "string" ? Date.parse(ts) : Number(ts));
  return Number.isFinite(date.getTime()) && date.getTime() > 0 ? stamp(date.getTime()) : "unknown";
};
export const short = (digest) => (typeof digest === "string" && digest.length > 16 ? `${digest.replace(/^sha256:/, "").slice(0, 12)}…` : String(digest ?? "None recorded"));
/** A camelCase or snake_case key in words: "verifyOnStop" reads "Verify on stop". */
export const words = (key) => {
  const text = String(key ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
};
export const pct = (value) => (typeof value === "number" && Number.isFinite(value) ? `${Math.round(value * 100)}%` : "Not measured yet");

/** A status word in a small coloured pill (the console's .pill classes). */
export function pill(text, tone = "none") {
  return el("span", { class: `pill${tone === "ok" ? " ok" : tone === "wait" ? " warn" : tone === "stop" ? " bad" : ""}`, text });
}

/** Rows of label and value as a two-column table; values are text, or nodes the page built. */
export function table(rows, { head = null, caption = "" } = {}) {
  const body = el("tbody", {}, rows.map((row) => el("tr", {}, row.map((cell, at) => {
    const tag = at === 0 && !head ? "th" : "td";
    return el(tag, tag === "th" ? { scope: "row" } : {}, typeof cell === "object" && cell !== null ? cell : String(cell ?? "None recorded"));
  }))));
  return el("div", { class: "scroll" }, el("table", { class: "record-rows" }, caption ? el("caption", { class: "visually-hidden", text: caption }) : null,
    head ? el("thead", {}, el("tr", {}, head.map((label) => el("th", { scope: "col", text: label })))) : null, body));
}

/** The raw record under "Show the record", as text. */
export function rawRecord(value, summary = "Show the record") {
  return el("details", { class: "record" }, el("summary", { text: summary }), el("pre", { class: "scroll", text: JSON.stringify(value, null, 2) ?? "" }));
}

/** An empty state: one line and, when given, the command that makes something appear. */
export function empty(line, command = "") {
  return el("div", { class: "empty-state" }, el("p", { text: line }), command ? el("p", {}, code(command)) : null);
}

/**
 * The drawing width in SVG units: 600, or 340 where the page's content column (#app, else the viewport) is under 560 px,
 * so a 13-unit label is drawn near 13 px on a phone or beside the open rail instead of shrinking with the picture. Read
 * once per draw; a page drawn wide and then narrowed keeps its first layout until it draws again.
 */
/** Width and style that draw a chart at its own size (so 13 units read as 13 px) and shrink it only in a narrower column. */
const natural = (width) => ({ width: String(width), style: { maxWidth: "100%", height: "auto" } });

export const chartWidth = () => {
  const column = document.getElementById("app")?.clientWidth || globalThis.innerWidth || 0;
  return column > 0 && column < 560 ? 340 : 600;
};

/**
 * Horizontal bars, one per item `{ label, value, tone, text? }`, scaled to `max` (default the largest value). An SVG with
 * a title and the numbers written beside each bar, so the picture also reads as text. Narrow: the label and the number
 * share a line above a full-width bar.
 */
export function bars(items, { label, max = null, unit = "" } = {}) {
  const top = max ?? Math.max(1, ...items.map((item) => Number(item.value) || 0));
  const width = chartWidth(), narrow = width < 600;
  const longest = Math.max(0, ...items.map((item) => String(item.text ?? `${item.value}${unit}`).length));
  const rowH = narrow ? 40 : 28, labelW = narrow ? 0 : 190, valueW = narrow ? 0 : Math.min(200, Math.max(70, 16 + longest * 7.5)), track = width - labelW - valueW;
  const text = (x, y, value, tone, attrs = {}) => svg("text", { x, y, ...attrs, style: { fill: TONE[tone], fontSize: "13px" } }, value);
  const chart = svg("svg", { viewBox: `0 0 ${width} ${Math.max(1, items.length) * rowH + 8}`, role: "img", "aria-label": label, ...natural(width), preserveAspectRatio: "xMinYMin meet" },
    svg("title", {}, label),
    items.map((item, at) => {
      const y = 4 + at * rowH, barY = narrow ? y + 20 : y + 4, span = Math.max(0, (Number(item.value) || 0) / top) * track;
      const shown = item.text ?? `${item.value}${unit}`;
      return svg("g", {},
        text(0, y + (narrow ? 14 : 18), clip(visible(item.label), narrow ? 30 : 26), "ink"),
        svg("rect", { x: labelW, y: barY, width: track, height: narrow ? 14 : 18, rx: 4, style: { fill: "var(--surface-2)" } }),
        svg("rect", { x: labelW, y: barY, width: span, height: narrow ? 14 : 18, rx: 4, style: { fill: TONE[item.tone] ?? TONE.ink } }),
        narrow ? text(width, y + 14, shown, "muted", { "text-anchor": "end" }) : text(width - valueW + 8, y + 18, shown, "muted"));
    }));
  return el("figure", { class: "hp-figure", style: "margin:0 0 12px;max-width:100%" }, chart);
}

/**
 * A row of steps joined by a line: `{ label, tone, hint? }`. An ordered list for assistive technology, an SVG for the eye.
 * Narrow: shorter labels on two staggered lines, so neighbours do not overlap.
 */
export function steps(list, { label }) {
  const width = chartWidth(), narrow = width < 600, gap = width / Math.max(1, list.length);
  const last = list.length - 1;
  // The end labels hang inward from their dots, so a long one is not cut at the edge.
  const anchor = (at) => (list.length > 1 && at === 0 ? ["start", -10] : list.length > 1 && at === last ? ["end", 10] : ["middle", 0]);
  const chart = svg("svg", { viewBox: `0 0 ${width} ${narrow ? 84 : 70}`, ...natural(width), "aria-hidden": "true", focusable: "false" },
    svg("line", { x1: gap / 2, y1: 22, x2: width - gap / 2, y2: 22, style: { stroke: TONE.none, strokeWidth: "2" } }),
    list.map((step, at) => svg("g", {},
      svg("circle", { cx: gap / 2 + at * gap, cy: 22, r: 10, style: { fill: TONE[step.tone] ?? TONE.none } }),
      svg("text", { x: gap / 2 + at * gap + anchor(at)[1], y: narrow && at % 2 ? 74 : 56, "text-anchor": anchor(at)[0], style: { fill: TONE.ink, fontSize: "13px" } },
        clip(visible(step.label), Math.floor(((narrow ? 2 : 1) * gap) / 7))))));
  return el("figure", { class: "hp-figure", style: "margin:0 0 12px;max-width:100%" }, chart,
    el("ol", { class: "visually-hidden", "aria-label": label }, list.map((step) => el("li", { text: `${step.label}${step.hint ? `: ${step.hint}` : ""}` }))));
}

/** Dots on a time line, one per `{ ts, tone, label }`, oldest left. */
export function timeline(allPoints, { label }) {
  const points = allPoints.filter((point) => Number.isFinite(Number(point.ts)));
  const width = chartWidth(), times = points.map((point) => Number(point.ts)).filter(Number.isFinite);
  const lo = Math.min(...times), hi = Math.max(...times), span = Math.max(1, hi - lo);
  const x = (ts) => 16 + ((Number(ts) - lo) / span) * (width - 32);
  return el("figure", { class: "hp-figure", style: "margin:0 0 12px;max-width:100%" }, svg("svg", { viewBox: `0 0 ${width} 60`, ...natural(width), role: "img", "aria-label": label },
    svg("title", {}, label),
    svg("line", { x1: 16, y1: 24, x2: width - 16, y2: 24, style: { stroke: TONE.none, strokeWidth: "2" } }),
    points.map((point) => svg("circle", { cx: x(point.ts), cy: 24, r: 7, style: { fill: TONE[point.tone] ?? TONE.ink } }, svg("title", {}, point.label))),
    times.length ? [svg("text", { x: 16, y: 54, style: { fill: TONE.muted, fontSize: "12px" } }, stamp(lo)),
      svg("text", { x: width - 16, y: 54, "text-anchor": "end", style: { fill: TONE.muted, fontSize: "12px" } }, stamp(hi))] : []),
    // The dots' names as text, not only as hover titles.
    el("figcaption", { class: "muted", text: points.map((point) => `${point.label}: ${when(point.ts)}`).join(" · ") }));
}

/** GET a /api/v1 route and unwrap its { ok, data } envelope. */
export async function readApi(path) {
  const body = await apiGet(path);
  return body && typeof body === "object" && "data" in body ? body.data : body;
}

export const agentFromUrl = () => {
  const agent = new URLSearchParams(window.location.search).get("agent") || "default";
  return /^[a-z0-9][a-z0-9_-]{0,127}$/.test(agent) ? agent : "default";
};

/** The state a failed read leaves: no permission on 403, else the plain words of the error, with the way to retry. */
export function problem(error, retry) {
  if (error?.status === 403) {
    const said = plainErrorText(error);
    // The plain words of a role refusal already name the Users page; say it once.
    return el("div", { class: "card", role: "alert" }, el("h2", { text: "You cannot see this" }), note(said, ""),
      /Users page/.test(said) ? null : note("A workspace owner can give your account the role it needs on the Users page."));
  }
  return el("div", { class: "card status-bad", role: "alert" }, el("p", { text: plainErrorText(error) }),
    retry ? el("button", { type: "button", class: "secondary", text: "Try again", on: { click: retry } }) : null);
}

/**
 * Runs a page: signed out shows the sign-in link and nothing else; otherwise `render(app, me)` fills #app while it shows
 * "Loading…", and a failure becomes the no-permission or error state with a way to try again.
 */
export async function bootPage(render, signedIn) {
  if (!signedIn && document.body.dataset.look === "new") {
    const { startTool } = await import("./look/tool.js");
    return startTool(me => bootPage(render, me));
  }
  const app = document.getElementById("app");
  const status = document.getElementById("status");
  const me = signedIn ?? await whoami().catch(() => null);
  if (!me) {
    showSignIn(status);
    app.replaceChildren(el("div", { class: "card" }, note("Sign in to see this page.", "")));
    return;
  }
  const run = async () => {
    app.setAttribute("aria-busy", "true");
    app.replaceChildren(el("p", { class: "muted", role: "status", text: "Loading…" }));
    try {
      await render(app, me);
      applyRoleGates(app);
    } catch (error) {
      app.replaceChildren(problem(error, run));
    } finally {
      app.removeAttribute("aria-busy");
    }
  };
  await run();
}

/** A small agent picker that reloads the page for another agent (?agent=). */
export function agentPicker(agentId) {
  const form = el("form", { class: "row wrap", "aria-label": "Agent" },
    el("label", {}, el("span", { class: "muted", text: "Agent" }), el("input", { name: "agent", value: agentId, maxlength: "128", pattern: "[a-z0-9][a-z0-9_\\-]{0,127}", required: true })),
    el("button", { type: "submit", class: "secondary", text: "Show" }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = new URL(window.location.href);
    url.searchParams.set("agent", form.elements.agent.value.trim());
    window.location.assign(url.toString());
  });
  return form;
}
