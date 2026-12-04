#!/usr/bin/env node
// HL-52 (b): the published eval results table in docs/EVAL_SUITES.md, from docs/eval-results/MANIFEST.json.
//   --write  render the <!-- amc:table:eval --> region from the manifest and the results files it names
//   --check  fail when a named file is missing, its sha256 differs from the manifest, it is not an
//            amc.eval-results/v1 file, the manifest is not strict, or the region differs from what --write renders
// A drift check, not a proof: a committed results file cannot be verified outside the workspace that recorded it.
// Run `amc eval suite verify` there before adding an entry.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const DOC = "docs/EVAL_SUITES.md";
const DIR = "docs/eval-results";
const REGION = /<!-- amc:table:eval -->\n[\s\S]*?<!-- \/amc:table:eval -->/;
const REGION_START = "<!-- amc:table:eval -->";
const EMPTY = "No recorded eval results are published yet.";
const ENTRY_KEYS = ["amcCommit", "file", "recordedAt", "resultsSha256", "suite"];

/** A value from a results file, safe inside one Markdown table cell: one line, no HTML, no pipe, code span or link. */
export function markdownCell(value) {
  return String(value).replace(/[\r\n\u2028\u2029]+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\|`[\]]/g, (char) => `\\${char}`)
    // GFM turns a bare URL into a link: a zero-width space after the scheme's colon and after "www" stops that.
    .replace(/:\/\//g, ":\u200b//").replace(/www\./gi, (match) => `${match.slice(0, 3)}\u200b.`);
}

/** The manifest's entries, or a thrown reason when it is not a strict list of entries. */
function manifest(root) {
  let entries;
  try { entries = JSON.parse(readFileSync(join(root, DIR, "MANIFEST.json"), "utf8")); } catch (error) {
    throw new Error(`${DIR}/MANIFEST.json: not readable JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!Array.isArray(entries)) throw new Error(`${DIR}/MANIFEST.json: not a list of entries`);
  entries.forEach((entry, index) => {
    const ok = entry !== null && typeof entry === "object" && Object.keys(entry).sort().join() === ENTRY_KEYS.join()
      && typeof entry.file === "string" && /^[A-Za-z0-9._-]+\.json$/.test(entry.file) && entry.file !== "MANIFEST.json" && !entry.file.startsWith(".")
      && typeof entry.resultsSha256 === "string" && /^[0-9a-f]{64}$/.test(entry.resultsSha256) && typeof entry.suite === "string" && entry.suite.length > 0
      && typeof entry.recordedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.recordedAt) && typeof entry.amcCommit === "string" && /^[0-9a-f]{7,40}$/.test(entry.amcCommit);
    if (!ok) throw new Error(`${DIR}/MANIFEST.json: entry ${index} is not { file, resultsSha256, suite, recordedAt, amcCommit } with valid values`);
    if (entries.slice(0, index).some((earlier) => earlier.file === entry.file || earlier.resultsSha256 === entry.resultsSha256)) {
      throw new Error(`${DIR}/MANIFEST.json: entry ${index} repeats a file or a digest`);
    }
  });
  return entries;
}

const count = (value) => Number.isSafeInteger(value) && value >= 0;
/** The fields the table reads, checked; null when the file is not an amc.eval-results/v1 file. */
function results(text) {
  let file;
  try { file = JSON.parse(text); } catch { return null; }
  const s = file?.summary, p = file?.provider;
  const ok = file?.schema === "amc.eval-results/v1" && typeof file.suiteId === "string" && Array.isArray(file.tasks) && typeof file.runId === "string"
    && p !== null && typeof p === "object" && typeof p.providerId === "string" && (p.model === null || typeof p.model === "string")
    && s !== null && typeof s === "object" && count(s.attempts) && count(s.passes) && count(s.errors) && s.passes + s.errors <= s.attempts;
  return ok ? file : null;
}

