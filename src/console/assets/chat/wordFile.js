// An answer or a whole chat as a Word file (.docx): paragraphs, headings, lists, tables, bold and slanted words. Such a file is a
// ZIP archive with a few small XML files, and this page writes them itself. Nothing in it runs, and nothing in it loads anything.
//
// It is made of what the page draws, so the file says what the person sees. What belongs to the page alone stays out.
import { fill } from "../look/html.js";
import { words } from "../look/words.js";

/** The page alone: buttons, the head over a block of code, and what is folded away. */
const NOT_IN_A_LETTER = ".w-head, button, svg, .sr, .pro, details";
const PAGE_WIDTH = 9026, STEP = 720, MOST_LEVELS = 9, MOST_COLUMNS = 63; // Word allows 63 columns

/* ---- words ---- */

/** Without the signs that XML does not allow. */
const xml = (text) => text.replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

const LOOKS = { strong: "bold", em: "slanted", s: "struck", code: "typed", sup: "up", sub: "down" };
/** In the order that Word asks for. */
const IN_WORD = [["typed", '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>'], ["bold", "<w:b/>"], ["slanted", "<w:i/>"],
  ["struck", "<w:strike/>"], ["up", '<w:vertAlign w:val="superscript"/>'], ["down", '<w:vertAlign w:val="subscript"/>']];
const SIGNS = { __proto__: null, "\n": "<w:br/>", "\t": "<w:tab/>" };
function run(text, looks = []) {
  const how = IN_WORD.filter(([look]) => looks.includes(look)).map(([, is]) => is).join("");
  return `<w:r>${how && `<w:rPr>${how}</w:rPr>`}${text.split(/([\n\t])/).map((part) => SIGNS[part] ?? (part && `<w:t xml:space="preserve">${xml(part)}</w:t>`)).join("")}</w:r>`;
}

/** A formula in one line: 10^6, (a + b)/(c). Letters behind each other would say something else. */
function inOneLine(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data;
  const parts = [...node.childNodes].map(inOneLine), [one = "", two = "", three = ""] = parts, whole = (text) => (/^(?:[\p{L}\p{M}]+|[\d.,]+)$/u.test(text) ? text : `(${text})`);
  switch (node.localName) {
    case "msup": case "mover": return `${whole(one)}^${whole(two)}`;
    case "msub": case "munder": return `${one}_${whole(two)}`;
    case "msubsup": case "munderover": return `${one}_${whole(two)}^${whole(three)}`;
    case "mfrac": return `${whole(one)}/${whole(two)}`;
    case "msqrt": return `√${whole(parts.join(""))}`;
    case "mroot": return `${whole(one)}^(1/${two})`;
    case "mspace": return " ";
    case "mtd": return `${parts.join("")} `;
    case "mtr": return `${parts.join("").trim()}\n`;
    default: return parts.join("");
  }
}

function runs(node, looks = []) {
  if (node.nodeType === Node.TEXT_NODE) return run(node.data.replace(/[ \t\r\n]+/g, " "), looks);
  const name = node.localName, look = LOOKS[name];
  if (name === "br") return run("\n");
  if (name === "math") return run(inOneLine(node).trim(), looks);
  return [...node.childNodes].map((child) => runs(child, look ? [...looks, look] : looks)).join("");
}

/* ---- blocks ---- */

const BLOCK = /^(?:p|h[1-6]|ul|ol|table|pre|blockquote|hr|div|section|article)$/;
const isSource = (node) => node.matches?.(".c-sources > a, .c-sources li > a");
const isBlock = (node) => node.nodeType === Node.ELEMENT_NODE && (BLOCK.test(node.localName) || node.matches(".c-plain") || isSource(node));
/** The blocks in an element, and between them the words that have none of their own. */
function pieces(parent) {
  const all = [];
  for (const node of parent.childNodes) {
    if (isBlock(node)) all.push(node);
    else if (Array.isArray(all.at(-1))) all.at(-1).push(node);
    else all.push([node]);
  }
  return all.filter((piece) => !Array.isArray(piece) || piece.some(({ textContent }) => textContent.trim()));
}

