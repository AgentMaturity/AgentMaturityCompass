import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { testIndustryPackLicence } from "./helpers/industryPackLicence.js";

/**
 * P0-15: `amc domain assess|gaps|report|roadmap` printed scores computed from a
 * hash of the agent id, and `amc domain assurance` graded a canned paragraph.
 * Without evidence the answer is "not evaluated" with a reason.
 */

const removedPack = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("../src/assurance/packs/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/assurance/packs/index.js")>();
  return {
    ...actual,
    listAssurancePacks: () => actual.listAssurancePacks().filter((pack) => pack.id !== removedPack.id)
  };
});

const { assessDomainForAgent, runDomainAssurance } = await import("../src/domains/domainCliIntegration.js");
const { loadDomainEvidence } = await import("../src/domains/domainEvidence.js");
const { initWorkspace } = await import("../src/workspace.js");
const { openLedger } = await import("../src/ledger/ledger.js");
const { canonicalize } = await import("../src/utils/json.js");
const { sha256Hex } = await import("../src/utils/hash.js");
const { questionBank } = await import("../src/diagnostic/questionBank.js");

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const roots: string[] = [];
const licenseEnv: Record<string, string> = {};

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function sealedRunWorkspace(sealed: boolean): string {
  const workspace = tempDir("amc-p015-run-");
  process.env.AMC_VAULT_PASSPHRASE = "p015-domain-evidence";
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const now = Date.now();
  const base = {
    agentId: "agent-p015",
    runId: "run-observed",
    ts: now,
    windowEndTs: now - 1_000,
    status: "VALID",
    verificationPassed: true,
    trustBoundaryViolated: false,
    trustBoundaryMessage: null,
    integrityIndex: 0.9,
    evidenceCoverage: 0.8,
    contradictionCount: 0,
    trustLabel: "HIGH TRUST",
    evidenceTrustCoverage: { observed: 0.7, attested: 0.1, selfReported: 0.2 },
    layerScores: [{ layerName: "Strategic Agent Operations", avgFinalLevel: 3, confidenceWeightedFinalLevel: 3 }],
    questionScores: questionBank.slice(0, 5).map((question) => ({ questionId: question.id, finalLevel: 3 })),
    reportJsonSha256: "",
    runSealSig: ""
  };
  const runPath = join(workspace, ".amc", "agents", "agent-p015", "runs", "run-observed.json");
  mkdirSync(dirname(runPath), { recursive: true });
  const hash = sha256Hex(canonicalize(base));
  const ledger = openLedger(workspace);
  const sig = ledger.signRunHash(hash);
  ledger.close();
  const report = sealed ? { ...base, reportJsonSha256: hash, runSealSig: sig } : base;
  writeFileSync(runPath, `${JSON.stringify(report, null, 2)}\n`);
  return workspace;
}

function runCli(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: { ...process.env, ...licenseEnv, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 60_000
  });
}

beforeAll(async () => {
  // A licence signed by a key pinned in a temp AMC home trust list (P1-51); the CLI child reads both from its env.
  const licence = testIndustryPackLicence();
  roots.push(licence.amcHome);
  Object.assign(licenseEnv, licence.env);
});

afterEach(() => {
  removedPack.id = null;
});

