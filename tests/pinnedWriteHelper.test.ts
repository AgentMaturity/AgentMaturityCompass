import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPatchTool } from "../src/tools/builtin/applyPatchTool.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { encodePinnedJob, parsePinnedJob, runPinnedHelper, runPinnedJob, type PinnedJob, type PinnedLine, type PinnedOp, type PinnedRunOptions } from "../src/tools/builtin/pinnedWriteHelper.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { effectVerdict } from "../src/tools/toolOutcomes.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { pinnedHook } from "./helpers/pinnedHook.js";
import { openActionJournal, type ActionJournal } from "../src/actions/actionJournal.js";
import { initWorkspace } from "../src/workspace.js";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The write helper itself: its job function in this process, the parent's reading of the child, and child failures. */
let root: string, outside: string;
const originalCwd = process.cwd();
const cleanups: Array<() => void> = [];
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-helper-ws-")));
  outside = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-helper-outside-")));
  writeFileSync(join(outside, "f.txt"), "outside\n");
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "sub", "f.txt"), "original\n");
  chmodSync(join(root, "sub", "f.txt"), 0o640);
});
afterEach(() => {
  process.chdir(originalCwd);
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const dir of [root, outside]) rmSync(dir, { recursive: true, force: true });
});

const JOB_ID = "00000000-0000-4000-8000-000000000000";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const job = (ops: PinnedOp[], at = root): PinnedJob => {
  const id = statSync(at, { bigint: true });
  return { id: JOB_ID, root: { path: at, dev: String(id.dev), ino: String(id.ino) }, ops };
};
const write = (folders: string[], name: string, data: string, expect: string | null, extra: Partial<PinnedOp> = {}): PinnedOp =>
  ({ kind: "write", folders, name, folder: join(root, ...folders), makeFolders: false, expect, data: Buffer.from(data), ...extra });
const remove = (folders: string[], name: string, expect: string): PinnedOp => ({ kind: "remove", folders, name, folder: join(root, ...folders), makeFolders: false, expect });

/** Run a job in this process (as the child would, from the root), restoring the working folder after. */
function inProcess(j: PinnedJob, hook?: (point: string) => void): PinnedLine[] {
  const lines: PinnedLine[] = [];
  process.chdir(j.root.path);
  try { runPinnedJob(j, (line) => lines.push(line), hook); } finally { process.chdir(originalCwd); }
  return lines;
}

