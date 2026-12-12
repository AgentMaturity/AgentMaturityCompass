import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatchTool } from "../src/tools/builtin/applyPatchTool.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import * as pinnedHelper from "../src/tools/builtin/pinnedWriteHelper.js";
import type { PinnedRunOptions } from "../src/tools/builtin/pinnedWriteHelper.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";

/**
 * The file tools' earlier in-process writes (writeFileAtomicSync / unlinkSync / mkdirSync by absolute path) run on
 * Windows only. Shown two ways: in the source, the only way into them is `platform === "win32"`; and in behaviour, on
 * darwin and linux (read from the process, or injected) the in-process writer is never called, while win32 calls it.
 */
const calls = vi.hoisted(() => ({ atomic: 0 }));
vi.mock("node:fs", async (original) => ({ ...await original<typeof import("node:fs")>() }));
vi.mock("../src/tools/builtin/atomicWrite.js", async (original) => {
  const real = await original<typeof import("../src/tools/builtin/atomicWrite.js")>();
  return { writeFileAtomicSync: (...args: Parameters<typeof real.writeFileAtomicSync>) => { calls.atomic++; real.writeFileAtomicSync(...args); } };
});

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "amc-win-path-"))); calls.atomic = 0; writeFileSync(join(root, "f.txt"), "original\n"); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

const source = readFileSync(new URL("../src/tools/builtin/fsWritePrimitives.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("the in-process writes are reachable on Windows only", () => {
  it("source: one guarded call, and the absolute-path system calls only inside it", () => {
    const calls = source.split("\n").filter((line) => line.includes("commitInProcess(") && !line.startsWith("function commitInProcess"));
    expect(calls).toEqual(['  if ((pinned?.platform ?? PLATFORM) === "win32") { commitInProcess(execution, ledger, changes); return; }']);
    expect(source).toContain("const PLATFORM: NodeJS.Platform = process.platform;");
    const start = source.indexOf("function commitInProcess");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    const outside = source.slice(0, start) + source.slice(start + body.length);
    for (const call of ["writeFileAtomicSync(", "unlinkSync("]) {
      expect(body).toContain(call);
      expect(outside).not.toContain(call);
    }
    // Folders are made by makeFoldersChecked, called only from commitInProcess; mkdirSync appears nowhere else.
    expect(body).toContain("makeFoldersChecked(");
    expect(source.split("makeFoldersChecked(").length - 1).toBe(2);
    expect(source.split("mkdirSync(").length - 1).toBe(1);
    expect(source.slice(source.indexOf("function makeFoldersChecked"), start)).toContain("mkdirSync(current)");
  });

  async function runAll(pinned?: PinnedRunOptions, writesSucceed = true) {
    const ledger = new ReadBeforeEditLedger();
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger, ...(pinned === undefined ? {} : { pinned }) })) registry.define(tool);
    registry.define(applyPatchTool({ ledger, ...(pinned === undefined ? {} : { pinned }) }));
    const pipeline = new ToolPipeline({ registry, workspace: root });
    const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "a", arguments: args, requestedMode: "EXECUTE" });
    const outcomes = [await run("fs.read", { path: "f.txt" }), await run("fs.write", { path: "f.txt", content: "w\n" }),
      await run("fs.edit", { path: "f.txt", find: writesSucceed ? "w" : "original", replace: "e" }),
      await run("fs.write", { path: "n/new.txt", content: "n\n" }),
      await run("apply_patch", { patch: `*** Begin Patch\n*** Update File: f.txt\n@@\n-${writesSucceed ? "e" : "original"}\n+p\n*** End Patch` })];
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, writesSucceed, writesSucceed, writesSucceed, writesSucceed]);
    expect(readFileSync(join(root, "f.txt"), "utf8")).toBe(writesSucceed ? "p\n" : "original\n");
    if (!writesSucceed) expect(readdirSync(root)).toEqual(["f.txt"]);
  }

  it("uses the writer for this process's platform", async () => {
    await runAll();
    expect(calls.atomic).toBe(process.platform === "win32" ? 4 : 0);
  });

  it.each(["linux", "darwin"] as const)
  ("%s, injected: every write goes through the helper, never the in-process writer", async (platform) => {
    // MUTATION: `!== "darwin"` for `=== "win32"` in commitPlanned and the linux case calls the in-process writer.
    const helper = vi.spyOn(pinnedHelper, "runPinnedHelper");
    await runAll({ platform }, process.platform !== "win32");
    expect(helper.mock.calls.filter(([job]) => job.ops[0]?.kind === "write")).toHaveLength(4);
    expect(calls.atomic).toBe(0);
  });

  it("win32, injected: the same calls use the in-process writer", async () => {
    await runAll({ platform: "win32" });
    expect(calls.atomic).toBe(4);
  });

  it("win32, injected: a link swapped in before a folder is made is refused, and nothing is made outside", async () => {
    // MUTATION: drop the location check in makeFoldersChecked and outside gains x/ before the write is refused.
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-win-path-outside-")));
    mkdirSync(join(root, "sub"));
    // The swap lands right after sub/ was seen as a real folder, when the next missing folder (sub/x) is looked at.
    const lstat = fs.lstatSync;
    let armed = true;
    vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (armed && String(path) === join(root, "sub", "x")) { armed = false; renameSync(join(root, "sub"), join(root, "sub.real")); symlinkSync(outside, join(root, "sub"), "junction"); }
      return lstat(path, options);
    }) as typeof fs.lstatSync);
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger: new ReadBeforeEditLedger(), pinned: { platform: "win32" } })) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: root });
    try {
      const outcome = await pipeline.execute({ name: "fs.write", agentId: "a", arguments: { path: "sub/x/new.txt", content: "n\n" }, requestedMode: "EXECUTE" });
      expect(armed).toBe(false);
      expect(outcome.ok).toBe(false);
      expect(outcome.output).toMatch(/escapes the workspace|changed location/);
      expect(readdirSync(outside)).toEqual([]);
      expect(readdirSync(join(root, "sub.real"))).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });
});
