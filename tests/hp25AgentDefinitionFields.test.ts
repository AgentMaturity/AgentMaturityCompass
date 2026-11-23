import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyAgentDefinition, readAgentDefinitions } from "../src/agent/agentDefinitions.js";
import { childDefinitionLimits, type ParentLimits } from "../src/agent/subagentDefinitionLimits.js";
import { approvalModeExemptTools, approvalModeGatedClasses, type ApprovalMode } from "../src/approvals/approvalModes.js";
import { skillLoadTool } from "../src/skills/skillLoadTool.js";
import { ACTION_CLASSES } from "../src/governor/actionCatalog.js";

/**
 * HP-25: sub-agent definitions gain `model`, `permissionMode`, `skills` and `fork`, a home or project scope, and a
 * record of a name clash. Every one only narrows: a child never gets a looser approval mode, another model, or skills
 * its parent could not load.
 */
const dirs: string[] = [];
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });
function layer(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp25-")));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, `${name}.md`), body);
  return dir;
}
const definition = (name: string, fields: Record<string, string> = {}) =>
  `---\nname: ${name}\ndescription: role ${name}\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join("\n")}\n---\nDo it.\n`;

describe("fields", () => {
  it("reads model, permissionMode, skills and fork: fresh, and carries them in the delegation binding", () => {
    const dir = layer({ reviewer: definition("reviewer", { model: "claude-sonnet-x", permissionMode: "acceptEdits", skills: "lint, lint, review", fork: "fresh" }) });
    const catalog = readAgentDefinitions([dir]);
    expect(catalog.problems).toEqual([]);
    expect(catalog.definitions.get("reviewer")).toMatchObject({ model: "claude-sonnet-x", permissionMode: "accept-edits", skills: ["lint", "review"], origin: "project" });
    const applied = applyAgentDefinition({ runAs: "c", goal: "g" }, catalog.definitions.get("reviewer")!);
    expect(applied.ok && applied.request.agentDefinition).toMatchObject({ name: "reviewer", origin: "project", model: "claude-sonnet-x", permissionMode: "accept-edits", skills: ["lint", "review"] });
    expect(readAgentDefinitions([layer({ plain: definition("plain", { model: "inherit" }) })]).definitions.get("plain")!.model).toBeUndefined();
  });

  it.each([
    ["fork", "inherit", /fork must be "fresh"/],
    ["permissionMode", "auto", /permissionMode: the mode auto is refused/],
    ["permissionMode", "bypassPermissions", /no bypass mode/],
    ["permissionMode", "sometimes", /must be one of plan, default, accept-edits, untrusted/],
    ["skills", "../x", /is not a skill name/],
    ["model", "a model with spaces", /model must be "inherit" or a model name/]
  ])("refuses %s: %s", (field, value, reason) => {
    const catalog = readAgentDefinitions([layer({ bad: definition("bad", { [field]: value }) })]);
    expect(catalog.definitions.size).toBe(0);
    expect(catalog.problems[0]?.reason).toMatch(reason);
  });
});