describe("runPinnedJob, in this process", () => {
  it("creates, replaces keeping the mode, and removes, one done line each, then ok", () => {
    writeFileSync(join(root, "sub", "d.txt"), "doomed\n");
    const lines = inProcess(job([write(["sub"], "new.txt", "new\n", null), write(["sub"], "f.txt", "replaced\n", sha("original\n")), remove(["sub"], "d.txt", sha("doomed\n"))]));
    expect(lines).toEqual([{ done: 0 }, { done: 1 }, { done: 2 }, { ok: true, id: JOB_ID }]);
    expect(readFileSync(join(root, "sub", "new.txt"), "utf8")).toBe("new\n");
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("replaced\n");
    expect(statSync(join(root, "sub", "f.txt")).mode & 0o7777).toBe(0o640);
    expect(existsSync(join(root, "sub", "d.txt"))).toBe(false);
  });

  it("makes missing folders one at a time and gives a created file the mode asked for", () => {
    const lines = inProcess(job([write(["a", "b"], "n.txt", "deep\n", null, { makeFolders: true, mode: 0o600, folder: join(root, "a", "b") })]));
    expect(lines).toEqual([{ done: 0 }, { ok: true, id: JOB_ID }]);
    expect(statSync(join(root, "a", "b", "n.txt")).mode & 0o7777).toBe(0o600);
  });

  it("refuses when it did not start in the root the parent checked", () => {
    const other = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-helper-other-")));
    cleanups.push(() => rmSync(other, { recursive: true, force: true }));
    const j = job([write(["sub"], "n.txt", "x", null)]);
    const lines: PinnedLine[] = [];
    process.chdir(other);
    try { runPinnedJob(j, (line) => lines.push(line)); } finally { process.chdir(originalCwd); }
    expect(lines).toEqual([{ ok: false, at: 0, code: "moved", id: JOB_ID }]);
    expect(existsSync(join(root, "sub", "n.txt"))).toBe(false);
  });

  it("stops at the first change that cannot land, after the ones before it landed", () => {
    const lines = inProcess(job([write(["sub"], "n.txt", "x", null), write(["sub"], "f.txt", "y", sha("not what is there"))]));
    expect(lines).toEqual([{ done: 0 }, { ok: false, at: 1, code: "changed", id: JOB_ID }]);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
  });

  it("names a file that appeared, a folder where a file was planned, a missing folder and a file it may not write", () => {
    expect(inProcess(job([write(["sub"], "f.txt", "x", null)]))).toEqual([{ ok: false, at: 0, code: "changed", id: JOB_ID }]);
    mkdirSync(join(root, "sub", "dir"));
    expect(inProcess(job([write(["sub"], "dir", "x", sha("x"))]))).toEqual([{ ok: false, at: 0, code: "not-regular", id: JOB_ID }]);
    expect(inProcess(job([write(["gone"], "n.txt", "x", null, { folder: join(root, "gone") })]))).toEqual([{ ok: false, at: 0, code: "moved", id: JOB_ID }]);
    chmodSync(join(root, "sub", "f.txt"), 0o444);
    expect(inProcess(job([write(["sub"], "f.txt", "x", sha("original\n"))]))).toEqual([{ ok: false, at: 0, code: "system", errno: "EACCES", id: JOB_ID }]);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
  });

  it("refuses at the last check when the folder held is no longer the folder at the planned place", () => {
    const lines = inProcess(job([write(["sub"], "f.txt", "x", sha("original\n"))]), (point) => {
      if (point === "0:stage") { renameSync(join(root, "sub"), join(root, "sub.real")); symlinkSync(outside, join(root, "sub")); }
    });
    expect(lines).toEqual([{ ok: false, at: 0, code: "moved", id: JOB_ID }]);
    expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("outside\n");
    expect(readdirSync(join(root, "sub.real"))).toEqual(["f.txt"]);
  });

  it("a swap after the last check acts in the folder held, never outside", () => {
    const lines = inProcess(job([remove(["sub"], "f.txt", sha("original\n"))]), (point) => {
      if (point === "0:commit") { renameSync(join(root, "sub"), join(root, "sub.real")); symlinkSync(outside, join(root, "sub")); }
    });
    expect(lines).toEqual([{ done: 0 }, { ok: true, id: JOB_ID }]);
    expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("outside\n");
    expect(readdirSync(join(root, "sub.real"))).toEqual([]);
  });

  it("an error from an unexpected place in the system call is reported by its errno code only", () => {
    const lines = inProcess(job([write(["sub"], "f.txt", "x", sha("original\n"))]), (point) => {
      if (point === "0:stage") throw Object.assign(new Error("/private/secret/path"), { code: "EIO" });
    });
    expect(lines).toEqual([{ ok: false, at: 0, code: "system", errno: "EIO", id: JOB_ID }]);
    expect(JSON.stringify(lines)).not.toContain("secret");
  });
});

