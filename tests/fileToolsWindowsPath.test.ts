import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatchTool } from "../src/tools/builtin/applyPatchTool.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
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
vi.mock("../src/tools/builtin/atomicWrite.js", async (original) => {
  const real = await original<typeof import("../src/tools/builtin/atomicWrite.js")>();
  return { writeFileAtomicSync: (...args: Parameters<typeof real.writeFileAtomicSync>) => { calls.atomic++; real.writeFileAtomicSync(...args); } };
});

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "amc-win-path-"))); calls.atomic = 0; writeFileSync(join(root, "f.txt"), "original\n"); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const source = readFileSync(new URL("../src/tools/builtin/fsWritePrimitives.ts", import.meta.url), "utf8");

describe("the in-process writes are reachable on Windows only", () => {
  it("source: one guarded call, and the absolute-path system calls only inside it", () => {
    const calls = source.split("\n").filter((line) => line.includes("commitInProcess(") && !line.startsWith("function commitInProcess"));
    expect(calls).toEqual(['  if ((pinned?.platform ?? PLATFORM) === "win32") { commitInProcess(execution, ledger, changes); return; }']);
    expect(source).toContain("const PLATFORM: NodeJS.Platform = process.platform;");
    const start = source.indexOf("function commitInProcess");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    const outside = source.slice(0, start) + source.slice(start + body.length);
    for (const call of ["writeFileAtomicSync(", "unlinkSync(", "mkdirSync("]) {
      expect(body).toContain(call);
      expect(outside).not.toContain(call);
    }
  });

  async function runAll(pinned?: PinnedRunOptions) {
    const ledger = new ReadBeforeEditLedger();
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger, ...(pinned === undefined ? {} : { pinned }) })) registry.define(tool);
    registry.define(applyPatchTool({ ledger, ...(pinned === undefined ? {} : { pinned }) }));
    const pipeline = new ToolPipeline({ registry, workspace: root });
    const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "a", arguments: args, requestedMode: "EXECUTE" });
    const outcomes = [await run("fs.read", { path: "f.txt" }), await run("fs.write", { path: "f.txt", content: "w\n" }),
      await run("fs.edit", { path: "f.txt", find: "w", replace: "e" }), await run("fs.write", { path: "n/new.txt", content: "n\n" }),
      await run("apply_patch", { patch: "*** Begin Patch\n*** Update File: f.txt\n@@\n-e\n+p\n*** End Patch" })];
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true, true, true, true]);
    expect(readFileSync(join(root, "f.txt"), "utf8")).toBe("p\n");
  }

  it.each([["this process's platform", undefined], ["linux, injected", { platform: "linux" as const }], ["darwin, injected", { platform: "darwin" as const }]])
  ("%s: every write goes through the helper, never the in-process writer", async (_name, pinned) => {
    // MUTATION: `!== "darwin"` for `=== "win32"` in commitPlanned and the linux case calls the in-process writer.
    if (pinned === undefined && process.platform === "win32") return;
    await runAll(pinned);
    expect(calls.atomic).toBe(0);
  });

  it("win32, injected: the same calls use the in-process writer", async () => {
    await runAll({ platform: "win32" });
    expect(calls.atomic).toBe(4);
  });
});
