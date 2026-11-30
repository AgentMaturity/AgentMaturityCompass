import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";

/**
 * fs.edit details the result reports: a find with no replace deletes the text, and a replacement's line endings are
 * written as the file's own (CRLF or CR), and the result says which.
 */
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function edit(before: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string; after: string }> {
  const workspace = mkdtempSync(join(tmpdir(), "amc-fsedit-edges-"));
  dirs.push(workspace);
  const registry = new ToolRegistry();
  for (const tool of fsTools({ ledger: new ReadBeforeEditLedger() })) registry.define(tool);
  const pipeline = new ToolPipeline({ registry, workspace });
  const run = (name: string, callArgs: Record<string, unknown>) => pipeline.execute({ name, agentId: "alice", arguments: callArgs, requestedMode: "EXECUTE" });
  writeFileSync(join(workspace, "f.txt"), before);
  expect((await run("fs.read", { path: "f.txt" })).ok).toBe(true);
  const outcome = await run("fs.edit", { path: "f.txt", ...args });
  return { ok: outcome.ok, output: outcome.output, after: readFileSync(join(workspace, "f.txt"), "utf8") };
}

describe("fs.edit", () => {
  it("refuses a find without a replace instead of deleting the text", async () => {
    const result = await edit("keep DROP keep", { find: " DROP" });
    expect(result.ok).toBe(false);
    expect(result.output).toContain("pass either find and replace (with optional replaceAll) or edits, not both");
    expect(result.after).toBe("keep DROP keep");
  });

  it.each([
    ["CRLF", "one\r\ntwo\r\nthree\r\n", "one\ntwo", "1\r2", "1\r\n2\r\nthree\r\n"],
    ["CR", "one\rtwo\rthree\r", "one\ntwo", "1\r\n2", "1\r2\rthree\r"],
    ["LF", "one\ntwo\nthree\n", "one\r\ntwo", "1\r\n2", "1\n2\nthree\n"]
  ])("writes a replacement's line endings as a %s file's own, and says so", async (name, before, find, replace, after) => {
    const result = await edit(before, { find, replace });
    expect(result.after).toBe(after);
    expect(result.output).toContain(`your replacement's line endings were written as the file's (${name})`);
  });
});