/** Each entry read and checked: its problems, and its row when it has none. */
function entryRows(root) {
  const problems = [], rows = [];
  for (const entry of manifest(root)) {
    const path = join(root, DIR, entry.file), name = `${DIR}/${entry.file}`;
    const link = lstatSync(path, { throwIfNoEntry: false });
    if (link === undefined) { problems.push(`${name}: missing`); continue; }
    if (link.isSymbolicLink() || !realpathSync(path).startsWith(`${realpathSync(join(root, DIR))}${sep}`)) { problems.push(`${name}: a symbolic link or outside ${DIR}`); continue; }
    const bytes = readFileSync(path);
    if (createHash("sha256").update(bytes).digest("hex") !== entry.resultsSha256) { problems.push(`${name}: sha256 differs from the manifest`); continue; }
    const file = results(bytes.toString("utf8"));
    if (file === null) { problems.push(`${name}: not an amc.eval-results/v1 file`); continue; }
    if (file.suiteId !== entry.suite) { problems.push(`${name}: suite ${markdownCell(entry.suite)} does not match the file's suiteId`); continue; }
    // The results carry a Wilson interval per task and per tag, none for the whole suite: the table does not compute one.
    rows.push([file.suiteId, file.provider.providerId, file.provider.model ?? "not recorded", file.summary.attempts, file.summary.passes, "not recorded for the suite", entry.recordedAt]);
  }
  return { problems, rows };
}

function region(rows) {
  if (rows.length === 0) return `<!-- amc:table:eval -->\n${EMPTY}\n<!-- /amc:table:eval -->`;
  const line = (cells) => `| ${cells.map(markdownCell).join(" | ")} |`;
  return ["<!-- amc:table:eval -->", line(["Suite", "Provider", "Model", "Attempts", "Passes", "Interval", "Recorded"]), "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(line), "<!-- /amc:table:eval -->"].join("\n");
}

const regionCount = (doc) => doc.split(REGION_START).length - 1;

export function renderEvalRegion(root) { return region(entryRows(root).rows); }

/** Every reason the committed table does not match the manifest and its files; empty when it does. */
export function checkEvalTable(root) {
  let read;
  try { read = entryRows(root); } catch (error) { return [error instanceof Error ? error.message : String(error)]; }
  const doc = readFileSync(join(root, DOC), "utf8");
  const regions = regionCount(doc);
  if (regions !== 1) return [...read.problems, `${DOC}: ${regions} eval table regions; exactly one is allowed`];
  const current = doc.match(REGION)?.[0];
  if (current === undefined) return [...read.problems, `${DOC}: the eval table region has no end marker`];
  if (read.problems.length > 0) return read.problems;
  return current === region(read.rows) ? [] : [`${DOC}: the eval table region differs from the manifest; run node scripts/gen-eval-table.mjs --write`];
}

export function writeEvalTable(root) {
  const read = entryRows(root);
  if (read.problems.length > 0) throw new Error(read.problems.join("\n"));
  const path = join(root, DOC), doc = readFileSync(path, "utf8");
  const regions = regionCount(doc);
  if (regions !== 1 || !REGION.test(doc)) throw new Error(`${DOC}: ${regions} eval table regions; exactly one is allowed`);
  writeFileSync(path, doc.replace(REGION, () => region(read.rows)));
}

if (isEntrypoint(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const mode = process.argv.includes("--write") ? "write" : process.argv.includes("--check") ? "check" : null;
  if (mode === null) { console.error("usage: node scripts/gen-eval-table.mjs --write | --check"); process.exit(2); }
  try {
    if (mode === "write") { writeEvalTable(root); console.log(`${DOC}: eval table written`); }
    else {
      const problems = checkEvalTable(root);
      if (problems.length > 0) { console.error(`Eval table check failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`); process.exit(1); }
      console.log("Eval table matches docs/eval-results/MANIFEST.json");
    }
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); }
}