const paragraph = (inside, how = "") => `<w:p>${how && `<w:pPr>${how}</w:pPr>`}${inside}</w:p>`;
const style = (name) => `<w:pStyle w:val="${name}"/>`;
/** A line of words at its place: the first one of a point has the sign of its list, the others stand under its words. */
const line = (inside, { item, level, quote }) => paragraph(inside, `${item || level > 0 ? style("ListParagraph") : quote ? style("Quote") : ""}${
  item ?? (level > 0 ? `<w:ind w:left="${STEP * level}"/>` : "")}`);

const draw = (parent, place) => pieces(parent).map((piece, at) => {
  const here = at === 0 ? place : { ...place, item: undefined };
  return Array.isArray(piece) ? line(piece.map((node) => runs(node)).join(""), here) : block(piece, here);
}).join("");

/** Each list with numbers counts on its own. Lists with dots share the first entry. */
function list(node, place) {
  const level = Math.min(place.level, MOST_LEVELS - 1), counts = node.localName === "ol";
  let number = counts ? undefined : 1, next = node.start;
  return [...node.children].map((point) => {
    const own = point.value || next;
    if (counts && (number === undefined || own !== next)) number = place.lists.push({ level, start: own }) + 1;
    next = own + 1;
    return draw(point, { ...place, level: level + 1, item: `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${number}"/></w:numPr>` });
  }).join("");
}

