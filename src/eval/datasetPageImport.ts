import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { z } from "zod";
import { readContained, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { datasetFile, readDatasetRevision } from "./datasetRevisions.js";
import { parseDatasetImportBytes, parseDatasetJson, publishDatasetImport, type DatasetImportOptions, type ParsedDataset } from "./datasetInterchange.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const maxPages = 64;
const maxBytes = 16 * 1024 * 1024;
const maxRows = 10_000;
const capture = z.strictObject({
  schema: z.literal("amc.dataset.pages.v1"),
  datasetId: z.string().trim().min(1).max(256),
  versionId: z.string().trim().min(1).max(256),
  pages: z.array(z.strictObject({
    file: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,122}\.json$/),
    sha256: digest,
    bytes: z.number().int().positive().max(maxBytes),
  })).min(1).max(maxPages),
});
const progress = z.strictObject({
  schema: z.literal("amc.dataset.page-cursor.v1"),
  request: digest, head: digest.nullable(), next: z.number().int().min(0).max(maxPages - 1),
});
type Cursor = z.infer<typeof progress>;
export type PageImportOptions = Omit<DatasetImportOptions, "format"> & { maxPages?: number; cursor?: string };

function decodeCursor(value: string): Cursor {
  if (value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid dataset page cursor.");
  try {
    return progress.parse(parseDatasetJson(Buffer.from(value, "base64url").toString("utf8")));
  } catch {
    throw new Error("Invalid dataset page cursor.");
  }
}

/** Partial reads have no write side effects. Final publication revalidates all source bytes in one bounded pass. */
export function prepareDatasetPageImport(workspace: string, name: string, manifestBytes: Buffer, opts: PageImportOptions, initialHead?: string | null) {
  const count = opts.maxPages ?? maxPages;
  if (!Number.isInteger(count) || count < 1 || count > maxPages) throw new Error("Page limit must be an integer from 1 to 64.");
  const manifest = capture.parse(parseDatasetJson(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)));
  if (opts.sourceId !== undefined && opts.sourceId !== manifest.datasetId) throw new Error("Source dataset identity mismatch.");
  if (new Set(manifest.pages.map(page => page.file)).size !== manifest.pages.length) throw new Error("Duplicate page filename.");
  if (manifest.pages.reduce((sum, page) => sum + page.bytes, 0) > maxBytes) throw new Error("Dataset page capture exceeds 16 MiB.");
  const sha256 = sha256Hex(manifestBytes);
  const request = sha256Hex(canonicalize([realpathSync(workspace), name, sha256, opts.inputKey ?? null, opts.expectedKey ?? null, !!opts.createOnly]));
  const destination = datasetFile(workspace, name);
  const current = existsSync(destination) ? readDatasetRevision(workspace, name) : null;
  const cursor = opts.cursor === undefined ? null : decodeCursor(opts.cursor);
  if (cursor && (cursor.request !== request || cursor.next >= manifest.pages.length)) throw new Error("Cursor does not match this source, mapping or destination.");
  const expected = cursor ? cursor.head : opts.expectedHead ?? (initialHead === undefined ? current?.revision ?? null : initialHead);
  if (cursor && opts.expectedHead !== undefined && opts.expectedHead !== expected) throw new Error("Cursor destination revision mismatch.");

  // A repeated final request may have succeeded before the client received its result.
  const receipt = Array.isArray(current?.dataset.imports) ? current.dataset.imports.at(-1) : null;
  const samePublication = current?.origin === "import" && current.sourceDigest === sha256
    && receipt?.format === "examples-pages" && receipt.sha256 === sha256
    && receipt.inputKey === (opts.inputKey ?? null) && receipt.expectedKey === (opts.expectedKey ?? null);
  if (opts.createOnly && current && !samePublication) throw new Error("Destination dataset already exists.");
  if (expected !== (current?.revision ?? null) && !samePublication) throw new Error("Destination revision changed. Start a new preview.");

  const next = cursor?.next ?? 0;
  const end = Math.min(manifest.pages.length, next + count);
  const final = end === manifest.pages.length;
  function partial(status: "waiting-for-page" | "more-pages", index: number) {
    const token: Cursor = { schema: "amc.dataset.page-cursor.v1", request, head: expected, next: index };
    return { status, dryRun: !!opts.dryRun, manifestSha256: sha256, pages: manifest.pages.length, nextPage: index + 1,
      cursor: Buffer.from(canonicalize(token)).toString("base64url"), revision: null };
  }

  function consume(read: (index: number) => Buffer | null) {
    const parsed: ParsedDataset = { cases: [], source: { format: "examples-pages", sha256, datasetId: manifest.datasetId,
      versionId: manifest.versionId }, unsupportedFields: [] };
    const receipts: { sha256: string; examples: number }[] = [];
    parsed.source.pages = receipts;
    const fields = new Set<string>();
    const ids = new Set<string>();
    for (let index = final ? 0 : next; index < end; index++) {
      const entry = manifest.pages[index]!;
      const bytes = read(index);
      if (!bytes) return partial("waiting-for-page", index);
      if (bytes.length !== entry.bytes || sha256Hex(bytes) !== entry.sha256) throw new Error(`Dataset page ${index + 1} differs from its pinned bytes.`);
      let page: ParsedDataset;
      try {
        page = parseDatasetImportBytes(entry.file, bytes, { format: "examples", inputKey: opts.inputKey,
          expectedKey: opts.expectedKey, sourceId: manifest.datasetId }, { allowEmpty: true, maxRows: maxRows - ids.size });
      } catch (error) {
        const message = error instanceof SyntaxError || error instanceof TypeError ? "Invalid JSON or text encoding."
          : error instanceof Error ? error.message : "Invalid examples.";
        throw new Error(`Dataset page ${index + 1}: ${message}`);
      }
      if (page.source.versionId !== manifest.versionId) throw new Error(`Source version differs at page ${index + 1}.`);
      if (parsed.source.filteredSplits === undefined) parsed.source.filteredSplits = page.source.filteredSplits;
      else if (canonicalize(parsed.source.filteredSplits) !== canonicalize(page.source.filteredSplits)) throw new Error("Pages have different source split filters.");
      for (const row of page.cases) {
        if (ids.has(row.id)) throw new Error(`Duplicate source ID across pages at page ${index + 1}.`);
        ids.add(row.id);
        parsed.cases.push(row);
      }
      receipts.push({ sha256: entry.sha256, examples: page.cases.length });
      for (const field of page.unsupportedFields) fields.add(field);
    }
    if (!final) return partial("more-pages", end);
    parsed.unsupportedFields = [...fields].sort();
    const result = publishDatasetImport(workspace, name, parsed, { ...opts, expectedHead: expected ?? undefined, createOnly: !!opts.createOnly || expected === null });
    return { status: opts.dryRun ? "preview" as const : "complete" as const, manifestSha256: sha256, ...result };
  }
  return { manifest, first: final ? 0 : next, end, consume };
}

export function importDatasetPages(workspace: string, name: string, manifestPath: string, opts: PageImportOptions = {}) {
  const path = resolve(manifestPath);
  const root = realpathSync(dirname(path));
  const plan = prepareDatasetPageImport(workspace, name, readContained(root, basename(path), 32 * 1024), opts);
  return plan.consume(index => {
    const entry = plan.manifest.pages[index]!;
    return readContainedOrNull(root, entry.file, entry.bytes);
  });
}
