import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPatchTool } from "../src/tools/builtin/applyPatchTool.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { pinnedHook, swapForLink } from "./helpers/pinnedHook.js";

/**
 * The native file tools write through a helper process that holds each folder as its working folder
 * (src/tools/builtin/pinnedWriteHelper.ts). Each test swaps a workspace folder for a link to an outside folder at one
 * point between a check and the system call it guards (a hook script the helper runs there), and shows the outside
 * folder never gains, loses or changes a file, a folder or a mode. A swap before the helper's last check is refused; a
 * swap after it lands the change in the folder that was checked, now under its other name, never outside; the read-back
 * by the planned path then cannot confirm it, so the call ends as an unknown outcome, never as a success.
 */
let workspace: string, outside: string;
const cleanups: Array<() => void> = [];
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-pinned-ws-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-pinned-outside-")));
  // Same names as the workspace files, so a write, removal or folder made by absolute path would show here.
  for (const name of ["f.txt", "d.txt", "new.txt"]) { writeFileSync(join(outside, name), "outside\n"); chmodSync(join(outside, name), 0o644); }
  mkdirSync(join(workspace, "sub"));
  writeFileSync(join(workspace, "sub", "f.txt"), "original\n");
  writeFileSync(join(workspace, "sub", "d.txt"), "doomed\n");
  chmodSync(join(workspace, "sub", "f.txt"), 0o640);
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const dir of [workspace, outside]) rmSync(dir, { recursive: true, force: true });
});

/** Every entry below a folder with its bytes and permission bits. */
function snapshot(dir: string, prefix = ""): Array<[string, string, number]> {
  return readdirSync(dir).sort().flatMap((entry): Array<[string, string, number]> => {
    const status = lstatSync(join(dir, entry));
    const row: [string, string, number] = [`${prefix}${entry}`, status.isFile() ? readFileSync(join(dir, entry), "utf8") : status.isDirectory() ? "folder" : "other", status.mode & 0o7777];
    return status.isDirectory() ? [row, ...snapshot(join(dir, entry), `${prefix}${entry}/`)] : [row];
  });
}

/** Run one call with a swap of `folder` (workspace-relative) armed at the first point matching `at`. */
async function swapAt(at: RegExp, folder: string, call: { tool: string; args: Record<string, unknown> }, reads: readonly string[] = []) {
  // The outside folder is also listed at every last check and commit point, while the call is still running.
  const hook = pinnedHook(at, swapForLink(join(workspace, folder), outside), { at: /:(check|commit)$/, dir: outside });
  cleanups.push(hook.cleanup);
  const ledger = new ReadBeforeEditLedger();
  const registry = new ToolRegistry();
  for (const tool of fsTools({ ledger, pinned: { hook: hook.script } })) registry.define(tool);
  registry.define(applyPatchTool({ ledger, pinned: { hook: hook.script } }));
  const pipeline = new ToolPipeline({ registry, workspace });
  const run = (tool: string, args: Record<string, unknown>) => pipeline.execute({ name: tool, agentId: "a", arguments: args, requestedMode: "EXECUTE" });
  for (const path of reads) expect((await run("fs.read", { path })).ok).toBe(true);
  const before = snapshot(outside);
  const outcome = await run(call.tool, call.args);
  expect(hook.fired()).toMatch(at);
  expect(snapshot(outside)).toEqual(before);
  for (const names of hook.watched()) expect(names).toEqual(before.map(([name]) => name));
  return { outcome, points: hook.points(), real: join(workspace, `${folder}.real`) };
}

const patch = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;
const text = (path: string) => readFileSync(path, "utf8");

