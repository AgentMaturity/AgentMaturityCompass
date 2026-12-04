import { Command } from "commander";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvalDatasetCommands } from "../src/cli-eval-dataset-commands.js";
import { importDataset, parseDatasetImport } from "../src/eval/datasetInterchange.js";
import { datasetHistory, readDatasetRevision } from "../src/eval/datasetRevisions.js";

const cwd = process.cwd();
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "amc-interchange-")); process.chdir(root); });
afterEach(() => { process.chdir(cwd); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });
const fixture = (name: string, value: string) => { const p = join(root, name); writeFileSync(p, value); return p; };
const row = { id: "ex", input: { q: "Q" }, output: { value: { b: false, a: 0 } }, splits: ["train"], metadata: { secret: "private-sentinel" } };
const source = (rows: unknown[]) => JSON.stringify({ data: { dataset_id: "source-A", version_id: "v1", filtered_splits: ["train", "test"], examples: rows } });
async function cli(args: string[]) {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation(s => lines.push(String(s)));
  try {
    const p = new Command().exitOverride(); registerEvalDatasetCommands(p, () => undefined);
    await p.parseAsync(["node", "amc", "dataset", ...args]);
    return lines.join("\n");
  } finally { log.mockRestore(); }
}

describe("dataset interchange and CLI", () => {
  it("previews and imports a saved structured reference; retries make no writes and never store opaque metadata", async () => {
    const f = fixture("examples.json", source([row]));
    const args = ["import", "gold", "--file", f, "--format", "examples", "--input-key", "q", "--expected-key", "value", "--json"];
    const preview = JSON.parse(await cli([...args, "--dry-run"]));
    expect(preview).toMatchObject({ dryRun: true, added: 1, revision: null, unsupportedFields: ["metadata"] });
    expect(existsSync(join(root, ".amc"))).toBe(false);
    const result = JSON.parse(await cli(args));
    expect(result.mappedIds).toEqual(preview.mappedIds);
    expect(JSON.parse(await cli([...args, "--if-revision", "stale"]))).toMatchObject({ added: 0, unchanged: 1, revision: result.revision });
    const current = readDatasetRevision(root, "gold");
    expect(current.dataset.cases[0]).toMatchObject({ expected: '{"a":0,"b":false}', assertion: "json-equal", splits: ["train"],
      source: { id: "ex", datasetId: "source-A", versionId: "v1" } });
    expect(JSON.stringify(current)).not.toContain("private-sentinel");
    expect(datasetHistory(root, "gold")).toHaveLength(1);
  });

  it("retains first-seen provenance when a new source revision adds examples", () => {
    const file = fixture("examples.json", source([row]));
    const first = importDataset(root, "gold", file, {format: "examples"});
    const next = fixture("new.json", source([row, {...row, id: "new"}]).replace('"version_id":"v1"', '"version_id":"v2"'));
    const second = importDataset(root, "gold", next, {format: "examples"});
    expect(second).toMatchObject({added: 1, unchanged: 1});
    const snapshot = readDatasetRevision(root, "gold");
    expect(snapshot.dataset.cases.map(c => c.source?.versionId)).toEqual(["v1","v2"]);
    expect(snapshot.dataset.imports).toMatchObject([{sha256: first.source.sha256}, {versionId:"v2", sha256: second.source.sha256,
      exampleIds: snapshot.dataset.cases.map(c => c.id)}]);
  });

  it("refuses vacuous contains references in CSV, add-case and legacy files while exact empty requires empty output", async () => {
    importDataset(root, "csv", fixture("empty.csv", "prompt,expected\nquestion,\n"));
    await cli(["create", "manual"]);
    await cli(["add-case", "manual", "--prompt", "q", "--expected", ""]);
    await cli(["add-case", "manual", "--prompt", "exact", "--expected", "", "--assertion", "exact"]);
    await cli(["add-case", "manual", "--prompt", "unknown", "--expected", "answer", "--assertion", "custom"]);
    mkdirSync(join(root, ".amc", "datasets"), { recursive: true });
    writeFileSync(join(root, ".amc", "datasets", "old.json"), JSON.stringify({name:"old", cases:[{id:"c",prompt:"q",assertion:"contains",expected:""}]}));
    vi.spyOn(globalThis,"fetch").mockImplementation(async () => new Response(JSON.stringify({choices:[{message:{content:""}}]})));
    for (const name of ["csv", "manual", "old"]) {
      const value = JSON.parse(await cli(["run", name, "--json"]));
      expect(value.results[0]).toMatchObject({pass:false, reason:"Empty contains reference"});
      if (name === "manual") expect(value.results.map((r: {pass:boolean}) => r.pass)).toEqual([false,true,false]);
    }
  });

  it("round trips historical portable examples and grades the pinned reference after a live change", async () => {
    const f = fixture("examples.json", source([row]));
    const start = importDataset(root, "gold", f, { format: "examples", inputKey: "q", expectedKey: "value" });
    const head = start.revision!, id = start.mappedIds[0]!.exampleId;
    const next = JSON.parse(await cli(["replace-case", "gold", id, "--if-revision", head, "--expected", "false"]));
    const out = join(root, "portable.json");
    await cli(["export", "gold", "--revision", head, "--out", out]);
    const imported = importDataset(root, "copy", out, { format: "portable" });
    expect(imported.total).toBe(1);
    expect(readDatasetRevision(root, "copy").dataset.cases).toEqual(readDatasetRevision(root, "gold", head).dataset.cases);
    expect(JSON.parse(await cli(["compare", "gold", head, next.revision])).changed).toEqual([id]);
    expect(JSON.parse(await cli(["pin", "gold", "--revision", head])).revision).toBe(head);
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"b":false,"a":0}' } }] })));
    expect(JSON.parse(await cli(["run", "gold", "--revision", head, "--json"]))).toMatchObject({ passed: 1, revision: head });
    expect(JSON.parse(await cli(["run", "gold", "--json"]))).toMatchObject({ failed: 1, revision: next.revision });
    expect(mock).toHaveBeenCalledTimes(2);
    const removed = JSON.parse(await cli(["remove-case", "gold", id, "--if-revision", next.revision]));
    expect(JSON.parse(await cli(["rollback", "gold", head, "--if-revision", removed.revision])).dataset.cases).toHaveLength(1);
  });

  it("handles quoted CSV and preserves the difference between falsy references, missing references and negative-only cases", async () => {
    const f = fixture("cases.csv", 'prompt,expected\r\n"read,\r\nagain","say ""yes"""\r\n');
    importDataset(root, "csv", f);
    expect(readDatasetRevision(root, "csv").dataset.cases[0]).toMatchObject({ prompt: "read,\r\nagain", expected: 'say "yes"' });
    const data = [{ prompt: "a", expected: 0 }, { prompt: "b", expected: false }, { prompt: "c", expected: "", assertion: "exact" },
      { prompt: "d" }, { prompt: "e", notExpected: "bad" }];
    importDataset(root, "types", fixture("types.jsonl", data.map(x => JSON.stringify(x)).join("\n")));
    const answers = ["0", "false", "", "", "good"];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: answers.shift() } }] })));
    const results = JSON.parse(await cli(["run", "types", "--json"]));
    expect(results.results.map((r: { pass: boolean }) => r.pass)).toEqual([true, true, true, false, true]);
  });

  it("rejects malformed, duplicated or oversized input before publishing, and refuses divergent content with the same source ID", () => {
    const ok = fixture("good.json", source([row]));
    importDataset(root, "gold", ok, { format: "examples" });
    const file = join(root, ".amc", "datasets", "gold.json"), bytes = readFileSync(file);
    const linked = join(root, "linked.json"); symlinkSync(ok, linked);
    const huge = fixture("large.json", ""); truncateSync(huge, 16 * 1024 * 1024 + 1);
    for (const input of [linked, huge, fixture("dup.json", source([row, row])),
      fixture("bad.json", source([row]).replace('"a":0', '"a":0,"\\u0061":1')),
      fixture("num.json", source([row]).replace('"a":0', '"a":9007199254740993')),
      fixture("changed.json", source([{ ...row, input: { q: "changed" } }]))]) {
      expect(() => importDataset(root, "gold", input, { format: "examples" })).toThrow();
      expect(readFileSync(file)).toEqual(bytes);
    }
    expect(() => parseDatasetImport(fixture("bad.csv", '"never closed,x'))).toThrow("Unclosed");
    expect(() => importDataset(root, "../other", ok, { format: "examples" })).toThrow("single filename");
  });
});