function table(node) {
  const rows = [...node.rows].map((row) => [...row.cells]), columns = Math.max(...rows.map((cells) => cells.length));
  if (columns > MOST_COLUMNS) return rows.map((cells) => paragraph(cells.map((cell) => runs(cell)).join(run("\t")))).join("");
  const width = Math.floor(PAGE_WIDTH / columns), side = (cell) => (cell.matches(".w-right") ? '<w:jc w:val="right"/>' : cell.matches(".w-middle") ? '<w:jc w:val="center"/>' : "");
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map((where) => `<w:${where} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`).join("");
  const cellOf = (cell) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${
    paragraph(runs(cell, cell.localName === "th" ? ["bold"] : []), `<w:spacing w:before="40" w:after="40"/>${side(cell)}`)}</w:tc>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${
    rows.map((cells) => `<w:tr>${cells[0]?.localName === "th" ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.map(cellOf).join("")}</w:tr>`).join("")}</w:tbl>${paragraph("")}`;
}

function block(node, place) {
  const name = node.localName;
  if (node.matches(".w-h")) return paragraph(runs(node), style(`Heading${Math.min(6, Number(node.dataset.level) + place.under)}`));
  if (/^h[1-6]$/.test(name)) return paragraph(runs(node), style(`Heading${name[1]}`));
  if (node.matches(".c-plain")) return node.textContent.trim().split(/\n{2,}/).map((part) => line(run(part), place)).join("");
  if (isSource(node)) return line(`${runs(node)}${run(` ${node.href}`)}`, place);
  if (name === "ul" || name === "ol") return list(node, place);
  if (name === "table") return table(node);
  if (name === "pre") return paragraph(run(node.textContent.replace(/\n$/, ""), ["typed"]), style("Code"));
  if (name === "hr") return paragraph("", '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="A6A6A6"/></w:pBdr>');
  return draw(node, name === "blockquote" ? { ...place, quote: true } : place);
}

/* ---- the files ---- */

const TOP = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const KIND = "application/vnd.openxmlformats-officedocument.wordprocessingml", LINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const links = (all) => `${TOP}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
  all.map(([kind, target], at) => `<Relationship Id="rId${at + 1}" Type="${LINK}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;

const HEADINGS = [32, 28, 24, 22, 22, 22]; // half points
const styleOf = (id, name, how, letters = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${how && `<w:pPr>${how}</w:pPr>`}${letters && `<w:rPr>${letters}</w:rPr>`}</w:style>`;
// Arial is on every computer, so no program says that a font is missing.
const STYLES = `${TOP}<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>${
  HEADINGS.map((size, at) => styleOf(`Heading${at + 1}`, `heading ${at + 1}`, `<w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="${at}"/>`, `<w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`)).join("")}${
  styleOf("ListParagraph", "List Paragraph", "<w:contextualSpacing/>")}${styleOf("Quote", "Quote", '<w:ind w:left="567"/>', '<w:color w:val="595959"/>')}${
  styleOf("Code", "Code", '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>', '<w:sz w:val="19"/><w:szCs w:val="19"/>')}</w:styles>`;

const DOTS = ["•", "◦", "▪"];
/** One kind of list with all its levels. `begins`: a list that starts at another number than 1. */
const listOf = (id, format, sign, begins) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: MOST_LEVELS }, (_, at) =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="${begins?.level === at ? begins.start : 1}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${sign(at)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${STEP * (at + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join("")}</w:abstractNum>`;
/** Each list with numbers is a kind of its own, so it counts from its own beginning in every program. */
const numbering = (lists) => `${TOP}<w:numbering ${W}>${listOf(1, "bullet", (at) => DOTS[at % DOTS.length])}${lists.map((one, at) => listOf(at + 2, "decimal", (level) => `%${level + 1}.`, one)).join("")}${
  Array.from({ length: lists.length + 1 }, (_, at) => `<w:num w:numId="${at + 1}"><w:abstractNumId w:val="${at + 1}"/></w:num>`).join("")}</w:numbering>`;

/** The paper of the place where the browser stands. */
const paper = () => (/-(?:US|CA|MX|PH)$/i.test(navigator.language) ? '<w:pgSz w:w="12240" w:h="15840"/>' : '<w:pgSz w:w="11906" w:h="16838"/>');

function drawn(content) {
  const sheet = document.createElement("template");
  fill(sheet, content);
  return sheet.content;
}

/** @param {object} content what html`…` returned @param {{ under?: number }} [options] `under`: how many levels of headings stand above the answer */
export function wordFile(content, { under = 0 } = {}) {
  const sheet = drawn(content), lists = [];
  // Some AIs write a letter as a block of code. The page offers "Show it" there, and here its words stand as words.
  for (const letter of sheet.querySelectorAll('.w-code:has([data-act="made"][data-val="document"])')) letter.replaceWith(drawn(words(letter.querySelector("pre").textContent)));
  for (const part of sheet.querySelectorAll(NOT_IN_A_LETTER)) part.remove();
  const body = draw(sheet, { lists, level: 0, under });
  return archive([
    ["[Content_Types].xml", `${TOP}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${KIND}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${KIND}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${KIND}.numbering+xml"/></Types>`],
    ["_rels/.rels", links([["officeDocument", "word/document.xml"]])],
    ["word/document.xml", `${TOP}<w:document ${W}><w:body>${body || paragraph("")}<w:sectPr>${paper()}<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ["word/_rels/document.xml.rels", links([["styles", "styles.xml"], ["numbering", "numbering.xml"]])],
    ["word/styles.xml", STYLES],
    ["word/numbering.xml", numbering(lists)]
  ]);
}

/* ---- the archive ---- */

const SUMS = Uint32Array.from({ length: 256 }, (_, byte) => Array.from({ length: 8 }).reduce((sum) => (sum & 1 ? 0xedb88320 ^ (sum >>> 1) : sum >>> 1), byte));
const sumOf = (bytes) => ~bytes.reduce((sum, byte) => SUMS[(sum ^ byte) & 255] ^ (sum >>> 8), -1) >>> 0;
/** Numbers as a ZIP archive has them: [how many bytes, the number]. */
function numbers(...all) {
  const view = new DataView(new ArrayBuffer(all.reduce((sum, [size]) => sum + size, 0)));
  let at = 0;
  for (const [size, value] of all) {
    if (size === 2) view.setUint16(at, value, true); else view.setUint32(at, value, true);
    at += size;
  }
  return new Uint8Array(view.buffer);
}

/** A ZIP archive of [name, text]. The parts are small, so nothing is packed. */
function archive(files) {
  const encoder = new TextEncoder(), parts = [], entries = [];
  let at = 0;
  for (const [name, text] of files) {
    const path = encoder.encode(name), bytes = encoder.encode(text);
    // version 2.0, names in UTF-8, not packed, 1 January 1980
    const facts = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, sumOf(bytes)], [4, bytes.length], [4, bytes.length], [2, path.length], [2, 0]];
    parts.push(numbers([4, 0x04034b50], ...facts), path, bytes);
    entries.push(numbers([4, 0x02014b50], [2, 20], ...facts, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), path);
    at += 30 + path.length + bytes.length;
  }
  const size = entries.reduce((sum, { length }) => sum + length, 0);
  return new Blob([...parts, ...entries, numbers([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0])]);
}
