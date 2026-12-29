/** What a hook learns about the files of a call: a guard all of them before it, and a formatter only what the call really wrote. */
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { filesAfter, filesBefore, leftByHooks, watchFiles, type ClosedRow } from "../src/extensions/hookFiles.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { NativeCommandHooks } from "../src/extensions/nativeCommandHooks.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { sha256Hex } from "../src/utils/hash.js";

let base: string, folder: string, seen: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-hook-files-")));
  folder = join(base, "ws"); seen = join(base, "seen.jsonl");
  mkdirSync(join(folder, ".amc", "hooks"), { recursive: true });
  vi.stubEnv("AMC_HOME", join(base, "home"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

const at = (name: string): string => join(folder, name);
const call = (name: string, args: Record<string, unknown>, more: Partial<ToolExecution> = {}): ToolExecution => ({ token: "t", callId: "c1", rootCallId: "c1", name, agentId: "default", workspace: folder,
  actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: args, parentToken: null, ...more });
const patch = (...lines: string[]): ToolExecution => call("apply_patch", { patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });
/** Hooks that write down what they were given, one line for each run. */
function hooks(events: Record<string, string>): { runtime: NativeCommandHooks; rows: Record<string, unknown>[] } {
  writeFileSync(at(".amc/hooks/note.js"), `let d="";process.stdin.on("data",c=>d+=c).on("end",()=>require("fs").appendFileSync(${JSON.stringify(seen)},JSON.stringify({input:JSON.parse(d),files:process.env.AMC_HOOK_FILES??null})+"\\n"));`);
  writeFileSync(at(".amc/hooks.json"), JSON.stringify({ hooks: Object.fromEntries(Object.entries(events).map(([event, matcher]) => [event, [{ matcher, hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/note.js"] }] }]])) }));
  const waiting = loadNativeCommandHooks(folder);
  if (waiting.status !== "untrusted") throw new Error(waiting.status);
  trustNativeCommandHooks(folder, waiting.mark);
  const load = loadNativeCommandHooks(folder), rows: Record<string, unknown>[] = [];
  if (load.status === "absent") throw new Error("absent");
  return { rows, runtime: new NativeCommandHooks(load, { workspace: folder, sessionId: () => null, record: row => rows.push(row) }) };
}
const runs = (): { input: Record<string, unknown>; files: string | null }[] => { try { return readFileSync(seen, "utf8").trim().split("\n").map(line => JSON.parse(line)); } catch { return []; } };
const end = (toolName: string, ok = true) => ({ kind: "tool-end" as const, turn: 1, step: 1, toolName, callId: "c1", ok, outputSha256: "a".repeat(64), outputBytes: 1 });

it("names every file of a call to a guard, also one that is not there yet, at the place that the tool would open", () => {
  mkdirSync(at("real"));
  writeFileSync(at("real/Key.txt"), "x");
  symlinkSync(at("real"), at("linked"), "dir");
  expect(filesBefore(folder, call("fs.write", { path: "new.txt", content: "" }))).toEqual([at("new.txt")]);
  expect(filesBefore(folder, call("fs.read", { path: "linked/Key.txt" }))).toEqual([at("real/Key.txt")]);
  for (const everywhere of [{ path: ".", pattern: "x" }, { pattern: "x" }]) expect(filesBefore(folder, call("grep", everywhere))).toEqual([at("").replace(/\/$/, "") + "/."]);
  expect(filesBefore(folder, patch("*** Add File: a.txt", "+a", "*** Delete File: b.txt", "*** Update File: c.txt", "*** Move to: d.txt", "@@", "-c", "+d"))).toEqual(["a.txt", "b.txt", "c.txt", "d.txt"].map(at));
  // A call that the tool itself refuses, or one that names no file.
  for (const other of [call("fs.write", { path: "../out.txt", content: "" }), call("fs.write", {}), patch("nonsense"), call("bash", { command: "cat a" })]) expect(filesBefore(folder, other)).toBeUndefined();
  expect(filesBefore(folder, call("fs.write", { path: "a\nb", content: "" }))).toHaveProperty("refused");
});

it("hands on only usual files that stand in the folder themselves", () => {
  writeFileSync(at("a.txt"), "a"); writeFileSync(join(base, "outside.txt"), "o"); writeFileSync(at("e\nf"), "e"); mkdirSync(at("dir"));
  symlinkSync(join(base, "outside.txt"), at("b.txt")); symlinkSync(at("a.txt"), at("c.txt")); linkSync(join(base, "outside.txt"), at("d.txt"));
  expect(filesAfter(folder, ["a.txt", "b.txt", "c.txt", "d.txt", "dir", "e\nf", "gone.txt"])).toEqual({ files: [at("a.txt")], leftOut: 5 });
});

it("gives the input of a call to the hooks after it, once, with the files that it wrote", async () => {
  const { runtime } = hooks({ PostToolUse: "fs.*" });
  writeFileSync(at("a.txt"), "new");
  const done = call("fs.write", { path: "a.txt", content: "new" });
  await runtime.prepare({ ...done, arguments: { path: "early.txt", content: "" }, preApproval: { mode: "EXECUTE" } });
  await runtime.prepare(done);
  await runtime.observe(end("fs.write"));
  await runtime.observe(end("fs.write"));
  expect(runs()).toMatchObject([{ files: at("a.txt"), input: { tool_input: { path: "a.txt", content: "new" }, tool_input_truncated: false } }, { files: "" }]);
  expect(runs()[1]!.input).not.toHaveProperty("tool_input");
});

it("names no file after a dry run, a call that failed, or a call that only reads, and says when the input is too large", async () => {
  const { runtime } = hooks({ PostToolUse: "" });
  writeFileSync(at("a.txt"), "new");
  await runtime.prepare(call("fs.write", { path: "a.txt", content: "new" }, { effectiveMode: "SIMULATE" }));
  await runtime.observe(end("fs.write"));
  await runtime.prepare(call("fs.write", { path: "a.txt", content: "new" }));
  await runtime.observe(end("fs.write", false));
  await runtime.prepare(call("fs.read", { path: "a.txt" }));
  await runtime.observe(end("fs.read"));
  await runtime.prepare(call("fs.write", { path: "a.txt", content: "x".repeat(33_000) }));
  await runtime.observe(end("fs.write"));
  expect(runs().map(one => one.files)).toEqual(["", "", "", at("a.txt")]);
  expect(runs()[3]!.input).toMatchObject({ tool_input: null, tool_input_truncated: true });
});

it("does not hand on a file that became a link after the change, and the row counts it", async () => {
  const { runtime, rows } = hooks({ PostToolUse: "apply_patch" });
  writeFileSync(join(base, "outside.txt"), "o");
  await runtime.prepare(patch("*** Add File: a.txt", "+a", "*** Add File: b.txt", "+b"));
  writeFileSync(at("a.txt"), "a\n"); symlinkSync(join(base, "outside.txt"), at("b.txt"));
  await runtime.observe(end("apply_patch"));
  expect(runs().map(one => one.files)).toEqual([at("a.txt")]);
  expect(rows).toEqual([expect.objectContaining({ event: "PostToolUse", filesLeftOut: 1 })]);
  expect(JSON.stringify(rows)).not.toContain("b.txt");
});

it("refuses a call before it runs when a guard could not be shown a name", async () => {
  const { runtime } = hooks({ PreToolUse: "fs.write" });
  const odd = call("fs.write", { path: "a\nb", content: "" });
  await runtime.prepare(odd);
  expect(runtime.guard(odd)).toContain("a file name with a line break");
  const good = call("fs.write", { path: "a.txt", content: "" });
  await runtime.prepare(good);
  expect([runtime.guard(good), runs().map(one => one.files)]).toEqual([undefined, [at("a.txt")]]);
});

it("follows a file through the hooks of the call that wrote it, and through nobody else's change", () => {
  const written: ClosedRow[] = [];
  writeFileSync(at("a.txt"), "one");
  const done = watchFiles(folder, ["a.txt", "gone.txt"], "c1", row => written.push(row));
  writeFileSync(at("a.txt"), "two");
  done();
  watchFiles(folder, ["a.txt"], "c1", row => written.push(row))();
  expect(written).toHaveLength(1);
  expect(JSON.stringify(written[0]!.meta)).not.toMatch(/a\.txt|[a-f0-9]{64}/);
  const rows = written.map(row => ({ meta: row.meta, payload: () => JSON.parse(row.payload) as Record<string, unknown> })), [one, two, other] = ["one", "two", "other"].map(text => sha256Hex(text));
  expect(leftByHooks(rows, "c1", "a.txt", one!)).toBe(two);
  expect(leftByHooks(rows, "c1", "a.txt", other!)).toBe(other);
  expect(leftByHooks(rows, "c2", "a.txt", one!)).toBe(one);
  expect(leftByHooks(rows, "c1", "a.txt", null)).toBeNull();
});

it("a search shows a guard each included file even without a starting path", () => {
  expect(filesBefore(folder, call("grep", { include: "{a,b}", pattern: "value" }))).toEqual([folder + "/.", at("{a,b}"), at("a"), at("b")]);
  mkdirSync(at("src"));
  expect(filesBefore(folder, call("glob", { path: "src", pattern: "*.ts" }))).toEqual([at("src"), at("src/*.ts"), at("*.ts")]);
});

it("a guard sees both the copy path and the path in the original folder", () => {
  const path = ".agents/copies/tea/plan.txt";
  mkdirSync(at(".agents/copies/tea"), { recursive: true });
  writeFileSync(at(path), "plan");
  expect(filesBefore(folder, call("fs.read", { path }))).toEqual([at(path), at("plan.txt")]);
});

it("folder_read marks where the other folder ends for a guard", () => {
  const other = join(base, "other");
  mkdirSync(other);
  writeFileSync(join(other, "notes"), "notes");
  expect(filesBefore(folder, call("folder_read", { folder: other, file: "notes" }))).toEqual([other + "/./notes"]);
});

it("folder_read marks the same file for a read or a search in a hook from another program", async () => {
  const { inputsFor } = await import("../src/extensions/claudeHookInput.js");
  const handler = { event: "PreToolUse", matcher: "folder_read", argv: ["guard"], timeoutMs: 1_000, acceptTruncatedInput: false, speaks: "claude-code", index: 1 } as const;
  const other = join(base, "other"), path = join(other, "notes");
  mkdirSync(other);
  writeFileSync(path, "notes");
  for (const search of [undefined, "title"]) {
    const tool_input = { folder: other, file: "notes", ...(search && { search }) };
    const files = filesBefore(folder, call("folder_read", tool_input));
    if (!files || "refused" in files) throw new Error("Expected the path from the other folder.");
    const [shown] = inputsFor(handler, { tool_name: "folder_read", tool_input }, folder, files);
    expect(shown).toMatchObject(search === undefined ? { tool_name: "Read", tool_input: { file_path: path } }
      : { tool_name: "Grep", tool_input: { path, pattern: search } });
  }
});

it("gives a guard both names of each file in a search of a copy", () => {
  const path = ".agents/copies/tea/docs";
  mkdirSync(at(path), { recursive: true });
  for (const name of ["a.txt", "a,b.txt", "{a,b}.txt"]) {
    const file = path + "/" + name;
    for (const search of [call("grep", { path, include: file, pattern: "x" }), call("glob", { path, pattern: file })]) {
      expect(filesBefore(folder, search)).toEqual(expect.arrayContaining([at(file), at("docs/" + name)]));
    }
  }
});
