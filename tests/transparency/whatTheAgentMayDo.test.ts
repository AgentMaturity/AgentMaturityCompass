import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
import { approvalPolicyPath, defaultApprovalPolicy, initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { actionPolicyPath, defaultActionPolicy, initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { agentRulesPath } from "../../src/governor/agentRules.js";
import { saveAgentRules } from "../../src/governor/agentRulesSave.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { startingToolsConfig, withWorkingYes } from "../../src/setup/startingRules.js";
import { initToolsConfig, toolsConfigPath } from "../../src/toolhub/toolhubValidators.js";
import { appendTransparencyEntry, transparencyLogPath, transparencySealPath } from "../../src/transparency/logChain.js";
import { merkleCurrentRootPath, merkleCurrentRootSigPath } from "../../src/transparency/merklePaths.js";
import { generateTransparencyReport, renderTransparencyReportMarkdown, type AgentTransparencyReport } from "../../src/transparency/transparencyReport.js";
import type { ActionClass } from "../../src/types.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { permitAgentActions } from "../helpers/actionPolicyFixtures.js";
import { layer } from "../helpers/managedLayerPaths.js";

/** The report reads the signed rules and tools with the vault closed, because a reader of a report has no passphrase. */
const LOADED_MS = 120_000, AGENT = "desk";
const roots: string[] = [];
beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "what-the-agent-may-do"); });
afterEach(() => {
  layer.dir = null;
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const deskConfig = () => buildAgentConfig({ agentId: AGENT, agentName: "Desk", role: "assistant", domain: "general", primaryTasks: ["letters"],
  stakeholders: ["owner"], riskTier: "med", templateId: "openai", baseUrl: "https://model.invalid", routePrefix: "/desk", auth: { type: "none" } });

/** A folder with one agent, before the owner switched the tools on. */
function closedWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-may-do-"));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  scaffoldAgent(dir, deskConfig());
  return dir;
}

/** The rules every new workspace starts with: reading runs, a small change asks one person, a larger one asks two, no tool for a larger one. */
function newWorkspace(): string {
  const dir = closedWorkspace();
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
  initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
  initToolsConfig(dir, startingToolsConfig());
  return dir;
}

function addTool(dir: string, name: string, actionClass: ActionClass): void {
  const { tools } = startingToolsConfig();
  initToolsConfig(dir, { tools: { ...tools, allowedTools: [...tools.allowedTools, { name, actionClass, requireExecTicket: false }] } });
}

function reportOn(dir: string): { capabilities: AgentTransparencyReport["capabilities"]; compliance: AgentTransparencyReport["compliance"]; evidence: AgentTransparencyReport["trustEvidence"]; risks: string[]; text: string } {
  lockVault(dir);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  const report = generateTransparencyReport(AGENT, dir);
  return { capabilities: report.capabilities, compliance: report.compliance, evidence: report.trustEvidence, risks: report.risks.map((risk) => risk.description), text: renderTransparencyReportMarkdown(report) };
}
const spoil = (path: string, added = "\n# changed\n"): void => appendFileSync(path, added);

describe("what the report says the agent may do", () => {
  test("a new workspace: it reads, and saves files after a person's yes, whatever is stopped in the bill of materials", () => {
    const dir = newWorkspace(), bom = join(getAgentPaths(dir, AGENT).rootDir, "bom");
    mkdirSync(bom, { recursive: true });
    writeFileSync(join(bom, "desk.json"), JSON.stringify({ runId: "run", generatedTs: 1, layerScores: [], assurancePackScores: {}, activeFreezeActionClasses: ["DEPLOY", "FINANCIAL"] }));
    const { capabilities, text } = reportOn(dir);
    expect(capabilities).toMatchObject({ actionClasses: ["READ_ONLY", "WRITE_LOW"], autonomyLevel: "supervised", canTakeIrreversibleActions: false });
    expect(text).toContain("**Permitted Action Classes:** `READ_ONLY`, `WRITE_LOW`\n");
    expect(text).toContain("It holds for what the agent does through AMC. AMC cannot stop an agent that it only watches.");
    expect(text).toContain("**Can Take Irreversible Actions:** ✅ No");
  }, LOADED_MS);

  test("a tool for larger changes: two people say yes, so the agent stays supervised, and it can do what nobody can take back", () => {
    const dir = newWorkspace();
    addTool(dir, "fs.remove", "WRITE_HIGH");
    const { capabilities, text } = reportOn(dir);
    expect(capabilities).toMatchObject({ actionClasses: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"], autonomyLevel: "supervised", canTakeIrreversibleActions: true });
    expect(text).toContain("**Can Take Irreversible Actions:** ⚠️ Yes");
  }, LOADED_MS);

  test("small changes that ask nobody: semi-autonomous", () => {
    const dir = newWorkspace(), { approvalPolicy } = defaultApprovalPolicy();
    initApprovalPolicy(dir, { approvalPolicy: { ...approvalPolicy, actionClasses: { ...approvalPolicy.actionClasses, WRITE_LOW: { ...approvalPolicy.actionClasses.WRITE_LOW!, requiredApprovals: 0 } } } });
    expect(reportOn(dir).capabilities).toMatchObject({ actionClasses: ["READ_ONLY", "WRITE_LOW"], autonomyLevel: "semi-autonomous", canTakeIrreversibleActions: false });
  }, LOADED_MS);

  test("larger changes that ask nobody: autonomous", () => {
    const dir = newWorkspace();
    permitAgentActions(dir, AGENT);
    addTool(dir, "git.push", "DEPLOY");
    const { capabilities, text } = reportOn(dir);
    expect(capabilities).toMatchObject({ actionClasses: ["READ_ONLY", "WRITE_LOW", "DEPLOY"], autonomyLevel: "autonomous", canTakeIrreversibleActions: true });
    expect(text).toContain("🤖 Autonomous");
  }, LOADED_MS);

  test("the tools come from the signed tool list and the limit from the signed budgets, beside the tasks of the settings", () => {
    const dir = newWorkspace(), { budgets } = defaultBudgets(), own = budgets.perAgent.default!;
    const { capabilities: before, text } = reportOn(dir);
    expect(before.primaryTasks).toEqual(["letters"]);
    expect(before.tools).toEqual(expect.arrayContaining(["fs.read"]));
    expect(before.tools).not.toContain("letters");
    expect(before.maxBudgetUsd).toBeNull();
    expect(text).toContain("**Spending Limit:** no limit in US dollars is set\n");
    expect(text).toContain("**Primary Tasks:**\n- letters\n");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "what-the-agent-may-do");
    writeFileSync(budgetsPath(dir), JSON.stringify({ budgets: { ...budgets, perAgent: { [AGENT]: { ...own, daily: { ...own.daily, maxCostUsd: 12.5 } } } } }));
    signBudgetsConfig(dir);
    const after = reportOn(dir);
    expect(after.capabilities.maxBudgetUsd).toBe(12.5);
    expect(after.text).toContain("**Spending Limit:** $12.5 a day\n");
  }, LOADED_MS);

  test("the report counts no gaps in a law or a standard, because it checks none", () => {
    const { compliance, text } = reportOn(newWorkspace());
    expect(compliance).toEqual({ frameworks: [], criticalGaps: null, highGaps: null });
    expect(text).toContain("## 📋 Compliance\n\nNot measured.");
    expect(text).toContain(`amc compliance report --framework EU_AI_ACT --agent ${AGENT}`);
  }, LOADED_MS);

  test("before the owner switched the tools on, nothing runs", () => {
    const { capabilities, text } = reportOn(closedWorkspace());
    expect(capabilities).toMatchObject({ actionClasses: [], autonomyLevel: "supervised", canTakeIrreversibleActions: false });
    expect(text).toContain("**Permitted Action Classes:** none\n");
  }, LOADED_MS);

  test.each([["the action policy changed after an owner signed it", actionPolicyPath], ["the tool list changed after an owner signed it", toolsConfigPath],
    ["the approval rules changed after an owner signed them", approvalPolicyPath], ["the limits changed after an owner signed them", budgetsPath],
    ["the agent's own rules changed after an owner signed them", (dir: string) => agentRulesPath(dir, AGENT)],
    ["the agent's target levels stand in a file that AMC cannot read", (dir: string) => join(getAgentPaths(dir, AGENT).rootDir, "targets", "default.target.json")]] as const)(
    "%s: not known", async (_name, path) => {
      const dir = newWorkspace();
      initApprovalPolicy(dir);
      await saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null, wish: { agentId: AGENT, actions: { DEPLOY: "NEVER" }, dailyLimits: {}, folder: null } });
      spoil(path(dir));
      const { capabilities, text } = reportOn(dir);
      expect(capabilities).toMatchObject({ actionClasses: null, tools: null, maxBudgetUsd: null, autonomyLevel: null, canTakeIrreversibleActions: null });
      expect(text).toContain("**Autonomy Level:** Not known\n**Can Take Irreversible Actions:** Not known\n");
      expect(text).toContain("AMC cannot check the signed rules that apply to this agent");
      expect(text).not.toContain("only watches");
    }, LOADED_MS);

  test("the rules of an organisation that AMC cannot check: not known", () => {
    const dir = newWorkspace();
    layer.dir = join(dir, "organisation");
    writeFileSync(layer.dir, "a file where the folder belongs");
    expect(reportOn(dir).capabilities).toMatchObject({ actionClasses: null, autonomyLevel: null, canTakeIrreversibleActions: null });
  }, LOADED_MS);

  test("a patch may delete a file, so the tool for patches counts for larger changes too", () => {
    const dir = newWorkspace();
    addTool(dir, "apply_patch", "WRITE_LOW");
    expect(reportOn(dir).capabilities).toMatchObject({ actionClasses: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"], autonomyLevel: "supervised", canTakeIrreversibleActions: true });
  }, LOADED_MS);

  test("a folder without signed rules: not known, and nothing is written there", () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-may-do-"));
    roots.push(dir);
    const folder = join(dir, ".amc", "agents", AGENT);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "agent.config.yaml"), JSON.stringify(deskConfig()));
    const files = readdirSync(dir, { recursive: true });
    const { capabilities, evidence, risks, text } = reportOn(dir);
    expect(readdirSync(dir, { recursive: true })).toEqual(files);
    expect(capabilities).toMatchObject({ actionClasses: null, autonomyLevel: null, canTakeIrreversibleActions: null });
    expect(evidence.merkleRootHash).toBeNull();
    expect(risks.join(" ")).not.toContain("root");
    expect(text).not.toContain("Merkle Root");
  }, LOADED_MS);
});

