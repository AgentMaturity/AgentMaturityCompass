/// <reference types="node" />
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import ts from "typescript";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { flattenCommandPaths } from "../src/cliUx.js";
import { tagFleetAgentEnvironment } from "../src/fleet/governance.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { assertCommandAllowed, assertOwnerMode, OWNER_ONLY_COMMAND_PATHS, setMode } from "../src/mode/mode.js";
import * as fatalDiagnostic from "../src/runtime/fatalDiagnostic.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

const listed = new Set(OWNER_ONLY_COMMAND_PATHS);
const cwd = process.cwd();
let workspace = "", program: Command, commands: Set<string>;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "amc-owner-guard-"));
  vi.stubEnv("AMC_NO_AUTO_REBUILD", "1");
  vi.spyOn(fatalDiagnostic, "installFatalHandlers").mockImplementation(() => undefined);
  // The real program registers its commands when it is imported. It runs only what a test asks for.
  const parse = vi.spyOn(Command.prototype, "parseAsync").mockImplementationOnce(function (this: Command) {
    program = this;
    return Promise.resolve(this);
  });
  await import("../src/cli.js");
  parse.mockRestore();
  commands = new Set(flattenCommandPaths(program, { includeInternal: true }));
  process.chdir(workspace);
}, 120_000);
beforeEach(() => setMode(workspace, "agent"));
afterAll(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

test("a function that only the owner may use refuses agent mode, whatever name it gives", () => {
  expect(() => assertOwnerMode(workspace, "a name of its own"))
    .toThrow("Command 'a name of its own' is blocked in agent mode. Switch to owner mode with: amc mode owner");
  setMode(workspace, "owner");
  expect(() => assertOwnerMode(workspace, "a name of its own")).not.toThrow();
});

test("a command is refused in agent mode when it is on the list, and only then", () => {
  const refused = (path: string): boolean => { try { assertCommandAllowed(workspace, path); return false; } catch { return true; } };
  expect(OWNER_ONLY_COMMAND_PATHS.filter((path) => !refused(path))).toEqual([]);
  expect(["run", "report", "history", "compare", "learn", "score run", "a4 show", ""].filter(refused)).toEqual([]);
  setMode(workspace, "owner");
  expect(OWNER_ONLY_COMMAND_PATHS.filter(refused)).toEqual([]);
});

const command = (path: string): Command => path.split(" ").reduce((parent, name) => parent.commands.find((one) => one.name() === name)!, program);

test.each([
  ["value snapshot", "--scope", "workspace"],
  ["plugin registry rotate-key", "--dir", "registry", "--registry-key", "registry.key"]
])("agent mode refuses `amc %s` before it starts", async (path, ...options) => {
  const started = vi.fn();
  command(path).action(started);
  await expect(program.parseAsync([...path.split(" "), ...options], { from: "user" })).rejects.toThrow(`Command '${path}' is blocked in agent mode`);
  expect(started).not.toHaveBeenCalled();
});

test.each(["assurance init", "assurance scheduler disable", "assurance scheduler enable", "budgets sign", "compliance init", "fleet tag", "fleet trust-init",
  "integrations init", "ops circuit-breaker-init", "ops sign", "outcomes init", "tools sign"])("`amc %s` belongs to the owner", (path) => {
  expect(commands.has(path)).toBe(true);
  expect(() => assertCommandAllowed(workspace, path)).toThrow(`Command '${path}' is blocked in agent mode`);
});

test("the environment of an agent is the owner's to choose", () => {
  expect(() => tagFleetAgentEnvironment({ workspace, agentId: "default", environment: "production" })).toThrow("Command 'fleet tag' is blocked in agent mode");
});

test("agent mode runs a command that only reads", async () => {
  const started = vi.fn();
  command("explain").action(started);
  await program.parseAsync(["explain", "AMC-1.1"], { from: "user" });
  expect(started).toHaveBeenCalledTimes(1);
});

test("an agent measures itself in agent mode, and the plan stays with the owner", async () => {
  setMode(workspace, "owner");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const { token } = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttl: "15m",
    scopes: "diagnostic:self-run", routes: "/local", models: "*", rpm: 30, tpm: 30_000 });
  const studio = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-token" });
  try {
    setMode(workspace, "agent");
    const selfRun = () => fetch(`http://127.0.0.1:${studio.port}/diagnostic/self-run`, { method: "POST", headers: { "x-amc-lease": token } });
    const measured = await selfRun();
    expect(measured.status).toBe(200);
    expect(await measured.json()).toMatchObject({ runId: expect.any(String), transformPlan: { created: false, planId: null, next3Tasks: [] } });
    setMode(workspace, "owner");
    expect(await (await selfRun()).json()).toMatchObject({ transformPlan: { created: true, planId: expect.any(String) } });
  } finally { await studio.close(); }
}, 120_000);

/** Names that are no command: a step inside one, and a change on AMC's page. */
const NO_COMMAND = ["config sign", "keys revoke --passport", "keys rotate (key-set repair)", "policy approval edit"];

/** The guard, and the functions that hand it a name from their own caller. */
const GUARDS = new Set(["assertOwnerMode", "assertAuditCliOwnerMode", "assertPromptCliOwnerMode"]);