describe("parsePinnedJob", () => {
  const good = () => job([write(["sub"], "f.txt", "x", sha("original\n")), remove(["sub"], "f.txt", sha("x"))]);
  /** The wire form of a job whose header was edited by `change` (bytes as encoded). */
  const edited = (change: (header: Record<string, unknown>) => unknown, bytes = Buffer.from("x")): Buffer => {
    const header = JSON.parse(encodePinnedJob(good()).toString("utf8").split("\n")[0]!) as Record<string, unknown>;
    return Buffer.concat([Buffer.from(`${JSON.stringify(change(header))}\n`), bytes]);
  };
  const op = (header: Record<string, unknown>, index: number) => (header.ops as Array<Record<string, unknown>>)[index]!;
  const withOp = (index: number, fields: Record<string, unknown>) => (header: Record<string, unknown>) =>
    ({ ...header, ops: (header.ops as unknown[]).map((entry, i) => (i === index ? { ...(entry as object), ...fields } : entry)) });

  it("accepts a well-formed job, raw bytes after one header line", () => {
    expect(parsePinnedJob(encodePinnedJob(good()))).toEqual(good());
    const big = job([write(["sub"], "big.bin", "", null, { data: Buffer.alloc(3 * 1024 * 1024 + 7, 0xab) })]);
    expect(parsePinnedJob(encodePinnedJob(big))?.ops[0]?.data?.equals(big.ops[0]!.data!)).toBe(true);
  });

  it("refuses anything else, unknown fields included", () => {
    const bad: Buffer[] = [
      Buffer.from("not json\n"), Buffer.from("{}"), edited(() => null), edited(() => ({})),
      edited((h) => ({ ...h, extra: 1 })), edited((h) => ({ ...h, root: { ...(h.root as object), extra: 1 } })),
      edited((h) => ({ ...h, root: { ...(h.root as object), dev: "x" } })), edited((h) => ({ ...h, ops: [] })),
      edited((h) => ({ ...h, id: "short" })), edited((h) => ({ ...h, hook: "/tmp/x.mjs" })),
      edited(withOp(0, { extra: 1 })), edited(withOp(1, { mode: 0o600 })), edited(withOp(0, { kind: "chmod" })),
      edited(withOp(0, { name: "a/b" })), edited(withOp(0, { folders: [".."] })), edited(withOp(0, { folder: "/etc" })),
      edited(withOp(0, { expect: "abc" })), edited(withOp(0, { mode: 0o10000 })), edited(withOp(0, { size: -1 })),
      edited(withOp(1, { expect: null })), edited(withOp(0, { makeFolders: "yes" })), edited(withOp(0, { temp: "../x" })),
      edited(withOp(1, { kind: "discard", expect: null, name: "f.txt" })), edited(withOp(0, { size: 2 })),
      edited((h) => h, Buffer.from("xy"))
    ];
    for (const value of bad) expect(parsePinnedJob(value)).toBe(null);
    expect(op(JSON.parse(encodePinnedJob(good()).toString("utf8").split("\n")[0]!) as Record<string, unknown>, 0).size).toBe(1);
  });

  it("accepts the test-only hook only when the helper was started with the test flag", () => {
    // MUTATION: accept "hook" whatever allowHook says and the first expectation turns into a parsed job.
    const hooked = encodePinnedJob({ ...good(), hook: "/tmp/hook.mjs" });
    expect(parsePinnedJob(hooked)).toBe(null);
    expect(parsePinnedJob(hooked, true)?.hook).toBe("/tmp/hook.mjs");
  });
});

/** A stand-in child: prints `stdout`, with ID replaced by the id of the job it was sent, and ends with `ending`. */
function fakeChild(stdout: string, ending = "process.exit(0);"): PinnedRunOptions {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-helper-fake-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "child.mjs");
  writeFileSync(script, `import { readFileSync, writeSync } from "node:fs";\nconst input = readFileSync(0);\n`
    + `const id = JSON.parse(input.subarray(0, input.indexOf(10)).toString()).id;\n`
    + `writeSync(1, ${JSON.stringify(stdout)}.replaceAll("ID", id));\n${ending}\n`);
  return { args: [script], timeoutMs: 5_000 };
}

describe("runPinnedHelper reads only a clean, well-formed answer", () => {
  const two = () => job([write(["sub"], "a.txt", "a", null), write(["sub"], "b.txt", "b", null)]);
  it("runs the real child: every change lands", () => {
    expect(runPinnedHelper(two())).toEqual({ landed: 2, failure: null });
    expect(readFileSync(join(root, "sub", "b.txt"), "utf8")).toBe("b");
  });

  it("passes on a closed refusal code", () => {
    expect(runPinnedHelper(two(), fakeChild('{"done":0}\n{"ok":false,"at":1,"code":"system","errno":"ENOSPC","id":"ID"}\n')))
      .toEqual({ landed: 1, failure: { code: "system", errno: "ENOSPC" } });
  });

  it.each([
    ["garbage", () => fakeChild("garbage\n"), 0, "gave an answer AMC could not read"],
    ["done lines out of order", () => fakeChild('{"done":1}\n'), 0, "gave an answer AMC could not read"],
    ["ok before every change landed", () => fakeChild('{"done":0}\n{"ok":true,"id":"ID"}\n'), 1, "gave an answer AMC could not read"],
    ["a line after the final one", () => fakeChild('{"done":0}\n{"done":1}\n{"ok":true,"id":"ID"}\n{"ok":true,"id":"ID"}\n'), 2, "gave an answer AMC could not read"],
    ["an ok naming another job", () => fakeChild('{"done":0}\n{"done":1}\n{"ok":true,"id":"00000000-0000-4000-8000-0000000000ff"}\n'), 2, "gave an answer AMC could not read"],
    ["an unknown code", () => fakeChild('{"ok":false,"at":0,"code":"other","id":"ID"}\n'), 0, "gave an answer AMC could not read"],
    ["no final line", () => fakeChild('{"done":0}\n'), 1, "gave an answer AMC could not read"],
    ["a non-zero exit", () => fakeChild('{"done":0}\n{"done":1}\n{"ok":true,"id":"ID"}\n', "process.exit(3);"), 2, "ended with exit status 3"],
    ["a signal", () => fakeChild('{"done":0}\n', 'process.kill(process.pid, "SIGKILL");'), 1, "was stopped (SIGKILL)"],
    ["a timeout", () => ({ ...fakeChild('{"done":0}\n', "setInterval(() => {}, 1000);"), timeoutMs: 1_000 }), 1, "did not finish in time and was stopped"],
    ["a child that cannot start", () => ({ args: [join(root, "no-such-child.mjs")], timeoutMs: 5_000 }), 0, "ended with exit status 1"]
  ] as Array<[string, () => PinnedRunOptions, number, string]>)("%s is an unknown outcome for the change in progress", (_name, options, landed, why) => {
    expect(runPinnedHelper(two(), options())).toEqual({ landed, failure: { unknown: why } });
  });
});

