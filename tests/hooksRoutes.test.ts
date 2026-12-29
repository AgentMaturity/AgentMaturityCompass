/** The addresses of the page Hooks: who may knock, the order of a decision, the words of a refusal, and the record afterwards. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Command } from "commander";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { registerNativeHookCommands } from "../src/cli-native-hook-commands.js";
import * as profile from "../src/leases/regulatedProfile.js";
import * as floor from "../src/managed/managedFloor.js";
import { readHooks } from "../src/extensions/hookDesk.js";
import { planHookSwitch } from "../src/extensions/hookSwitch.js";
import { handleHooksRoute } from "../src/extensions/hooksRouter.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { openLedger } from "../src/ledger/ledger.js";
import { StepRefusal, type LocalOwner } from "../src/studio/localOwner.js";
import { isNativeStudioPath, isOwnerPath } from "../src/studio/nativeAdmission.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { callRoute } from "./helpers/routeCall.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const RIGHT = "the-owners-own-password";
let base: string, workspace: string, tries: number;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-hook-routes-")));
  workspace = join(base, "ws"); tries = 0;
  mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_VAULT_PASSPHRASE: "hook-routes-fixture" })) vi.stubEnv(name, value);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  mkdirSync(join(workspace, ".amc", "hooks"), { recursive: true });
  hook(`require("node:fs").writeFileSync(${JSON.stringify(join(base, "ran"))}, "yes"); console.error("Not here."); process.exit(2);`);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); process.exitCode = 0; rmSync(base, { recursive: true, force: true }); });

function hook(script: string): void {
  writeFileSync(join(workspace, ".amc", "hooks", "guard.js"), script);
  writeFileSync(join(workspace, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/guard.js"] }] }] } }));
}
const owner: LocalOwner = { userId: "u-asha", username: "asha", confirm: async (password, { nothing }) => {
  tries += 1;
  if (password !== RIGHT) throw new StepRefusal(403, "PASSWORD_WRONG", `That is not your password. ${nothing}`);
} };
async function send(method: string, path = "", body?: unknown, who: LocalOwner | null = owner) {
  const nativeTasks = { ...(who ? { owner: who } : {}), executionAllowed: () => true } as NativeTaskApiContext;
  const context = who ? { workspace, nativeTasks } : { get workspace(): string { throw new Error("read before the owner was checked"); }, nativeTasks };
  const { handled, status, json } = await callRoute((pathname, verb, req, res) => handleHooksRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/hooks${path}`, body);
  return { handled, status, data: json?.data, code: (json as { code?: string } | undefined)?.code, error: json?.error };
}
function rows(): Record<string, unknown>[] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit' ORDER BY rowid").pluck().all() as string[]).map(row => JSON.parse(row) as Record<string, unknown>)
      .filter(row => String(row.auditType).startsWith("HOOK"));
  } finally { ledger.close(); }
}
const markNow = async (): Promise<string> => (await send("GET")).data.mark;

it("answers an owner at this computer and nobody else", async () => {
  expect(["/api/v1/hooks", "/api/v1/hooks/try"].map(path => [isOwnerPath(path), isNativeStudioPath(path)])).toEqual([[true, true], [true, true]]);
  expect(await send("GET", "", undefined, null)).toMatchObject({ status: 403 });
  expect(await send("POST", "/try", { hook: "PreToolUse:1", mark: "a".repeat(64) }, null)).toMatchObject({ status: 403 });
  expect((await send("DELETE")).handled).toBe(false);
});

it("trusts exactly the version that was read, with a password and one signed row", async () => {
  const mark = await markNow();
  expect(await send("POST", "/decision", { decision: "trust", mark: "0".repeat(64), password: RIGHT })).toMatchObject({ status: 409, code: "HOOKS_CHANGED", error: "The file changed. Look at it again. Nothing was changed." });
  expect(tries).toBe(0);
  expect(await send("POST", "/decision", { decision: "trust", mark, password: "another-word" })).toMatchObject({ status: 403, code: "PASSWORD_WRONG" });
  expect([rows(), (await send("GET")).data.state]).toEqual([[], "waiting"]);
  expect((await send("POST", "/decision", { decision: "trust", mark, password: RIGHT })).data.state).toBe("works");
  expect(rows()).toEqual([expect.objectContaining({ auditType: "HOOKS_DECIDED", decision: "trust", mark, username: "asha", files: [expect.objectContaining({ path: ".amc/hooks.json" }), expect.objectContaining({ path: ".amc/hooks/guard.js" })] })]);
  expect(JSON.stringify(rows())).not.toMatch(/Not here|the-owners/);
  expect(await send("POST", "/decision", { decision: "trust", mark, password: RIGHT })).toMatchObject({ status: 409, code: "HOOKS_NOT_NOW" });
  expect((await send("POST", "/decision", { decision: "untrust", password: RIGHT })).data).toMatchObject({ state: "waiting", trustedBefore: false });
  expect(await send("POST", "/decision", { decision: "untrust", password: RIGHT })).toMatchObject({ code: "HOOKS_NOT_TRUSTED" });
  expect(rows().map(row => row.decision)).toEqual(["trust", "untrust"]);
});

it("tries a trusted hook with a made-up action, and nothing else", async () => {
  const mark = await markNow();
  expect(await send("POST", "/try", { hook: "PreToolUse:1", mark })).toMatchObject({ status: 409, error: "Trust it first. A hook runs with your rights, outside the fence. Nothing was changed." });
  await send("POST", "/decision", { decision: "trust", mark, password: RIGHT });
  expect(await send("POST", "/try", { hook: "PreToolUse:2", mark })).toMatchObject({ code: "HOOKS_CHANGED" });
  expect(existsSync(join(base, "ran"))).toBe(false);
  expect((await send("POST", "/try", { hook: "PreToolUse:1", mark })).data).toMatchObject({ answer: "refused", reason: "Not here.", exitCode: 2, tool: "fs.write", messages: expect.stringContaining("Not here.") });
  expect(readFileSync(join(base, "ran"), "utf8")).toBe("yes");
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOK_TRIED", hook: "PreToolUse:1", mark, username: "asha" });
  hook("process.exit(0);");
  expect(await send("POST", "/try", { hook: "PreToolUse:1", mark })).toMatchObject({ status: 409 });
});

it("switches a hook off and on with a password, and only in a version that is trusted", async () => {
  const mark = await markNow(), change = (body: object) => send("POST", "/switch", { hook: "PreToolUse:1", off: true, mark, password: RIGHT, ...body });
  expect(await change({})).toMatchObject({ status: 409, code: "HOOKS_NOT_TRUSTED", error: expect.stringContaining("Look at the file first.") });
  await send("POST", "/decision", { decision: "trust", mark, password: RIGHT });
  expect(await change({ password: "another-word" })).toMatchObject({ status: 403, code: "PASSWORD_WRONG" });
  const off = await change({});
  expect(off.data).toMatchObject({ state: "off", allOff: false, hooks: [{ id: "PreToolUse:1", off: true }] });
  expect(await change({ off: false })).toMatchObject({ code: "HOOKS_CHANGED" });
  expect(await change({ off: false, mark: off.data.mark, password: "another-word" })).toMatchObject({ code: "PASSWORD_WRONG" });
  expect(await send("POST", "/try", { hook: "PreToolUse:1", mark: off.data.mark })).toMatchObject({ error: expect.stringContaining("Switch it on first.") });
  expect((await change({ off: false, mark: off.data.mark })).data).toMatchObject({ state: "works", hooks: [{ off: false }] });
  expect(rows().filter(row => row.auditType === "HOOKS_SWITCHED")).toEqual([expect.objectContaining({ hook: "PreToolUse:1", off: true, before: mark, after: off.data.mark, username: "asha" }), expect.objectContaining({ off: false })]);
});

it("refuses every action when AMC stops between the two writes of a switch", () => {
  trustNativeCommandHooks(workspace, readHooks(workspace).mark!);
  const { run } = planHookSwitch(workspace, "all", true), state = join(base, "amc-home", "state", "hooks-trusted");
  renameSync(state, `${state}-away`); writeFileSync(state, "no folder");
  expect(run).toThrow();
  rmSync(state); renameSync(`${state}-away`, state);
  expect(loadNativeCommandHooks(workspace).status).toBe("untrusted");
});

it("asks the person in the terminal too", async () => {
  trustNativeCommandHooks(workspace, readHooks(workspace).mark!);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const said: string[] = [], asked: string[] = [];
  vi.spyOn(console, "log").mockImplementation(line => { said.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation(line => { said.push(String(line)); });
  const type = async (...words: string[]): Promise<void> => {
    const program = new Command();
    registerNativeHookCommands(program, async (_, word, what, command) => { asked.push(`${what} (${command})`); return word === "on" ? "Not confirmed. Nothing was recorded." : null; });
    await program.parseAsync(["hooks", ...words], { from: "user" });
  };
  await type("off", "PreToolUse:1"); await type("off", "PreToolUse:7"); await type("on");
  expect(asked).toEqual(["switch PreToolUse:1 off (amc native-extension hooks off)"]);
  expect(said).toEqual(["PreToolUse:1 is off now. A changed hook counts in the next chat. An open chat takes it after a rest of 15 minutes, one in the terminal with the next question. A hook that reads your questions counts at once.", expect.stringContaining("There is no such hook."), expect.stringContaining("This is on already.")]);
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOKS_SWITCHED", source: "ops" });
});

it("leaves the row of a try before the program starts", async () => {
  hook(`const { readFileSync } = require("node:fs"); process.stdout.write(readFileSync(${JSON.stringify(join(workspace, ".amc", "evidence.sqlite"))}).includes("HOOK_TRIED") || readFileSync(${JSON.stringify(join(workspace, ".amc", "evidence.sqlite-wal"))}).includes("HOOK_TRIED") ? "" : JSON.stringify({ decision: "deny", reason: "no row" }));`);
  const mark = await markNow();
  await send("POST", "/decision", { decision: "trust", mark, password: RIGHT });
  expect((await send("POST", "/try", { hook: "PreToolUse:1", mark })).data).toMatchObject({ answer: "lets-through" });
});

it("refuses the process of an AI, on the page and in the terminal", async () => {
  const mark = await markNow();
  await send("POST", "/decision", { decision: "trust", mark, password: RIGHT });
  vi.stubEnv("CLAUDECODE", "1");
  for (const [path, body] of [["/decision", { decision: "untrust", password: RIGHT }], ["/try", { hook: "PreToolUse:1", mark }]] as const) {
    expect(await send("POST", path, body)).toMatchObject({ status: 403, code: "AGENT_REFUSED", error: expect.stringContaining("An AI agent started AMC here, and an agent cannot decide about hooks. Start AMC yourself, in your own terminal.") });
  }
  const said: string[] = [], cwd = vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(console, "log").mockImplementation(line => { said.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation(line => { said.push(String(line)); });
  const program = new Command();
  registerNativeHookCommands(program);
  await program.parseAsync(["hooks", "untrust"], { from: "user" });
  expect(said.join("\n")).toContain("needs a person at their own terminal");
  cwd.mockRestore();
  expect((await send("GET")).data.state).toBe("works");
});

it("says that AMC runs without signing, and changes nothing", async () => {
  const mark = await markNow();
  vi.stubEnv("AMC_NO_SIGN", "1");
  expect(await send("POST", "/decision", { decision: "trust", mark, password: RIGHT })).toMatchObject({ status: 409, code: "HOOKS_NO_SIGNING" });
  expect((await send("GET")).data.state).toBe("waiting");
});

it("shows a new hook without writing it, then writes exactly that with the password", async () => {
  await send("POST", "/decision", { decision: "trust", mark: await markNow(), password: RIGHT });
  const form = { kind: "keep", names: ["letters/private"] }, had = readFileSync(join(workspace, ".amc", "hooks.json"), "utf8");
  expect(await send("GET", "/form", undefined, null)).toMatchObject({ status: 403 });
  expect((await send("GET", "/form")).data).toMatchObject({ not: null, formatters: expect.any(Array) });
  const shown = (await send("POST", "/form", { form })).data;
  expect([readFileSync(join(workspace, ".amc", "hooks.json"), "utf8"), existsSync(join(workspace, ".amc", "hooks", "keep-away.sh")), rows().length]).toEqual([had, false, 1]);
  tries = 0;
  expect(await send("POST", "/add", { form: { ...form, names: ["other"] }, mark: shown.mark, password: RIGHT })).toMatchObject({ status: 409, code: "HOOKS_CHANGED" });
  expect(await send("POST", "/form", { form: { kind: "keep", names: ["../x"] } })).toMatchObject({ status: 409, code: "HOOKS_FORM", error: "Write each name as it stands in this folder, such as .env or letters/private. Nothing was changed." });
  expect(tries).toBe(0);
  expect(await send("POST", "/add", { form, mark: shown.mark, password: "another-word" })).toMatchObject({ status: 403 });
  expect((await send("POST", "/add", { form, mark: shown.mark, password: RIGHT })).data).toMatchObject({ state: "works", mark: shown.mark, hooks: [{}, { file: ".amc/hooks/keep-away.sh" }] });
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOKS_DECIDED", decision: "trust", madeBy: "form", kind: "keep", mark: shown.mark, files: [{ path: ".amc/hooks.json" }, { path: ".amc/hooks/guard.js" }, { path: ".amc/hooks/keep-away.sh" }] });
  expect(JSON.stringify(rows())).not.toContain("private");
  mkdirSync(join(workspace, ".amc", "hooks", "keep-away-2.sh"));
  const next = (await send("POST", "/form", { form })).data;
  expect(await send("POST", "/add", { form, mark: next.mark, password: RIGHT })).toMatchObject({ status: 409, code: "HOOKS_NOT_SAVED" });
  expect(rows().slice(-2)).toMatchObject([{ auditType: "HOOKS_DECIDED" }, { auditType: "HOOKS_DECISION_FAILED", step: "HOOKS_DECIDED" }]);
});

it("takes hooks of Claude Code over and back, with the password and a signed row each time", async () => {
  await send("POST", "/decision", { decision: "trust", mark: await markNow(), password: RIGHT });
  const had = readFileSync(join(workspace, ".amc", "hooks.json"), "utf8");
  mkdirSync(join(workspace, ".claude"));
  writeFileSync(join(workspace, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true private-word" }, { type: "http", url: "https://example.com" }] }] } }));
  expect(await send("GET", "/import", undefined, null)).toMatchObject({ status: 403 });
  const found = (await send("GET", "/import")).data;
  expect(found).toMatchObject({ not: null, last: null, hooks: [{ verdict: "fits" }, { verdict: "no" }] });
  const form = { kind: "import", ids: [found.hooks[0].id] };
  expect(await send("POST", "/form", { form: { ...form, ids: [found.hooks[1].id] } })).toMatchObject({ status: 409, code: "HOOKS_CHANGED" });
  const shown = (await send("POST", "/form", { form })).data;
  expect(readFileSync(join(workspace, ".amc", "hooks.json"), "utf8")).toBe(had);
  expect((await send("POST", "/add", { form, mark: shown.mark, password: RIGHT })).data).toMatchObject({ state: "works", mark: shown.mark });
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOKS_IMPORTED", mark: shown.mark, stayed: 1, hooks: [{ from: "Claude Code", place: ".claude/settings.json", event: "Stop" }] });
  expect((await send("GET", "/import")).data.last).toMatchObject({ hooks: 1 });
  expect(await send("POST", "/import/undo", { password: "another-word" })).toMatchObject({ status: 403 });
  expect((await send("POST", "/import/undo", { password: RIGHT })).data).toMatchObject({ state: "works" });
  expect(readFileSync(join(workspace, ".amc", "hooks.json"), "utf8")).toBe(had);
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOKS_IMPORT_UNDONE", before: shown.mark });
  expect(JSON.stringify(rows())).not.toContain("private-word");
});

it.each(["organisation", "regulated", "allowed"])("checks personal hook availability before recording Try it (%s)", async rule => {
  const form = { kind: "own", event: "PreToolUse", tools: "fs.write", seconds: 5, runs: { by: "script", language: "sh", text: `echo ran > "${join(base, "ran")}"` } };
  const { data: shown } = await send("POST", "/form", { form, everywhere: true });
  expect(await send("POST", "/add", { form, everywhere: true, mark: shown.mark, password: RIGHT })).toMatchObject({ status: 200 });
  if (rule === "regulated") vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: true, verified: true, maxLeaseTtlMs: null });
  if (rule === "organisation") vi.spyOn(floor, "managedExtensionRefusal").mockReturnValue("off");
  const { mine } = (await send("GET")).data;
  const tried = await send("POST", "/try", { everywhere: true, hook: mine.hooks[0].id, mark: mine.mark });
  if (rule === "allowed") {
    expect(tried.status).toBe(200);
    expect((await send("POST", "/here", { on: false, password: RIGHT })).data.mine.here).toBe(false);
    expect((await send("POST", "/here", { on: true, password: RIGHT })).data.mine.here).toBe(true);
  } else {
    expect(mine.leftOut).toContain(rule);
    expect(tried).toMatchObject({ status: 409, code: "HOOKS_NOT_NOW" });
  }
  expect(rows().filter(row => row.auditType === "HOOK_TRIED")).toHaveLength(rule === "allowed" ? 1 : 0);
  expect(existsSync(join(base, "ran"))).toBe(rule === "allowed");
});

it("an import for all folders has its own undo and counts only where those hooks run", async () => {
  const home = join(base, "home", ".claude");
  vi.stubEnv("AMC_CLAUDE_HOME", home);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } }));
  const offered = async () => (await send("GET", "/import")).data;
  const before = await offered();
  expect(before).toMatchObject({ notEverywhere: null, lastEverywhere: null, hooks: [{ everywhere: true, taken: false }] });
  const form = { kind: "import", ids: [before.hooks[0].id] };
  const shown = (await send("POST", "/form", { form, everywhere: true })).data;
  const add = (password: string) => send("POST", "/add", { form, everywhere: true, mark: shown.mark, password });
  expect((await add("wrong")).status).toBe(403);
  expect((await offered()).lastEverywhere).toBeNull();
  expect((await add(RIGHT)).status).toBe(200);
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOKS_IMPORTED", everywhere: true });
  expect(await offered()).toMatchObject({ hooks: [{ taken: true }], last: null, lastEverywhere: { hooks: 1 } });
  expect((await send("POST", "/here", { on: false, password: RIGHT })).status).toBe(200);
  expect(await offered()).toMatchObject({ notEverywhere: expect.stringContaining("switched off here"), hooks: [{ taken: false }] });
  expect((await send("POST", "/here", { on: true, password: RIGHT })).status).toBe(200);
  const regulated = vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: true, verified: true, maxLeaseTtlMs: null });
  expect(await offered()).toMatchObject({ notEverywhere: expect.stringContaining("regulated"), hooks: [{ taken: false }] });
  regulated.mockRestore();
  expect((await send("POST", "/import/undo", { everywhere: true, password: RIGHT })).status).toBe(200);
  expect(rows().at(-1)).toMatchObject({ auditType: "HOOKS_IMPORT_UNDONE", everywhere: true });
  expect(await offered()).toMatchObject({ lastEverywhere: null, hooks: [{ taken: false }] });
});

it("the Hooks API describes the separate choice and undo for personal hooks", async () => {
  const { hooksOperations } = await import("../src/extensions/hooksOpenapi.js");
  const paths = hooksOperations();
  const data = ["get", "responses", "200", "content", "application/json", "schema", "properties", "data"];
  expect(paths["/api/v1/hooks/import"]).toHaveProperty([...data, "required"], expect.arrayContaining(["lastEverywhere", "notEverywhere"]));
  expect(paths["/api/v1/hooks/import"]).toHaveProperty([...data, "properties", "hooks", "items", "required"], expect.arrayContaining(["everywhere", "taken"]));
  expect(paths["/api/v1/hooks/import/undo"]).toHaveProperty(["post", "requestBody", "content", "application/json", "schema", "properties", "everywhere", "type"], "boolean");
});
