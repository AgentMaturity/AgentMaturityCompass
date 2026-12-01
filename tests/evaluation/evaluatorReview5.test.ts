/**
 * HP-36 fifth review, written red before the fix: during an attempt the agent's scoped reads and searches hold the saved
 * attempt folder through the open and the walk; a replacement that is in place only in between is never read.
 */
import { spawn } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000 });
// Grep and glob run in a built worker, so the tool stack loads from dist (as tests/searchTools.test.ts does).
const dist = (rel: string) => new URL(`../../dist/${rel}`, import.meta.url).href;
const { ToolRegistry } = await import(dist("tools/toolRegistry.js")) as typeof import("../../src/tools/toolRegistry.js");
const { ToolPipeline } = await import(dist("tools/toolPipeline.js")) as typeof import("../../src/tools/toolPipeline.js");
const { searchTools } = await import(dist("tools/builtin/searchTools.js")) as typeof import("../../src/tools/builtin/searchTools.js");
const { fsTools } = await import(dist("tools/builtin/fsTools.js")) as typeof import("../../src/tools/builtin/fsTools.js");
const { ReadBeforeEditLedger } = await import(dist("tools/builtin/readBeforeEdit.js")) as typeof import("../../src/tools/builtin/readBeforeEdit.js");

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** A workspace with an attempt folder (marker "mine") and a decoy folder (marker "OUTSIDE") beside it. */
function setup() {
  const root = fs.realpathSync(mkdtempSync(join(tmpdir(), "amc-review5-"))); dirs.push(root);
  const attempt = join(root, "attempt"), decoy = join(root, "decoy"), hold = join(root, "hold");
  for (const dir of [attempt, decoy]) mkdirSync(join(dir, "sub"), { recursive: true });
  writeFileSync(join(attempt, "sub", "a.txt"), "mine\n"); writeFileSync(join(decoy, "sub", "a.txt"), "OUTSIDE\n");
  const saved = statSync(attempt, { bigint: true });
  const registry = new ToolRegistry();
  for (const tool of [...fsTools({ ledger: new ReadBeforeEditLedger() }), ...searchTools()]) registry.define(tool);
  const pipeline = new ToolPipeline({ registry, workspace: root, fileBoundary: { path: attempt, dev: String(saved.dev), ino: String(saved.ino) } });
  const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "eval", arguments: args, requestedMode: "EXECUTE" });
  /** Put the decoy at the attempt path, then the attempt back: a replacement in place only in between. */
  const swapIn = () => { fs.renameSync(attempt, hold); fs.renameSync(decoy, attempt); };
  const swapBack = () => { fs.renameSync(attempt, decoy); fs.renameSync(hold, attempt); };
  return { root, attempt, run, swapIn, swapBack };
}

describe("reads hold the saved folder through the open (deterministic swap)", () => {
  it("a decoy put in place after the identity check and removed before the recheck is never read", async () => {
    const { run, swapIn, swapBack } = setup();
    // The swap lands before the reader's first look at the file and is undone after it closed the file, so every
    // check the read makes by path sees one consistent (decoy) file, and the folder check afterwards sees the original.
    const realLstat = fs.lstatSync, realClose = fs.closeSync;
    let state: "before" | "swapped" | "restored" = "before";
    vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
      if (state === "before" && String(path).endsWith("a.txt")) { state = "swapped"; swapIn(); }
      return (realLstat as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof fs.lstatSync);
    vi.spyOn(fs, "closeSync").mockImplementation(((fd: number) => {
      realClose(fd);
      if (state === "swapped") { state = "restored"; swapBack(); }
    }) as typeof fs.closeSync);
    syncBuiltinESMExports();
    const read = await run("fs.read", { path: "attempt/sub/a.txt" });
    // Pre-fix this returned the decoy's bytes. The held reader enters the saved root by identity, so a decoy at the
    // path is refused or the held original is read; either way nothing from the decoy.
    expect(read.output, "nothing from the decoy").not.toContain("OUTSIDE");
    expect(read.ok ? read.output : "refused", read.output).toMatch(/mine|refused/);
    vi.restoreAllMocks(); syncBuiltinESMExports();
    if ((state as string) === "swapped") swapBack(); // the held read closes nothing in this process, so undo the swap here
    const control = await run("fs.read", { path: "attempt/sub/a.txt" });
    expect([control.ok, control.output.includes("mine")], "an ordinary read still answers").toEqual([true, true]);
  });
});

describe("searches walk inside the held folder (deterministic swap; added after the fix, red by mutation)", () => {
  it("a decoy put at the attempt path after the folder check is never walked", async () => {
    const { attempt, run, swapIn, swapBack } = setup();
    const realNative = fs.realpathSync.native;
    let state = "before", seen = 0;
    vi.spyOn(fs.realpathSync, "native").mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
      const out = (realNative as (...a: unknown[]) => string)(path, ...rest);
      // The second look at the attempt path is the folder check's own, right after it compared the saved identity.
      if (state === "before" && String(path) === attempt && ++seen === 2) { state = "swapped"; swapIn(); }
      return out;
    }) as typeof fs.realpathSync.native);
    let grep;
    try { grep = await run("grep", { pattern: ".", path: "attempt" }); } finally { vi.restoreAllMocks(); if (state === "swapped") swapBack(); }
    expect(grep.output, "nothing from the decoy").not.toContain("OUTSIDE");
    const control = await run("grep", { pattern: "mine", path: "attempt" });
    expect([control.ok, control.output.includes("mine")], control.output).toEqual([true, true]);
  });
});

/** A child that swaps the decoy in and back out as fast as it can, until the stop file appears. */
function swapper(root: string): { stop: () => Promise<void> } {
  const script = `const fs=require("fs"),p=require("path");const r=${JSON.stringify(root)};const a=p.join(r,"attempt"),d=p.join(r,"decoy"),h=p.join(r,"hold"),s=p.join(r,"stop");
while(!fs.existsSync(s)){try{fs.renameSync(a,h);fs.renameSync(d,a);fs.renameSync(a,d);fs.renameSync(h,a);}catch(e){}}`;
  const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
  return { stop: () => new Promise((done) => { writeFileSync(join(root, "stop"), ""); child.once("exit", () => done()); }) };
}

describe("a bounded real race (modelled on the ToolHub write race harness; a regression check, it did not catch the pre-fix code)", () => {
  it("over many reads and searches during constant swapping, nothing from the decoy is ever returned", async () => {
    const { root, attempt, run } = setup();
    const race = swapper(root);
    let outside = 0;
    try {
      for (let i = 0; i < 150; i++) {
        for (const [name, args] of [["fs.read", { path: "attempt/sub/a.txt" }], ["grep", { pattern: ".", path: "attempt" }], ["glob", { pattern: "**/*.txt", path: "attempt" }]] as const) {
          const outcome = await run(name, args);
          if (outcome.output.includes("OUTSIDE")) outside++;
        }
      }
    } finally { await race.stop(); }
    expect(statSync(attempt).isDirectory()).toBe(true);
    expect(outside, "calls that returned the decoy's content").toBe(0);
    // How many calls answered during the race depends on scheduling: on a loaded CI runner the swapper won all 450
    // (npm Publish run 46599054214), each refused, none wrong. So the count is not asserted; a read after the race is.
    const control = await run("fs.read", { path: "attempt/sub/a.txt" });
    expect([control.ok, control.output.includes("mine")], "a read after the race answers from the real folder").toEqual([true, true]);
  });
});