describe("fs.write", () => {
  it("create: a swap after the last check lands the new file in the checked folder", async () => {
    // MUTATION: openSync(join(process.cwd(), name), CREATE_NEW) in pinnedDirectory write (create) and outside new.txt changes.
    const { outcome, points, real } = await swapAt(/^0:commit$/, "sub", { tool: "fs.write", args: { path: "sub/new.txt", content: "created\n" } });
    expect(points).toEqual(["0:enter:sub", "0:stage", "0:check", "0:commit"]);
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(text(join(real, "new.txt"))).toBe("created\n");
  });

  it("create: a folder swapped before it is entered is refused", async () => {
    // Without the process.cwd() check in enter(), the folder identity check at commit still refuses this one.
    const { outcome, real } = await swapAt(/^0:enter:sub$/, "sub", { tool: "fs.write", args: { path: "sub/new.txt", content: "created\n" } });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(existsSync(join(real, "new.txt"))).toBe(false);
  });

  it("replace: a swap while staging is refused at the last check, and no temp file is left", async () => {
    // MUTATION: openSync(join(process.cwd(), temporary), ...) for the temp file and outside gains a temp file.
    // MUTATION: the temp name itself absolute (create, rename and cleanup all through the link): the listing at the last
    // check shows the temp file outside, although cleanup removes it before the call returns.
    // MUTATION: drop the folder identity check in checkPlanned and the replace lands in sub.real instead of refusing.
    const { outcome, points, real } = await swapAt(/^0:stage$/, "sub", { tool: "fs.write", args: { path: "sub/f.txt", content: "replaced\n" } }, ["sub/f.txt"]);
    expect(points).toEqual(["0:enter:sub", "0:stage", "0:check"]);
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(snapshot(real)).toEqual([["d.txt", "doomed\n", expect.any(Number)], ["f.txt", "original\n", 0o640]]);
  });

  it("replace: a swap after the last check renames inside the checked folder, keeping the mode", async () => {
    // MUTATION: renameSync(temporary, join(process.cwd(), name)) and outside f.txt changes.
    const { outcome, real } = await swapAt(/^0:commit$/, "sub", { tool: "fs.write", args: { path: "sub/f.txt", content: "replaced\n" } }, ["sub/f.txt"]);
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(text(join(real, "f.txt"))).toBe("replaced\n");
    expect(lstatSync(join(real, "f.txt")).mode & 0o7777).toBe(0o640);
  });

  it("nested folders: a folder swapped between making one folder and the next is refused, nothing is made outside", async () => {
    // MUTATION: mkdirSync(expected) (the absolute path) instead of mkdirSync(name) and outside gains b/.
    const { outcome, points } = await swapAt(/^0:mkdir:b$/, "sub/a", { tool: "fs.write", args: { path: "sub/a/b/new.txt", content: "deep\n" } });
    expect(points).toEqual(["0:enter:sub", "0:mkdir:a", "0:enter:a", "0:mkdir:b", "0:enter:b"]);
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(snapshot(join(workspace, "sub", "a.real"))).toEqual([["b", "folder", expect.any(Number)]]);
  });
});

describe("fs.write, entering", () => {
  it("a folder swapped before it is entered is refused before any folder is made inside it", async () => {
    // MUTATION: drop the process.cwd() check in pinnedDirectory enter() and outside gains x/ (no later check runs first).
    const { outcome, points } = await swapAt(/^0:enter:sub$/, "sub", { tool: "fs.write", args: { path: "sub/x/new.txt", content: "deep\n" } });
    expect(points).toEqual(["0:enter:sub"]);
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(existsSync(join(workspace, "sub.real", "x"))).toBe(false);
  });
});

describe("fs.edit", () => {
  it("a swap while staging is refused", async () => {
    const { outcome, real } = await swapAt(/^0:stage$/, "sub", { tool: "fs.edit", args: { path: "sub/f.txt", find: "original", replace: "edited" } }, ["sub/f.txt"]);
    expect(outcome.ok).toBe(false);
    expect(text(join(real, "f.txt"))).toBe("original\n");
  });

  it("a swap after the last check edits the checked file", async () => {
    const { outcome, real } = await swapAt(/^0:commit$/, "sub", { tool: "fs.edit", args: { path: "sub/f.txt", find: "original", replace: "edited" } }, ["sub/f.txt"]);
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(text(join(real, "f.txt"))).toBe("edited\n");
  });
});

