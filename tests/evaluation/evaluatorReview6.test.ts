/**
 * HP-36 sixth review, written red before the fix: scoped write and edit read nothing of the target in the parent; a
 * scoped read has an admission limit and refusals keep their code; held search filters like the native search, fails
 * or says incomplete instead of an empty success; scoped output equals unscoped output byte for byte.
 */
import fs, { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000 });
const dist = (rel: string) => new URL(`../../dist/${rel}`, import.meta.url).href;
const { ToolRegistry } = await import(dist("tools/toolRegistry.js")) as typeof import("../../src/tools/toolRegistry.js");
const { ToolPipeline } = await import(dist("tools/toolPipeline.js")) as typeof import("../../src/tools/toolPipeline.js");
const { searchTools } = await import(dist("tools/builtin/searchTools.js")) as typeof import("../../src/tools/builtin/searchTools.js");
const { fsTools } = await import(dist("tools/builtin/fsTools.js")) as typeof import("../../src/tools/builtin/fsTools.js");
const { ReadBeforeEditLedger } = await import(dist("tools/builtin/readBeforeEdit.js")) as typeof import("../../src/tools/builtin/readBeforeEdit.js");
const { runPinnedSearch } = await import(dist("toolhub/toolhubExecutors/pinnedRead.js")) as typeof import("../../src/toolhub/toolhubExecutors/pinnedRead.js");

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); for (const dir of dirs.splice(0)) { try { chmodSync(join(dir, "attempt", "locked"), 0o700); } catch { /* not every case locks a folder */ } rmSync(dir, { recursive: true, force: true }); } });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-review6-"))); dirs.push(root);
  const attempt = join(root, "attempt");
  for (const dir of ["a/b", "dist", "logs", "deep/er/est"]) mkdirSync(join(attempt, dir), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "*.tmp\n");
  writeFileSync(join(attempt, ".gitignore"), "*.log\nlogs/\n");
  writeFileSync(join(attempt, "notes.txt"), "alpha\nbeta needle\ngamma\n");
  writeFileSync(join(attempt, "a", "one.txt"), "needle one\n");
  writeFileSync(join(attempt, "a", "b", "two.md"), "two\nneedle two\nend\n");
  writeFileSync(join(attempt, "skip.log"), "needle in a log\n");
  writeFileSync(join(attempt, "scratch.tmp"), "needle in a tmp\n");
  writeFileSync(join(attempt, "logs", "x.txt"), "needle in logs\n");
  writeFileSync(join(attempt, "dist", "built.txt"), "needle in dist\n");
  writeFileSync(join(attempt, "deep", "er", "est", "z.txt"), Array.from({ length: 30 }, (_, i) => `row ${i} needle`).join("\n"));
  const saved = statSync(attempt, { bigint: true });
  const make = (confined: boolean) => {
    const registry = new ToolRegistry();
    for (const tool of [...fsTools({ ledger: new ReadBeforeEditLedger() }), ...searchTools()]) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: root, ...(confined ? { fileBoundary: { path: attempt, dev: String(saved.dev), ino: String(saved.ino) } } : {}) });
    return (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "eval", arguments: args, requestedMode: "EXECUTE" });
  };
  return { root, attempt, saved, scoped: make(true), native: make(false) };
}

describe("scoped output equals unscoped output (table)", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["fs.read", { path: "attempt/notes.txt" }], ["fs.read", { path: "attempt/notes.txt", maxBytes: 7 }], ["fs.read", { path: "attempt/notes.txt", offset: 2, limit: 1 }],
    ["fs.read", { path: "attempt/deep/er/est/z.txt", offset: 10, limit: 5 }], ["fs.read", { path: "attempt/notes.txt", offset: 9, limit: 1 }],
    ["fs.read", { path: "attempt/deep/er/est/z.txt", maxBytes: 40, offset: 3, limit: 20 }],
    ["glob", { pattern: "**/*.txt", path: "attempt" }], ["glob", { pattern: "**/*", path: "attempt" }], ["glob", { pattern: "a/**", path: "attempt" }],
    ["glob", { pattern: "**/*.txt", path: "attempt", maxResults: 2 }], ["glob", { pattern: "**/*", path: "attempt", includeIgnored: true }], ["glob", { pattern: "*.log", path: "attempt" }],
    ["glob", { pattern: "**/*.md", path: "attempt/a" }],
    ["grep", { pattern: "needle", path: "attempt" }], ["grep", { pattern: "needle", path: "attempt", includeIgnored: true }], ["grep", { pattern: "needle", path: "attempt", mode: "count" }],
    ["grep", { pattern: "absent-word", path: "attempt" }], ["grep", { pattern: "needle", path: "attempt", context: 1 }], ["grep", { pattern: "needle", path: "attempt", maxScannedBytes: 4 }],
    ["grep", { pattern: "needle", path: "attempt", include: "*.md" }], ["grep", { pattern: "needle", path: "attempt/nope" }], ["glob", { pattern: "*", path: "attempt/nope" }]
  ];
  it.each(cases)("%s %j", async (name, args) => {
    const { scoped, native } = fixture();
    const [a, b] = [await scoped(name, args), await native(name, args)];
    expect([a.ok, a.output]).toEqual([b.ok, b.output]);
  });
});

