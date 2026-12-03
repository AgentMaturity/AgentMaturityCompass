import { existsSync } from "node:fs";
import { datasetFile, editDataset, type Dataset, type DatasetCase, type DatasetRevision } from "./datasetRevisions.js";
import { closeSync, constants, openSync } from "node:fs";
import { boundedRead } from "../utils/boundedRead.js";
import { assertNoDuplicateJsonKeys, canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

const MAX_EXPORT_BYTES = 16 * 1024 * 1024;
const MAX_JSON_DEPTH = 128;

// Keep numeric comparisons reproducible when source JSON was written by a runtime with larger integers.
function decimalForm(token: string): string {
  const [mantissa, exponent] = token.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa!.replace(/^-/, "").split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const coefficient = digits.replace(/0+$/, "");
  const scale = Number(exponent ?? 0) - fraction.length + digits.length - coefficient.length;
  return (token.startsWith("-") ? "-" : "") + coefficient + "e" + scale;
}

export function parseDatasetJson(text: string): unknown {
  let depth = 0;
  const parsed: unknown = JSON.parse(text);
  // Consume JSON strings as complete tokens so digits in prompts and identifiers stay opaque.
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|[[\]{}]/g;
  for (const token of text.matchAll(tokens)) {
    if (token[0] === "[" || token[0] === "{") {
      if (++depth > MAX_JSON_DEPTH) throw new Error(`Dataset JSON exceeds ${MAX_JSON_DEPTH} levels of nesting.`);
    } else if (token[0] === "]" || token[0] === "}") depth--;
    if (token[1] === undefined) continue;
    const n = Number(token[1]);
    if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n)) || decimalForm(token[1]) !== decimalForm(String(n))) {
      throw new Error("A dataset number exceeds supported JSON precision. Encode high-precision numbers as strings.");
    }
  }
  assertNoDuplicateJsonKeys(text);
  return parsed;
}

/** Two-column, comma-separated cases, including quoted line breaks and doubled quotes. */
export function csvCases(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closed = false;
  const endCell = () => { row.push(closed ? cell : cell.trim()); cell = ""; closed = false; };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0]) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ",") endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed || c === '"') throw new Error("Invalid quoting in dataset CSV.");
    else cell += c;
  }
  if (quoted) throw new Error("Unclosed quote in dataset CSV.");
  endRow();
  if (rows[0]?.[0]?.trim().toLowerCase() === "prompt" && rows[0]?.[1]?.trim().toLowerCase() === "expected") rows.shift();
  if (rows.some(r => r.length > 2 || !r[0]?.trim())) throw new Error("Expected CSV rows with prompt and optional expected columns.");
  return rows;
}

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
function strings(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(text) || new Set(value).size !== value.length) throw new Error(`Invalid ${field} list.`);
  return value;
}
function project(object: unknown, key: string | undefined, row: number) {
  if (!record(object)) throw new Error(`Expected an object at example ${row}.`);
  if (key === undefined) return Object.keys(object).length ? object : undefined;
  if (!Object.hasOwn(object, key)) throw new Error(`Selected field missing at example ${row}.`);
  return object[key];
}

type Format = "amc" | "examples" | "phoenix" | "portable";
export interface ImportOptions { format?: Format; inputKey?: string; expectedKey?: string; sourceId?: string }
export type ParsedDataset = { cases: DatasetCase[]; source: { format: Format | "examples-pages"; sha256: string; datasetId?: string; versionId?: string; filteredSplits?: string[];
  pages?: { sha256: string; examples: number }[] };
  unsupportedFields: string[] };
const caseFields = new Set(["id", "prompt", "input", "question", "expected", "output", "answer", "notExpected", "assertion", "tags", "weight", "splits"]);
const envelopeFields = new Set(["id", "input", "output", "splits", "source"]);

export function parseDatasetImport(path: string, opts: ImportOptions = {}): ParsedDataset {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try { bytes = boundedRead(fd, MAX_EXPORT_BYTES); } finally { closeSync(fd); }
  return parseDatasetImportBytes(path, bytes, opts);
}