describe("apply_patch", () => {
  it("add: a new folder swapped right after it is made is refused", async () => {
    const { outcome, real } = await swapAt(/^0:enter:x$/, "sub/x", { tool: "apply_patch", args: { patch: patch("*** Add File: sub/x/new.txt\n+hi") } });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(readdirSync(real)).toEqual([]);
  });

  it("add: a swap after the last check creates in the checked folder", async () => {
    const { outcome, real } = await swapAt(/^0:commit$/, "sub", { tool: "apply_patch", args: { patch: patch("*** Add File: sub/new.txt\n+hi") } });
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(text(join(real, "new.txt"))).toBe("hi\n");
  });

  it("update: a swap while staging is refused; nothing is written", async () => {
    const { outcome, real } = await swapAt(/^0:stage$/, "sub", { tool: "apply_patch", args: { patch: patch("*** Update File: sub/f.txt\n@@\n-original\n+patched") } }, ["sub/f.txt"]);
    expect(outcome.ok).toBe(false);
    expect(text(join(real, "f.txt"))).toBe("original\n");
  });

  it("delete: a swap after the last check removes the checked file, never the outside one", async () => {
    // MUTATION: unlinkSync(join(process.cwd(), name)) in pinnedDirectory remove and outside loses d.txt.
    const { outcome, real } = await swapAt(/^0:commit$/, "sub", { tool: "apply_patch", args: { patch: patch("*** Delete File: sub/d.txt") } }, ["sub/d.txt"]);
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(existsSync(join(real, "d.txt"))).toBe(false);
  });

  it("delete: a folder swapped before it is entered is refused", async () => {
    const { outcome, real } = await swapAt(/^0:enter:sub$/, "sub", { tool: "apply_patch", args: { patch: patch("*** Delete File: sub/d.txt") } }, ["sub/d.txt"]);
    expect(outcome.ok).toBe(false);
    expect(text(join(real, "d.txt"))).toBe("doomed\n");
  });

  it("move: the new file is made in the checked destination folder when that folder is swapped", async () => {
    mkdirSync(join(workspace, "dst"));
    const { outcome, real } = await swapAt(/^0:commit$/, "dst", { tool: "apply_patch", args: { patch: patch("*** Update File: sub/f.txt\n*** Move to: dst/f.txt\n@@\n-original\n+moved") } }, ["sub/f.txt"]);
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(text(join(real, "f.txt"))).toBe("moved\n");
    expect(lstatSync(join(real, "f.txt")).mode & 0o7777).toBe(0o640);
    expect(existsSync(join(workspace, "sub", "f.txt"))).toBe(false);
  });

  it("move: the source is removed from the checked source folder when that folder is swapped", async () => {
    const { outcome, points, real } = await swapAt(/^1:commit$/, "sub", { tool: "apply_patch", args: { patch: patch("*** Update File: sub/f.txt\n*** Move to: dst/f.txt\n@@\n-original\n+moved") } }, ["sub/f.txt"]);
    expect(points).toEqual(["0:mkdir:dst", "0:enter:dst", "0:stage", "0:check", "0:commit", "1:enter:sub", "1:check", "1:commit"]);
    // The change landed in the checked folder; the read-back by the planned path (now a link) cannot confirm it.
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading it back does not show that");
    expect(existsSync(join(real, "f.txt"))).toBe(false);
    expect(text(join(workspace, "dst", "f.txt"))).toBe("moved\n");
  });

  it("one helper process makes every change of a patch, in order", async () => {
    mkdirSync(join(workspace, "other"));
    const { outcome, points } = await swapAt(/^2:commit$/, "other", { tool: "apply_patch", args: { patch: patch("*** Add File: sub/n1.txt\n+1\n*** Update File: sub/f.txt\n@@\n-original\n+two\n*** Delete File: sub/d.txt") } }, ["sub/f.txt", "sub/d.txt"]);
    expect(points).toEqual(["0:enter:sub", "0:stage", "0:check", "0:commit", "1:enter:sub", "1:stage", "1:check", "1:commit", "2:enter:sub", "2:check", "2:commit"]);
    expect(outcome.ok).toBe(true);
  });
});
