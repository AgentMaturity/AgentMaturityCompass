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

  it("says why an untrusted folder's hooks do not run, and runs nothing", async () => {
    const root = folder(false);
    writeFileSync(join(root, ".amc", "hooks", "mark.js"), "require('fs').writeFileSync('ran','x')");
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/mark.js"] }] }] } }));
    const out = await hooksCli(root, ["test", "Stop"]);
    expect(out.join("\n")).toContain("This folder's hooks do not run");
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
