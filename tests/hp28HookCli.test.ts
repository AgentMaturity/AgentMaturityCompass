import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerNativeHookCommands } from "../src/cli-native-hook-commands.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { loadAgentDefinitionsForRun, showAgentDefinitionSelection } from "../src/cli/agentDefinitionOptions.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/** HP-28/HP-25 in-process CLI surfaces: `hooks test PermissionRequest`, a gated folder, and `--list-agents` scope and clash. */
const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function folder(trust: boolean): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-cli-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-cli-home-")));
  dirs.push(root, home);
  vi.stubEnv("AMC_HOME", home);
  mkdirSync(join(root, ".amc", "hooks"), { recursive: true });
  if (trust) trustFolderForTest(root);
  return root;
}
async function hooksCli(root: string, args: string[]): Promise<string[]> {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { out.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { out.push(String(line)); });
  const cwd = process.cwd();
  process.chdir(root);
  try {
    const program = new Command().exitOverride();
    registerNativeHookCommands(program);
    await program.parseAsync(["hooks", ...args], { from: "user" });
  } finally { process.chdir(cwd); }
  return out;
}

describe("amc native-extension hooks test", () => {
  it("runs PermissionRequest handlers with a synthetic tool input and reports an ask", async () => {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "ask.js"), "console.log(JSON.stringify({decision:'ask'}))");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "fs.write", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/ask.js"] }] }] } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    const result = JSON.parse((await hooksCli(root, ["test", "PermissionRequest", "--json"])).join("\n")) as Record<string, unknown>;
    expect(result).toMatchObject({ event: "PermissionRequest", denyCapable: true, emitted: true, outcome: expect.stringMatching(/^ask/), runs: [{ decision: "ask" }] });
    expect(JSON.parse((await hooksCli(root, ["test", "PermissionRequest", "--tool", "bash", "--json"])).join("\n")).runs).toEqual([]);
  });

  it("L4/M3: hooks inspect warns when a PermissionRequest matcher reaches no built-in tool, and says what happens with no approval gate", async () => {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "ask.js"), "process.exit(0)");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "Write", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/ask.js"] }] }] } }));
    const inspected = JSON.parse((await hooksCli(root, ["inspect", "--json"])).join("\n")) as { handlers: { matchesBuiltinTools: string[] | null }[]; notes: string[] };
    expect(inspected.handlers[0]!.matchesBuiltinTools).toEqual([]);
    expect(inspected.notes.join(" ")).toMatch(/no approval gate/);
    const text = (await hooksCli(root, ["inspect"])).join("\n");
    expect(text).toMatch(/PermissionRequest #1 .*matches no built-in tool/);
    expect(text).toMatch(/no approval gate/);
  });

  it("HL-05: hooks inspect shows a handler's notes, escaped, in text and in --json", async () => {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "guard.js"), "process.exit(0)");
    const why = "Blocks \u001b[31mred\u001b[0m writes.";
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [
      { type: "command", command: [process.execPath, ".amc/hooks/guard.js"], why, source: "INC-7", reviewBy: "2027-01-31" },
      { type: "command", command: "/usr/bin/true" }] }] } }));
    const inspected = JSON.parse((await hooksCli(root, ["inspect", "--json"])).join("\n")) as { handlers: { controlNote?: Record<string, string> }[] };
    expect(inspected.handlers[0]!.controlNote).toEqual({ why: "Blocks \\u001b[31mred\\u001b[0m writes.", source: "INC-7", reviewBy: "2027-01-31" });
    expect(inspected.handlers[1]).not.toHaveProperty("controlNote");
    const text = (await hooksCli(root, ["inspect"])).join("\n");
    expect(text).not.toContain("\u001b");
    expect(text).toContain("  why: Blocks \\u001b[31mred\\u001b[0m writes.");
    expect(text).toContain("  source: INC-7");
    expect(text).toContain("  reviewBy: 2027-01-31");
    expect(text).not.toContain("removeWhen");
  });

  it("says why an untrusted folder's hooks do not run, and runs nothing", async () => {
    const root = folder(false);
    writeFileSync(join(root, ".amc", "hooks", "mark.js"), "require('fs').writeFileSync('ran','x')");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/mark.js"] }] }] } }));
    const out = await hooksCli(root, ["test", "Stop"]);
    expect(out.join("\n")).toContain("This folder's hooks do not run");
  });
});

