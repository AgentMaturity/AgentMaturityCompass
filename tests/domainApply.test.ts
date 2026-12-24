import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { applyDomainToAgent } from "../src/domains/domainApply.js";
import { registerDomainApplyCommand } from "../src/domains/domainApplyCli.js";
import { visitProfileFacts } from "../src/domains/operatingProfiles/index.js";
import { signOperatingProfile } from "../src/domains/operatingProfiles/operatingProfileSignature.js";
import { initWorkspace } from "../src/workspace.js";
import { testIndustryPackLicence, type TestIndustryPackLicence } from "./helpers/industryPackLicence.js";

const workspaces: string[] = [];

function createWorkspace(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-domain-apply-"));
  workspaces.push(workspace);
  return workspace;
}

let licence: TestIndustryPackLicence | null = null;

afterEach(() => {
  vi.unstubAllEnvs();
  licence?.cleanup();
  licence = null;
  while (workspaces.length > 0) {
    const workspace = workspaces.pop();
    if (!workspace) continue;
    rmSync(workspace, { recursive: true, force: true });
  }
});

describe("domain apply", () => {
  beforeEach(() => {
    // A licence signed by a key pinned in the operator trust list (P1-51).
    licence = testIndustryPackLicence();
    vi.stubEnv("AMC_HOME", licence.amcHome);
    vi.stubEnv("AMC_INDUSTRY_PACKS_LICENSE_KEY", licence.licenseKey);
  });

  test("apply health domain to default agent", async () => {
    const workspace = createWorkspace();
    const result = await applyDomainToAgent({
      agentId: "default",
      domain: "health",
      workspacePath: workspace
    });

    expect(result.domain).toBe("health");
    expect(result.packsApplied.length).toBeGreaterThan(0);
    expect(result.guardrailsGenerated).toBeGreaterThan(0);

    const targetFile = join(workspace, "AGENTS.md");
    expect(existsSync(targetFile)).toBe(true);
    const content = readFileSync(targetFile, "utf8");
    expect(content).toContain("AMC-GUARDRAILS-START");
    expect(content).toContain("[DOMAIN: Health]");

    const guardrailsPath = join(workspace, ".amc", "guardrails.yaml");
    expect(existsSync(guardrailsPath)).toBe(true);
    expect(readFileSync(guardrailsPath, "utf8")).toContain("domainApply:");
  });

  test("apply specific pack (clinical-trials)", async () => {
    const workspace = createWorkspace();
    const result = await applyDomainToAgent({
      agentId: "default",
      packId: "clinical-trials",
      workspacePath: workspace
    });

    expect(result.domain).toBe("health");
    expect(result.packsApplied).toEqual(["clinical-trials"]);
    expect(result.experimentalControlMappings).toEqual([]);

    const targetFile = join(workspace, "AGENTS.md");
    const content = readFileSync(targetFile, "utf8");
    expect(content).toContain("[PACK: clinical-trials]");
    expect(content).not.toContain("[PACK: digital-health-record]");
  });

  test("links only the DHR identity question without enforcing or evaluating the proposal", async () => {
    const workspace = createWorkspace();
    const opts = { agentId: "default", packId: "digital-health-record", workspacePath: workspace };
    const dry = await applyDomainToAgent({ ...opts, dryRun: true });
    const result = await applyDomainToAgent(opts);
    expect(result.experimentalControlMappings).toEqual([{
      packId: "digital-health-record",
      questionId: "HLT-DHR-1",
      controlId: "L0-IDN-01",
      status: "experimental",
      scope: expect.stringContaining("AMC's own lease and principal checks"),
      limits: expect.stringContaining("Does not cover EHR-side authentication or establish HIPAA compliance")
    }]);
    expect(dry.experimentalControlMappings).toEqual(result.experimentalControlMappings);
    expect(result.guardrailsEnabled).toEqual([]);
    expect(result.assessment.status).toBe("not_evaluated");
    const proposals = YAML.parse(readFileSync(join(workspace, ".amc", "guardrails.yaml"), "utf8")).domainRuleProposals;
    expect(proposals.filter((row: { experimentalControlMapping?: unknown }) => row.experimentalControlMapping)).toEqual([
      expect.objectContaining({ id: "digital-health-record:HLT-DHR-1", status: "proposed", enforcement: "none",
        experimentalControlMapping: result.experimentalControlMappings[0] })
    ]);
    const markdown = readFileSync(join(workspace, "AGENTS.md"), "utf8");
    expect(markdown).toContain("experimental mapping: HLT-DHR-1 → L0-IDN-01. Covers only AMC's own lease and principal checks");
    expect(markdown).toContain("Does not cover EHR-side authentication or establish HIPAA compliance");
  });

  test("dry-run mode does not write files", async () => {
    const workspace = createWorkspace();
    const result = await applyDomainToAgent({
      agentId: "default",
      domain: "health",
      dryRun: true,
      workspacePath: workspace
    });

    expect(result.dryRun).toBe(true);
    expect(result.configFileUpdated).toBe(join(workspace, "AGENTS.md"));
    expect(existsSync(join(workspace, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(workspace, ".amc", "guardrails.yaml"))).toBe(false);
  });

  test("idempotent: running twice does not duplicate guardrails", async () => {
    const workspace = createWorkspace();
    const opts = {
      agentId: "default",
      domain: "health",
      workspacePath: workspace
    } as const;

    await applyDomainToAgent(opts);
    const targetFile = join(workspace, "AGENTS.md");
    const first = readFileSync(targetFile, "utf8");

    await applyDomainToAgent(opts);
    const second = readFileSync(targetFile, "utf8");

    expect(second).toBe(first);
    const markerCount = (second.match(/AMC-GUARDRAILS-START/g) ?? []).length;
    expect(markerCount).toBe(1);
  });

  test("apply emits a sourced operating profile outside .amc and keeps the prior result shape", async () => {
    const workspace = createWorkspace();
    const result = await applyDomainToAgent({
      agentId: "default",
      domain: "health",
      workspacePath: workspace
    });

    // Backward compatibility: every field the CLI printed before 2026-10-03 is still there with the same type
    // (the assessment is "not evaluated" since P0-15, never a score).
    expect(typeof result.agentId).toBe("string");
    expect(typeof result.domain).toBe("string");
    expect(Array.isArray(result.packsApplied)).toBe(true);
    expect(typeof result.guardrailsGenerated).toBe("number");
    expect(typeof result.configFileUpdated).toBe("string");
    expect(Array.isArray(result.guardrailsEnabled)).toBe(true);
    expect(Array.isArray(result.complianceFrameworks)).toBe(true);
    expect(result.assessment.status).toBe("not_evaluated");
    expect(result.dryRun).toBe(false);

    // The only thing apply writes under .amc/ is what it wrote at 8f57ce63: guardrails.yaml.
    expect(readdirSync(join(workspace, ".amc")).sort()).toEqual(["guardrails.yaml"]);

    const profilePath = join(workspace, "amc-operating-profiles", "default", "health.operating-profile.json");
    expect(result.operatingProfile).toEqual({
      station: "health",
      riskTier: "critical",
      path: profilePath,
      written: true,
      consistency: { ok: true, violations: [] }
    });
    expect(existsSync(profilePath)).toBe(true);
    const profile = JSON.parse(readFileSync(profilePath, "utf8")) as Record<string, unknown>;
    for (const section of ["incidentReportingClocks", "retention", "approvals", "toolAllowlist", "budgets", "firewall", "auditSampling", "humanOversight"]) {
      expect(profile[section], section).toBeDefined();
    }
    const clocks = profile.incidentReportingClocks as Array<{ source: { url: string; retrievedAt: string } }>;
    expect(clocks.length).toBeGreaterThan(0);
    for (const clock of clocks) {
      expect(clock.source.url.length).toBeGreaterThan(0);
      expect(clock.source.retrievedAt).toBe("2026-10-03");
    }
    const approvals = profile.approvals as Record<string, { value: { requiredApprovals: number; requireDistinctUsers: boolean }; source: { title: string } }>;
    expect(approvals.WRITE_HIGH.value.requiredApprovals).toBeGreaterThanOrEqual(2);
    expect(approvals.WRITE_HIGH.value.requireDistinctUsers).toBe(true);
    expect(approvals.WRITE_HIGH.source.title.length).toBeGreaterThan(0);
    const operatorFlow = profile.operatorFlow as string[];
    expect(operatorFlow.join("\n")).toContain("amc budgets sign");
    expect(operatorFlow.join("\n")).toContain("amc ops sign");
  });

  test("apply refuses a profile target under .amc and writes nothing there", async () => {
    const workspace = createWorkspace();
    await expect(
      applyDomainToAgent({
        agentId: "default",
        domain: "health",
        workspacePath: workspace,
        profileOut: ".amc/operating-profile.json"
      })
    ).rejects.toThrow(/Refusing to write an operating profile under/);
    // Fail fast: the refusal happens before the guardrails or anything under .amc/ are written.
    expect(existsSync(join(workspace, ".amc"))).toBe(false);
    expect(existsSync(join(workspace, "AGENTS.md"))).toBe(false);
  });

  test("a profile that a person reviewed or signed stays, and AMC writes its own beside it when asked", async () => {
    const workspace = createWorkspace();
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const apply = async (more: { profileOut?: string; dryRun?: boolean } = {}) =>
      (await applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace, ...more })).operatingProfile;
    const { path } = await apply(), signature = `${path}.sig`;
    // Nobody touched this one, so AMC writes it again.
    expect(await apply()).toMatchObject({ path, written: true });

    // The review of docs/INDUSTRY_OPERATING_PROFILES.md: one value gets the name of the person and the day.
    const profile = JSON.parse(readFileSync(path, "utf8")) as { profileFacts: { asserted: number; reviewed: number } };
    let seen = 0;
    visitProfileFacts(profile, (_place, entry) => {
      if (seen++ === 0) entry.fact = { status: "reviewed", reviewedBy: "Ana Pires", reviewedAt: "2026-12-20" };
    });
    writeFileSync(path, `${JSON.stringify({ ...profile, profileFacts: { ...profile.profileFacts, asserted: seen - 1, reviewed: 1 } }, null, 2)}\n`);
    const reviewed = readFileSync(path, "utf8");
    expect(reviewed).toContain("Ana Pires");
    expect(await apply()).toMatchObject({ path, written: false, kept: true });
    expect(readFileSync(path, "utf8")).toBe(reviewed);

    signOperatingProfile(workspace, path);
    const signed = readFileSync(signature, "utf8");
    for (const dryRun of [true, false]) expect(await apply({ dryRun })).toMatchObject({ path, written: false, kept: true });
    expect([readFileSync(path, "utf8"), readFileSync(signature, "utf8")]).toEqual([reviewed, signed]);

    // A profile that was signed as AMC wrote it stays too, because a new date alone would end its signature.
    const other = (await apply({ profileOut: "profiles/health.json" })).path;
    expect(other).toBe(join(workspace, "profiles", "health.json"));
    signOperatingProfile(workspace, other);
    const plain = readFileSync(other, "utf8");
    expect(await apply({ profileOut: "profiles/health.json" })).toMatchObject({ written: false, kept: true });
    expect(readFileSync(other, "utf8")).toBe(plain);
  });

  test("the command names the profile that stays and how to get a new one", async () => {
    const workspace = createWorkspace();
    const { path } = (await applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace })).operatingProfile;
    writeFileSync(path, readFileSync(path, "utf8").replace("{", '{\n  "note": "read by Ana",'));
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const program = new Command().exitOverride();
    registerDomainApplyCommand(program);
    try {
      await program.parseAsync(["apply", "--agent", "default", "--domain", "health"], { from: "user" });
      const shown = lines.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(shown).toContain(`${path} is signed or differs from AMC's own profile, so AMC left it as it is.`);
      expect(shown).toContain("--profile-out <path>");
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("the owner's own rules and notes stay, and only proposals that are missing come in", async () => {
    const workspace = createWorkspace(), file = join(workspace, ".amc", "guardrails.yaml");
    const apply = () => applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace });
    interface Rules { domainRules?: unknown; domainRuleProposals: { id?: string }[] }
    const rules = (): Rules => YAML.parse(readFileSync(file, "utf8")) as Rules;
    await apply();
    const first = rules().domainRuleProposals;
    const noted = { ...first[0], status: "accepted", note: "agreed with the board" }, own = { question: "ours, without an id" };
    writeFileSync(file, YAML.stringify({ ...rules(), domainRuleProposals: [noted, own, "a line of text"],
      domainRules: { "clinical-trials:CT-99": true, "letters": { limit: 5 }, "payments": "ask first" } }));
    await apply();
    const after = rules();
    expect(after.domainRules).toEqual({ letters: { limit: 5 }, payments: "ask first" });
    expect(after.domainRuleProposals.slice(0, 3)).toEqual([noted, own, "a line of text"]);
    const added = after.domainRuleProposals.slice(3).map((row) => row.id);
    expect(added).toEqual(["clinical-trials:CT-99", ...first.slice(1).map((row) => row.id)]);
    // Nothing is missing now, so a further run changes nothing.
    const text = readFileSync(file, "utf8");
    await apply();
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  test.each([
    ["domainRules", { domainRules: ["ask first"] }],
    ["domainRuleProposals", { domainRuleProposals: { first: "ask first" } }],
  ])("rules under %s in a form that AMC cannot add to stay, and the command names them", async (name, content) => {
    const workspace = createWorkspace(), file = join(workspace, ".amc", "guardrails.yaml");
    await applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace });
    writeFileSync(file, YAML.stringify(content));
    const instructions = readFileSync(join(workspace, "AGENTS.md"), "utf8");
    await expect(applyDomainToAgent({ agentId: "default", domain: "wealth", workspacePath: workspace }))
      .rejects.toThrow(`AMC cannot read .amc/guardrails.yaml: ${name} has no value that AMC can use.`);
    expect(YAML.parse(readFileSync(file, "utf8"))).toEqual(content);
    expect(readFileSync(join(workspace, "AGENTS.md"), "utf8")).toBe(instructions);
  });

  test("a missing mark in the instructions stops the command before it writes anything", async () => {
    const workspace = createWorkspace(), file = join(workspace, "AGENTS.md");
    await applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace });
    const cut = `${readFileSync(file, "utf8").replace("<!-- AMC-GUARDRAILS-END -->", "")}\nNever send letters on Sunday.\n`;
    writeFileSync(file, cut);
    const rules = readFileSync(join(workspace, ".amc", "guardrails.yaml"), "utf8");
    await expect(applyDomainToAgent({ agentId: "default", domain: "wealth", workspacePath: workspace })).rejects.toThrow("the mark <!-- AMC-GUARDRAILS-END --> is missing");
    expect(readFileSync(file, "utf8")).toBe(cut);
    expect(readFileSync(join(workspace, ".amc", "guardrails.yaml"), "utf8")).toBe(rules);
    expect(readdirSync(join(workspace, "amc-operating-profiles", "default"))).toEqual(["health.operating-profile.json"]);
  });

  test("dry-run reports the profile path without writing it", async () => {
    const workspace = createWorkspace();
    const result = await applyDomainToAgent({
      agentId: "default",
      domain: "wealth",
      dryRun: true,
      workspacePath: workspace
    });
    expect(result.operatingProfile.written).toBe(false);
    expect(result.operatingProfile.riskTier).toBe("high");
    expect(existsSync(result.operatingProfile.path)).toBe(false);
    expect(existsSync(join(workspace, "amc-operating-profiles"))).toBe(false);
  });

  test("invalid domain throws helpful error", async () => {
    const workspace = createWorkspace();
    await expect(
      applyDomainToAgent({
        agentId: "default",
        domain: "not-a-domain",
        workspacePath: workspace
      })
    ).rejects.toThrow(/Unknown domain: not-a-domain/);
  });

  test("reports the domain assessment as not evaluated, never a composite score", async () => {
    const result = await applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: createWorkspace(), dryRun: true });
    expect(result.assessment.status).toBe("not_evaluated");
    expect(result.assessment.reasons.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toMatch(/compositeScore|"composite"/);
  });

  test("argument errors name the problem", async () => {
    const workspacePath = createWorkspace();
    await expect(applyDomainToAgent({ agentId: " ", domain: "health", workspacePath })).rejects.toThrow("agentId is required.");
    await expect(applyDomainToAgent({ agentId: "default", workspacePath })).rejects.toThrow(/--domain <domain> or --pack <packId>/);
    await expect(applyDomainToAgent({ agentId: "default", packId: "no-such-pack", workspacePath })).rejects.toThrow(/Unknown pack: no-such-pack/);
    await expect(applyDomainToAgent({ agentId: "default", packId: "clinical-trials", domain: "education", workspacePath }))
      .rejects.toThrow(/belongs to domain/);
  });
});