function tools(pinned?: PinnedRunOptions) {
  const ledger = new ReadBeforeEditLedger();
  const registry = new ToolRegistry();
  for (const tool of fsTools({ ledger, ...(pinned === undefined ? {} : { pinned }) })) registry.define(tool);
  registry.define(applyPatchTool({ ledger, ...(pinned === undefined ? {} : { pinned }) }));
  const pipeline = new ToolPipeline({ registry, workspace: root });
  return (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "a", arguments: args, requestedMode: "EXECUTE" });
}
const temps = (dir: string) => readdirSync(dir).filter((name) => name.startsWith(".amc-tmp-"));

describe("a helper that fails leaves the call failed, and changes nothing outside", () => {
  it("garbage from the child: fs.write fails, says so, and the file is unchanged", async () => {
    const run = tools(fakeChild("garbage\n"));
    expect((await run("fs.read", { path: "sub/f.txt" })).ok).toBe(true);
    const outcome = await run("fs.write", { path: "sub/f.txt", content: "new\n" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("gave an answer AMC could not read");
    expect(outcome.output).toContain("may or may not have changed");
    // The clean-up helper is the same broken stand-in, so the temp file cannot be shown gone: the text says so.
    expect(outcome.output).toMatch(/a temporary file named \.amc-tmp-[0-9a-f-]{36} may be left beside it, and AMC could not remove it/);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
  });

  it("a timeout: fs.write fails and leaves no temp file", async () => {
    const hook = pinnedHook(/^0:stage$/, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000);");
    cleanups.push(hook.cleanup);
    const run = tools({ hook: hook.script, timeoutMs: 2_000 });
    expect((await run("fs.read", { path: "sub/f.txt" })).ok).toBe(true);
    const outcome = await run("fs.write", { path: "sub/f.txt", content: "new\n" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("did not finish in time");
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
    expect(temps(join(root, "sub"))).toEqual([]);
    expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("outside\n");
  });

  it("the child killed during a replace, after staging: the file is unchanged, nothing is outside, the temp file is removed", async () => {
    // MUTATION: skip discardTemp in commitPlanned and the dead helper's temp file stays beside the target.
    const hook = pinnedHook(/^0:check$/, 'process.kill(process.ppid, "SIGKILL");');
    cleanups.push(hook.cleanup);
    const run = tools({ hook: hook.script });
    expect((await run("fs.read", { path: "sub/f.txt" })).ok).toBe(true);
    const outcome = await run("fs.write", { path: "sub/f.txt", content: "new\n" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("was stopped (SIGKILL)");
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
    expect(temps(join(root, "sub"))).toEqual([]);
    expect(outcome.output).not.toContain("could not remove");
    expect(readdirSync(outside)).toEqual(["f.txt"]);
  });

  it("the child killed mid-patch: apply_patch reports what landed, names the file in progress, and records the outcome as unknown", async () => {
    const hook = pinnedHook(/^1:commit$/, 'process.kill(process.ppid, "SIGKILL");');
    cleanups.push(hook.cleanup);
    const run = tools({ hook: hook.script });
    const outcome = await run("apply_patch", { patch: "*** Begin Patch\n*** Add File: sub/one.txt\n+1\n*** Add File: sub/two.txt\n+2\n*** End Patch" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("apply_patch stopped at section 2 of 2");
    expect(outcome.output).toContain("written: sub/one.txt");
    expect(outcome.output).toContain("may have been written: sub/two.txt");
    expect(outcome.output).toContain("was stopped (SIGKILL)");
    expect(readFileSync(join(root, "sub", "one.txt"), "utf8")).toBe("1\n");
    expect(existsSync(join(root, "sub", "two.txt"))).toBe(false);
    expect(temps(join(root, "sub"))).toEqual([]);
    expect(readdirSync(outside)).toEqual(["f.txt"]);
  });

  it("the child killed before anything landed: apply_patch is an unknown outcome, never a definite refusal", async () => {
    const hook = pinnedHook(/^0:commit$/, 'process.kill(process.ppid, "SIGKILL");');
    cleanups.push(hook.cleanup);
    const run = tools({ hook: hook.script });
    const outcome = await run("apply_patch", { patch: "*** Begin Patch\n*** Add File: sub/one.txt\n+1\n*** End Patch" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("may have been written: sub/one.txt");
    expect(existsSync(join(root, "sub", "one.txt"))).toBe(false);
  });
});

describe("each refusal code reads as fixed wording that names the path the agent gave", () => {
  it.each([
    ['{"ok":false,"at":0,"code":"moved","id":"ID"}', '"sub/n.txt" changed location while this call ran'],
    ['{"ok":false,"at":0,"code":"changed","id":"ID"}', '"sub/n.txt" changed while this call ran'],
    ['{"ok":false,"at":0,"code":"not-regular","id":"ID"}', '"sub/n.txt" is not a regular file'],
    ['{"ok":false,"at":0,"code":"system","errno":"ENOSPC","id":"ID"}', '"sub/n.txt" could not be written (ENOSPC)'],
    ['{"ok":false,"at":0,"code":"refused","id":"ID"}', "the helper process cannot hold a folder on this system"],
    ['{"ok":false,"at":0,"code":"invalid","id":"ID"}', "the helper process refused the request"]
  ])("%s", async (line, wording) => {
    const outcome = await tools(fakeChild(`${line}\n`))("fs.write", { path: "sub/n.txt", content: "x" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain(wording);
    expect(outcome.output).not.toContain(root);
    expect(existsSync(join(root, "sub", "n.txt"))).toBe(false);
  });
});

describe("SIMULATE starts no helper", () => {
  it.each([
    ["fs.write", { path: "sub/f.txt", content: "x" }],
    ["fs.edit", { path: "sub/f.txt", find: "original", replace: "x" }],
    ["apply_patch", { patch: "*** Begin Patch\n*** Delete File: sub/f.txt\n*** End Patch" }]
  ])("%s", async (name, args) => {
    const marker = join(outside, "helper-ran");
    const child = fakeChild("", `import("node:fs").then((fs) => fs.writeFileSync(${JSON.stringify(marker)}, "ran"));`);
    const ledger = new ReadBeforeEditLedger();
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger, pinned: child })) registry.define(tool);
    registry.define(applyPatchTool({ ledger, pinned: child }));
    const pipeline = new ToolPipeline({ registry, workspace: root });
    expect((await pipeline.execute({ name: "fs.read", agentId: "a", arguments: { path: "sub/f.txt" }, requestedMode: "EXECUTE" })).ok).toBe(true);
    const outcome = await pipeline.execute({ name, agentId: "a", arguments: args, requestedMode: "SIMULATE" });
    expect(outcome.output).toContain("SIMULATE");
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
  });
});

/** One body call outside the pipeline, judged the way the pipeline's action journal judges it. */
async function settled(pinned: PinnedRunOptions, name: string, args: Record<string, unknown>, reads: readonly string[] = [], kept: string[] = []) {
  const ledger = new ReadBeforeEditLedger();
  const checkpoint = (_execution: ToolExecution, rel: string) => { kept.push(rel); };
  const defs = [...fsTools({ ledger, pinned, checkpoint }), applyPatchTool({ ledger, pinned, checkpoint })];
  const exec = (tool: string, a: Record<string, unknown>) => ({ workspace: root, agentId: "a", arguments: a, effectiveMode: "EXECUTE", name: tool, token: "t",
    parentToken: null, callId: null, actionClass: tool === "fs.read" ? "READ_ONLY" : "WRITE_LOW", requestedMode: "EXECUTE" }) as unknown as ToolExecution;
  const body = (tool: string) => defs.find((def) => def.name === tool)!.body;
  for (const path of reads) await body("fs.read")(exec("fs.read", { path }));
  try {
    const result = await body(name)(exec(name, args));
    return { verdict: effectVerdict("WRITE_LOW", { result }), result, error: undefined };
  } catch (error) { return { verdict: effectVerdict("WRITE_LOW", { error }), result: undefined, error }; }
}

describe("what the action journal records when the helper fails", () => {
  it("fs.write with an unreadable answer: outcome unknown, never a definite failure", async () => {
    const { verdict } = await settled(fakeChild("garbage\n"), "fs.write", { path: "sub/f.txt", content: "x" }, ["sub/f.txt"]);
    expect(verdict).toEqual({ state: "outcome_unknown", reasonCode: "body_threw_ambiguous" });
  });

  it("apply_patch killed after one change landed: effect unknown, with the landed change in fileChanges", async () => {
    // MUTATION: effect "applied" whatever error.unknown says, and this turns into a completed, applied call.
    const hook = pinnedHook(/^1:commit$/, 'process.kill(process.ppid, "SIGKILL");');
    cleanups.push(hook.cleanup);
    const { verdict, result } = await settled({ hook: hook.script }, "apply_patch", { patch: "*** Begin Patch\n*** Add File: sub/one.txt\n+1\n*** Add File: sub/two.txt\n+2\n*** End Patch" });
    expect(verdict).toEqual({ state: "outcome_unknown", reasonCode: "effect_declared_unknown" });
    expect(result?.fileChanges?.map((change) => change.path)).toEqual(["sub/one.txt"]);
  });

  it("apply_patch refused cleanly by the helper with nothing landed: a definite failure, as before", async () => {
    const { verdict } = await settled(fakeChild('{"ok":false,"at":0,"code":"moved","id":"ID"}\n'), "apply_patch", { patch: "*** Begin Patch\n*** Add File: sub/one.txt\n+1\n*** End Patch" });
    expect(verdict).toEqual({ state: "completed", effect: "not_applied", reasonCode: "definite_failure" });
  });
});

describe("Windows: the earlier in-process writes, without the folder-swap protection", () => {
  it.each([
    ["fs.write", { path: "sub/f.txt", content: "x" }, "x"],
    ["fs.edit", { path: "sub/f.txt", find: "original", replace: "x" }, "x\n"],
    ["apply_patch", { patch: "*** Begin Patch\n*** Update File: sub/f.txt\n@@\n-original\n+x\n*** End Patch" }, "x\n"]
  ])("%s with the platform injected as win32 writes as before, starting no helper", async (name, args, expected) => {
    const marker = join(outside, "helper-ran");
    const kept: string[] = [];
    const child = fakeChild("", `import("node:fs").then((fs) => fs.writeFileSync(${JSON.stringify(marker)}, "ran"));`);
    const { verdict } = await settled({ ...child, platform: "win32" }, name, args, ["sub/f.txt"], kept);
    expect(verdict.state).toBe("completed");
    expect(kept).toEqual(["sub/f.txt"]);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe(expected);
    expect(statSync(join(root, "sub", "f.txt")).mode & 0o7777).toBe(0o640);
  });

  it("with win32 injected, fs.write still makes missing folders and apply_patch still deletes and moves", async () => {
    expect((await settled({ platform: "win32" }, "fs.write", { path: "a/b/n.txt", content: "n" })).verdict.state).toBe("completed");
    expect(readFileSync(join(root, "a", "b", "n.txt"), "utf8")).toBe("n");
    writeFileSync(join(root, "sub", "d.txt"), "d\n");
    const moved = await settled({ platform: "win32" }, "apply_patch", { patch: "*** Begin Patch\n*** Delete File: sub/d.txt\n*** Update File: sub/f.txt\n*** Move to: m/f.txt\n@@\n-original\n+moved\n*** End Patch" }, ["sub/d.txt", "sub/f.txt"]);
    expect(moved.verdict.state).toBe("completed");
    expect(existsSync(join(root, "sub", "d.txt"))).toBe(false);
    expect(existsSync(join(root, "sub", "f.txt"))).toBe(false);
    expect(statSync(join(root, "m", "f.txt")).mode & 0o7777).toBe(0o640);
  });
});

const HELPER = fileURLToPath(new URL("../src/tools/builtin/pinnedWriteHelper.ts", import.meta.url));
const LOADER = pathToFileURL(fileURLToPath(new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url))).href;

describe("review fixes", () => {
  it("a hung helper blocks the call for at most the 8 s budget, write and clean-up together", async () => {
    // MUTATION: give the clean-up the write's 6 s instead of what is left (capped at 2 s) and this takes about 12 s.
    const hung = { args: fakeChild("").args, };
    writeFileSync(hung.args![0]!, "setInterval(() => {}, 1000);\n");
    const run = tools(hung);
    expect((await run("fs.read", { path: "sub/f.txt" })).ok).toBe(true);
    const started = Date.now();
    const outcome = await run("fs.write", { path: "sub/f.txt", content: "new\n" });
    const blocked = Date.now() - started;
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("did not finish in time");
    expect(outcome.output).toContain("may be left beside it");
    expect(blocked).toBeLessThan(8_700);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
  }, 30_000);

  it("a helper that could not be started ran nothing: a definite failure that says why, for all three tools", async () => {
    // MUTATION: drop the never-started branch in runPinnedHelper and these become unknown outcomes.
    const missing = { node: join(root, "no-such-node") };
    for (const [name, args] of [["fs.write", { path: "sub/f.txt", content: "x" }], ["fs.edit", { path: "sub/f.txt", find: "original", replace: "x" }],
      ["apply_patch", { patch: "*** Begin Patch\n*** Update File: sub/f.txt\n@@\n-original\n+x\n*** End Patch" }]] as const) {
      const { verdict, error } = await settled(missing, name, args, ["sub/f.txt"]);
      expect(verdict).toEqual({ state: "completed", effect: "not_applied", reasonCode: "definite_failure" });
      expect((error as Error).message).toContain("AMC could not start its file helper (ENOENT)");
      expect((error as Error).message).toContain("Restart AMC");
    }
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
  });

  it("journal-backed: a never-started helper leaves no unknown execution behind; a dead one does", async () => {
    initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
    let journal: ActionJournal | undefined;
    const pipeline = (pinned: PinnedRunOptions) => {
      const ledger = new ReadBeforeEditLedger();
      const registry = new ToolRegistry();
      for (const tool of fsTools({ ledger, pinned })) registry.define(tool);
      return new ToolPipeline({ registry, workspace: root, authorizeClasses: new Set(["WRITE_LOW"]), journal: () => (journal ??= openActionJournal(root)) });
    };
    try {
      const blocking = () => journal!.blockingExecutions({ workspaceId: journal!.workspaceId, agentId: "default" });
      const never = pipeline({ node: join(root, "no-such-node") });
      const refused = await never.execute({ name: "fs.write", agentId: "default", arguments: { path: "sub/n.txt", content: "x" }, requestedMode: "EXECUTE" });
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain("AMC could not start its file helper");
      expect(blocking()).toEqual([]);
      const dead = pipeline(fakeChild("garbage\n"));
      expect((await dead.execute({ name: "fs.write", agentId: "default", arguments: { path: "sub/m.txt", content: "x" }, requestedMode: "EXECUTE" })).ok).toBe(false);
      expect(blocking()).toHaveLength(1);
    } finally { journal?.close(); }
  });

  it("started through a link to the helper (as under --preserve-symlinks), the helper still runs", () => {
    const link = join(outside, "linked-helper.ts");
    symlinkSync(HELPER, link);
    const outcome = runPinnedHelper(job([write(["sub"], "n.txt", "n", null)]), { args: ["--preserve-symlinks", "--import", LOADER, link, "--amc-pinned-write"] });
    expect(outcome).toEqual({ landed: 1, failure: null });
    expect(readFileSync(join(root, "sub", "n.txt"), "utf8")).toBe("n");
  });

  it("a job carrying a hook is refused unless the helper was started with the test flag", () => {
    const marker = join(outside, "hook-ran");
    const hook = pinnedHook(/./, `fs.writeFileSync(${JSON.stringify(marker)}, "ran");`);
    cleanups.push(hook.cleanup);
    const outcome = runPinnedHelper(job([write(["sub"], "n.txt", "n", null)]), { hook: hook.script, args: ["--import", LOADER, HELPER, "--amc-pinned-write"] });
    expect(outcome).toEqual({ landed: 0, failure: { code: "invalid" } });
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(root, "sub", "n.txt"))).toBe(false);
  });

  it("an ok that the file does not bear out is an unknown outcome, never a success", async () => {
    // MUTATION: return on ok without firstUnconfirmed and fs.write reports success for a file it never wrote.
    const run = tools(fakeChild('{"done":0}\n{"ok":true,"id":"ID"}\n'));
    const outcome = await run("fs.write", { path: "sub/n.txt", content: "x" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain('AMC\'s file helper reported "sub/n.txt" written, but reading it back does not show that');
    expect(existsSync(join(root, "sub", "n.txt"))).toBe(false);
  });

  it("a temp name swapped for a link before the rename is refused; the target stays the regular file it was", () => {
    // MUTATION: drop the temp identity check in pinnedDirectory write and the target becomes a link to outside.
    const temp = `.amc-tmp-${"a".repeat(8)}-aaaa-4aaa-8aaa-${"a".repeat(12)}`;
    const lines = inProcess(job([write(["sub"], "f.txt", "x", sha("original\n"), { temp })]), (point) => {
      if (point === "0:commit") { symlinkSync(join(outside, "f.txt"), join(root, "sub", "evil")); renameSync(join(root, "sub", "evil"), join(root, "sub", temp)); }
    });
    expect(lines).toEqual([{ ok: false, at: 0, code: "changed", id: JOB_ID }]);
    expect(lstatSync(join(root, "sub", "f.txt")).isFile()).toBe(true);
    expect(readFileSync(join(root, "sub", "f.txt"), "utf8")).toBe("original\n");
    expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("outside\n");
    expect(lstatSync(join(root, "sub", temp)).isSymbolicLink()).toBe(true);
  });

  it("fs.write and fs.edit record a definite helper refusal as definite, like apply_patch", async () => {
    for (const [name, args] of [["fs.write", { path: "sub/f.txt", content: "x" }], ["fs.edit", { path: "sub/f.txt", find: "original", replace: "x" }]] as const) {
      const { verdict } = await settled(fakeChild('{"ok":false,"at":0,"code":"moved","id":"ID"}\n'), name, args, ["sub/f.txt"]);
      expect(verdict).toEqual({ state: "completed", effect: "not_applied", reasonCode: "definite_failure" });
    }
  });

  it("a 32 MiB write goes as raw bytes, not as one string", async () => {
    const run = tools();
    const content = "y".repeat(32 * 1024 * 1024);
    expect((await run("fs.write", { path: "sub/big.txt", content })).ok).toBe(true);
    expect(statSync(join(root, "sub", "big.txt")).size).toBe(content.length);
  }, 60_000);
});

describe("the hook is a test seam tool arguments cannot reach", () => {
  it("a hook named in fs.write's arguments is ignored, and apply_patch refuses the extra argument", async () => {
    const hook = pinnedHook(/./, `fs.writeFileSync(${JSON.stringify(join(outside, "ran"))}, "hook ran");`);
    cleanups.push(hook.cleanup);
    const run = tools();
    expect((await run("fs.write", { path: "sub/n.txt", content: "x", hook: hook.script, pinned: { hook: hook.script } })).ok).toBe(true);
    expect((await run("apply_patch", { patch: "*** Begin Patch\n*** Add File: sub/m.txt\n+m\n*** End Patch", hook: hook.script })).ok).toBe(false);
    expect(hook.points()).toEqual([]);
    expect(existsSync(join(outside, "ran"))).toBe(false);
  });
});

describe("a separate process racing the write", () => {
  it.runIf(process.platform === "darwin")("swapping a folder with a link while fs.write runs never writes outside (bounded tries)", async () => {
    const a = join(root, "out"), b = join(root, "out.alt");
    mkdirSync(a);
    symlinkSync(outside, b);
    const run = tools();
    const swapper = spawn("python3", ["-c", "import ctypes,sys\nf=ctypes.CDLL(None).renamex_np\na,b=sys.argv[1].encode(),sys.argv[2].encode()\nwhile True: f(a,b,2)", a, b], { stdio: "ignore" });
    swapper.kill("SIGSTOP");
    let wins = 0, landed = 0;
    try {
      for (let tries = 0; tries < 300 && wins === 0; tries++) {
        swapper.kill("SIGCONT");
        const outcome = await run("fs.write", { path: `out/evil-${tries}.txt`, content: "ATTACKER CONTENT\n" });
        swapper.kill("SIGSTOP");
        void outcome;
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (readdirSync(outside).some((name) => name.startsWith("evil-"))) wins++;
        // Landed in the real folder, under whichever name it has now (the read-back may have called it unknown).
        for (const dir of [a, b]) { try { if (lstatSync(dir).isDirectory() && readdirSync(dir).length > 0) landed++; } catch { /* absent */ } }
        for (const dir of [a, b]) { try { if (lstatSync(dir).isDirectory()) for (const name of readdirSync(dir)) unlinkSync(join(dir, name)); } catch { /* absent */ } }
      }
    } finally {
      // Wait for the swapper to be gone, so no rename races the cleanup of the workspace.
      const exited = new Promise((resolve) => swapper.once("exit", resolve));
      swapper.kill("SIGKILL");
      await exited;
    }
    expect(wins).toBe(0);
    expect(landed, "some writes must land in the real folder, or the race never ran").toBeGreaterThan(0);
  }, 600_000);
});
