import { Command } from "commander";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvalDatasetCommands } from "../src/cli-eval-dataset-commands.js";
import { importDatasetPages } from "../src/eval/datasetPageImport.js";
import { datasetHistory, editDataset, readDatasetRevision } from "../src/eval/datasetRevisions.js";
import { sha256Hex } from "../src/utils/hash.js";

let root: string;
let manifest: string;
const options = { inputKey: "question", expectedKey: "answer" };
const previousDirectory = process.cwd();
const previousExit = process.exitCode;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "amc-page-import-")); manifest = join(root, "manifest.json"); });
afterEach(() => { process.chdir(previousDirectory); process.exitCode = previousExit; vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

function response(ids: string[], version = "v3") {
  return { data: { dataset_id: "support", version_id: version, filtered_splits: ["holdout"], examples: ids.map(id => ({
    id, input: { question: "Question " + id }, output: { answer: id === "a" ? 0 : false }, splits: ["holdout"],
    metadata: { excluded: "sensitive-fixture-value" }, source: { span_id: "span-" + id },
  })) } };
}
function capture(pages: unknown[]) {
  const entries = pages.map((page, index) => {
    const file = `page-${index}.json`;
    const bytes = Buffer.from(JSON.stringify(page));
    writeFileSync(join(root, file), bytes);
    return { file, sha256: sha256Hex(bytes), bytes: bytes.length };
  });
  writeFileSync(manifest, JSON.stringify({ schema: "amc.dataset.pages.v1", datasetId: "support", versionId: "v3", pages: entries }));
}
function partialCursor(result: ReturnType<typeof importDatasetPages>): string {
  if (!("cursor" in result)) throw new Error("Expected partial page result");
  return result.cursor;
}
async function cli(args: string[]) {
  process.chdir(root);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const app = new Command().exitOverride();
    registerEvalDatasetCommands(app, () => undefined);
    await app.parseAsync(["node", "amc", "dataset", "import", "gold", "--file", manifest, "--format", "pages", "--input-key", "question", "--expected-key", "answer", ...args]);
    return JSON.parse(String(output.mock.calls[0]?.[0]));
  } finally { output.mockRestore(); }
}

describe("paged dataset migration", () => {
  it("previews through the CLI, resumes without partial publication and replays the final submission exactly once", async () => {
    capture([response(["a"]), response(["b"])]);
    const preview = await cli(["--dry-run", "--create-only"]);
    expect(preview).toMatchObject({ status: "preview", added: 2, revision: null, unsupportedFields: ["metadata"] });
    const start = await cli(["--max-pages", "1", "--create-only"]);
    expect(start).toMatchObject({ status: "more-pages", nextPage: 2, pages: 2, revision: null });
    expect(existsSync(join(root, ".amc"))).toBe(false);
    const completed = await cli(["--cursor", start.cursor, "--create-only"]);
    const repeated = await cli(["--cursor", start.cursor, "--create-only"]);
    expect(repeated).toMatchObject({ status: "complete", added: 0, unchanged: 2, revision: completed.revision, mappedIds: completed.mappedIds });
    expect(completed.mappedIds).toEqual(preview.mappedIds);
    expect(datasetHistory(root, "gold")).toHaveLength(1);
    const snapshot = readDatasetRevision(root, "gold");
    expect(snapshot.dataset.cases.map(row => [row.expected, row.source?.spanId])).toEqual([["0","span-a"],["false","span-b"]]);
    expect(snapshot.dataset.imports).toMatchObject([{ format: "examples-pages", sha256: sha256Hex(readFileSync(manifest)),
      datasetId: "support", versionId: "v3", pages: [0,1].map(i => ({ sha256: sha256Hex(readFileSync(join(root,`page-${i}.json`))), examples: 1 })) }]);
    expect(JSON.stringify(snapshot.dataset)).not.toContain("sensitive-fixture-value");
  });

  it("reports a missing page and resumes at its cursor after the capture is restored", async () => {
    capture([response(["a"]), response(["b"])]);
    const path = join(root, "page-1.json");
    renameSync(path, path + ".offline");
    const waiting = await cli([]);
    expect(waiting).toMatchObject({ status: "waiting-for-page", nextPage: 2, revision: null });
    expect(process.exitCode).toBe(2);
    expect(existsSync(join(root, ".amc"))).toBe(false);
    renameSync(path + ".offline", path);
    expect(await cli(["--cursor", waiting.cursor])).toMatchObject({ status: "complete", added: 2 });
  });

  it("requires the original source, mapping, destination and expected head, including an originally absent destination", () => {
    capture([response(["a"]), response(["b"])]);
    const partial = importDatasetPages(root, "gold", manifest, { ...options, maxPages: 1 });
    const cursor = partialCursor(partial);
    expect(() => importDatasetPages(root, "elsewhere", manifest, { ...options, cursor })).toThrow(/cursor/i);
    expect(() => importDatasetPages(root, "gold", manifest, { ...options, inputKey: "other", cursor })).toThrow(/cursor/i);
    const first = readFileSync(manifest);
    writeFileSync(manifest, Buffer.concat([first, Buffer.from("\n")]));
    expect(() => importDatasetPages(root, "gold", manifest, { ...options, cursor })).toThrow(/cursor/i);
    writeFileSync(manifest, first);
    const destination = editDataset(root, "gold", "new", "create", () => {});
    expect(() => importDatasetPages(root, "gold", manifest, { ...options, cursor })).toThrow(/revision changed/i);
    const second = importDatasetPages(root, "gold", manifest, { ...options, expectedHead: destination.revision, maxPages: 1 });
    editDataset(root, "gold", "existing", "append", d => { d.description = "other editor"; });
    expect(() => importDatasetPages(root, "gold", manifest, { ...options, cursor: partialCursor(second) })).toThrow(/revision changed/i);
    expect(readDatasetRevision(root, "gold").dataset.cases).toHaveLength(0);
  });

  it("checks earlier page bytes again before writing, rejects divergent IDs and mixed source versions or splits", () => {
    capture([response(["a"]), response(["b"])]);
    const token = partialCursor(importDatasetPages(root, "gold", manifest, { ...options, maxPages: 1 }));
    const first = join(root, "page-0.json");
    writeFileSync(first, readFileSync(first,"utf8").replace("Question a","Changed  a"));
    expect(() => importDatasetPages(root, "gold", manifest, { ...options, cursor: token })).toThrow(/pinned bytes/);
    capture([response(["a"]), response(["a"])]);
    expect(() => importDatasetPages(root, "gold", manifest, options)).toThrow(/duplicate source ID/i);
    capture([response(["a"]), response(["b"], "v4")]);
    expect(() => importDatasetPages(root, "gold", manifest, options)).toThrow(/source version/i);
    const other = response(["b"]); other.data.filtered_splits = ["test"];
    capture([response(["a"]), other]);
    expect(() => importDatasetPages(root, "gold", manifest, options)).toThrow(/split filters/);
    expect(existsSync(join(root,".amc"))).toBe(false);
  });

  it("rejects an import collision on the final page without publishing the otherwise valid new case", () => {
    capture([response(["existing"])]);
    const initial = importDatasetPages(root, "gold", manifest, options);
    const altered = response(["existing"]);
    altered.data.examples[0]!.input.question = "Changed";
    capture([response(["new"]), altered]);
    const token = partialCursor(importDatasetPages(root, "gold", manifest, { ...options, maxPages: 1 }));
    expect(() => importDatasetPages(root, "gold", manifest, { ...options, cursor: token })).toThrow(/different content/);
    expect(readDatasetRevision(root, "gold").revision).toBe(initial.revision);
    expect(datasetHistory(root, "gold")).toHaveLength(1);
  });

  it("rejects excess rows before creating a destination and masks invalid JSON payload text", () => {
    capture([response(Array.from({ length: 10_001 }, (_, index) => String(index)))]);
    expect(() => importDatasetPages(root, "gold", manifest, options)).toThrow(/10,000 examples/);
    const invalid = Buffer.from("PRIVATE-SENTINEL");
    writeFileSync(join(root, "page-0.json"), invalid);
    writeFileSync(manifest, JSON.stringify({ schema: "amc.dataset.pages.v1", datasetId: "support", versionId: "v3",
      pages: [{ file: "page-0.json", sha256: sha256Hex(invalid), bytes: invalid.length }] }));
    expect(() => importDatasetPages(root, "gold", manifest, options)).toThrow(/^Dataset page 1: Invalid JSON or text encoding\.$/);
    expect(existsSync(join(root, ".amc"))).toBe(false);
  });

  it("refuses unsafe paths, excess declared bytes and an oversized batch; supports a version with no rows", () => {
    capture([response([])]);
    const m = JSON.parse(readFileSync(manifest,"utf8"));
    writeFileSync(manifest, JSON.stringify({ ...m, pages: [{ ...m.pages[0], file: "../outside.json" }] }));
    expect(() => importDatasetPages(root,"gold",manifest)).toThrow();
    writeFileSync(manifest,JSON.stringify({...m,pages:[{...m.pages[0],bytes:16*1024*1024},{...m.pages[0],file:"p2.json"}]}));
    expect(() => importDatasetPages(root,"gold",manifest)).toThrow(/16 MiB/);
    writeFileSync(manifest,JSON.stringify(m));
    expect(() => importDatasetPages(root,"gold",manifest,{maxPages:65})).toThrow(/page limit/i);
    const page = join(root,"page-0.json");
    renameSync(page,page+".old");symlinkSync(page+".old",page);
    expect(() => importDatasetPages(root,"gold",manifest)).toThrow();
    rmSync(page);renameSync(page+".old",page);
    expect(importDatasetPages(root,"gold",manifest)).toMatchObject({status:"complete",total:0});
  });
});