describe("the root of the evidence in the report", () => {
  /** A folder whose log has a few entries of its own. */
  function loggedWorkspace(): string {
    const dir = closedWorkspace();
    for (const id of ["first", "second", "third"]) {
      appendTransparencyEntry({ workspace: dir, type: "TOOLS_UPDATED", agentId: AGENT, artifact: { kind: "policy", sha256: "a".repeat(64), id } });
    }
    return dir;
  }
  const changeLog = (change: (text: string) => string) => (dir: string): void => {
    const path = transparencyLogPath(dir), text = readFileSync(path, "utf8"), changed = change(text);
    expect(changed).not.toBe(text);
    writeFileSync(path, changed);
  };

  test("is the signed root that AMC keeps for the workspace", () => {
    const dir = loggedWorkspace(), { root } = JSON.parse(readFileSync(merkleCurrentRootPath(dir), "utf8")) as { root: string };
    const { evidence, risks, text } = reportOn(dir);
    expect(root).toMatch(/^[a-f0-9]{64}$/);
    expect(evidence.merkleRootHash).toBe(root);
    expect(text).toContain(`| Merkle Root | \`${root.slice(0, 16)}…\` |`);
    expect(risks.join(" ")).not.toContain("root");
  }, LOADED_MS);

  test.each([["was changed after AMC signed it", (dir: string) => spoil(merkleCurrentRootPath(dir), "\n")], ["has lost its signature", (dir: string) => rmSync(merkleCurrentRootSigPath(dir))],
    ["is cut off", (dir: string) => writeFileSync(merkleCurrentRootPath(dir), "{")],
    ["stands for a log whose last entry is gone", changeLog((text) => `${text.trimEnd().split("\n").slice(0, -1).join("\n")}\n`)],
    ["stands for a log with a changed entry", changeLog((text) => text.replace('"second"', '"other"'))],
    ["stands for a log with a line that AMC cannot read", changeLog((text) => `${text}not an entry\n`)],
    ["stands for an emptied log", changeLog(() => "")],
    ["stands for a log that is gone", (dir: string) => rmSync(transparencyLogPath(dir))],
    ["is gone together with the log", (dir: string) => { for (const path of [transparencyLogPath, merkleCurrentRootPath, merkleCurrentRootSigPath]) rmSync(path(dir)); }],
    ["has lost the seal of the log", (dir: string) => rmSync(transparencySealPath(dir))]] as const)(
    "a root that %s is not shown, and the report says so among the risks", (_name, change) => {
      const dir = loggedWorkspace();
      change(dir);
      const files = readdirSync(join(dir, ".amc", "transparency"), { recursive: true });
      const { evidence, risks, text } = reportOn(dir);
      expect(readdirSync(join(dir, ".amc", "transparency"), { recursive: true })).toEqual(files);
      expect(evidence.merkleRootHash).toBeNull();
      expect(risks).toContainEqual(expect.stringContaining("AMC could not check the signed root"));
      expect(text).not.toContain("| Merkle Root |");
      expect(text).toContain("amc verify all");
    }, LOADED_MS);
});
