// The words of a Word, Excel, PowerPoint or OpenDocument file. Such a file is a ZIP archive with XML inside. The page and the
// terminal both read it here, without another package: `partsOf` finds the parts that hold words, the caller unpacks them
// (the browser and Node each have their own way), and `wordsOf` makes text of them.
//
// Everything in such a file comes from a stranger. Nothing in it runs, no address in it is opened, no entity is expanded,
// and the caller stops unpacking at MOST_UNPACKED.

export const MOST_BYTES = 20 * 1024 * 1024, MOST_UNPACKED = 48 * 1024 * 1024;
const MOST_ENTRIES = 10_000, MOST_CELLS = 400_000, MOST_COLUMNS = 512, MOST_NESTED = 50, LONGEST_FORMAT = 255; // Excel allows 255 letters
const KINDS = { docx: "word", docm: "word", xlsx: "excel", xlsm: "excel", pptx: "slides", pptm: "slides", odt: "open", ods: "open", odp: "open" };

/** @param {string} name */
const kindOf = (name) => KINDS[/\.([a-z]{3,4})$/i.exec(name)?.[1].toLowerCase()] ?? null;
export const isOffice = (name) => kindOf(name) !== null;

/** A reason in the words of a person. */
export class OfficeProblem extends Error {
  constructor(plain, options) { super(plain, options); this.plain = plain; }
}
const BROKEN = "AMC cannot read this file. Open it in its own program and save it again.";
const broken = () => new OfficeProblem(BROKEN);
const tooLarge = () => new OfficeProblem("It is much larger inside than it looks. AMC stopped reading it.");

/* ---- the archive ---- */

const WANTED = {
  word: (name) => /^word\/(?:document|footnotes|endnotes)\d*\.xml$/.test(name),
  excel: (name) => /^xl\/(?:workbook|sharedStrings|styles)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^xl\/worksheets\/[^/]+\.xml$/.test(name),
  slides: (name) => /^ppt\/presentation\.xml$|^ppt\/_rels\/presentation\.xml\.rels$|^ppt\/slides\/[^/]+\.xml$/.test(name),
  open: (name) => name === "content.xml"
};

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
/** The end of an archive says where its list of files stands. This many of its last bytes hold it. */
export const END_BYTES = 65_557;
/** @param {Uint8Array} tail the last bytes of an archive */
export function endOf(tail) {
  const view = viewOf(tail);
  let end = tail.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw broken();
  return { count: view.getUint16(end + 10, true), length: view.getUint32(end + 12, true), at: view.getUint32(end + 16, true) };
}
/** The files that `wanted` takes: [{ name, packed, size, local }]. packed: the content is "raw deflate" and has to be unpacked.
 *  @param {Uint8Array} list the bytes from the beginning of the list on */
export function entriesOf(list, count, wanted) {
  const view = viewOf(list), names = new Set(), found = [];
  for (let index = 0, at = 0; index < count; index += 1) {
    if (at + 46 > list.length || view.getUint32(at, true) !== 0x02014b50) throw broken();
    const [flags, method, size, nameSize, extra, comment, local] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true), view.getUint32(at + 20, true),
      view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(list.subarray(at + 46, at + 46 + nameSize));
    at += 46 + nameSize + extra + comment;
    if (!wanted(name) || names.has(name)) continue;
    names.add(name);
    if (flags & 1) throw new OfficeProblem("It has a password. Save it without one, then add it again.");
    if (![0, 8].includes(method)) throw broken();
    found.push({ name, packed: method === 8, size, local });
  }
  return found;
}
/** How many bytes stand before the content of a file.
 *  @param {Uint8Array} head the first 30 bytes at its place */
export function headOf(head) {
  const view = viewOf(head);
  if (head.length < 30 || view.getUint32(0, true) !== 0x04034b50) throw broken();
  return 30 + view.getUint16(26, true) + view.getUint16(28, true);
}

/** The parts of the file that hold words: [{ name, packed, data }].
 *  @param {Uint8Array} bytes
 *  @param {string} fileName */
export function partsOf(bytes, fileName) {
  const kind = kindOf(fileName), { length } = bytes;
  if (length > MOST_BYTES) throw new OfficeProblem(`It is larger than ${MOST_BYTES / 1024 / 1024} MB.`);
  if (length >= 8 && viewOf(bytes).getUint32(0) === 0xd0cf11e0) throw new OfficeProblem("It has a password, or it is in the old form of Office. Open it in its own program and save it without a password as a new file.");
  if (!kind || length < 22) throw broken();
  const { count, at } = endOf(bytes.subarray(Math.max(0, length - END_BYTES)));
  if (count > MOST_ENTRIES) throw broken();
  const parts = entriesOf(bytes.subarray(at), count, WANTED[kind]).map(({ name, packed, size, local }) => {
    const from = local + headOf(bytes.subarray(local, local + 30));
    if (from + size > length) throw broken();
    return { name, packed, data: bytes.subarray(from, from + size) };
  });
  if (!parts.length) throw broken();
  return parts;
}