export function parseDatasetImportBytes(path: string, bytes: Buffer, opts: ImportOptions, limits?: { maxRows: number; allowEmpty: boolean }): ParsedDataset {
  if (bytes.length > MAX_EXPORT_BYTES) throw new Error("Dataset export exceeds 16 MiB.");
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const sha256 = sha256Hex(bytes);
  const format = opts.format === "phoenix" ? "examples" : (opts.format ?? "amc");
  if (!["examples", "amc", "portable"].includes(format)) throw new Error("Unknown dataset format.");
  if (format !== "examples" && (opts.inputKey !== undefined || opts.expectedKey !== undefined)) throw new Error("Field selection requires examples format.");
  const lower = path.toLowerCase();
  const source: ParsedDataset["source"] = { format, sha256 };
  if (opts.sourceId !== undefined) {
    if (!text(opts.sourceId)) throw new Error("Use a nonempty source identity.");
    source.datasetId = opts.sourceId;
  }
  let rows: unknown[];
  if (lower.endsWith(".jsonl") && format !== "portable") {
    rows = raw.split(/\r?\n/).filter(line => line.trim()).map(parseDatasetJson);
  } else if (format === "examples") {
    const payload = parseDatasetJson(raw);
    const data = record(payload) ? payload.data : undefined;
    if (!record(data) || !text(data.dataset_id) || !text(data.version_id) || !Array.isArray(data.examples)) throw new Error("Invalid saved examples envelope.");
    if (source.datasetId && source.datasetId !== data.dataset_id) throw new Error("Source dataset identity mismatch.");
    source.datasetId = data.dataset_id;
    source.versionId = data.version_id;
    source.filteredSplits = strings(data.filtered_splits, "source split filter");
    rows = data.examples;
  } else if (format === "portable") {
    const envelope = parseDatasetJson(raw);
    if (!record(envelope) || envelope.schema !== "amc.dataset.export.v1" || !text(envelope.datasetId) || !text(envelope.revision)
      || !/^[a-f0-9]{64}$/.test(envelope.revision) || !Array.isArray(envelope.examples)
      || sha256Hex(canonicalize(envelope.examples)) !== envelope.examplesSha256) throw new Error("Invalid portable dataset export or content digest.");
    source.datasetId = envelope.datasetId; source.versionId = envelope.revision; rows = envelope.examples;
  } else if (lower.endsWith(".json")) {
    const parsed = parseDatasetJson(raw); rows = Array.isArray(parsed) ? parsed : [parsed];
  } else rows = csvCases(raw).map(([prompt, expected]) => ({ prompt, expected }));
  if (limits && rows.length > limits.maxRows) throw new Error("Dataset page capture exceeds 10,000 examples.");
  if (!rows.length && format !== "portable" && !limits?.allowEmpty) throw new Error("The import contains no examples.");
  const ids = new Set<string>(), unsupported = new Set<string>();
  const cases = rows.map((row, idx): DatasetCase => {
    if (!record(row)) throw new Error(`Invalid example at row ${idx + 1}.`);
    const structured = format === "examples";
    const foreignId = row.id;
    if ((structured || format === "portable" || foreignId !== undefined) && !text(foreignId)) throw new Error(`Expected a nonempty ID at row ${idx + 1}.`);
    const id = format === "portable" ? String(foreignId) : sha256Hex(canonicalize([
      format, source.datasetId ?? (foreignId === undefined || structured ? sha256 : "local"), foreignId ?? idx,
    ]));
    if (ids.has(id)) throw new Error(`Duplicate source ID at row ${idx + 1}.`);
    ids.add(id);
    const input = structured ? project(row.input, opts.inputKey, idx + 1) : row.prompt ?? row.input ?? row.question;
    const expected = structured ? (row.output == null ? undefined : project(row.output, opts.expectedKey, idx + 1))
      : row.expected ?? row.output ?? row.answer;
    if (input == null || (typeof input === "string" && !input.trim())) throw new Error(`Missing input at row ${idx + 1}.`);
    const assertion = structured ? (typeof expected === "string" ? "exact" : "json-equal")
      : row.assertion ?? (expected != null && typeof expected !== "string" ? "json-equal" : "contains");
    if (!["contains", "exact", "json-equal", "regex", "custom"].includes(String(assertion))) throw new Error(`Unknown assertion at row ${idx + 1}.`);
    if (row.notExpected != null && typeof row.notExpected !== "string") throw new Error(`Invalid negative reference at row ${idx + 1}.`);
    const weight = row.weight ?? 1;
    if (typeof weight !== "number" || weight < 0 || weight > 1) throw new Error(`Invalid weight at row ${idx + 1}.`);
    for (const key of Object.keys(row)) if (!(structured ? envelopeFields : caseFields).has(key) && !(format === "portable" && key === "source")) unsupported.add(key);
    const example: DatasetCase = { id, prompt: typeof input === "string" ? input : canonicalize(input),
      expected: expected == null ? null : typeof expected === "string" ? expected : canonicalize(expected), assertion: String(assertion),
      notExpected: (row.notExpected as string | null | undefined) ?? null, weight, tags: strings(row.tags, "tags"), splits: strings(row.splits, "splits") };
    if (format === "portable") {
      if (row.source !== undefined) {
        const item = row.source;
        if (!record(item) || !text(item.id) || !text(item.format) || (item.datasetId !== undefined && !text(item.datasetId))
          || (item.versionId !== undefined && !text(item.versionId)) || (item.spanId !== undefined && !text(item.spanId))) throw new Error(`Invalid source at row ${idx + 1}.`);
        example.source = { id: item.id, format: item.format, ...(item.datasetId ? { datasetId: String(item.datasetId) } : {}),
          ...(item.versionId ? { versionId: String(item.versionId) } : {}), ...(item.spanId ? { spanId: String(item.spanId) } : {}) };
      }
    } else example.source = { id: String(foreignId ?? idx + 1), format, ...(source.datasetId ? { datasetId: source.datasetId } : {}),
      ...(source.versionId ? { versionId: source.versionId } : {}),
      ...(structured && record(row.source) && text(row.source.span_id) ? { spanId: row.source.span_id } : {}) };
    if (structured && record(row.source)) {
      for (const attr of Object.keys(row.source)) if (attr !== "span_id") unsupported.add("source." + attr);
    }
    return example;
  });
  return { cases, source, unsupportedFields: [...unsupported].sort() };
}