describe("HL-15: amc native-extension hooks test --cases", () => {
  /** A trusted folder whose PreToolUse hook on fs.write denies a path that names "secret" and abstains otherwise. */
  function guarded(extraHandler: Record<string, unknown> = {}): string {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "guard.js"), "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const i=JSON.parse(s);"
      + "if(String(i.tool_input&&i.tool_input.path).includes('secret')){process.stderr.write('no secrets here\\n');process.exit(2)}})");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/guard.js"], ...extraHandler }] }] } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    return root;
  }
  const cases = (root: string, list: unknown[]): string => { writeFileSync(join(root, "cases.json"), JSON.stringify({ schemaVersion: 1, cases: list })); return "cases.json"; };
  const run = async (root: string, file: string) => JSON.parse((await hooksCli(root, ["test", "--cases", file, "--json"])).join("\n")) as {
    status: string; cases: { id: string; status: string; mismatches: string[]; actual: { decision: string; reason?: string } }[] };
  const block = { id: "block", event: "PreToolUse", tool: "fs.write", toolInput: { path: "secret.txt", content: "" }, expect: { decision: "deny", reason: "no secrets here" } };
  const allow = { id: "allow", event: "PreToolUse", tool: "fs.write", toolInput: { path: "notes.txt", content: "" }, expect: { decision: "allow" } };

  it("passes a must-block case with its exact reason and a must-allow case, and exits 0", async () => {
    const root = guarded();
    const result = await run(root, cases(root, [block, allow]));
    expect(result.status).toBe("passed");
    expect(result.cases).toEqual([
      { id: "block", event: "PreToolUse", status: "passed", mismatches: [], actual: { decision: "deny", reason: "no secrets here" } },
      { id: "allow", event: "PreToolUse", status: "passed", mismatches: [], actual: { decision: "allow" } }]);
    expect(process.exitCode).toBe(0);
  });

  it("fails on a wrong reason with REASON_MISMATCH and exit 1", async () => {
    const root = guarded();
    const result = await run(root, cases(root, [{ ...block, expect: { decision: "deny", reason: "something else" } }]));
    expect(result).toMatchObject({ status: "failed", cases: [{ status: "failed", mismatches: ["REASON_MISMATCH"] }] });
    expect(process.exitCode).toBe(1);
  });

  it("fails a case that reached no hook instead of passing it vacuously", async () => {
    const root = guarded();
    const result = await run(root, cases(root, [{ ...block, tool: "bash" }]));
    expect(result).toMatchObject({ status: "failed", cases: [{ status: "not_reached", mismatches: ["HOOK_NOT_REACHED"] }] });
    expect(process.exitCode).toBe(1);
  });

  it("goes through the live decision path: an input over the cap is denied for a hook without acceptTruncatedInput", async () => {
    const root = guarded();
    const result = await run(root, cases(root, [{ ...allow, toolInput: { path: "notes.txt", content: "x".repeat(40_000) } }]));
    expect(result).toMatchObject({ status: "failed", cases: [{ status: "failed", mismatches: ["DECISION_MISMATCH"], actual: { decision: "deny", reason: expect.stringMatching(/acceptTruncatedInput/) } }] });
    expect(process.exitCode).toBe(1);
  });

  it("maps a PermissionRequest ask and an observe-only Stop, and refuses --cases mixed with an event or no event at all", async () => {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "ask.js"), "console.log(JSON.stringify({decision:'ask'}))");
    writeFileSync(join(root, ".amc", "hooks", "seen.js"), "process.exit(0)");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: {
      PermissionRequest: [{ matcher: "fs.write", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/ask.js"] }] }],
      Stop: [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/seen.js"] }] }] } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    const file = cases(root, [{ id: "ask", event: "PermissionRequest", tool: "fs.write", expect: { decision: "ask" } }, { id: "stop", event: "Stop", expect: { decision: "observed" } }]);
    expect(await run(root, file)).toMatchObject({ status: "passed", cases: [{ id: "ask", actual: { decision: "ask" } }, { id: "stop", actual: { decision: "observed" } }] });
    expect(process.exitCode).toBe(0);
    process.exitCode = undefined;
    expect(JSON.parse((await hooksCli(root, ["test", "Stop", "--cases", file, "--json"])).join("\n"))).toMatchObject({ ok: false, code: "HOOK_CASES_FLAGS" });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    expect(JSON.parse((await hooksCli(root, ["test", "--json"])).join("\n"))).toMatchObject({ ok: false, code: "EVENT_UNKNOWN", message: expect.stringMatching(/--cases/) });
  });

  it("fails an observe-only case whose hook exits non-zero or times out, and compares a declared exitCode", async () => {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "crash.js"), "process.exit(1)");
    writeFileSync(join(root, ".amc", "hooks", "hang.js"), "setTimeout(() => {}, 20000)");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: {
      Stop: [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/crash.js"] }] }],
      PostToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/hang.js"], timeout: 1 }] }] } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    const result = await run(root, cases(root, [
      { id: "crash", event: "Stop", expect: { decision: "observed" } },
      { id: "crash-expected", event: "Stop", expect: { decision: "observed", exitCode: 1 } },
      { id: "crash-wrong-code", event: "Stop", expect: { decision: "observed", exitCode: 0 } },
      { id: "hang", event: "PostToolUse", tool: "fs.write", expect: { decision: "observed", exitCode: 0 } }]));
    expect(result).toMatchObject({ status: "failed", cases: [
      { id: "crash", status: "failed", mismatches: ["HOOK_FAILED"], actual: { decision: "failed", exitCode: 1 } },
      { id: "crash-expected", status: "passed", mismatches: [], actual: { decision: "failed", exitCode: 1 } },
      { id: "crash-wrong-code", status: "failed", mismatches: ["EXIT_CODE_MISMATCH"] },
      { id: "hang", status: "failed", mismatches: ["HOOK_TERMINATED"], actual: { terminatedBy: "timeout" } }] });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    const text = (await hooksCli(root, ["test", "--cases", "cases.json"])).join("\n");
    expect(text).toMatch(/FAIL crash Stop: failed exit=1 \[HOOK_FAILED\]/);
    expect(text).toMatch(/FAIL hang PostToolUse: failed exit=timeout \[HOOK_TERMINATED\]/);
    process.exitCode = undefined;
    expect((await run(root, cases(root, [{ ...block, expect: { decision: "deny", exitCode: 2 } }]))).status).toBe("invalid");
    expect(process.exitCode).toBe(2);
  });

  it("fails an observe-only case on an exit-0 answer AMC refuses, and on a failing later handler", async () => {
    const root = folder(true);
    writeFileSync(join(root, ".amc", "hooks", "block.js"), "console.log(JSON.stringify({decision:'block'}))");
    writeFileSync(join(root, ".amc", "hooks", "ok.js"), "process.exit(0)");
    writeFileSync(join(root, ".amc", "hooks", "crash.js"), "process.exit(1)");
    const command = (file: string) => ({ type: "command", command: [process.execPath, `.amc/hooks/${file}`] });
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: {
      Stop: [{ hooks: [command("block.js")] }],
      PostToolUse: [{ matcher: "fs.write", hooks: [command("ok.js"), command("crash.js")] }] } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    const result = await run(root, cases(root, [
      { id: "block", event: "Stop", expect: { decision: "observed" } },
      { id: "second", event: "PostToolUse", tool: "fs.write", expect: { decision: "observed" } }]));
    expect(result).toMatchObject({ status: "failed", cases: [
      { id: "block", status: "failed", mismatches: ["HOOK_FAILED"], actual: { decision: "failed", exitCode: 0 } },
      { id: "second", status: "failed", mismatches: ["HOOK_FAILED"], actual: { decision: "failed", exitCode: 1 } }] });
    expect(process.exitCode).toBe(1);
  });

  it("refuses an invalid cases file with exit 2 and runs nothing", async () => {
    const root = guarded();
    expect((await run(root, cases(root, [block, block]))).status).toBe("invalid");
    expect(process.exitCode).toBe(2);
    process.exitCode = undefined;
    expect((await run(root, cases(root, [{ id: "stop", event: "Stop", expect: { decision: "deny" } }]))).status).toBe("invalid");
    expect(process.exitCode).toBe(2);
    process.exitCode = undefined;
    expect((await run(root, cases(root, [{ ...block, expect: { decision: "ask" } }]))).status).toBe("invalid");
    expect(process.exitCode).toBe(2);
  });
});