/* ---- XML ---- */

const SIGNS = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (text) => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,4}));/gi, (all, number, hex, name) => {
  const code = number ? Number(number) : hex ? parseInt(hex, 16) : 0;
  return name ? SIGNS[name] ?? all : code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
}).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");

const patterns = new Map();
function attribute(name) {
  if (!patterns.has(name)) patterns.set(name, new RegExp(`\\s(?:[\\w.-]+:)?${name}\\s*=\\s*(["'])([^]*?)\\1`));
  return patterns.get(name);
}
/** Goes through XML once. `on.open(name, attribute)`, `on.close(name)`, `on.text(words)`; names come without their prefix. */
function walk(xml, on) {
  const { length } = xml;
  for (let at = 0; at < length;) {
    if (xml[at] !== "<") {
      const next = xml.indexOf("<", at), end = next < 0 ? length : next;
      on.text(xml.slice(at, end));
      at = end;
      continue;
    }
    const skip = xml.startsWith("<!--", at) ? "-->" : xml.startsWith("<![CDATA[", at) ? "]]>" : xml[at + 1] === "?" ? "?>" : "";
    if (skip) {
      const end = xml.indexOf(skip, at);
      if (end < 0) throw broken();
      if (skip === "]]>") on.text(xml.slice(at + 9, end).replaceAll("&", "&amp;"));
      at = end + skip.length;
      continue;
    }
    if (xml[at + 1] === "!") throw broken(); // a document type can define words of its own. Office writes none
    let end = at + 1;
    for (; end < length && xml[end] !== ">"; end += 1) {
      if (xml[end] !== '"' && xml[end] !== "'") continue;
      end = xml.indexOf(xml[end], end + 1);
      if (end < 0) throw broken();
    }
    if (end >= length) throw broken();
    const inside = xml.slice(at + 1, end), [name] = /^\/?[^\s/]+/.exec(inside) ?? [""], short = name.replace(/^\/?(?:[^:]*:)?/, "");
    if (name[0] === "/") on.close(short);
    else {
      const empty = inside.endsWith("/");
      on.open(short, (wanted) => { const value = attribute(wanted).exec(inside)?.[2]; return value === undefined ? undefined : plain(value); });
      if (empty) on.close(short);
    }
    at = end + 1;
  }
}

/* ---- the words ---- */

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const tidy = (text) => text.split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
const off = (value) => value === "0" || value === "false" || value === "off";
const LEFT_OUT = new Set(["annotation", "tracked-changes", "notes", "moveFrom", "Fallback"]); // "Fallback" says the same as what stands before it

/** Paragraphs, headings, lists and tables. Office writes words inside `t` only; OpenDocument writes them straight into a paragraph. */
function paragraphs(xml, office) {
  const out = [], tables = []; // the rows that are open, one for each table inside a table: { cells, cell }
  let words = "", mark = "", taking = 0, left = 0, run = false, hidden = false;
  const put = () => {
    const text = plain(words), row = tables.at(-1);
    if (row) row.cell.push(oneLine(text)); else out.push(text.trim() ? mark + (mark ? oneLine(text) : text) : "");
    words = ""; mark = "";
  };
  walk(xml, {
    open(name, value) {
      if (LEFT_OUT.has(name)) left += 1;
      if (name === "p" || name === "h") { if (words.trim()) put(); mark = name === "h" ? `${"#".repeat(Math.min(6, Math.max(1, Number(value("outline-level")) || 1)))} ` : ""; }
      if (office ? name === "t" : name === "p" || name === "h") taking += 1;
      if (name === "r") { run = true; hidden = false; }
      else if (name === "vanish" && run) hidden = !off(value("val"));
      else if (name === "tab") words += "\t";
      else if (name === "br" || name === "cr" || name === "line-break") words += "\n";
      else if (name === "s" && !office) words += " ";
      else if (name === "pStyle") { const level = /^(?:heading|berschrift|titre|t.?tulo)\s?([1-6])$/i.exec(value("val") ?? "")?.[1]; if (level) mark = `${"#".repeat(Number(level))} `; }
      else if (name === "numPr" || name === "list-item") mark ||= "- ";
      else if (name === "table" && !office) out.push("", `## ${oneLine(value("name") ?? "")}`);
      else if (name === "tr" || name === "table-row") { if (tables.length >= MOST_NESTED) throw broken(); tables.push({ cells: [], cell: [] }); }
      else if ((name === "tc" || name === "table-cell") && tables.length) tables.at(-1).cell = [];
    },
    close(name) {
      if (LEFT_OUT.has(name)) left -= 1;
      if (office ? name === "t" : name === "p" || name === "h") taking -= 1;
      if (name === "r") run = hidden = false;
      else if (name === "p" || name === "h") put();
      else if ((name === "tc" || name === "table-cell") && tables.length) tables.at(-1).cells.push(tables.at(-1).cell.filter(Boolean).join(" "));
      else if ((name === "tr" || name === "table-row") && tables.length) {
        const text = tables.pop().cells.slice(0, MOST_COLUMNS).join(" | ").replace(/(?: \| )+$/, ""), outer = tables.at(-1);
        if (text.trim()) (outer ? outer.cell : out).push(text);
      }
    },
    text(text) { if (taking > 0 && !left && !hidden) words += text; }
  });
  return tidy(out.join("\n"));
}

