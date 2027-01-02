import { fork } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ControlFileLockError, acquireControlFileLock } from "../src/lifecycle/controlFileLock.js";
import { appendReviewedDatasetCase, compareDatasetRevisions, datasetFile, datasetHistory, editDataset, readDatasetRevision, rollbackDataset } from "../src/eval/datasetRevisions.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "amc-revision-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const create = () => editDataset(root, "set", "new", "create", () => {});
const reviewed = { id: "ex1", prompt: "q", expected: "yes", assertion: "exact",
  source: { id: "e", format: "amc.reviewed-trace/v1" }, evidence: { reviewDigest: "review" } };

describe("immutable dataset revisions", () => {
  it("archives a stable first legacy revision with deterministic IDs surviving replacement, removal and rollback", () => {
    const path = datasetFile(root, "set");
    mkdirSync(join(root, ".amc", "datasets"), { recursive: true });
    const original = JSON.stringify({ name: "set", version: 9, cases: [{ id: "kept", prompt: "same" }, { prompt: "same" }] });
    writeFileSync(path, original);
    const legacy = readDatasetRevision(root, "set");
    expect(legacy.origin).toBe("legacy");
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(legacy.dataset.cases.map(c => c.id)).toEqual(["kept", expect.stringMatching(/^[a-f0-9]{64}$/)]);
    const replaced = editDataset(root, "set", "existing", "replace", d => { d.cases[0]!.expected = "new"; }, { expectedHead: legacy.revision });
    const removed = editDataset(root, "set", "existing", "remove", d => { d.cases.splice(1); }, { expectedHead: replaced.revision });
    expect(compareDatasetRevisions(legacy, removed)).toMatchObject({ changed: ["kept"], removed: [legacy.dataset.cases[1]!.id] });
    expect(readDatasetRevision(root, "set", legacy.revision)).toEqual(legacy);
    expect(rollbackDataset(root, "set", legacy.revision, removed.revision)).toMatchObject({ examplesDigest: legacy.examplesDigest, parent: removed.revision, origin: "rollback" });
    expect(datasetHistory(root, "set").map(r => r.origin)).toEqual(["rollback", "remove", "replace", "legacy"]);
  });

  it("publishes one independently reviewed reference, rechecks authorization, and retires the old review after a replacement", () => {
    const base = create();
    let checks = 0;
    const first = appendReviewedDatasetCase(root, "set", base.revision, reviewed, () => { checks++; });
    expect(appendReviewedDatasetCase(root, "set", base.revision, reviewed, () => { checks++; }).revision).toBe(first.revision);
    expect(checks).toBe(2);
    expect(() => appendReviewedDatasetCase(root, "set", base.revision, { ...reviewed, expected: "no" })).toThrow("conflicts");
    expect(() => appendReviewedDatasetCase(root, "set", first.revision, { ...reviewed, id: "ex2" }, () => { throw Error("revoked"); })).toThrow("revoked");
    expect(readDatasetRevision(root, "set").revision).toBe(first.revision);
    const replacement = editDataset(root, "set", "existing", "replace", d => { d.cases[0]!.expected = "no"; });
    expect(replacement.dataset.cases[0]?.evidence).toBeUndefined();
    expect(readDatasetRevision(root, "set", first.revision).dataset.cases[0]?.evidence).toEqual(reviewed.evidence);
  });

  it("refuses an invalid head, unpublished orphan, altered content and a staged write interruption", () => {
    const base = create();
    expect(() => editDataset(root, "set", "existing", "append", d => { d.cases.push(reviewed); throw Error("input interrupted"); })).toThrow("input interrupted");
    expect(datasetHistory(root, "set")).toHaveLength(1);
    expect(() => readDatasetRevision(root, "set", "a".repeat(64))).toThrow("not published");
    expect(() => editDataset(root, "set", "existing", "append", () => {}, { expectedHead: "stale" })).toThrow("conflict");
    const path = datasetFile(root, "set");
    const damaged = JSON.parse(readFileSync(path, "utf8")); damaged.category = "edited"; writeFileSync(path, JSON.stringify(damaged));
    expect(() => readDatasetRevision(root, "set", base.revision)).toThrow("differs");
  });

  it("waits for a live process to finish claiming a dead writer’s lock", () => {
    const token = "00000000-0000-4000-8000-000000000001";
    const queue = join(root, ".dataset-locks");
    mkdirSync(queue);
    const claim = join(queue, token + ".reap-" + process.pid + "-00000000-0000-4000-8000-000000000002.json");
    writeFileSync(claim, JSON.stringify({ pid: 2_147_483_647, token }));
    linkSync(claim, join(root, ".dataset.lock"));
    expect(() => acquireControlFileLock({ root, name: "dataset", timeoutMs: 0 })).toThrow(ControlFileLockError);
  });

  it("serializes competing processes and recovers after a process exits at the prepublication boundary", async () => {
    const base = create();
    const childFile = join(root, "writer.mjs");
    const dep = new URL("../src/eval/datasetRevisions.ts", import.meta.url).href;
    writeFileSync(childFile, `import { editDataset } from ${JSON.stringify(dep)};
      process.send("ready");
      process.on("message", ({root,head,id,crash}) => {
        try { editDataset(root, "set", "existing", "append", d => d.cases.push({id,prompt:id}),
          {expectedHead:head, beforePublish:()=>{if(crash)process.exit(17)}}); process.exit(0); }
        catch (e) { process.exit(e.message.includes("conflict") ? 3 : 7); }
      });`);
    const launch = (id: string, crash = false) => {
      const child = fork(childFile, [], { execArgv: ["--import", import.meta.resolve("tsx")], stdio: ["ignore", "ignore", "inherit", "ipc"] });
      const ready = new Promise<void>((resolve, reject) => { child.once("message", () => resolve()); child.once("error", reject); });
      const result = new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
      return { ready, result, go: () => child.send({ root, head: base.revision, id, crash }) };
    };
    const dead = launch("dead", true); await dead.ready; dead.go(); expect(await dead.result).toBe(17);
    expect(readDatasetRevision(root, "set").revision).toBe(base.revision);
    const a = launch("a"), b = launch("b"); await Promise.all([a.ready, b.ready]); a.go(); b.go();
    expect((await Promise.all([a.result, b.result])).sort()).toEqual([0, 3]);
    expect(datasetHistory(root, "set")).toHaveLength(2);
    expect(readDatasetRevision(root, "set").dataset.cases).toHaveLength(1);
    expect(existsSync(datasetFile(root, "set"))).toBe(true);
  }, 15_000);
});
