/** Hooks of Claude Code and Codex in AMC: what fits, what a person reads, and that a guard from there still sees what it has to refuse. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { chmodSync } from "node:fs";
import { hooksLeftThere } from "../src/extensions/hooksLeftThere.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planNewHook } from "../src/extensions/hookForm.js";
import { lookForHooks, type FoundHook } from "../src/extensions/hookImport.js";
import { commandsIn } from "../src/extensions/hookLine.js";
import { lastImport, planImportUndo } from "../src/extensions/hookWrite.js";
import { loadNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { workspaceNativeHooks } from "../src/extensions/nativeHookRuntime.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let base: string, folder: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-hook-import-")));
  folder = join(base, "my work");
  mkdirSync(join(folder, ".amc"), { recursive: true });
  for (const [name, value] of Object.entries({ HOME: base, AMC_HOME: join(base, "home"), AMC_CLAUDE_HOME: "", AMC_VAULT_PASSPHRASE: "hook-import-fixture" })) vi.stubEnv(name, value);
  trustFolderForTest(folder);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(base, { recursive: true, force: true }); });

const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
type Theirs = Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]>;
const theirs = (hooks: Theirs, path = join(folder, ".claude", "settings.json")): void => { put(path, JSON.stringify({ hooks })); };
const command = (line: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: "command", command: line, ...more });
const found = (): readonly FoundHook[] => lookForHooks(folder).finds.hooks;
const one = (line: string | Record<string, unknown>, matcher = "Bash", event = "PreToolUse"): FoundHook => {
  theirs({ [event]: [{ matcher, hooks: [typeof line === "string" ? command(line) : line] }] });
  return found()[0]!;
};
const take = (ids = found().filter(hook => hook.verdict !== "no").map(hook => hook.id)) => {
  const { shown, step } = planNewHook(folder, { kind: "import", ids }); step(shown.mark).run(); return shown;
};
const call = (name: string, args: Record<string, unknown>): ToolExecution => ({ token: "t", callId: "c1", rootCallId: "c1", name, agentId: "default", workspace: folder, actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: args, parentToken: null });
const answers = async (...calls: ToolExecution[]): Promise<(string | undefined)[]> => {
  const hooks = workspaceNativeHooks(folder, () => null)!, all: (string | undefined)[] = [];
  for (const each of calls) { await hooks.prepare(each); all.push(hooks.guard(each)); }
  return all;
};
const files = (root: string): Record<string, string> => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), "utf8")]));
const patch = (...paths: string[]): ToolExecution => call("apply_patch", { patch: ["*** Begin Patch", ...paths.flatMap(path => [`*** Update File: ${path}`, "@@", "-a", "+b"]), "*** End Patch"].join("\n") });

const GUARD = `#!/usr/bin/env node
const { tool_name, tool_input } = JSON.parse(require("fs").readFileSync(0, "utf8"));
if (tool_name === "Bash" && tool_input.command.includes("rm -rf")) { console.error("no deleting"); process.exit(2); }
if (["Edit", "Write"].includes(tool_name) && tool_input.file_path.endsWith("secret.txt")) { console.error("not this file"); process.exit(2); }
`;

describe.skipIf(process.platform === "win32")("hooks of Claude Code", () => {
  it("arrive with their script, and a guard still refuses", async () => {
    put(join(folder, ".claude", "hooks", "guard.js"), GUARD);
    put(join(folder, "letters", "secret.txt"), "a"); put(join(folder, "a.txt"), "a");
    symlinkSync(join(folder, "letters", "secret.txt"), join(folder, "b.txt"));
    theirs({ PreToolUse: [{ matcher: "Bash|Edit, Write", hooks: [command('node "$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.js')] }] });
    const before = files(join(folder, ".claude")), [hook] = found();
    expect(hook).toMatchObject({ program: "Claude Code", place: ".claude/settings.json", verdict: "fits", notes: [] });
    expect(existsSync(join(folder, ".amc", "hooks.json"))).toBe(false);
    const shown = take();
    expect(shown.writes.map(file => file.path)).toEqual([".amc/hooks/guard.js", ".amc/hooks/from-claude-pre-tool-use.sh", ".amc/hooks.json"]);
    for (const file of shown.writes) expect(readFileSync(join(folder, file.path), "utf8")).toBe(file.text);
    expect(loadNativeCommandHooks(folder)).toMatchObject({ status: "trusted", mark: shown.mark });
    expect(files(join(folder, ".claude"))).toEqual(before);
    expect(await answers(call("bash", { command: "rm -rf x" }), call("job_start", { command: "rm -rf x" }), call("bash", { command: "ls" }), call("fs.write", { path: "letters/secret.txt", content: "" }), call("fs.edit", { path: "b.txt", find: "a", replace: "b" }),
      patch("a.txt", "letters/secret.txt"), patch("a.txt"), call("fs.write", { path: "a.txt", content: "x" })))
      .toEqual([expect.stringContaining("no deleting"), expect.stringContaining("no deleting"), undefined, expect.stringContaining("not this file"), expect.stringContaining("not this file"), expect.stringContaining("not this file"), undefined, undefined]);
  });

  it("get the names of Claude Code beside those of AMC, and run in the folder", async () => {
    put(join(base, "tools", "note.sh"), 'pwd > "$CLAUDE_PROJECT_DIR/log.txt"\ncat >> "$CLAUDE_PROJECT_DIR/log.txt"\n');
    theirs({ PreToolUse: [{ matcher: "Edit", hooks: [command("sh ~/tools/note.sh", { timeout: 120 })] }] }, join(base, ".claude", "settings.json"));
    expect(found()[0]).toMatchObject({ place: "~/.claude/settings.json", verdict: "changed", notes: ["It gets 60 seconds. There it had 120."] });
    take();
    put(join(folder, "a.txt"), "a");
    expect(await answers(call("fs.edit", { path: "a.txt", find: "a", replace: "b", replaceAll: true }))).toEqual([undefined]);
    const [where, ...rest] = readFileSync(join(folder, "log.txt"), "utf8").split("\n");
    expect(where).toBe(folder);
    expect(JSON.parse(rest.join("\n"))).toMatchObject({ tool_name: "Edit", amc_tool_name: "fs.edit", hook_event_name: "PreToolUse",
      tool_input: { path: "a.txt", file_path: join(folder, "a.txt"), find: "a", old_string: "a", new_string: "b", replace_all: true } });
  });

  it("stay behind when they start a program out of the folder, and the ready hook is offered", () => {
    put(join(folder, "tools", "x"), "\0\0"); put(join(folder, "check.sh"), "exit 0\n");
    for (const line of ["npx prettier --write x", "jq -r .x | xargs npx prettier --write", "FOO=1 pnpm lint", 'echo "$(npm test)"', "./node_modules/.bin/eslint .", "node_modules/x/cli.js", "if true; then prettier -c .; fi", "./tools/x", "$CLAUDE_PROJECT_DIR/tools/x"]) {
      const hook = one(line);
      expect([line, hook.verdict]).toEqual([line, "no"]);
      expect([line, hook.notes, hook.ready]).toEqual([line, [expect.stringContaining("An AI could change it")], true]);
    }
    expect(one("./check.sh").verdict).toBe("fits"); // a text, so the copy runs and not the file that an AI can change
    expect(one("jq -r .tool_input.command >> ~/log.txt").verdict).toBe("fits");
  });

  it("say why they do not fit", () => {
    put(join(base, "chat.sh"), "jq -r .transcript_path\n"); put(join(base, "change.sh"), 'echo \'{"hookSpecificOutput":{"updatedInput":{}}}\'\n'); put(join(base, "more.sh"), '. "$(dirname "$0")/lib.sh"\n');
    put(join(base, "key.sh"), `KEY=sk-ant-api03-${"a1B2".repeat(24)}\n`); symlinkSync(join(base, "chat.sh"), join(base, "link.sh"));
    const why = (...input: Parameters<typeof one>): string => { const hook = one(...input); return `${hook.verdict}: ${hook.notes.join(" ")}`; };
    expect(why({ type: "http", url: "https://example.com" })).toBe("no: AMC starts one program and waits for it.");
    expect(why({ type: "prompt", prompt: "Is it good?" })).toBe("no: AMC starts one program and waits for it.");
    expect(why(command("true", { async: true }))).toBe("no: AMC starts one program and waits for it.");
    expect(why(command("true", { if: "Bash(rm *)" }))).toContain("no: It uses the word if");
    expect(why("true", "Edit.*")).toBe("no: AMC has no patterns for tools. It cannot read Edit.*.");
    expect(why("true", "", "FileChanged")).toBe("no: AMC has no such moment: FileChanged.");
    expect(why("sh ~/gone.sh")).toBe("no: AMC could not find the program of this hook.");
    expect(why("sh ~/link.sh")).toBe("no: AMC could not find the program of this hook.");
    expect(why("sh ~/chat.sh")).toContain("no: It reads the words of the chat from a file (transcript_path).");
    expect(why("sh ~/more.sh")).toContain("no: Its script needs files that stand beside it.");
    expect(why("sh ~/key.sh")).toContain("no: A line in its script looks like a key");
    expect(why("bash -c 'npx x'")).toContain("no: AMC cannot tell which program");
    expect(why("sh ~/change.sh")).toContain("changed: It can answer with a change or with words for the AI.");
  });

  it("translate tools of servers, and arguments that no shell reads", () => {
    put(join(base, "check.sh"), "exit 0\n");
    theirs({ PreToolUse: [{ matcher: "mcp__github__.*", hooks: [{ type: "command", command: "sh", args: ["${CLAUDE_PROJECT_DIR}/../check.sh", "$(npx x)", "a b"] }] }] });
    const shown = take();
    expect(JSON.parse(shown.writes.at(-1)!.text).hooks.PreToolUse[0].matcher).toBe("mcp_github_*");
    expect(shown.writes[1]!.text).toContain('"sh" "$AMC_HOOKS/check.sh" "\\$(npx x)" "a b"');
  });

  it("can be taken back, as long as nobody changed them since", () => {
    planNewHook(folder, { kind: "keep", names: [".env"] }).step(planNewHook(folder, { kind: "keep", names: [".env"] }).shown.mark).run();
    const before = readFileSync(join(folder, ".amc", "hooks.json"), "utf8"), mark = (loadNativeCommandHooks(folder) as { mark: string }).mark;
    theirs({ Stop: [{ hooks: [command("true")] }] });
    take();
    expect(lastImport(folder)).toMatchObject({ hooks: 1 });
    planImportUndo(folder).run();
    expect(readFileSync(join(folder, ".amc", "hooks.json"), "utf8")).toBe(before);
    expect(loadNativeCommandHooks(folder)).toMatchObject({ status: "trusted", mark });
    expect(Object.keys(files(join(folder, ".amc", "hooks-aside"))).map(path => path.split("/").at(-1))).toEqual(["from-claude-stop.sh"]);
    expect(() => planImportUndo(folder)).toThrow("nothing to take back");
    take(); planNewHook(folder, { kind: "keep", names: ["notes.txt"] }).step(planNewHook(folder, { kind: "keep", names: ["notes.txt"] }).shown.mark).run();
    expect(() => planImportUndo(folder)).toThrow("somebody changed the hooks since");
  });

  it("leaves a folder without hooks when the first ones are taken back", () => {
    theirs({ Stop: [{ hooks: [command("true")] }] });
    take(); planImportUndo(folder).run();
    expect(loadNativeCommandHooks(folder).status).toBe("absent");
  });

  it("asks again when a hook changed over there, or its script did", () => {
    put(join(base, "a.sh"), "exit 0\n");
    const { id } = one("sh ~/a.sh"), planned = planNewHook(folder, { kind: "import", ids: [id] });
    put(join(base, "a.sh"), "exit 1\n");
    expect(() => planNewHook(folder, { kind: "import", ids: [id] }).step(planned.shown.mark)).toThrow("changed since you looked");
    one("sh ~/b.sh");
    expect(() => planNewHook(folder, { kind: "import", ids: [id] })).toThrow("changed since you looked");
  });
});

describe.skipIf(process.platform === "win32")("hooks of Codex", () => {
  it("get every change of a file as a patch, and config.toml stays closed", async () => {
    put(join(base, "guard.py"), 'import json, sys\ncall = json.load(sys.stdin)\nif call["tool_name"] == "apply_patch" and "secret.txt" in call["tool_input"]["command"]:\n    print("not this file", file=sys.stderr)\n    sys.exit(2)\n');
    put(join(base, ".codex", "config.toml"), "[hooks]\n");
    theirs({ PreToolUse: [{ matcher: "apply_patch", hooks: [command("python3 ~/guard.py")] }] }, join(base, ".codex", "hooks.json"));
    expect(lookForHooks(folder).finds.closed).toEqual([{ place: "~/.codex/config.toml", why: expect.stringContaining("did not open it") }]);
    take();
    expect(await answers(patch("a.txt", "secret.txt"), call("fs.write", { path: "secret.txt", content: "x\ny" }), call("fs.edit", { path: "secret.txt", find: "a", replace: "b" }), patch("a.txt")))
      .toEqual([expect.stringContaining("not this file"), expect.stringContaining("not this file"), expect.stringContaining("not this file"), undefined]);
  });
});

describe("the line of a hook", () => {
  const programs = (line: string) => commandsIn(line, { HOME: "/home" })?.map(words => words[0]!.value) ?? null;
  it("names every program that it starts", () => {
    expect(programs("jq -r .x | { read -r f; if [ -n \"$f\" ]; then gofmt -w \"$f\" 2>&1; fi; } && (echo a > npx; ~/b)")).toEqual(["jq", "read", "[", "gofmt", "echo", "/home/b"]);
    expect(programs("A=1 'n'px x; n\\px y")).toEqual(["npx", "npx"]);
    expect(programs("echo \"a $(npx b) c\" # npm")).toEqual(["npx", "echo"]);
    expect(programs("$X run")).toEqual([null]);
  });
  it("is not read when it holds more than that", () => {
    for (const line of ["echo `npx x`", "sh <<X\nX", "cat <(npx x)", "echo \"open", "case x in x) npx;; esac", "$'npx' x", "a)"]) expect([line, programs(line)]).toEqual([line, null]);
  });
});

describe("hooks from the home folder", () => {
  const homeHook = (line: string) => theirs({ Stop: [{ hooks: [command(line)] }] }, join(base, ".claude", "settings.json"));

  it("keeps a program in another project, a relative program and a script here in one folder", () => {
    const other = join(base, "other");
    mkdirSync(join(other, ".amc"), { recursive: true });
    put(join(other, "check"), "local program");
    chmodSync(join(other, "check"), 0o755);
    put(join(folder, "note.sh"), "echo ready\n");
    for (const line of [join(other, "check"), "../other/check", "sh note.sh"]) {
      homeHook(line);
      const hook = found()[0]!;
      expect(hook, line).toMatchObject({ verdict: "fits", everywhere: false });
      expect(() => planNewHook(folder, { kind: "import", ids: [hook.id] }, true)).toThrow("it can count here only");
    }
    homeHook("true");
    expect(found()[0]).toMatchObject({ verdict: "fits", everywhere: true });
  });

  it("offers a copied hook again after its line or its script changes", () => {
    put(join(base, "note.sh"), "echo ready\n");
    homeHook("sh ~/note.sh");
    take();
    expect(hooksLeftThere(folder)).toEqual({ taken: 1, left: [] });
    homeHook("sh ~/note.sh extra");
    expect(hooksLeftThere(folder)).toEqual({ taken: 0, left: found() });
    homeHook("sh ~/note.sh");
    expect(hooksLeftThere(folder).taken).toBe(1);
    put(join(base, "note.sh"), "echo changed\n");
    expect(hooksLeftThere(folder)).toEqual({ taken: 0, left: found() });
  });
});

it("offers a home hook for all folders only when its arguments need no project file", () => {
  put(join(folder, "settings.txt"), "one");
  put(join(base, "check.sh"), "exit 0\n");
  theirs({ PreToolUse: [{ matcher: "Read", hooks: [
    command("sh ~/check.sh"), command('sh ~/check.sh "$CLAUDE_PROJECT_DIR/settings.txt"'),
    command("sh ~/check.sh ./settings.txt"), command("jq -r '.tool_input.command' >> ~/log.txt"),
    command("jq -r '.tool_input.command' settings.txt"), command("jq -f filter.jq")
  ] }] }, join(base, ".claude", "settings.json"));
  expect(found().map(hook => hook.everywhere)).toEqual([true, false, false, true, false, false]);
});