/** What a file of relations calls each part: Map of id to the name in the archive. */
function relations(xml, folder) {
  const found = new Map();
  if (xml) walk(xml, { open(name, value) {
    const target = value("Target");
    if (name === "Relationship" && target && value("TargetMode") !== "External") found.set(value("Id"), target.startsWith("/") ? target.slice(1) : `${folder}/${target}`);
  }, close() {}, text() {} });
  return found;
}

function slides(files) {
  const at = relations(files.get("ppt/_rels/presentation.xml.rels"), "ppt"), order = [], out = [];
  walk(files.get("ppt/presentation.xml") ?? "", { open(name, value) { if (name === "sldId") order.push(at.get(value("r:id"))); }, close() {}, text() {} });
  let left = 0;
  for (const [index, name] of order.entries()) {
    const xml = files.get(name);
    if (!xml) continue;
    files.delete(name); // a list can name one slide a thousand times
    if (/<(?:\w+:)?sld\s[^>]*\sshow="(?:0|false)"/.test(xml.slice(0, 4000))) { left += 1; continue; }
    out.push(`# Slide ${index + 1}\n${paragraphs(xml, true)}`);
  }
  if (left) out.push(`[${left} hidden ${left === 1 ? "slide" : "slides"} left out]`);
  return out.join("\n\n");
}

/* ---- tables of Excel ---- */

function sharedWords(xml) {
  const all = [];
  let taking = false, left = 0, words = "";
  if (xml) walk(xml, {
    open(name) { if (name === "si") words = ""; else if (name === "rPh") left += 1; else if (name === "t") taking = true; },
    close(name) { if (name === "si") all.push(plain(words)); else if (name === "rPh") left -= 1; else if (name === "t") taking = false; },
    text(text) { if (taking && !left) words += text; }
  });
  return all;
}

