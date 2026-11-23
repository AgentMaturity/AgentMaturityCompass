import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FileCheckpoint } from "../src/tools/builtin/fileCheckpoint.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { sha256Hex } from "../src/utils/hash.js";
import { pinnedHook, swapForLink } from "./helpers/pinnedHook.js";

/**
 * The writes happen in the file tools' helper process (src/tools/builtin/pinnedWriteHelper.ts), so the races below are
 * made there, by a hook script the helper runs between a check and the system call it guards, not by spies on node:fs
 * in this process (which the helper's system calls never pass through).
 */
const directories: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** `race` gets the workspace and names the hook point and the action the helper's hook runs there. */
function fixture(race?: (workspace: string) => { at: RegExp; action: string }, checkpoint?: FileCheckpoint) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-fs-write-race-")));
  directories.push(workspace);
  const planned = race?.(workspace);
  const hook = planned === undefined ? undefined : pinnedHook(planned.at, planned.action);
  if (hook !== undefined) cleanups.push(hook.cleanup);
  const registry = new ToolRegistry();
  const ledger = new ReadBeforeEditLedger();
  for (const tool of fsTools({ ledger, ...(checkpoint === undefined ? {} : { checkpoint }), ...(hook === undefined ? {} : { pinned: { hook: hook.script } }) })) registry.define(tool);
  const pipeline = new ToolPipeline({ registry, workspace });
  return { workspace, ledger, hook, path: join(workspace, "file.txt"),
    run: (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "alice", arguments: args, requestedMode: "EXECUTE" }) };
}

const outsideFolder = (): string => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-fs-write-outside-")));
  directories.push(outside);
  return outside;
};

describe("filesystem commit freshness", () => {
  it("checks a supplied write snapshot against the agent observation", () => {
    const f = fixture();
    writeFileSync(f.path, "observed");
    f.ledger.recordRead("alice", f.path, Buffer.from("observed"));
    expect(f.ledger.mayWrite("alice", f.path, sha256Hex("unobserved"))).toMatchObject({ ok: false });
    expect(readFileSync(f.path, "utf8")).toBe("observed");
  });

  it.each(["fs.write", "fs.edit"])("%s binds authorization to the exact planning snapshot", async name => {
    class SnapshotRaceLedger extends ReadBeforeEditLedger {
      override mayEdit(agent: string, path: string, snapshotDigest?: string) {
        writeFileSync(path, "observed\n");
        const verdict = super.mayEdit(agent, path, snapshotDigest);
        writeFileSync(path, "unobserved\n");
        return verdict;
      }
    }
    const f = fixture();
    const ledger = new SnapshotRaceLedger();
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger })) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: f.workspace });
    writeFileSync(f.path, "observed\n");
    ledger.recordRead("alice", f.path, Buffer.from("observed\n"));
    writeFileSync(f.path, "unobserved\n");
    const args = name === "fs.write" ? { content: "replacement\n" } : { find: "unobserved", replace: "replacement" };
    const outcome = await pipeline.execute({ name, agentId: "alice", arguments: { path: "file.txt", ...args }, requestedMode: "EXECUTE" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed since you read");
    expect(readFileSync(f.path, "utf8")).toBe("unobserved\n");
  });

  it.each(["fs.write", "fs.edit"])("%s refuses a change made while the replacement is staged", async name => {
    const f = fixture((workspace) => ({ at: /^0:stage$/, action: `fs.writeFileSync(${JSON.stringify(join(workspace, "file.txt"))}, "competing write\\n");` }));
    writeFileSync(f.path, "original\n");
    await f.run("fs.read", { path: "file.txt" });
    const args = name === "fs.write" ? { content: "replacement\n" } : { find: "original", replace: "replacement" };
    const outcome = await f.run(name, { path: "file.txt", ...args });
    expect(f.hook!.fired()).toBe("0:stage");
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toMatch(/changed.*read.*again/);
    expect(readFileSync(f.path, "utf8")).toBe("competing write\n");
    expect(f.ledger.mayEdit("alice", f.path).ok, "a refused write must not refresh the observation").toBe(false);
    expect(readdirSync(f.workspace).filter(name => name.startsWith(".amc-tmp-"))).toEqual([]);
  });

  it("rechecks the read observation at commit, after planning, even when file bytes stay unchanged", async () => {
    // The observation is dropped between planning and commit (the checkpoint runs there); the commit check must see it.
    let ledger: ReadBeforeEditLedger | null = null;
    const f = fixture(undefined, () => ledger?.forget("alice"));
    ledger = f.ledger;
    writeFileSync(f.path, "original\n");
    await f.run("fs.read", { path: "file.txt" });
    const outcome = await f.run("fs.edit", { path: "file.txt", find: "original", replace: "replacement" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("reading");
    expect(readFileSync(f.path, "utf8")).toBe("original\n");
  });

  it("refuses a file created between the absence check and exclusive open", async () => {
    const f = fixture((workspace) => ({ at: /^0:commit$/, action: `fs.writeFileSync(${JSON.stringify(join(workspace, "file.txt"))}, "created by another writer\\n");` }));
    const outcome = await f.run("fs.write", { path: "file.txt", content: "must not overwrite\n" });
    expect(f.hook!.fired()).toBe("0:commit");
    expect(outcome.ok).toBe(false);
    expect(readFileSync(f.path, "utf8")).toBe("created by another writer\n");
    expect(f.ledger.hasObserved("alice", f.path)).toBe(false);
    expect(readdirSync(f.workspace)).toEqual(["file.txt"]);
  });

  it("refuses to enter a new parent folder swapped for a link right after it was made", async () => {
    const outside = outsideFolder();
    const f = fixture((workspace) => ({ at: /^0:enter:sub$/, action: swapForLink(join(workspace, "sub"), outside) }));
    const outcome = await f.run("fs.write", { path: "sub/file.txt", content: "must stay inside" });
    expect(f.hook!.points()).toEqual(["0:mkdir:sub", "0:enter:sub"]);
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(join(f.workspace, "sub.real"))).toEqual([]);
  });

  it("refuses a workspace directory redirected outside while staging", async () => {
    const outside = outsideFolder();
    const f = fixture((workspace) => ({ at: /^0:stage$/, action: swapForLink(join(workspace, "sub"), outside) }));
    mkdirSync(join(f.workspace, "sub"));
    const target = join(f.workspace, "sub", "file.txt");
    writeFileSync(target, "original\n");
    writeFileSync(join(outside, "file.txt"), "original\n");
    await f.run("fs.read", { path: "sub/file.txt" });
    const outcome = await f.run("fs.edit", { path: "sub/file.txt", find: "original", replace: "replacement" });
    expect(f.hook!.fired()).toBe("0:stage");
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("changed location");
    expect(readdirSync(outside)).toEqual(["file.txt"]);
    expect(readFileSync(join(outside, "file.txt"), "utf8")).toBe("original\n");
    expect(readdirSync(join(f.workspace, "sub.real"))).toEqual(["file.txt"]);
    expect(readFileSync(join(f.workspace, "sub.real", "file.txt"), "utf8")).toBe("original\n");
  });
});
