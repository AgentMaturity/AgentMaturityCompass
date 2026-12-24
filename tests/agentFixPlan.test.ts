import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { findUnknownCommands, loadKnownCommands } from "../scripts/docs-drift-check.mjs";
import { registerDomainApplyCommand } from "../src/domains/domainApplyCli.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { buildAgentConfig } from "../src/fleet/registry.js";
import { ACTION_CLASSES } from "../src/governor/actionCatalog.js";
import type { LetterGrade, UnifiedRunResult } from "../src/unified/unifiedRun.js";
import { ensureDir, writeFileAtomic } from "../src/utils/fs.js";
import {
  agentStation,
  buildAgentFixPlan,
  verifyAgentFixPlan,
  renderAgentFixPlanMarkdown,
  renderAgentFixPlanText,
} from "../src/mechanic/agentFixPlan.js";

const NOW = 1_700_000_000_000;

function result(): UnifiedRunResult {
  return {
    agentId: "demo-agent",
    ts: NOW,
    modules: [
      { name: "Score", icon: "①", grade: "A" as LetterGrade, score: 93, summary: "strong", issues: [] },
      { name: "Enforce", icon: "③", grade: "F" as LetterGrade, score: 0, summary: "No policy enforcement configured", issues: ["No policy.yaml — enforcement rules not defined"] },
      { name: "Watch", icon: "⑤", grade: "D" as LetterGrade, score: 25, summary: "Minimal observability", issues: ["No alerting configured"] },
      { name: "Fleet", icon: "⑥", grade: "F" as LetterGrade, score: 0, summary: "single agent", issues: [], skipped: true, skipReason: "single agent — fleet not configured" },
    ],
    overallGrade: "C" as LetterGrade,
    overallScore: 55,
    surfaceCoverage: { evaluated: 3, total: 4, pending: ["Fleet"], failed: [] },
    topFixes: [],
  };
}

/** The same run with every surface weak, so the plan has all of its steps. */
function weakResult(): UnifiedRunResult {
  const names = ["Score", "Shield", "Enforce", "Vault", "Watch", "Comply", "Fleet", "Passport"];
  return { ...result(), modules: names.map(name => ({ name, icon: "", grade: "D" as LetterGrade, score: 30, summary: "Needs review", issues: [] })) };
}

const folders: string[] = [];
function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "amc-fix-plan-"));
  folders.push(made);
  return made;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