describe("--list-agents and the run warning", () => {
  it("names each definition's scope and the home file a project definition replaced", () => {
    const root = folder(true);
    const credentials = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp25-creds-")));
    dirs.push(credentials);
    mkdirSync(join(credentials, "agents"), { recursive: true });
    mkdirSync(join(root, ".amc", "agents"), { recursive: true });
    const body = (name: string, extra = "") => `---\nname: ${name}\ndescription: role ${name}\n${extra}---\nDo it.\n`;
    writeFileSync(join(credentials, "agents", "reviewer.md"), body("reviewer", "tools: fs.read\n"));
    writeFileSync(join(credentials, "agents", "solo.md"), body("solo", "permissionMode: plan\nskills: lint\nmodel: m-1\n"));
    writeFileSync(join(root, ".amc", "agents", "reviewer.md"), body("reviewer"));
    const lines: string[] = [], errors: string[] = [];
    const io = { log: (line: string) => lines.push(line), error: (line: string) => errors.push(line), fail: () => undefined };
    const cwd = process.cwd();
    process.chdir(root);
    try {
      expect(showAgentDefinitionSelection({ listAgents: true, credentialsHome: credentials } as never, io)).toBe(true);
      const warned: string[] = [];
      loadAgentDefinitionsForRun({ credentialsHome: credentials } as never, line => warned.push(line));
      expect(warned.join("\n")).toContain(`the project file ${join(root, ".amc", "agents", "reviewer.md")} replaces your home file ${join(credentials, "agents", "reviewer.md")}`);
      lines.length = 0;
      showAgentDefinitionSelection({ listAgents: true, credentialsHome: credentials, json: true } as never, io);
      const listed = JSON.parse(lines.join("\n")) as { agents: Record<string, unknown>[] };
      expect(listed.agents).toEqual(expect.arrayContaining([expect.objectContaining({ name: "solo", origin: "home", permissionMode: "plan", skills: ["lint"], model: "m-1" }),
        expect.objectContaining({ name: "reviewer", origin: "project", shadows: expect.objectContaining({ sourcePath: join(credentials, "agents", "reviewer.md") }) })]));
    } finally { process.chdir(cwd); }
    expect(errors).toEqual([]);
  });
});