/** How each style shows a number: "date", "time", "both", "percent" or "". */
function looks(xml) {
  const own = new Map(), styles = [];
  let cells = false;
  const lookOf = (id) => {
    if (id >= 14 && id <= 17) return "date";
    if (id === 22) return "both";
    if (id >= 18 && id <= 21 || id >= 45 && id <= 47) return "time";
    if (id === 9 || id === 10) return "percent";
    const code = (own.get(id) ?? "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "").toLowerCase(), time = /[hs]/.test(code), date = /[yd]/.test(code) || code.includes("m") && !time;
    return date ? time ? "both" : "date" : time ? "time" : code.includes("%") ? "percent" : "";
  };
  if (xml) walk(xml, {
    open(name, value) {
      if (name === "numFmt") own.set(Number(value("numFmtId")), (value("formatCode") ?? "").slice(0, LONGEST_FORMAT));
      else if (name === "cellXfs") cells = true;
      else if (name === "xf" && cells) styles.push(Number(value("numFmtId")));
    },
    close(name) { if (name === "cellXfs") cells = false; }, text() {}
  });
  return styles.map(lookOf);
}

function shownAs(number, look, old) {
  const value = Number(number);
  if (!look || !Number.isFinite(value)) return number;
  if (look === "percent") return `${Number((value * 100).toFixed(6))}%`;
  const at = new Date(Math.round((value + (old ? 1462 : 0) - 25_569) * 86_400) * 1000);
  if (value < 0 || Number.isNaN(at.getTime())) return number;
  const [day, clock] = at.toISOString().slice(0, 19).split("T");
  return look === "date" ? day : look === "time" && value < 1 ? clock : `${day} ${clock}`;
}

const columnOf = (place) => [.../^[A-Z]{1,3}/.exec(place ?? "")?.[0] ?? ""].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const cellText = (text) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

function sheet(xml, { shared, styles, old, room }) {
  const out = [];
  let row = [], column = -1, kind = "", look = "", words = "", taking = false;
  walk(xml, {
    open(name, value) {
      if (name === "row") { row = []; column = -1; }
      else if (name === "c") {
        const place = columnOf(value("r"));
        column = place >= 0 ? place : column + 1;
        [kind, look, words] = [value("t") ?? "n", styles[Number(value("s"))] ?? "", ""];
      } else if (name === "v" || name === "t") taking = true;
    },
    close(name) {
      if (name === "v" || name === "t") taking = false;
      else if (name === "c" && column < MOST_COLUMNS) {
        const text = plain(words), said = kind === "s" ? shared[Number(text)] ?? "" : kind === "b" ? (text === "1" ? "TRUE" : "FALSE") : kind === "n" ? shownAs(text, look, old) : text;
        if (!said) return;
        if ((room.cells -= 1 + Math.max(0, column - row.length)) < 0) throw new OfficeProblem("It has too many cells. Save the part that you need as a file of its own.");
        if ((room.letters -= said.length) < 0) throw tooLarge(); // many cells can name one long text
        while (row.length < column) row.push("");
        row[column] = said;
      } else if (name === "row" && row.length) out.push(row.map(cellText).join(","));
    },
    text(text) { if (taking) words += text; }
  });
  return out.join("\n");
}

function sheets(files) {
  const at = relations(files.get("xl/_rels/workbook.xml.rels"), "xl"), shared = sharedWords(files.get("xl/sharedStrings.xml")), styles = looks(files.get("xl/styles.xml")), all = [], out = [];
  let old = false, left = 0;
  walk(files.get("xl/workbook.xml") ?? "", { open(name, value) {
    if (name === "workbookPr") old = ["1", "true"].includes(value("date1904") ?? "");
    else if (name === "sheet") { if ((value("state") ?? "visible") === "visible") all.push([value("name") ?? "", at.get(value("r:id"))]); else left += 1; }
  }, close() {}, text() {} });
  const room = { cells: MOST_CELLS, letters: MOST_UNPACKED };
  for (const [name, part] of all) {
    if (!files.has(part)) continue;
    out.push(`## ${oneLine(name)}\n${sheet(files.get(part), { shared, styles, old, room })}`);
    files.delete(part); // a list can name one sheet a thousand times
  }
  if (left) out.push(`[${left} hidden ${left === 1 ? "sheet" : "sheets"} left out]`);
  return out.join("\n\n");
}

/** The words of the file, as Markdown or as comma-separated tables. Hidden sheets, slides and words stay out, and so do pictures,
 *  remarks and changes that were taken back.
 *  @param {string} fileName
 *  @param {Map<string, Uint8Array>} parts by their name, unpacked
 *  @returns {string} */
export function wordsOf(fileName, parts) {
  const reader = new TextDecoder("utf-8"), files = new Map([...parts].map(([name, bytes]) => [name, reader.decode(bytes)])), kind = kindOf(fileName);
  const text = kind === "excel" ? sheets(files) : kind === "slides" ? slides(files) : kind === "open" ? paragraphs(files.get("content.xml") ?? "", false)
    : [...files].sort(([one], [two]) => Number(two.includes("document")) - Number(one.includes("document"))).map(([, xml]) => paragraphs(xml, true)).filter(Boolean).join("\n\n");
  if (!text.trim()) throw new OfficeProblem("AMC found no words in this file. It may hold pictures only.");
  return text;
}

/** Unpacks with what browsers and Node have, and stops when `room.bytes` is used up. */
export async function unpack(data, room) {
  const chunks = [], reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    if ((room.bytes -= next.value.length) < 0) { await reader.cancel(); throw tooLarge(); }
    chunks.push(next.value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** The words of a file that a person chose in a browser.
 *  @param {File} file */
export async function readOffice(file) {
  if (file.size > MOST_BYTES) throw new OfficeProblem(`It is larger than ${MOST_BYTES / 1024 / 1024} MB.`);
  const parts = new Map(), room = { bytes: MOST_UNPACKED };
  try {
    for (const { name, packed, data } of partsOf(new Uint8Array(await file.arrayBuffer()), file.name)) parts.set(name, packed ? await unpack(data, room) : data);
    return wordsOf(file.name, parts);
  } catch (error) { throw error instanceof OfficeProblem ? error : broken(); }
}