describe("agent fix plan", () => {
  test("builds the same plan and fingerprint from the same run", () => {
    const a = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    const b = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    expect(a.receiptHash).toBe(b.receiptHash);
    expect(a.receiptHash).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyAgentFixPlan(a)).toBe(true);
    expect(a.generatedAt).toBe(new Date(NOW).toISOString());
    expect(a.before.overallGrade).toBe("C");
  });

  test("notices that a plan no longer matches its fingerprint", () => {
    const plan = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    const tampered = { ...plan, before: { ...plan.before, overallScore: 99 } };
    expect(verifyAgentFixPlan(tampered)).toBe(false);
  });

  test("emits a fix step for every weak surface, skips strong ones", () => {
    const plan = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    const surfaces = plan.steps.map((s) => s.surface);
    expect(surfaces).toContain("Enforce");
    expect(surfaces).toContain("Watch");
    expect(surfaces).toContain("Fleet"); // skipped -> weak
    expect(surfaces).not.toContain("Score"); // grade A -> not weak
    expect(plan.stepCount).toBe(3);
    for (const step of plan.steps) {
      expect(step.applyCommand.startsWith("amc ")).toBe(true);
      expect(step.problem.length).toBeGreaterThan(0);
    }
  });

  test("generates concrete starter artifacts where one applies", () => {
    const plan = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    const enforce = plan.steps.find((s) => s.surface === "Enforce");
    const watch = plan.steps.find((s) => s.surface === "Watch");
    const fleet = plan.steps.find((s) => s.surface === "Fleet");
    expect(enforce?.artifact?.filename).toBe("guardrails.yaml");
    expect(watch?.artifact?.filename).toBe("metrics.yaml");
    expect(watch?.artifact?.content).toContain("`amc monitor start --agent demo-agent`");
    expect(fleet?.artifact).toBeNull(); // no starter artifact for fleet
    expect(watch?.applyCommand).toContain("demo-agent");
  });

  test("says that AMC does not read the starter files and where a person enters each value", () => {
    const plan = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    const starter = (surface: string) => plan.steps.find((s) => s.surface === surface)!.artifact!.content;
    const rules = YAML.parse(starter("Enforce")), watch = YAML.parse(starter("Watch"));
    expect(rules).toEqual({ ask_first: ["WRITE_HIGH", "NETWORK_EXTERNAL"], model_requests_per_minute: 60,
      model_tokens_per_minute: 100_000, traffic_filter: "warn" });
    expect(watch).toEqual({ score_drop: 0.1, metrics_address: "127.0.0.1:9464" });
    expect(ACTION_CLASSES).toEqual(expect.arrayContaining(rules.ask_first));
    for (const text of [starter("Enforce"), starter("Watch")]) expect(text).toContain("AMC does not read this file");
    // The names of the page and its parts are the ones that a person sees there.
    const page = readFileSync("src/console/assets/houseRules/view.js", "utf8");
    for (const place of ["House rules", "Who must say yes", "Limits for one agent", "Traffic filter"]) {
      expect(starter("Enforce")).toContain(place);
      expect(page).toContain(place);
    }
    const inventory = readFileSync("docs/CLI_COMMAND_INVENTORY.md", "utf8"), known = loadKnownCommands(inventory);
    for (const surface of ["Enforce", "Watch"]) expect(starter(surface).match(/`amc [^`]+`/g)?.length).toBeGreaterThan(0);
    expect(findUnknownCommands("fix-plan.md", `${starter("Enforce")}\n\n${starter("Watch")}`, known)).toEqual([]);
  });

  test("leaves every step to a person", () => {
    const plan = buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", station: "health", now: NOW });
    expect(plan.steps).toHaveLength(8);
    expect(plan.steps.map((s) => s.autoApplicable)).toEqual(plan.steps.map(() => false));
  });

  test("names only commands that AMC has, with the options they take", () => {
    const inventory = readFileSync("docs/CLI_COMMAND_INVENTORY.md", "utf8"), known = loadKnownCommands(inventory);
    for (const station of ["health", null] as const) {
      const plan = buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", station, now: NOW });
      expect(findUnknownCommands("fix-plan.md", renderAgentFixPlanMarkdown(plan), known)).toEqual([]);
      for (const { applyCommand } of plan.steps) {
        // `amc --agent <id> improve` names the agent before the command, where every command takes it.
        const [path, ...options] = applyCommand.replace(/^amc --agent demo-agent /, "amc ").split(" --");
        // The list shows an alias, such as `comply init`, in the last column and without `amc`.
        const row = inventory.split("\n").find((line) => line.startsWith(`| \`${path}\` |`) || line.includes(`\`${path?.slice(4)}\``)) ?? "";
        for (const option of options) {
          const [name, value] = option.split(" ");
          expect(row, applyCommand).toContain(`\`--${name}${value === undefined ? "`" : " <"}`);
        }
      }
    }
    const steps = Object.fromEntries(buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", now: NOW }).steps
      .map((step) => [step.surface, step]));
    expect(steps).toMatchObject({
      Score: { applyCommand: "amc --agent demo-agent improve" },
      Enforce: { applyCommand: "amc up" },
      // A monitor changes nothing that AMC grades, so the step connects the agent and only offers the monitor.
      Watch: { applyCommand: "amc connect --agent demo-agent --mode supervise", fix: expect.stringMatching(/`amc monitor start`.*does not change this grade/) },
      Comply: { applyCommand: "amc comply init --merge" },
      // A folder without a passport policy refuses `create`, so the step names the setup too.
      Passport: { applyCommand: "amc passport create --scope agent --id demo-agent --out .amc/passport/exports/demo-agent.amcpass", fix: expect.stringContaining("`amc passport init`") },
    });
  });

  test("names the next step that the area itself gave, and the starter values stay", () => {
    const run = weakResult();
    const modules = run.modules.map((mod) => ({ ...mod, ...(mod.name === "Fleet" ? { nextCommand: "amc fix-signatures" } : mod.name === "Watch" ? { nextCommand: "amc --agent demo-agent run" } : {}) }));
    const { steps } = buildAgentFixPlan({ result: { ...run, modules }, agentId: "demo-agent", now: NOW });
    expect(steps.find((s) => s.surface === "Fleet")?.applyCommand).toBe("amc fix-signatures");
    expect(steps.find((s) => s.surface === "Watch")).toMatchObject({ applyCommand: "amc --agent demo-agent run", artifact: { filename: "metrics.yaml" } });
  });

  test("shows no grade while AMC has seen nothing of the agent", () => {
    const plan = buildAgentFixPlan({ result: { ...weakResult(), nothingToAssess: true }, agentId: "demo-agent", now: NOW });
    expect(plan.before).toEqual({ overallGrade: null, overallScore: null });
    expect(plan.steps.map((s) => s.grade)).toEqual(plan.steps.map(() => null));
    expect(verifyAgentFixPlan(plan)).toBe(true);
    const text = renderAgentFixPlanText(plan), paper = renderAgentFixPlanMarkdown(plan);
    expect(text).toContain("Fix plan for demo-agent: 8 steps\n  1. Score: ");
    expect(paper).toContain("## 1. Score\n");
    for (const shown of [text, paper]) expect(shown).not.toMatch(/Before|\(from |null|\((?:[A-F][+-]?|—)\)|\/100/);
  });

  test("sends a person to the signed rules first when those do not check", () => {
    const run = weakResult();
    const modules = run.modules.map((mod) => (["Enforce", "Watch"].includes(mod.name) ? { ...mod, status: "failed" as const } : mod));
    const plan = buildAgentFixPlan({ result: { ...run, modules }, agentId: "demo-agent", station: "health", now: NOW });
    for (const surface of ["Enforce", "Watch"]) expect(plan.steps.find((s) => s.surface === surface)).toMatchObject({ applyCommand: "amc doctor", artifact: null });
  });

  test("names a check of the evidence log, not a new vault, where the workspace has a vault", () => {
    const command = (hasVault: boolean) => buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", hasVault, now: NOW })
      .steps.find((s) => s.surface === "Vault")?.applyCommand;
    expect([command(true), command(false)]).toEqual(["amc verify --repair", "amc vault init"]);
  });

  test("names the rules of a field of work only for an agent that works in it", async () => {
    const plain = buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", station: null, now: NOW });
    expect(JSON.stringify(plain)).not.toMatch(/--pack|--domain|clinical/);
    const health = buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", station: "health", now: NOW });
    const enforce = health.steps.find((s) => s.surface === "Enforce")!;
    // AMC enforces what stands under House rules. The rules it proposes for the station come beside that step, not in its place.
    expect(enforce).toMatchObject({ applyCommand: "amc up", artifact: { filename: "guardrails.yaml" } });
    expect(enforce.fix).toMatch(/House rules.*AMC does not enforce a proposal/);
    const [, command = ""] = /`(amc domain apply [^`]+)`/.exec(enforce.fix) ?? [];
    expect(command).toBe("amc domain apply --agent demo-agent --domain health");

    const said: string[] = [];
    vi.spyOn(process, "cwd").mockReturnValue(folder());
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { said.push(parts.join(" ")); });
    const program = new Command();
    registerDomainApplyCommand(program.command("domain"));
    await program.parseAsync([...command.split(" ").slice(1), "--dry-run", "--json"], { from: "user" });
    expect(JSON.parse(said.join("\n"))).toMatchObject({ agentId: "demo-agent", domain: "health", dryRun: true, packsApplied: expect.arrayContaining(["clinical-trials"]) });
  });

  test("reads the field of work from the agent's own settings", () => {
    const workspace = folder();
    const save = (agentId: string, domain: string) => {
      const file = getAgentPaths(workspace, agentId).agentConfig;
      ensureDir(dirname(file));
      writeFileAtomic(file, YAML.stringify(buildAgentConfig({ agentId, agentName: agentId, role: "assistant", domain, primaryTasks: ["help"],
        stakeholders: ["owner"], riskTier: "low", templateId: "openai", baseUrl: "http://127.0.0.1", routePrefix: "/openai", auth: { type: "none" } })));
    };
    save("nurse", "Healthcare");
    save("helper", "general");
    expect(agentStation(workspace, "nurse")).toBe("health");
    expect(agentStation(workspace, "helper")).toBeNull();
    expect(agentStation(workspace, "nobody")).toBeNull();

    // Once the station's rules are there, the plan has no reason to offer them again. Rules of another station do not count.
    const rules = (station: string) => writeFileAtomic(getAgentPaths(workspace, "nurse").guardrails, YAML.stringify({ domainApply: { domain: station } }));
    rules("wealth");
    expect(agentStation(workspace, "nurse")).toBe("health");
    rules("health");
    expect(agentStation(workspace, "nurse")).toBeNull();
  });

  test("renders markdown and terminal summaries", () => {
    const plan = buildAgentFixPlan({ result: result(), agentId: "demo-agent", now: NOW });
    const md = renderAgentFixPlanMarkdown(plan);
    expect(md).toContain("# AMC Fix Plan — demo-agent");
    expect(md).toContain(`Fingerprint: \`sha256:${plan.receiptHash}\``);
    expect(md).toContain("```yaml");
    const text = renderAgentFixPlanText(plan);
    expect(text).toContain("Fix plan for demo-agent");
    expect(text).toContain("run: amc");
    expect(text).toContain(`sha256:${plan.receiptHash.slice(0, 12)}`);
  });

  test("says that the plan is not signed", () => {
    const plan = buildAgentFixPlan({ result: weakResult(), agentId: "demo-agent", station: "health", now: NOW });
    for (const text of [renderAgentFixPlanMarkdown(plan), renderAgentFixPlanText(plan)]) {
      expect(text).toMatch(/not signed/);
      expect(text).not.toMatch(/tamper|signed plan|receipt/i);
    }
  });

  test("clean agent yields an empty plan", () => {
    const strong = result();
    strong.modules = strong.modules.map((m) => ({ ...m, grade: "A" as LetterGrade, score: 95, skipped: false, issues: [] }));
    const plan = buildAgentFixPlan({ result: strong, agentId: "demo-agent", now: NOW });
    expect(plan.stepCount).toBe(0);
    expect(verifyAgentFixPlan(plan)).toBe(true);
  });
});
