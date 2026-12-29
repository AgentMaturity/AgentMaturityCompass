// What an AI writes, as part of a page. The text is Markdown from a stranger: it may form words, and it may never act.
//
//   words(text)                    a whole answer, a result of html`…`
//   words(text, { live: true })    the words still arrive: a half table waits, and a half link looks like its words
//   words(text, { cites })         a number such as [3] leads to a source of the page
//   grow(element, text, live)      the same into an element, and draws only the parts that changed
//
// Every character goes through html`…`. A link leads to an http address only and says where. A picture is never loaded.
// The work grows with the length of the text and no faster, also for a text that was made to be slow.
import { chosen } from "../choices.js";
import { coloured } from "./code.js";
import { formula, formulaAt } from "./formula.js";
import { html } from "./html.js";
import { ico } from "./icons.js";

/* ---- marks inside a line ---- */

const TOKENS = /\\([!-/:-@[-`{-~])|(`+)|(\*{1,3}|_{1,3}|~~)|!?\[|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>]+)|\$|<br\s*\/?>|\n/gi;
// A pattern that ends in "any number of x, then the end" is tried again from every x. So white space has a limit here,
// and the ends of addresses are cut in a loop.
const LINK = /(!?)\[((?:[^[\]\\]|\\[^]|\[[^[\]]*\])*)\]\(\s*<?((?:[^\s()<>\\]|\\[^]|\([^\s()]*\))*)>?(?:\s{1,9}(?:"[^"]*"|'[^']*'))?\s{0,9}\)/y;
/** The start of a link at the end of a text that still arrives. */
const HALF_LINK = /!?\[([^[\]\n]*)(?:\](?:\([^\n)]*)?)?$/y;
const LONGEST_HALF = 2000;
/** The numbers of sources in a report: [2] or [2, 5]. `cites` draws them, and stands only while words() reads such a text. */
const CITED = /\[(\d{1,3}(?:[ \t]{0,3}[,;][ \t]{0,3}\d{1,3}){0,9})\]/y;
let cites = null;

const strong = (inside) => html`<strong>${inside}</strong>`;
const em = (inside) => html`<em>${inside}</em>`;
const both = (inside) => html`<strong><em>${inside}</em></strong>`;
const MARKS = { "***": both, "___": both, "**": strong, "__": strong, "*": em, "_": em, "~~": (inside) => html`<s>${inside}</s>` };

const matchAt = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};
const isWord = (sign) => /[\p{L}\p{N}]/u.test(sign ?? "");
const isSpace = (sign) => sign === undefined || /\s/.test(sign);

/** For every run of ` the place where the next run of the same length begins: there the code ends. */
function codeEnds(text) {
  const next = new Map();
  const ends = new Map();
  for (const { index, 0: { length } } of [...text.matchAll(/`+/g)].reverse()) {
    if (next.has(length)) ends.set(index, next.get(length));
    next.set(length, index);
  }
  return ends;
}

function httpAddress(text) {
  try {
    return /^https?:\/\//i.test(text) ? new URL(text) : undefined;
  } catch {
    return undefined;
  }
}

/** The words of a link can name another place than the one it leads to. So the real one stands behind them. */
function link(label, url, typed) {
  const plain = [typed, url.href, url.host].includes(label);
  return html`<a href="${url.href}" target="_blank" rel="noopener noreferrer">${plain ? label : inline(label, { linked: true })}</a>${
    !plain && html`<span class="w-at"> (${url.host})</span>`}`;
}

/** One line or paragraph being built: the marks that are open now, each with the parts inside it. */
class Line {
  open = [{ mark: "", parts: [] }];

  add(...parts) {
    this.take(parts);
  }

  /** Not push(...parts): so many arguments at once are more than a browser can take. */
  take(parts) {
    const { parts: own } = this.open.at(-1);
    for (const part of parts) own.push(part);
  }

  /** Ends the mark at this depth. A mark inside it that never ended is only a sign. */
  close(depth) {
    const [{ mark, parts }, ...lost] = this.open.splice(depth);
    this.add(MARKS[mark]([...parts, ...lost.flatMap((inner) => [inner.mark, ...inner.parts])]));
  }

  /** A mark begins before a word and ends after one. Inside a word it is only a sign: snake_case, 2*3*4. */
  mark(sign, before, after, live) {
    const depth = this.open.findIndex(({ mark }) => mark === sign);
    const ends = !isSpace(before) && !(sign[0] === "_" && isWord(after));
    if (depth > 0 && ends) return this.close(depth);
    if (sign.length === 3 && ends && this.open.length > 2 && this.open.slice(-2).every(({ mark }) => mark && sign.startsWith(mark))) {
      this.close(this.open.length - 1);
      return this.close(this.open.length - 1);
    }
    if (depth < 0 && !isSpace(after) && (sign === "**" || !isWord(before))) return this.open.push({ mark: sign, parts: [] });
    // The other half of a mark may still arrive.
    if (!live || after !== undefined) this.add(sign);
  }

  end(live) {
    while (this.open.length > 1) {
      if (live) this.close(this.open.length - 1);
      else this.take(this.open.splice(-1).flatMap(({ mark, parts }) => [mark, ...parts]));
    }
    return this.open[0].parts;
  }
}

/** Cuts the signs from the end of an address in a sentence, and a bracket that began before it. */
function trimAddress(text) {
  const extra = text.includes("(") ? ".,;:!?'\"*_~`|]" : ".,;:!?'\"*_~`|])";
  let end = text.length;
  while (extra.includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

function inline(text, { live = false, linked = false, flat = false } = {}) {
  const line = new Line();
  const ends = codeEnds(text);
  const tokens = new RegExp(TOKENS);
  let done = 0;
  for (let found = tokens.exec(text); found; found = tokens.exec(text)) {
    const [all, escaped, ticks, sign, angled, bare] = found;
    const from = found.index;
    if (from > done) line.add(text.slice(done, from));
    done = tokens.lastIndex;
    if (all[0] === "$" || escaped === "(" || escaped === "[") done = formulaIn(line, text, from, { live, flat });
    else if (escaped) line.add(escaped);
    else if (ticks) done = code(line, text, from, ticks.length, ends.get(from), live);
    else if (sign) line.mark(sign, text[from - 1], text[done], live);
    else if (angled ?? bare) done = from + address(line, all, angled, bare, linked);
    else if (all.endsWith("[")) done = from + linkAt(line, text, from, { live, linked });
    else line.add(html`<br>`);
    tokens.lastIndex = done;
  }
  line.add(text.slice(done));
  return line.end(live);
}

/** Each of these adds what stands at a place, and returns where the line goes on. */
function code(line, text, from, length, end, live) {
  if (end === undefined && !live) {
    line.add(text.slice(from, from + length));
    return from + length;
  }
  const inside = text.slice(from + length, end).replaceAll("\n", " ");
  const padded = inside.startsWith(" ") && inside.endsWith(" ") && !isBlank(inside); // `` `a` `` needs room for its signs
  if (inside) line.add(html`<code>${padded ? inside.slice(1, -1) : inside}</code>`);
  return end === undefined ? text.length : end + length;
}

function formulaIn(line, text, from, { live, flat }) {
  const found = formulaAt(text, from), sign = text[from] === "$" ? "$" : text[from + 1];
  if (found) line.add(flat ? found.text : formula(found.text, false));
  else if (live && sign !== "$" && text.length - from < LONGEST_HALF) return text.length; // the rest of it still arrives
  else line.add(sign);
  return found?.end ?? from + (sign === "$" ? 1 : 2);
}

function address(line, all, angled, bare, linked) {
  const typed = angled ?? trimAddress(bare);
  const url = linked ? undefined : httpAddress(typed);
  line.add(url ? link(typed, url, typed) : typed);
  return angled ? all.length : typed.length;
}

function linkAt(line, text, from, { live, linked }) {
  const whole = matchAt(LINK, text, from);
  if (whole) {
    const [all, picture, label, to] = whole;
    const url = httpAddress(to);
    if (picture) line.add(label && `${label} `, html`<code>${to}</code>`);
    else if (url && !linked) line.add(link(label, url, to));
    else line.add(all);
    return all.length;
  }
  const half = live && text.length - from < LONGEST_HALF && matchAt(HALF_LINK, text, from);
  if (half && !/^\d+$/.test(half[1])) {
    line.take(inline(half[1], { live, linked: true }));
    return half[0].length;
  }
  const numbers = cites && !linked && matchAt(CITED, text, from);
  if (numbers) {
    line.add(cites(numbers[1].split(/[,;]/).map(Number)));
    return numbers[0].length;
  }
  const sign = text[from] === "!" ? "![" : "[";
  line.add(sign);
  return sign.length;
}

/* ---- blocks of lines ---- */

const DEEPEST = 12;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEAD = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
/** The last line of a text that still arrives, when it can still become the start of something. */
const HALF_START = /^\s*(?:#{1,6}|[-*+]|--|\d{1,9}[.)]?|`{1,2}|~{1,2})\s*$/;

/** A formula on lines of its own begins here. */
const FORMULA = /^\s*(\\\[|\$\$|\\begin\{(?:align|equation|gather)\*?\})/, FORMULA_LINES = 80;

const isBlank = (line) => line.trim() === "";
const isText = (line) => !FORMULA.test(line) && !RULE.test(line) && !HEAD.test(line) && !FENCE.test(line) && !QUOTE.test(line)
  && !(ITEM.test(line) && (!/\d/.test(line.trim()[0]) || /^\s*1[.)]/.test(line)));

/** Takes up to `width` columns of white space from the start of a line. A tab counts as four. */
function dedent(line, width) {
  let at = 0;
  for (let seen = 0; seen < width && (line[at] === " " || line[at] === "\t"); at += 1) seen += line[at] === "\t" ? 4 : 1;
  return line.slice(at);
}
const indentOf = (line) => [.../^[ \t]*/.exec(line)[0]].reduce((sum, sign) => sum + (sign === "\t" ? 4 : 1), 0);

/** The cells of a line of a table. A bar inside code, or after \, is a sign like any other. */
function cellsOf(line) {
  const cells = [""];
  const row = line.trim().replace(/^\|/, "");
  for (const [piece] of row.matchAll(/\\\||`[^`]*`|\||[^|\\`]+|[\\`]/g)) {
    if (piece === "|") cells.push("");
    else cells[cells.length - 1] += piece.replaceAll("\\|", "|");
  }
  if (cells.length > 1 && cells.at(-1).trim() === "") cells.pop();
  return cells.map((cell) => cell.trim());
}

/** The line under the head of a table says on which side the words of a column stand. */
function sidesOf(line) {
  if (line === undefined || !/^[-|: \t]*$/.test(line) || !line.includes("-")) return undefined;
  const cells = cellsOf(line);
  if (!cells.every((cell) => /^:?-+:?$/.test(cell))) return undefined;
  return cells.map((cell) => (cell.endsWith(":") ? (cell.startsWith(":") ? "w-middle" : "w-right") : ""));
}
/** While the words arrive, the line with the sides is whole when it ends with a bar, or when another line follows. */
const startsTable = (lines, at, live) => lines[at].includes("|") && sidesOf(lines[at + 1])?.length === cellsOf(lines[at]).length
  && (!live || at + 2 < lines.length || lines[at + 1].trimEnd().endsWith("|"));

/* Each of these reads one block from a line on, and returns [what it draws, the line after it]. */

function table(lines, from, { live }) {
  const sides = sidesOf(lines[from + 1]);
  const cell = (tag, text, at) => {
    const side = sides[at] && html` class="${sides[at]}"`;
    const inside = inline(text, { live });
    return tag === "th" ? html`<th${side}>${inside}</th>` : html`<td${side}>${inside}</td>`;
  };
  const row = (tag, cells) => html`<tr>${sides.map((_, at) => cell(tag, cells[at] ?? "", at))}</tr>`;
  let end = from + 2;
  while (end < lines.length && lines[end].includes("|")) end += 1;
  const rows = lines.slice(from + 2, end).map(cellsOf).filter((cells) => !live || cells.some(Boolean));
  const head = cellsOf(lines[from]), whole = !live || end < lines.length;
  return [html`<div class="w-sheet"><div class="w-table" tabindex="0" role="region" aria-label="Table"><table><thead>${row("th", head)}</thead><tbody>${
    rows.map((cells) => row("td", cells))}</tbody></table></div>${whole && copyButton(asSheet([head, ...rows], sides.length), "Copy the table")}</div>`, end];
}

const copyButton = (text, label) => html`<button type="button" class="icon-btn" data-act="amc-copy" data-val="${text}" aria-label="${label}">${ico("copy", 18)}</button>`;

/** A line of text with its signs in place of their names. What stands in a cell without its marks. Tabs between the cells and a line for each row: a sheet takes them apart. */
const SIGNS = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
export const withSigns = (text) => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => SIGNS[name]).replace(/\s+/g, " ");
const cellText = (text) => withSigns(String(html`${inline(text, { flat: true })}`).replace(/<[^>]+>/g, (tag) => (tag === "<br>" ? " " : "")));
const asSheet = (rows, width) => rows.map((cells) => Array.from({ length: width }, (_, at) => cellText(cells[at] ?? "")).join("\t")).join("\n");

/** What a finished block can be beside the chat (chat/made.js): a page, a drawing, a document, or nothing. */
export function madeKind(language, text) {
  const name = language.toLowerCase(), draws = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!doctype[^>]*>\s*)?<svg[\s>]/i.test(text);
  if (name === "svg" || (draws && ["xml", "html", "code"].includes(name))) return "drawing";
  if (["html", "htm"].includes(name) || (name === "code" && /^\s*<!doctype html/i.test(text))) return "page";
  return ["md", "markdown"].includes(name) ? "document" : "";
}

/** The ticks of "Wrap" that a person changed on this page, by the beginning of the code: an answer that still arrives grows at its end. */
const wraps = new Map();
export const keepWrap = (box) => wraps.set(box.closest(".w-code").querySelector("code").textContent.slice(0, 80), box.checked);

function fence(lines, from, { live, found, draws }) {
  const [, sign, about] = FENCE.exec(lines[from]);
  const margin = indentOf(lines[from]);
  const closes = (line) => /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1].startsWith(sign);
  let end = from + 1;
  while (end < lines.length && !closes(lines[end])) end += 1;
  const text = lines.slice(from + 1, end).map((line) => dedent(line, margin)).join("\n");
  const language = /^\s*([\w+#.-]{1,20})/.exec(about)?.[1] ?? "Code";
  const whole = !live || end < lines.length; // as long as the words arrive the block is drawn again and again
  const done = !live && end < lines.length && text.trim() !== "", kind = done ? madeKind(language, text) : "";
  if (kind) found?.push({ kind, text });
  return [html`<div class="w-code"><div class="w-head"><span>${language}</span>${kind && html`<button type="button" class="w-show" data-act="made" data-val="${kind}" aria-label="Show it: a ${kind}">Show it</button>`}${
    draws && done && language.toLowerCase() === "mermaid" && html`<button type="button" class="w-show" data-act="draw-it" title="Asks the AI for one more answer" aria-label="Draw it: the AI answers with a drawing">Draw it</button>`}<label class="w-wrap"><input type="checkbox"${
    (wraps.get(text.slice(0, 80)) ?? chosen("look.code-wrap") === true) && html` checked`}>Wrap</label>${copyButton(text, "Copy the code")}</div><pre tabindex="0"><code>${
    whole ? coloured(text, language) : text}</code></pre></div>`, end + 1];
}

/** Null when it never ends, or when words stand behind it: then it is a line like any other. */
function ownFormula(lines, from, { live }) {
  const [, open] = FORMULA.exec(lines[from]), named = open.startsWith("\\begin"), close = open === "$$" ? "$$" : named ? open.replace("begin", "end") : "\\]";
  const first = lines[from].trim().slice(named ? 0 : open.length);
  for (let at = from, text = ""; at < Math.min(lines.length, from + FORMULA_LINES); at += 1) {
    const line = at === from ? first : lines[at], end = line.indexOf(close);
    if (end >= 0) return /^\s*[.,;]?\s*$/.test(line.slice(end + close.length)) ? [formula(text + line.slice(0, named ? end + close.length : end), true), at + 1] : null;
    text += `${line}\n`;
  }
  return live && lines.length - from < FORMULA_LINES ? [false, lines.length] : null;
}

function quote(lines, from, options) {
  let end = from;
  while (end < lines.length && (QUOTE.test(lines[end]) || (!isBlank(lines[end]) && isText(lines[end])))) end += 1;
  const inside = parse(lines.slice(from, end).map((line) => line.replace(QUOTE, "")), deeper(options, lines, end, false));
  return [inside.length > 0 && html`<blockquote>${inside}</blockquote>`, end];
}

/** The lines of one item: its own, and those that stand further in. */
function itemLines(lines, from, [, margin, sign, space = " ", text = ""]) {
  const own = [text.replace(/^\[([ xX])\] /, (_, tick) => (tick === " " ? "☐ " : "☑ "))];
  const width = margin.length + sign.length + Math.min(space.length, 4);
  const isInside = (line) => indentOf(line) >= margin.length + 2;
  let at = from + 1;
  for (; at < lines.length; at += 1) {
    if (isBlank(lines[at])) {
      let next = at;
      while (next < lines.length && isBlank(lines[next])) next += 1;
      if (next === lines.length || !isInside(lines[next])) break;
      for (; at < next - 1; at += 1) own.push("");
      own.push("");
    } else if (isInside(lines[at])) own.push(dedent(lines[at], width));
    else if (isText(lines[at]) && !ITEM.test(lines[at])) own.push(lines[at].trimStart());
    else break;
  }
  return [own, at];
}

function list(lines, from, options) {
  const first = ITEM.exec(lines[from]);
  const kind = first[2].at(-1);
  const items = [];
  let end = from;
  let loose = false;
  for (let at = from; at < lines.length;) {
    const item = ITEM.exec(lines[at]);
    if (item?.[2].at(-1) !== kind || RULE.test(lines[at])) break;
    const [own, next] = itemLines(lines, at, item);
    items.push([own, next]);
    loose ||= own.some(isBlank) && own.length > 1;
    end = next;
    at = next;
    while (at < lines.length && isBlank(lines[at])) at += 1;
    if (at > next && ITEM.exec(lines[at] ?? "")?.[2].at(-1) === kind) loose = true;
  }
  const drawn = items.map(([own, next]) => parse(own, deeper(options, lines, next, !loose)))
    .filter((inside, at) => inside.length > 0 || !options.live || at < items.length - 1).map((inside) => html`<li>${inside}</li>`);
  if (drawn.length === 0) return [false, end];
  const start = Number.parseInt(first[2], 10);
  if (Number.isNaN(start)) return [html`<ul>${drawn}</ul>`, end];
  return [html`<ol${start !== 1 && html` start="${start}"`}>${drawn}</ol>`, end];
}

function paragraph(lines, from, { live, tight }) {
  let end = from + 1;
  while (end < lines.length && !isBlank(lines[end]) && isText(lines[end]) && !startsTable(lines, end, live)) end += 1;
  const own = lines.slice(from, live && end === lines.length ? end - halfLines(lines, from) : end);
  if (own.length === 0) return [false, end];
  const inside = inline(own.map((line) => line.trim()).join("\n"), { live: live && end === lines.length });
  return [tight ? html`${inside}` : html`<p>${inside}</p>`, end];
}

/** How many of the last lines wait, because nobody can see yet what they become. */
function halfLines(lines, from) {
  const last = lines.length - 1;
  const isHead = (at) => at >= from && lines[at].trimStart().startsWith("|");
  if (isHead(last)) return isHead(last - 1) && /^[-|: \t]*$/.test(lines[last]) ? 2 : 1;
  return HALF_START.test(lines[last]) ? 1 : 0;
}

/** The rules for what stands inside a block. Only the end of the whole text can still grow. */
const deeper = ({ live, depth, found }, lines, end, tight) => ({ live: live && end >= lines.length, depth: depth + 1, tight, found });

function blockAt(lines, at, options) {
  const line = lines[at];
  if (FENCE.test(line)) return fence(lines, at, options);
  const own = FORMULA.test(line) && ownFormula(lines, at, options);
  if (own) return own;
  if (HEAD.test(line)) {
    const [, signs, own] = HEAD.exec(line), title = own.trimEnd().replace(/(?:^|[ \t])#+$/, "");
    return [title && html`<p class="w-h" data-level="${signs.length}">${strong(inline(title, options))}</p>`, at + 1];
  }
  if (RULE.test(line)) return [html`<hr>`, at + 1];
  if (startsTable(lines, at, options.live)) return table(lines, at, options);
  if (options.depth < DEEPEST && QUOTE.test(line)) return quote(lines, at, options);
  if (options.depth < DEEPEST && ITEM.test(line)) return list(lines, at, options);
  return paragraph(lines, at, options);
}

function parse(lines, options) {
  const drawn = [];
  for (let at = 0; at < lines.length;) {
    if (isBlank(lines[at])) {
      at += 1;
      continue;
    }
    const [block, next] = blockAt(lines, at, options);
    if (block) drawn.push(block);
    at = next;
  }
  return drawn;
}

const blocks = (text, live, found, draws) => parse(String(text ?? "").replace(/\r\n?/g, "\n").split("\n"), { live, depth: 0, tight: false, found, draws });

/** The blocks of a complete answer that can be shown beside the chat, in their order: [{ kind, text }]. */
export function madeIn(text) {
  const found = [];
  if (/^[ \t>*+\-\d.)]*(?:`{3}|~{3})/m.test(String(text ?? ""))) blocks(text, false, found);
  return found;
}

/**
 * `draws`: a diagram that stands there as text gets "Draw it". Only an answer in the chat has somebody to ask (chat/answers.js).
 * @param {{ live?: boolean, cites?: ((numbers: number[]) => object) | null, draws?: boolean }} [options]
 */
export function words(text, { live = false, cites: draw = null, draws = false } = {}) {
  cites = draw;
  try { return html`${blocks(text, live, undefined, draws)}`; } finally { cites = null; }
}

/** What stands in an element that grows, block by block. */
const drawnIn = new WeakMap();

/** Draws only the blocks that changed. So a person can mark and copy the first lines while the last ones arrive. */
export function grow(element, text, live) {
  const next = blocks(text, live).map(String);
  const had = drawnIn.get(element) ?? [];
  const same = next.findIndex((block, at) => block !== had[at]);
  const keep = same < 0 ? next.length : same;
  while (element.children.length > keep) element.lastElementChild.remove();
  element.insertAdjacentHTML("beforeend", next.slice(keep).join(""));
  drawnIn.set(element, next);
}