describe("scope and name clashes", () => {
  it("marks home and project definitions; on a clash the project file wins and records the home file it replaced", () => {
    const home = layer({ reviewer: definition("reviewer", { tools: "fs.read" }), solo: definition("solo") });
    const project = layer({ reviewer: definition("reviewer") });
    const catalog = readAgentDefinitions([home, project], home);
    expect(catalog.definitions.get("solo")).toMatchObject({ origin: "home" });
    const winner = catalog.definitions.get("reviewer")!;
    expect(winner).toMatchObject({ origin: "project", sourcePath: join(project, "reviewer.md"), shadows: { sourcePath: join(home, "reviewer.md"), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(winner.tools).toBeUndefined();
    const applied = applyAgentDefinition({ runAs: "c", goal: "g" }, winner);
    expect(applied.ok && applied.request.agentDefinition?.shadows?.sourcePath).toBe(join(home, "reviewer.md"));
    expect(readAgentDefinitions([home, project]).definitions.get("solo")).toMatchObject({ origin: "project" }); // no home root named
  });
});

const modeGate = (mode: ApprovalMode) => ({ actionClass: "WRITE_HIGH" as const, riskTier: "high" as const, answerers: [],
  gatesClasses: approvalModeGatedClasses(mode)!, exemptToolNames: approvalModeExemptTools(mode) });
const parent = (mode: ApprovalMode | undefined, gate: ParentLimits["gate"] = mode === undefined || mode === "plan" ? undefined : modeGate(mode)): ParentLimits => ({ model: "m-1", approvalMode: mode, gate });
const binding = (fields: Record<string, unknown>) => ({ name: "r", sha256: "a".repeat(64), ...fields });

describe("a child is never looser than its parent", () => {
  it("accepts the parent's own model and refuses any other", () => {
    expect(childDefinitionLimits(binding({ model: "m-1" }), parent("default"))).toMatchObject({ ok: true });
    expect(childDefinitionLimits(binding({ model: "m-2" }), parent("default"))).toEqual({ ok: false, reason: expect.stringContaining("names model m-2, but this run uses m-1") });
  });

  it("a stricter mode is composed on the parent's gate; a looser or incomparable one is refused", () => {
    // MUTATION (child looser than parent): return the child's mode without the asked-classes check and this goes red.
    expect(childDefinitionLimits(binding({ permissionMode: "accept-edits" }), parent("default"))).toEqual({ ok: false, reason: expect.stringContaining("does not ask about WRITE_LOW") });
    expect(childDefinitionLimits(binding({ permissionMode: "default" }), parent("untrusted"))).toEqual({ ok: false, reason: expect.stringContaining("READ_ONLY") });
    expect(childDefinitionLimits(binding({ permissionMode: "default" }), parent("plan"))).toEqual({ ok: false, reason: expect.stringContaining("plan mode") });
    expect(childDefinitionLimits(binding({ permissionMode: "default" }), parent(undefined))).toEqual({ ok: false, reason: expect.stringContaining("asks nobody") });
    const expert = { actionClass: "WRITE_HIGH" as const, riskTier: "high" as const, answerers: [], toolNames: ["bash"] };
    expect(childDefinitionLimits(binding({ permissionMode: "untrusted" }), parent(undefined, expert))).toEqual({ ok: false, reason: expect.stringContaining("--approve-tools") });
    const stricter = childDefinitionLimits(binding({ permissionMode: "untrusted" }), parent("default"));
    expect(stricter).toMatchObject({ ok: true, approvalMode: "untrusted" });
    expect(stricter.ok && [...stricter.gate!.gatesClasses!].sort()).toEqual([...ACTION_CLASSES].sort());
    expect(stricter.ok && stricter.gate!.exemptToolNames).toEqual([]); // ask_user is exempt only when both modes exempt it
    expect(childDefinitionLimits(binding({ permissionMode: "plan" }), parent("untrusted"))).toMatchObject({ ok: true, approvalMode: "plan", gate: modeGate("untrusted") });
    expect(childDefinitionLimits(binding({ permissionMode: "default" }), parent("default"))).toMatchObject({ ok: true, approvalMode: "default" });
    expect(childDefinitionLimits(undefined, parent("accept-edits"))).toMatchObject({ ok: true, approvalMode: "accept-edits" });
  });
});

describe("skills names only narrow skill.load", () => {
  it("offers and loads only the named skills; others are unknown to the child", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp25-skills-")));
    dirs.push(root);
    for (const name of ["lint", "deploy"]) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: the ${name} skill\n---\nSteps for ${name}.\n`);
    }
    const tool = skillLoadTool({ roots: [root], record: () => null, allow: new Set(["lint"]) });
    expect(tool.description).toContain("lint: the lint skill");
    expect(tool.description).not.toContain("deploy");
    const execution = (name: string) => ({ token: "t", callId: "c", rootCallId: "c", name: "skill.load", agentId: "a", workspace: root, actionClass: "READ_ONLY" as const,
      requestedMode: "EXECUTE" as const, effectiveMode: "EXECUTE" as const, arguments: { name }, parentToken: null });
    await expect(Promise.resolve(tool.body(execution("deploy")))).rejects.toThrow(/no loadable skill named "deploy"; available: lint/);
    await expect(Promise.resolve(tool.body(execution("lint")))).resolves.toMatchObject({ ok: true, output: expect.stringContaining("Steps for lint.") });
  });
});