describe("held search refusals are never an empty success (item 3)", () => {
  it("a root whose identity does not match fails; a folder the walk cannot enter makes the result incomplete", async () => {
    const { root, attempt, saved, scoped } = fixture();
    const wrong = { path: attempt, dev: String(saved.dev), ino: String(saved.ino + 1n) };
    const answer = JSON.parse(runPinnedSearch(wrong, { kind: "grep", args: { pattern: "needle", path: "attempt", mode: "content", maxResults: 100, maxBytes: 100000, maxScannedBytes: 1e9, offset: 0, timeoutMs: 5000, includeIgnored: false, multiline: false, context: 0 }, root: wrong, workspace: root, prefix: "attempt" }, 100000, 7000).toString("utf8")) as { ok: boolean };
    expect(answer.ok, "root mismatch").toBe(false);
    mkdirSync(join(attempt, "locked")); writeFileSync(join(attempt, "locked", "hidden.txt"), "needle hidden\n"); chmodSync(join(attempt, "locked"), 0o000);
    const grep = await scoped("grep", { pattern: "needle", path: "attempt" });
    expect(grep.output).not.toContain("hidden.txt");
    expect(grep.output).toMatch(/incomplete/);
  });
});

describe("scoped write and edit read nothing of the target in the parent (item 1)", () => {
  it("an ordinary overwrite and an ordinary edit make zero parent reads of the target", async () => {
    const { attempt, scoped } = fixture();
    expect((await scoped("fs.read", { path: "attempt/notes.txt" })).ok).toBe(true);
    const target = join(attempt, "notes.txt"), realOpen = fs.openSync, realRead = fs.readFileSync;
    let reads = 0;
    vi.spyOn(fs, "openSync").mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => { if (String(path) === target) reads++; return (realOpen as (...a: unknown[]) => number)(path, ...rest); }) as typeof fs.openSync);
    vi.spyOn(fs, "readFileSync").mockImplementation(((path: fs.PathOrFileDescriptor, ...rest: unknown[]) => { if (String(path) === target) reads++; return (realRead as (...a: unknown[]) => unknown)(path, ...rest); }) as typeof fs.readFileSync);
    syncBuiltinESMExports();
    const write = await scoped("fs.write", { path: "attempt/notes.txt", content: "replaced\n" });
    expect(write.ok, write.output).toBe(true);
    const edit = await scoped("fs.edit", { path: "attempt/notes.txt", find: "replaced", replace: "edited" });
    expect(edit.ok, edit.output).toBe(true);
    expect(reads, "parent data reads of the target").toBe(0);
  });
});

describe("byte bound and refusal code (item 2)", () => {
  const sparse = (path: string, bytes: number) => { const fd = openSync(path, "w"); writeSync(fd, "x", bytes - 1); closeSync(fd); };
  it("a scoped read of a file above the admission limit is refused with its code; a refused pre-read keeps its code", async () => {
    const { attempt, scoped } = fixture();
    sparse(join(attempt, "huge.txt"), 70 * 1024 * 1024);
    const read = await scoped("fs.read", { path: "attempt/huge.txt", maxBytes: 16 });
    expect([read.ok, read.output]).toEqual([false, expect.stringContaining("ERR_AMC_FILE_TOO_LARGE")]);
    sparse(join(attempt, "ten.txt"), 10_000_001);
    const edit = await scoped("fs.edit", { path: "attempt/ten.txt", find: "x", replace: "y" });
    expect([edit.ok, edit.output]).toEqual([false, expect.stringContaining("ERR_AMC_FILE_TOO_LARGE")]);
  });
});
