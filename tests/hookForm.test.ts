/** A new hook by the form: what the person reads is what stands in the folder afterwards, and what may not be made. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hookFormBody, planNewHook, type HookForm } from "../src/extensions/hookForm.js";
import { openPersonHooks, startForAllFolders, switchPersonHooksHere } from "../src/extensions/personHooks.js";
import { readHooks, readHooksHere } from "../src/extensions/hookDesk.js";
import { planHookTry } from "../src/extensions/hookSteps.js";
import * as profiles from "../src/leases/regulatedProfile.js";
import { planHookSwitch } from "../src/extensions/hookSwitch.js";
import { loadNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { workspaceNativeHooks } from "../src/extensions/nativeHookRuntime.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let base: string, folder: string, program: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-hook-form-")));
  folder = join(base, "ws"); program = join(base, "programs", "my-check");
  mkdirSync(join(folder, ".amc"), { recursive: true }); mkdirSync(join(base, "programs"));
  writeFileSync(program, "#!/bin/sh\nexit 0\n"); chmodSync(program, 0o755);
  for (const [name, value] of Object.entries({ HOME: base, AMC_HOME: join(base, "home"), AMC_VAULT_PASSPHRASE: "hook-form-fixture" })) vi.stubEnv(name, value);
  trustFolderForTest(folder);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(base, { recursive: true, force: true }); });

const text = (path: string): string => readFileSync(join(folder, path), "utf8");
const keep: HookForm = { kind: "keep", names: [".env", " Letters/Private/ "] };
const own = (more: Partial<Extract<HookForm, { kind: "own" }>> = {}): HookForm => ({ kind: "own", event: "PreToolUse", tools: "fs.write, fs.edit", seconds: 10, runs: { by: "script", language: "sh", text: "exit 0" }, ...more });
const byProgram = (path: string): HookForm => own({ runs: { by: "program", path } });
const add = (form: HookForm) => { const { shown, step } = planNewHook(folder, form); step(shown.mark).run(); return shown; };
const refusal = (form: HookForm): string => { try { planNewHook(folder, form); return "made"; } catch (error) { return (error as Error).message.replace(" Nothing was changed.", ""); } };

describe.skipIf(process.platform === "win32")("a new hook", () => {
  it("follows the current path and home settings for personal hook programs", () => {
    const from = join(base, "from"), via = join(folder, "via");
    symlinkSync(program, via);
    symlinkSync(via, from);
    expect(startForAllFolders(folder, from)).toEqual(expect.stringContaining("folder where the AI works"));
    expect(startForAllFolders(folder, program)).toMatchObject({ program });
    mkdirSync(join(base, ".amc", "diagnostics"), { recursive: true });
    expect(startForAllFolders(folder, program)).toMatchObject({ program });
    writeFileSync(join(base, ".amc", "settings.json"), "{}");
    expect(startForAllFolders(folder, program)).toEqual(expect.stringContaining("holds .amc"));
    renameSync(join(base, ".amc"), join(base, "old"));
    mkdirSync(join(base, ".git"));
    expect(startForAllFolders(folder, program)).toEqual(expect.stringContaining("holds .git"));
  });

  it("checks the current project profile when trying a personal hook", async () => {
    const plan = planNewHook(folder, byProgram(program), true);
    plan.step(plan.shown.mark).run();
    const tryHook = () => planHookTry(folder, "PreToolUse:1", plan.shown.mark, true);
    await expect(tryHook().run()).resolves.toMatchObject({ answer: "lets-through", exitCode: 0 });
    const pending = tryHook();
    vi.spyOn(profiles, "regulatedLeaseProfile").mockReturnValue({ regulated: true, verified: true, maxLeaseTtlMs: null });
    expect(tryHook).toThrow(/regulated/);
    await expect(pending.run()).resolves.toMatchObject({ answer: "refused", exitCode: null, reason: expect.stringContaining("regulated") });
  });

  it("writes exactly what the person read, trusts it, and it works", async () => {
    const shown = add(keep), load = loadNativeCommandHooks(folder);
    expect(shown.writes.map(({ path }) => path)).toEqual([".amc/hooks/keep-away.sh", ".amc/hooks.json"]);
    for (const one of shown.writes) expect(text(one.path)).toBe(one.text);
    expect(load).toMatchObject({ status: "trusted", mark: shown.mark });
    const card = readHooks(folder).hooks[0]!;
    expect([card.sentence, card.notes]).toEqual([shown.sentence, [{ name: "why", text: "Keeps the AI away from: .env, Letters/Private" }]]);
    expect(shown.counts).toBe("Chats that are open now go on without it. The next chat has it.");
    const hooks = workspaceNativeHooks(folder, () => null)!;
    const call = (name: string, args: Record<string, unknown>): ToolExecution => ({ token: "t", callId: "c1", rootCallId: "c1", name, agentId: "default", workspace: folder, actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: args, parentToken: null });
    const answers: (string | undefined)[] = [];
    for (const one of [call("fs.read", { path: "letters/PRIVATE/a.txt" }), call("fs.write", { path: ".env", content: "x".repeat(40_000) }), call("bash", { command: "cat .env" }), call("fs.read", { path: "a.txt" }), call("fs.write", { path: "a.txt", content: "x" })]) {
      await hooks.prepare(one); answers.push(hooks.guard(one));
    }
    expect(answers.map(one => one?.includes("A person keeps") === true)).toEqual([true, true, true, false, false]);
    expect(answers.slice(3)).toEqual([undefined, undefined]);
  });

  it("lets a large file through that names nothing", async () => {
    add(keep);
    const hooks = workspaceNativeHooks(folder, () => null)!, large = { token: "t", callId: "c1", rootCallId: "c1", name: "fs.write", agentId: "default", workspace: folder, actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
      arguments: { path: "a.txt", content: "x".repeat(40_000) }, parentToken: null } as ToolExecution;
    await hooks.prepare(large);
    expect(hooks.guard(large)).toBeUndefined();
  });

  it("joins the hooks that are there, under a free name, and says that open chats stop", () => {
    add(keep);
    mkdirSync(join(folder, ".amc", "hooks"), { recursive: true });
    const shown = add({ kind: "keep", names: ["a.txt"] });
    expect(shown.writes[0]!.path).toBe(".amc/hooks/keep-away-2.sh");
    expect(shown.beside.map(({ path }) => path)).toEqual([".amc/hooks/keep-away.sh"]);
    expect(shown.counts).toBe("Chats that use this folder now refuse every action until they start again.");
    expect(add(byProgram(program)).counts).toBe("Chats that are open now go on without it. The next chat has it.");
    expect(readHooks(folder)).toMatchObject({ state: "works", hooks: [{ file: ".amc/hooks/keep-away.sh" }, { file: ".amc/hooks/keep-away-2.sh" }, { program: "my-check", seconds: 10 }] });
  });

  it("computes the fingerprint of the version that comes out, wherever the new file stands", () => {
    mkdirSync(join(folder, ".amc", "hooks", "b"), { recursive: true });
    for (const name of ["a.sh", "b/x.sh", "z.sh"]) writeFileSync(join(folder, ".amc", "hooks", name), "exit 0\n");
    const shown = add(own());
    expect(shown.beside).toHaveLength(3);
    expect(loadNativeCommandHooks(folder)).toMatchObject({ status: "trusted", mark: shown.mark });
    expect(text(".amc/hooks/pre-tool-use.sh")).toBe("exit 0\n");
  });

  it("keeps hooks that are switched off, and says when the new one waits with them", () => {
    add(keep);
    planHookSwitch(folder, "all", true).run();
    const shown = add(own());
    expect(shown.warnings).toContain("All hooks are off for now, so this one runs when you switch them on again.");
    expect(readHooks(folder)).toMatchObject({ state: "off", allOff: true, hooks: [{}, {}] });
  });

  it("leaves a version that nobody trusts when it stops in the middle, and nothing at all when the file changed before", () => {
    const first = planNewHook(folder, keep);
    first.step(first.shown.mark).run();
    const next = planNewHook(folder, own()), { run } = next.step(next.shown.mark);
    mkdirSync(join(folder, ".amc", "hooks", "pre-tool-use.sh"));
    expect(run).toThrow();
    expect([readHooks(folder).state, readdirSync(join(folder, ".amc", "hooks"))]).toEqual(["works", ["keep-away.sh", "pre-tool-use.sh"]]);
    rmSync(join(folder, ".amc", "hooks", "pre-tool-use.sh"), { recursive: true });
    chmodSync(join(folder, ".amc"), 0o555);
    try { expect(run).toThrow(); } finally { chmodSync(join(folder, ".amc"), 0o755); }
    expect(readHooks(folder).state).toBe("changed"); // the script is there, the file is not: AMC refuses until somebody looks
    expect(refusal(own())).toBe("Look at the changed file first.");
    expect(run).toThrow("The file changed.");
  });

  it("refuses another version than the one that was read", () => {
    const { shown, step } = planNewHook(folder, keep);
    expect(() => step("0".repeat(64))).toThrow("Something changed since you looked.");
    expect(planNewHook(folder, { kind: "keep", names: [".env"] }).shown.mark).not.toBe(shown.mark);
    expect(existsSync(join(folder, ".amc", "hooks"))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("what the form refuses", () => {
  it("refuses programs that an AI could change, wrappers and patterns, in words for a person", () => {
    writeFileSync(join(folder, "tool"), "#!/bin/sh\n"); chmodSync(join(folder, "tool"), 0o755);
    expect(refusal(byProgram(join(folder, "tool")))).toBe("This program stands in the folder where the AI works, so an AI could change it. Choose one that stands outside.");
    expect(refusal(byProgram("/usr/bin/env"))).toContain("cannot run a wrapper");
    expect(refusal(byProgram("/no/such/program"))).toBe("AMC did not find this program. Write its whole path, such as /usr/local/bin/my-check.");
    expect(refusal(byProgram("my-check"))).toContain("Write its whole path");
    chmodSync(program, 0o644);
    expect(refusal(byProgram(program))).toContain("cannot start this program");
    for (const tools of ["fs\\..*", "fs.(read|write)", "^bash$"]) expect(refusal(own({ tools }))).toBe("Name the tools exactly, or the start of a name with *.");
    expect(refusal({ kind: "format", formatter: "eslint" })).toContain("does not find this program");
  });

  it("warns about settings in the folder and about a tool that AMC does not have", () => {
    expect(planNewHook(folder, { ...byProgram(program), tools: "Write|mcp_*" } as HookForm).shown.warnings).toEqual(["AMC itself has no tool with the name Write. The hook runs only when such a tool is there.",
      "If this program takes its settings from this folder and these can be a program, an AI could write them."]);
    expect(planNewHook(folder, own({ event: "Stop", tools: "bash" })).shown.writes[1]!.text).not.toContain("matcher");
  });

  it("refuses names that it could not compare, or that fit everything", () => {
    for (const [names, words] of [[["../a"], "as it stands"], [["/etc"], "as it stands"], [["~/x"], "as it stands"], [["b\u00fcro.txt"], "letters A to Z"], [["a$(b)"], "letters A to Z"], [["a'b"], "letters A to Z"], [["a\nb"], "letters A to Z"], [["*"], "too many"], [["*.a"], "too many"], [["  "], "at least one"]] as const) {
      expect([names, refusal({ kind: "keep", names: [...names] })]).toEqual([names, expect.stringContaining(words)]);
    }
    expect(hookFormBody.safeParse({ kind: "own", event: "PreToolUse", tools: "", seconds: 61, runs: { by: "program", path: "/x" } }).success).toBe(false);
  });

  it("waits until the folder is trusted and every hook was looked at", () => {
    writeFileSync(join(folder, ".amc", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: program }] }] } }));
    expect(refusal(keep)).toBe("Look at the hooks that wait first.");
    const other = join(base, "other");
    mkdirSync(other);
    expect(() => planNewHook(other, keep)).toThrow("Trust this folder first");
  });
});

describe("hooks in all my folders", () => {
  function copy(directory: string, executable = true): string {
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "my-check");
    writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: executable ? 0o700 : 0o600 });
    return file;
  }

  it.each([".git", ".amc"])("shows the reason for a program beside %s and offers the folder choice", marker => {
    mkdirSync(join(base, "programs", marker));
    const why = marker === ".git" ? "a project" : "a folder that holds .amc";
    expect(() => planNewHook(folder, byProgram(program), true)).toThrow(expect.objectContaining({
      code: "HOOKS_FORM", message: expect.stringContaining(why)
    }));
    expect(() => planNewHook(folder, byProgram(program), true)).toThrow(/Only in this folder/);
    const mine = openPersonHooks();
    expect(() => planNewHook(mine, byProgram(program))).toThrow(/somewhere else\. Nothing was changed/);
    expect(readHooks(mine).state).toBe("none");
    add(byProgram(program));
    expect(readHooks(folder).hooks[0]?.stopped).toBeNull();
  });

  it("checks the program and the links along its path", () => {
    const inside = copy(folder), link = join(base, "outside");
    symlinkSync(inside, link);
    for (const path of [inside, link, ...(existsSync(inside.toUpperCase()) ? [inside.toUpperCase()] : [])]) {
      expect(() => planNewHook(folder, byProgram(path), true)).toThrow(/folder where the AI works/);
    }
    for (const path of [join(base, "missing"), base + "/programs/../programs/my-check"]) {
      expect(startForAllFolders(folder, path)).toContain("AMC cannot find out where it stands");
    }
    expect(startForAllFolders(folder, "./missing")).toContain("AMC found no");
    mkdirSync(join(base, "project", ".git"), { recursive: true });
    const through = join(base, "project", "link");
    symlinkSync(program, through);
    expect(startForAllFolders(folder, through)).toContain("is reached through");
    const bin = join(base, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(copy(join(base, "project")), join(bin, "script"));
    expect(startForAllFolders(folder, join(bin, "script"))).toContain("a project");
  });

  it.each([".nvm", ".pyenv", ".rbenv", ".asdf", ".local/share/uv", ".local/share/mise", ".local/pipx", "go/bin", ".cargo/bin", ".local/bin"])("allows %s in a home kept in Git", place => {
    mkdirSync(join(base, ".git"));
    const path = copy(join(base, place));
    expect(startForAllFolders(folder, path)).toMatchObject({ program: path });
    expect(startForAllFolders(folder, copy(join(base, "bin")))).toContain("a project");
    mkdirSync(join(base, place, "clone", ".git"), { recursive: true });
    expect(startForAllFolders(folder, copy(join(base, place, "clone")))).toContain("a project");
  });

  it("recognises AMC's own home files and refuses a workspace in the home folder", () => {
    const amc = join(base, ".amc");
    mkdirSync(amc);
    expect(startForAllFolders(folder, program)).toMatchObject({ program });
    for (const name of ["control-checkpoints", "control-checkpoints.shards", "diagnostics"]) mkdirSync(join(amc, name));
    expect(startForAllFolders(folder, program)).toMatchObject({ program });
    writeFileSync(join(amc, "settings"), "");
    expect(startForAllFolders(folder, program)).toContain("holds .amc");
  });

  it.each(["file", "link"])("treats a .amc %s as a workspace", kind => {
    if (kind === "file") writeFileSync(join(base, ".amc"), "");
    else symlinkSync(join(base, "programs"), join(base, ".amc"));
    expect(startForAllFolders(folder, program)).toContain("holds .amc");
  });

  it("passes over project copies and supplies only safe folders in PATH", () => {
    const project = join(base, "project"), good = join(base, "programs"), alias = join(base, "alias");
    mkdirSync(join(project, ".git"), { recursive: true });
    copy(project, false);
    mkdirSync(join(base, "two:places"));
    symlinkSync(join(base, "two:places"), alias);
    vi.stubEnv("PATH", [project, folder, alias, "", ".", "bin", good + "/.", good].join(":"));
    expect(startForAllFolders(folder, "my-check")).toEqual({ program, path: good });
    chmodSync(program, 0o600);
    expect(startForAllFolders(folder, "my-check")).toContain("no program that AMC can start");
    vi.stubEnv("PATH", project);
    expect(startForAllFolders(folder, "my-check")).toContain(project);
  });

  it("shows a stopped program on its own card only where the hook counts", () => {
    const { shown, step } = planNewHook(folder, byProgram(program), true);
    step(shown.mark).run();
    const card = () => readHooksHere(folder).mine.hooks[0]!;
    expect(card().stopped).toBeNull();
    mkdirSync(join(base, "programs", ".git"));
    expect(card().stopped).toContain("a project");
    switchPersonHooksHere(folder, true);
    expect(card().stopped).toBeNull();
    switchPersonHooksHere(folder, false);
    expect(card().stopped).toContain("a project");
  });
});

describe("a personal formatter chooses each program separately", () => {
  function executable(directory: string, name: string): string {
    mkdirSync(directory, { recursive: true });
    const path = join(directory, name);
    writeFileSync(path, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    return path;
  }

  it.each(["node", "prettier"])("uses a later %s when a project supplies the first one", name => {
    const first = join(base, "tools"), project = join(base, "project", "node_modules", ".bin"), last = join(base, "more");
    const rejected = executable(project, name);
    const wanted = executable(last, name);
    const other = executable(first, name === "node" ? "prettier" : "node");
    vi.stubEnv("PATH", [project, first, last, "/bin"].join(":"));
    const form = { kind: "format", formatter: "prettier" } as const;
    const script = planNewHook(folder, form, true).shown.writes[0]!.text;
    expect(script).toContain(wanted);
    expect(script).toContain(other);
    expect(script).not.toContain(rejected);
    const here = planNewHook(folder, form).shown.writes[0]!.text;
    expect(here).toContain(name === "node" ? project : rejected);
    expect(here).not.toContain("command -v readlink");
  });

  it("names the script language and offers the folder only when a local hook can use it", () => {
    const project = join(base, "project");
    executable(project, "sh");
    mkdirSync(join(project, ".git"));
    vi.stubEnv("PATH", project);
    expect(() => planNewHook(folder, own(), true)).toThrow(/Install sh .*Only in this folder/);
    expect(planNewHook(folder, own()).shown.writes[0]?.text).toBe("exit 0\n");
    vi.stubEnv("PATH", join(base, "empty"));
    expect(() => planNewHook(folder, own(), true)).toThrow(/put its folder first in AMC's PATH\. Nothing was changed\./);
  });
});

it("the keep-away preview names other programs and explains the limits of a search", () => {
  const { shown } = planNewHook(folder, keep);
  expect(shown.writes[1]!.text).toContain("folder_read|skill.load|mcp_*|acp_delegate*");
  expect(shown.warnings).toContainEqual(expect.stringContaining("search in a whole folder"));
  expect(shown.warnings).toContainEqual(expect.stringContaining("another AI program is refused"));
});

it("a new hook tries the same file as a named attachment", async () => {
  const { keptAwayByHooks } = await import("../src/extensions/keptAway.js");
  const shown = add({ kind: "keep", names: ["hooks-test.txt"] });
  const blocked = join(folder, "hooks-test.txt"), allowed = join(folder, "visible.txt");
  for (const path of [blocked, allowed]) writeFileSync(path, "some words\n");
  const trial = await planHookTry(folder, "PreToolUse:1", shown.mark).run();
  expect(trial).toMatchObject({ answer: "refused", exitCode: 2, tool: "fs.write" });
  expect(await keptAwayByHooks(folder, "default", [blocked, allowed])).toEqual(new Set([blocked]));
});

it.each([
  ["PermissionRequest", "fs.write", "hooks-test.txt"],
  ["PostToolUse", "fs.write", "empty"],
  ["UserPromptSubmit", null, "absent"],
  ["Stop", null, "absent"]
] as const)("trying a %s hook shows which files it gets without writing them", async (event, tool, messages) => {
  const text = [
    "cat >/dev/null",
    'case "${AMC_HOOK_FILES-absent}" in',
    '  "") echo empty >&2 ;;',
    '  absent) echo absent >&2 ;;',
    '  *) echo "${AMC_HOOK_FILES##*/}" >&2 ;;',
    "esac"
  ].join("\n");
  const shown = add(own({ event, runs: { by: "script", language: "sh", text } }));
  const tried = await planHookTry(folder, `${event}:1`, shown.mark).run();
  expect(tried).toMatchObject({ exitCode: 0, tool, messages });
  expect(existsSync(join(folder, "hooks-test.txt"))).toBe(false);
});