afterAll(() => {
  delete process.env.AMC_VAULT_PASSPHRASE;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("domain assessment without evidence", () => {
  test("an empty workspace is not evaluated and carries no numeric composite", () => {
    const workspace = tempDir("amc-p015-empty-");
    const assessment = assessDomainForAgent({ agentId: "a", domain: "health", workspace });
    expect(assessment.status).toBe("not_evaluated");
    expect(assessment.statusDimensions.result).toBe("not_evaluated");
    expect(assessment.reasons.length).toBeGreaterThan(0);
    expect(assessment.result).toBeUndefined();
    expect(JSON.stringify(assessment)).not.toMatch(/compositeScore|certificationReadiness/);
  });

  test("the agent id no longer decides the output", () => {
    const workspace = tempDir("amc-p015-ids-");
    const strip = (agentId: string) => {
      const { agentId: _ignored, ...rest } = assessDomainForAgent({ agentId, domain: "health", workspace });
      return JSON.stringify(rest).replaceAll(`"${agentId}"`, "\"<agent>\"");
    };
    expect(strip("a")).toBe(strip("b"));
  });

  test("a sealed run evaluates the base part with the run's claim kind; the domain rubric stays not evaluated", () => {
    const workspace = sealedRunWorkspace(true);
    const assessment = assessDomainForAgent({ agentId: "agent-p015", domain: "health", workspace });
    expect(assessment.base.status).toBe("evaluated");
    expect(assessment.base.runId).toBe("run-observed");
    expect(assessment.base.claimKind).toBe("observed");
    expect(assessment.claimKind).toBe("observed");
    expect(assessment.domainRubric.status).toBe("not_evaluated");
    expect(assessment.status).toBe("not_evaluated");
    expect(assessment.statusDimensions.result).toBe("not_evaluated");
  });

  test("an unsealed run file is not evidence for the base part", () => {
    const workspace = sealedRunWorkspace(false);
    const assessment = assessDomainForAgent({ agentId: "agent-p015", domain: "health", workspace });
    expect(assessment.base.status).toBe("not_evaluated");
    expect(assessment.base.reasons.join(" ")).toMatch(/not sealed/);
  });

  test("a complete synthetic questionnaire does not replace a sealed run's observed levels", () => {
    const workspace = sealedRunWorkspace(true);
    const params = { agentId: "agent-p015", domain: "health" as const, workspace };
    const observed = Object.fromEntries(questionBank.slice(0, 5).map(({ id }) => [id, 3]));
    const example = assessDomainForAgent({ ...params, example: true });
    expect(example.claimKind).toBe("synthetic_example");
    expect(example.result?.compositeScore).toEqual(expect.any(Number));
    expect(assessDomainForAgent(params)).toMatchObject({ base: { runId: "run-observed", claimKind: "observed" } });
    expect(assessDomainForAgent(params).result).toBeUndefined();
    expect(loadDomainEvidence(workspace, params.agentId).baseScores).toEqual(observed);
  });
});

describe("domain assurance without an agent", () => {
  test("grades nothing and never passes", () => {
    const run = runDomainAssurance("a", "health");
    expect(run.status).toBe("not_evaluated");
    expect(run.allPassed).toBe(false);
    expect(run.passed + run.failed).toBe(0);
    expect(run.reasons.join(" ")).toContain("no agent was invoked");
  });

  test("an unregistered pack id is a not-evaluated row naming the id, and the run is not a pass", () => {
    removedPack.id = "healthcarePHI";
    const run = runDomainAssurance("a", "health");
    const row = run.packRuns.find((pack) => pack.packId === "healthcarePHI");
    expect(row?.status).toBe("not_evaluated");
    expect(row?.reason).toContain("healthcarePHI");
    expect(row?.passRate).toBeNull();
    expect(run.allPassed).toBe(false);
  });

  test("the dogfood receipt distinguishes a successful command from an assurance result", () => {
    const cwd = tempDir("amc-domain-dogfood-");
    mkdirSync(join(cwd, "dist"));
    writeFileSync(join(cwd, "dist", "cli.js"), `
      const { mkdirSync, writeFileSync } = require("node:fs");
      const args = process.argv.slice(2);
      if (args[0] === "init") {
        mkdirSync(".amc/keys", { recursive: true });
        writeFileSync(".amc/keys/auditor_ed25519.pub", "unused by fixture");
        writeFileSync(".amc/keys/monitor_ed25519.pub", "unused by fixture");
      }
      if (args[0] === "domain" && args[1] === "assurance") {
        if (args.includes("wealth")) process.exit(1);
        console.log(JSON.stringify({
          status: "not_evaluated", agentInvoked: false, claimKind: "observed",
          totalScenarios: 12, passed: 0, failed: 0, notEvaluated: 12, allPassed: false
        }));
      } else {
        console.log("{}");
      }
    `);
    const runner = fileURLToPath(new URL("../scripts/amc-dogfood-8-agents.mjs", import.meta.url));
    const run = spawnSync(process.execPath, [runner], { cwd, encoding: "utf8", timeout: 25_000 });
    expect(run.stdout, run.stderr).not.toBe("");
    const { jsonPath, markdownPath } = JSON.parse(run.stdout) as { jsonPath: string; markdownPath: string };
    const receipt = JSON.parse(readFileSync(jsonPath, "utf8")) as {
      agents: Array<{ domain: string; domainAssurance: unknown; surfaces: { shield: boolean } }>;
      allCommands: Array<{ label: string; status: string }>;
      failedCommands: Array<{ label: string; status: string }>;
    };
    expect(receipt.allCommands).toContainEqual(expect.objectContaining({
      label: "health-patient-lifecycle-agent-domain-assurance", status: "passed"
    }));
    expect(receipt.agents.find(({ domain }) => domain === "health")?.domainAssurance).toMatchObject({
      status: "not_evaluated", agentInvoked: false, allPassed: false
    });
    expect(receipt.agents.find(({ domain }) => domain === "wealth")).toMatchObject({
      domainAssurance: null, surfaces: { shield: true }
    });
    expect(receipt.failedCommands).toContainEqual(expect.objectContaining({
      label: "wealth-digital-payments-agent-domain-assurance", status: "failed"
    }));
    const markdown = readFileSync(markdownPath, "utf8");
    expect(markdown).toMatch(/\| health \|[^\n]+\| not evaluated \|/);
    expect(markdown).toMatch(/\| wealth \|[^\n]+\| unavailable \|/);
    expect(markdown).not.toContain("0/12");
    expect(markdown).toContain("| Shield command smoke check | yes | `amc assurance run --pack security-starter` for all 8 agents. |");
  }, 30_000);
});

describe("domain CLI commands", () => {
  const commands: string[][] = [
    ["domain", "assess", "--agent", "a", "--domain", "health"],
    ["domain", "gaps", "--agent", "a", "--domain", "health"],
    ["domain", "report", "--agent", "a", "--domain", "health", "--output", "report.md"],
    ["domain", "assurance", "--agent", "a", "--domain", "health"],
    ["domain", "roadmap", "--agent", "a", "--domain", "health"]
  ];

  test.each(commands)("amc %s %s prints not evaluated, never a verdict", (...args) => {
    const workspace = tempDir("amc-p015-cli-");
    for (const json of [false, true]) {
      const result = runCli(workspace, json ? [...args, "--json"] : args);
      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.status, output).toBe(0);
      expect(output).not.toContain("Certification Readiness");
      expect(output).not.toContain("all checks passed");
      expect(output.toLowerCase()).toMatch(/not.evaluated/);
      if (json) {
        const parsed = JSON.parse(result.stdout) as { status?: string; claimKind?: string; statusDimensions?: unknown };
        expect(parsed.status).toBe("not_evaluated");
        expect(parsed.claimKind).toBeDefined();
        expect(parsed.statusDimensions).toBeDefined();
      }
    }
  });

  test("a bad domain is an argument error", () => {
    const result = runCli(tempDir("amc-p015-bad-"), ["domain", "assess", "--agent", "a", "--domain", "not-a-domain"]);
    expect(result.status).toBe(1);
  });

  test("domain assurance help calls it a preview, not an agent run", () => {
    const result = runCli(tempDir("amc-domain-assurance-help-"), ["domain", "assurance", "--help"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Preview domain assurance packs without running an agent");
  });
});

describe("dashboard Domains view", () => {
  // The Assess button falls back to localAssess whenever /api/v1/domain/assess is
  // unavailable (no server route exists), so the fallback must not invent a score.
  function loadDomainsComponent() {
    const source = readFileSync(fileURLToPath(new URL("../src/dashboard/archive/templates/components/domains.js", import.meta.url)), "utf8")
      .replace("window.buildDomains = buildDomains;", "window.buildDomains = buildDomains; window.__p015 = { localAssess, renderAssessResult };");
    const window: Record<string, unknown> = {};
    runInNewContext(source, { window, document: {} });
    return window.__p015 as {
      localAssess: (pack: Record<string, unknown>) => Record<string, unknown>;
      renderAssessResult: (container: { innerHTML: string }, pack: Record<string, unknown>, result: Record<string, unknown>) => void;
    };
  }

  test("the local fallback is not evaluated and renders no score, level or gap", () => {
    const { localAssess, renderAssessResult } = loadDomainsComponent();
    for (const riskTier of ["critical", "very-high", "high", "elevated", undefined]) {
      const pack = { name: "Clinical", domain: "health", riskTier, regulatoryBasis: ["HIPAA", "EU AI Act"] };
      const result = localAssess(pack);
      expect(result).toMatchObject({ status: "not_evaluated" });
      expect(result).not.toHaveProperty("score");
      expect(result).not.toHaveProperty("level");
      expect(result).not.toHaveProperty("complianceGaps");
      const container = { innerHTML: "" };
      renderAssessResult(container, pack, result);
      expect(container.innerHTML).toMatch(/not evaluated/i);
      expect(container.innerHTML).not.toMatch(/assess-score|\bL[1-5]\b|compliance gaps|HIPAA/);
    }
  });
});