/** The source version belongs to the import receipt. Matching a prior example keeps its first-seen provenance. */
function importedContent(row: DatasetCase): string {
  return canonicalize({ ...row, source: row.source ? { ...row.source, versionId: undefined } : undefined });
}

export type DatasetImportOptions = ImportOptions & { dryRun?: boolean; expectedHead?: string; createOnly?: boolean };
export function importDataset(workspace: string, name: string, file: string, opts: DatasetImportOptions = {}) {
  return publishDatasetImport(workspace, name, parseDatasetImport(file, opts), opts);
}

export function publishDatasetImport(workspace: string, name: string, parsed: ParsedDataset, opts: DatasetImportOptions) {
  const path = datasetFile(workspace, name);
  const existed = existsSync(path);
  let added = 0;
  const key = sha256Hex(canonicalize([parsed.source, opts.inputKey ?? null, opts.expectedKey ?? null]));
  const isPages = parsed.source.format === "examples-pages";
  const hasReceipt = (dataset: Dataset) => Array.isArray(dataset.imports) && dataset.imports.some(r => r?.key === key);
  const result = editDataset(workspace, name, opts.createOnly ? "new" : "append", "import", dataset => {
    const known = new Map(dataset.cases.map(row => [row.id, row]));
    for (const row of parsed.cases) {
      const existing = known.get(row.id);
      if (existing && importedContent(existing) !== importedContent(row)) throw new Error("Source example ID already exists with different content. Review and replace the example explicitly.");
      if (!existing) { dataset.cases.push(row); added++; }
    }
    const receipts = dataset.imports ?? [];
    if (!Array.isArray(receipts)) throw new Error("Invalid dataset import history.");
    if (!receipts.some(r => r?.key === key) || (isPages && added > 0 && receipts.at(-1)?.key !== key)) {
      dataset.imports = [...receipts, { key, ...parsed.source, inputKey: opts.inputKey ?? null, expectedKey: opts.expectedKey ?? null,
        examples: parsed.cases.length, exampleIds: parsed.cases.map(row => row.id), unsupportedFields: parsed.unsupportedFields }];
    }
  }, { expectedHead: opts.expectedHead, dryRun: opts.dryRun, sourceDigest: parsed.source.sha256,
    // An exact published page retry is safe even if the original response was lost.
    // Other concurrent destination moves must take the ordinary CAS path under the dataset lock.
    committedReplay: isPages ? previous => previous.origin === "import" && previous.sourceDigest === parsed.source.sha256
      && Array.isArray(previous.dataset.imports) && previous.dataset.imports.at(-1)?.key === key ? previous : null : undefined,
    replay: isPages ? undefined : hasReceipt });
  return { dryRun: !!opts.dryRun, added, unchanged: parsed.cases.length - added, total: result.dataset.cases.length,
    revision: opts.dryRun ? null : result.revision, source: parsed.source, unsupportedFields: parsed.unsupportedFields,
    destinationExisted: existed, mappedIds: parsed.cases.map(row => ({ sourceId: row.source?.id ?? row.id, exampleId: row.id })) };
}

/** Portable examples carry only grading fields and bounded identity metadata. */
export function exportDatasetRevision(snapshot: DatasetRevision) {
  const examples = snapshot.dataset.cases.map(row => ({ id: row.id, prompt: row.prompt, expected: row.expected ?? null,
    notExpected: row.notExpected ?? null, assertion: row.assertion ?? "contains", weight: row.weight ?? 1,
    tags: row.tags ?? [], splits: row.splits ?? [], ...(row.source ? { source: { id: row.source.id, format: row.source.format,
      datasetId: row.source.datasetId, versionId: row.source.versionId, spanId: row.source.spanId } } : {}) }));
  return { schema: "amc.dataset.export.v1", datasetId: snapshot.dataset.id, revision: snapshot.revision, examples,
    examplesSha256: sha256Hex(canonicalize(examples)) };
}