/** Where the name is a variable: each name that it can hold there. A new place fails this test until somebody has read it. */
const READ_BY_HAND: Readonly<Record<string, readonly string[]>> = {
  "src/a4/a4Gates.ts commandPath": [],
  "src/a4/stages/aspire.ts command": ["agent add", "target set", "snapshot"],
  "src/adapters/adapterConfigStore.ts command": ["adapters init", "adapters configure"],
  "src/adapters/adapterConfigStore.ts input.command": ["adapters init", "adapters configure"],
  "src/approvals/waitingProjects.ts \"a4 \" + decision": ["a4 approve", "a4 deny"],
  "src/audit/auditCli.ts commandPath": [],
  "src/cli-a4-commands.ts command": ["a4 approve", "a4 complete", "a4 deny", "a4 deploy record", "a4 deploy verify", "a4 gate-policy", "a4 hold",
    "a4 members", "a4 release", "a4 reopen", "a4 request-changes", "a4 resume", "a4 retire", "a4 rollback", "a4 tune"],
  "src/enforce/guardrailControlAsync.ts command": ["guardrails enable", "guardrails disable", "guardrails profile"],
  "src/integrations/source/sourcePolicyStore.ts `integrations source ${kind}`": ["integrations source init", "integrations source sign"],
  "src/keys/artifactBlobAnchors.ts command": ["keys rotate", "keys resume"],
  "src/org/orgCli.ts command": ["org init", "org add node", "org assign", "org unassign", "org score", "org learn", "org own", "org commit"],
  "src/plugins/pluginPublication.ts ownerCommand": ["plugin init"],
  "src/prompt/promptPackCli.ts label": [],
  "src/registry/registryKeyCommands.ts `${kind} registry rotate-key`": ["bench registry rotate-key", "plugin registry rotate-key"],
  "src/runtime/firewallPolicyAsync.ts command": ["firewall enable", "firewall disable", "firewall migrate-signature"],
  "src/settings/kept/ais.ts CHANGE": ["models address"],
  "src/transformation/transformPlanner.ts command": ["transform init", "transform map apply"],
  "src/transformation/transformPublication.ts command": ["transform init", "transform map apply", "transform plan", "transform track", "transform attest"],
  "src/workorders/workorderEngine.ts ownerCommand": ["workorder create", "workorder expire"]
};

/** Every use of the two questions in `src`, except in the file that defines them. */
function guardUses(): { names: Set<string>; variables: Set<string>; asksTheList: Set<string>; notCalled: string[] } {
  const names = new Set<string>(), variables = new Set<string>(), asksTheList = new Set<string>(), notCalled: string[] = [];
  const files = readdirSync(resolve(cwd, "src"), { recursive: true, encoding: "utf8" }).map((file) => `src/${file}`)
    .filter((file) => file.endsWith(".ts") && file !== "src/mode/mode.ts");
  for (const file of files) {
    const text = readFileSync(resolve(cwd, file), "utf8");
    if (![...GUARDS, "assertCommandAllowed"].some((guard) => text.includes(guard))) continue;
    const name = (given: ts.Expression): void => {
      if (ts.isStringLiteralLike(given)) names.add(given.text);
      else if (ts.isConditionalExpression(given)) { name(given.whenTrue); name(given.whenFalse); }
      else variables.add(`${file} ${given.getText()}`);
    };
    const visit = (node: ts.Node): void => {
      if (file === "src/a4/a4Gates.ts" && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === "headTransition" && node.arguments[5]) name(node.arguments[5]);
      if (ts.isIdentifier(node) && (GUARDS.has(node.text) || node.text === "assertCommandAllowed")) {
        const { parent } = node;
        if (ts.isCallExpression(parent) && parent.expression === node) {
          if (GUARDS.has(node.text)) name(parent.arguments[1]!); else asksTheList.add(file);
        } else if (!(ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) || parent.propertyName) {
          if (!ts.isFunctionDeclaration(parent)) notCalled.push(`${file} ${parent.getText()}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  return { names, variables, asksTheList, notCalled };
}

test("every command that asks for the owner is on the list, so agent mode refuses it before it starts", () => {
  const { names, variables, asksTheList, notCalled } = guardUses();
  expect([...variables].sort()).toEqual(Object.keys(READ_BY_HAND).sort());
  const given = [...new Set([...names, ...Object.values(READ_BY_HAND).flat()])].sort();
  expect(given.length).toBeGreaterThan(150);
  expect(given.filter((name) => !listed.has(name) && commands.has(name)), "commands that the list in src/mode/mode.ts lacks").toEqual([]);
  expect(given.filter((name) => !listed.has(name)), "names that are no command").toEqual(NO_COMMAND);
  expect([...asksTheList], "only the hook before every command asks the list").toEqual(["src/cli.ts"]);
  expect(notCalled, "a guard that is handed on instead of called").toEqual([]);
});

test("each owner action names a registered command and any option it needs", () => {
  const { names } = guardUses();
  const steps = new Set([...names, ...Object.values(READ_BY_HAND).flat()]);
  const unknown: string[] = [];
  for (const entry of listed) {
    const [path, option] = entry.split(" --");
    if (!commands.has(path!) && !steps.has(entry)) unknown.push(entry);
    if (option) expect(command(path!).options.map(row => row.long), entry).toContain("--" + option);
  }
  expect(unknown).toEqual([]);
});

test.each([
  ["residency init", "--file", "sites.yaml"],
  ["action resolve", "action1", "--effect", "applied", "--note", "confirmed"],
  ["catalog compile", "--profile", "deployment.json"],
  ["tenant-register", "--tenant", "one", "--workspace", "here", "--region", "eu"]
])("agent mode refuses amc %s with its command name", async (path, ...args) => {
  await expect(program.parseAsync([...path.split(" "), ...args], { from: "user" })).rejects.toThrow("Command '" + path + "' is blocked in agent mode");
});

test("agent mode can list residency policies and leaves a regional change to the owner", async () => {
  await expect(program.parseAsync(["residency-policy", "--region", "eu"], { from: "user" }))
    .rejects.toThrow("Command 'residency-policy --region' is blocked in agent mode");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await program.parseAsync(["residency-policy", "--list"], { from: "user" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("No residency policies configured."));
  } finally { log.mockRestore(); }
});
