/**
 * HP-36 fifth review, security follow-up, written red before the fix: a confined read is bounded at the source. A large
 * file the agent wrote never costs the host more than the native read does, and a small or large prefix read returns
 * exactly what the native path returns.
 */
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000 });
const dist = (rel: string) => new URL(`../../dist/${rel}`, import.meta.url).href;
const { ToolRegistry } = await import(dist("tools/toolRegistry.js")) as typeof import("../../src/tools/toolRegistry.js");
const { ToolPipeline } = await import(dist("tools/toolPipeline.js")) as typeof import("../../src/tools/toolPipeline.js");
const { fsTools } = await import(dist("tools/builtin/fsTools.js")) as typeof import("../../src/tools/builtin/fsTools.js");
const { ReadBeforeEditLedger } = await import(dist("tools/builtin/readBeforeEdit.js")) as typeof import("../../src/tools/builtin/readBeforeEdit.js");

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function pipelines() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-review5-bounds-"))); dirs.push(root);
  const attempt = join(root, "attempt");
  mkdirSync(attempt);
  const saved = statSync(attempt, { bigint: true });
  const make = (confined: boolean) => {
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger: new ReadBeforeEditLedger() })) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: root, ...(confined ? { fileBoundary: { path: attempt, dev: String(saved.dev), ino: String(saved.ino) } } : {}) });
    return (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "eval", arguments: args, requestedMode: "EXECUTE" });
  };
  return { attempt, confined: make(true), native: make(false) };
}

describe("confined reads are bounded at the source", () => {
  it("a 200 MiB sparse file: a prefix read matches the native read within a time bound; a write or edit refuses to read it whole", async () => {
    const { attempt, confined, native } = pipelines();
    const big = join(attempt, "big.txt");
    const fd = openSync(big, "w");
    writeSync(fd, "first line\nsecond line\n");
    writeSync(fd, "tail\n", 200 * 1024 * 1024);
    closeSync(fd);
    // HP-36 sixth review: a confined read admits at most 64 MiB (the whole-file digest needs every byte), so this file
    // is refused with its code; below the limit, a prefix read matches the native read (a 20 MiB file here).
    const started = Date.now();
    const read = await confined("fs.read", { path: "attempt/big.txt", maxBytes: 4096 });
    expect(Date.now() - started, "refused without reading the file").toBeLessThan(20_000);
    expect([read.ok, read.output]).toEqual([false, expect.stringContaining("ERR_AMC_FILE_TOO_LARGE")]);
    const mid = join(attempt, "mid.txt"), fdMid = openSync(mid, "w");
    writeSync(fdMid, "first line\n"); writeSync(fdMid, "tail\n", 20 * 1024 * 1024); closeSync(fdMid);
    expect((await confined("fs.read", { path: "attempt/mid.txt", maxBytes: 4096 })).output).toBe((await native("fs.read", { path: "attempt/mid.txt", maxBytes: 4096 })).output);
    const edit = await confined("fs.edit", { path: "attempt/big.txt", find: "first", replace: "1st" });
    expect([edit.ok, edit.output], "refused before reading the whole file").toEqual([false, expect.stringContaining("larger than")]);
  });

  it("an ordinary file reads byte for byte as on the native path: whole, truncated, and as a line range", async () => {
    const { attempt, confined, native } = pipelines();
    writeFileSync(join(attempt, "small.txt"), Array.from({ length: 40 }, (_, i) => `line ${i + 1} é`).join("\n"));
    for (const args of [{}, { maxBytes: 50 }, { offset: 3, limit: 5 }, { offset: 10, limit: 2, maxBytes: 12 }]) {
      const [a, b] = [await confined("fs.read", { path: "attempt/small.txt", ...args }), await native("fs.read", { path: "attempt/small.txt", ...args })];
      expect([a.ok, a.output], JSON.stringify(args)).toEqual([b.ok, b.output]);
    }
  });
});
