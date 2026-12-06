import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { loadBudgetsConfig } from "../src/budgets/budgets.js";
import { loadActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { actionPolicySchema, runIntegrityAtLeast } from "../src/governor/actionPolicySchema.js";
import { loadOpsPolicy } from "../src/ops/policy.js";
import { toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { getDomainMetadata, listDomainIds, type Domain } from "../src/domains/domainRegistry.js";
import { fragmentWeakenings } from "../src/domains/operatingProfiles/operatingProfileActivation.js";
import {
  REQUIRED_PROFILE_SECTIONS,
  assertOutsideSignedConfigTree,
  buildOperatingProfile,
  checkOperatingProfileConsistency,
  defaultOperatingProfilePath,
  emitOperatingProfile,
  listProfileSources,
  OPERATING_PROFILE_SCHEMA_VERSION,
  profileRiskTier,
  readOperatingProfile,
  visitProfileFacts,
  type OperatingProfile
} from "../src/domains/operatingProfiles/index.js";
import { Command } from "commander";
import { permissionsDryRun } from "../src/a4/adaptPermissions.js";
import { registerDomainApplyCommand } from "../src/domains/domainApplyCli.js";
import { activateOperatingProfile, planActivationWidenings } from "../src/domains/operatingProfiles/operatingProfileActivation.js";
import { signOperatingProfile } from "../src/domains/operatingProfiles/operatingProfileSignature.js";
import { initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";

const workspaces: string[] = [];

function createWorkspace(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-operating-profile-"));
  workspaces.push(workspace);
  return workspace;
}

afterEach(() => {
  while (workspaces.length > 0) {
    const workspace = workspaces.pop();
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  }
});

function isSourced(value: unknown): value is { value: unknown; source: Record<string, unknown>; basis: string } {
  return !!value && typeof value === "object" && "value" in value && "source" in value && "basis" in value;
}

function collectSourced(value: unknown, path: string, out: Array<{ path: string; entry: { source: Record<string, unknown>; basis: string } }>): void {
  if (isSourced(value)) {
    out.push({ path, entry: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectSourced(item, `${path}[${index}]`, out));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) collectSourced(child, `${path}.${key}`, out);
  }
}

const CRITICAL_STATIONS: Domain[] = listDomainIds().filter((domain) => getDomainMetadata(domain).riskLevel === "critical");

describe("station operating profiles", () => {
  test("every station builds a consistent profile with every required section", () => {
    for (const station of listDomainIds()) {
      const profile = buildOperatingProfile({ station, generatedAt: "2026-10-03T00:00:00.000Z" });
      expect(profile.consistency.violations, `${station}: ${profile.consistency.violations.join("; ")}`).toEqual([]);
      expect(profile.consistency.ok).toBe(true);
      for (const section of REQUIRED_PROFILE_SECTIONS) {
        expect(profile[section], `${station}.${section}`).toBeDefined();
      }
      expect(profile.incidentReportingClocks.length, `${station} clocks`).toBeGreaterThan(0);
      expect(profile.derivedFrom.assurancePacks.length, `${station} assurance packs`).toBeGreaterThan(0);
      expect(profile.derivedFrom.industryPacks.length, `${station} industry packs`).toBeGreaterThan(0);
    }
  });

  test("every setting and clock in every station cites a dated source and a basis sentence", () => {
    for (const station of listDomainIds()) {
      const profile = buildOperatingProfile({ station });
      const entries: Array<{ path: string; entry: { source: Record<string, unknown>; basis: string } }> = [];
      for (const section of REQUIRED_PROFILE_SECTIONS) collectSourced(profile[section], `${station}.${section}`, entries);
      for (const clockEntry of profile.incidentReportingClocks) {
        entries.push({ path: `${station}.incidentReportingClocks.${clockEntry.id}`, entry: { source: clockEntry.source as unknown as Record<string, unknown>, basis: clockEntry.basis } });
      }
      expect(entries.length, station).toBeGreaterThan(20);
      // Nothing is measured at emission: every setting and clock is asserted.
      expect(profile.profileFacts, station).toEqual({ asserted: entries.length, observed: 0, reviewed: 0 });
      for (const { path, entry } of entries) {
        expect(typeof entry.source.title === "string" && entry.source.title.length > 0, `${path} title`).toBe(true);
        expect(typeof entry.source.url === "string" && entry.source.url.length > 0, `${path} url`).toBe(true);
        // SR 26-2 was read under P0-24 on 2026-10-07; every other source on 2026-10-03.
        expect(entry.source.retrievedAt, `${path} retrievedAt`).toBe(entry.source.id === "frb_sr_26_2" ? "2026-10-07" : "2026-10-03");
        expect(typeof entry.source.verified, `${path} verified flag`).toBe("boolean");
        if (entry.source.verified === false) {
          expect(typeof entry.source.reason === "string" && entry.source.reason.length > 0, `${path} unverified reason`).toBe(true);
        }
        expect(entry.basis.trim().length, `${path} basis`).toBeGreaterThan(10);
      }
    }
  });

  test("critical-tier stations require two distinct approvals for WRITE_HIGH, block-mode firewall and zero autonomous SECURITY executes", () => {
    expect(CRITICAL_STATIONS).toEqual(expect.arrayContaining(["health", "environment", "mobility"]));
    for (const station of CRITICAL_STATIONS) {
      const profile = buildOperatingProfile({ station });
      expect(profile.riskTier).toBe("critical");
      expect(profileRiskTier(station)).toBe("critical");
      expect(profile.approvals.WRITE_HIGH?.value.requiredApprovals, station).toBeGreaterThanOrEqual(2);
      expect(profile.approvals.WRITE_HIGH?.value.requireDistinctUsers, station).toBe(true);
      expect(profile.firewall.mode.value, station).toBe("block");
      expect(profile.firewall.failClosedOnMissingPolicy.value, station).toBe(true);
      expect(profile.budgets.dailyMaxToolExecutes.SECURITY?.value, station).toBe(0);
      expect(profile.toolAllowlist.execTicketClasses.value, station).toEqual(expect.arrayContaining(["WRITE_HIGH", "DEPLOY", "SECURITY"]));
    }
    for (const station of listDomainIds().filter((domain) => !CRITICAL_STATIONS.includes(domain))) {
      const profile = buildOperatingProfile({ station });
      expect(profile.riskTier).toBe("high");
      expect(profile.approvals.WRITE_HIGH?.value.requiredApprovals, station).toBeGreaterThanOrEqual(1);
    }
  });

  test("the consistency check rejects a critical station whose WRITE_HIGH approval is removed", () => {
    const profile = buildOperatingProfile({ station: "health" });
    const broken: OperatingProfile = JSON.parse(JSON.stringify(profile)) as OperatingProfile;
    broken.approvals.WRITE_HIGH!.value.requiredApprovals = 0;
    const result = checkOperatingProfileConsistency(broken);
    expect(result.ok).toBe(false);
    expect(result.violations.join("\n")).toMatch(/approvals\.WRITE_HIGH: critical tier requires at least 2 approvals/);
    expect(result.violations.join("\n")).toMatch(/proposedSignedConfigs\.approvalPolicy\.WRITE_HIGH: does not mirror/);
  });

  test("the consistency check rejects a critical station whose firewall is not in block mode", () => {
    const profile = buildOperatingProfile({ station: "environment" });
    const broken: OperatingProfile = JSON.parse(JSON.stringify(profile)) as OperatingProfile;
    broken.firewall.mode.value = "warn";
    const result = checkOperatingProfileConsistency(broken);
    expect(result.ok).toBe(false);
    expect(result.violations.join("\n")).toMatch(/firewall\.mode: critical tier requires block/);
  });

  test("the consistency check rejects a setting that lost its source", () => {
    const profile = buildOperatingProfile({ station: "wealth" });
    const broken = JSON.parse(JSON.stringify(profile)) as OperatingProfile;
    (broken.retention.auditLogDays as unknown as { source: unknown }).source = { title: "", url: "", reference: "", retrievedAt: "", verified: true };
    const result = checkOperatingProfileConsistency(broken);
    expect(result.ok).toBe(false);
    expect(result.violations.join("\n")).toMatch(/retention\.auditLogDays: source\.title empty/);
  });

  test("proposed signed configs parse through the real policy loaders and schemas", () => {
    for (const station of listDomainIds()) {
      const profile = buildOperatingProfile({ station, agentId: "default" });
      const workspace = createWorkspace();
      // The operator's edit step, simulated in a throwaway workspace: the
      // fragments are written where the loaders read them and parsed by the
      // same zod schemas the signing commands use.
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      writeFileSync(join(workspace, "approval-policy.yaml"), YAML.stringify(profile.proposedSignedConfigs.approvalPolicy));
      writeFileSync(join(workspace, "action-policy.yaml"), YAML.stringify(profile.proposedSignedConfigs.actionPolicy));
      writeFileSync(join(workspace, ".amc", "budgets.yaml"), YAML.stringify(profile.proposedSignedConfigs.budgets));
      writeFileSync(join(workspace, ".amc", "ops-policy.yaml"), YAML.stringify(profile.proposedSignedConfigs.opsPolicy));

      const approval = loadApprovalPolicy(workspace, "approval-policy.yaml");
      expect(approval.approvalPolicy.actionClasses.WRITE_HIGH?.requiredApprovals).toBe(profile.approvals.WRITE_HIGH?.value.requiredApprovals);
      const action = loadActionPolicy(workspace, "action-policy.yaml");
      expect(action.defaultMode).toBe("DENY");
      const budgets = loadBudgetsConfig(workspace);
      for (const [actionClass, setting] of Object.entries(profile.budgets.dailyMaxToolExecutes)) {
        expect(budgets.budgets.perAgent.default?.daily.maxToolExecutes[actionClass as keyof typeof budgets.budgets.perAgent.default.daily.maxToolExecutes], `${station} ${actionClass}`).toBe(setting?.value);
      }
      const ops = loadOpsPolicy(workspace);
      expect(ops.opsPolicy.retention.keepArchiveSegmentsDays).toBe(profile.retention.auditLogDays.value);
      expect(ops.opsPolicy.retention.prunePayloadsAfterDays).toBe(profile.retention.payloadPruneDays.value);
      const tools = toolsConfigSchema.parse(profile.proposedSignedConfigs.tools);
      expect(tools.tools.denyByDefault).toBe(true);
      const firewall = profile.proposedSignedConfigs.firewall as { mode: string; failClosedOnMissingPolicy: boolean; rules: Record<string, unknown> };
      expect(firewall.mode).toBe(profile.firewall.mode.value);
      expect(firewall.failClosedOnMissingPolicy).toBe(profile.firewall.failClosedOnMissingPolicy.value);
    }
  });

  test("every station's proposed Action Policy keeps the 0.6 run-integrity default on every rule (G7)", () => {
    for (const station of listDomainIds()) {
      const policy = actionPolicySchema.parse(buildOperatingProfile({ station }).proposedSignedConfigs.actionPolicy);
      expect(policy.actions.map(runIntegrityAtLeast), station).toEqual(policy.actions.map(() => 0.6));
    }
  });

  test("emit writes the profile outside .amc and refuses any target inside it", () => {
    const workspace = createWorkspace();
    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "health", agentId: "default" });
    expect(emitted.written).toBe(true);
    expect(emitted.path).toBe(defaultOperatingProfilePath(workspace, "default", "health"));
    expect(emitted.path.includes(`${join(workspace, ".amc")}`)).toBe(false);
    expect(existsSync(emitted.path)).toBe(true);
    expect(existsSync(join(workspace, ".amc"))).toBe(false);
    const parsed = JSON.parse(readFileSync(emitted.path, "utf8")) as OperatingProfile;
    expect(parsed.station).toBe("health");
    expect(parsed.operatorFlow.some((line) => line.includes("amc budgets sign"))).toBe(true);

    for (const target of [".amc", ".amc/profile.json", join(workspace, ".amc", "nested", "p.json")]) {
      expect(() => emitOperatingProfile({ workspacePath: workspace, station: "health", agentId: "default", outputPath: target }), target).toThrow(/Refusing to write an operating profile under/);
    }
    expect(() => assertOutsideSignedConfigTree(workspace, join(workspace, ".amcx", "p.json"))).not.toThrow();
    expect(() => assertOutsideSignedConfigTree(workspace, join(workspace, "profiles", "p.json"))).not.toThrow();

    // A 2026-10-03 profile carries no fact statuses; the reader maps each value to asserted.
    const legacy = JSON.parse(readFileSync(emitted.path, "utf8")) as Record<string, unknown>;
    visitProfileFacts(legacy, (_path, entry) => delete entry.fact);
    legacy.schemaVersion = "2026-10-03";
    delete legacy.profileFacts;
    const read = readOperatingProfile(legacy);
    expect(read.schemaVersion).toBe(OPERATING_PROFILE_SCHEMA_VERSION);
    expect(read.profileFacts).toEqual(parsed.profileFacts);
    expect(checkOperatingProfileConsistency(read).ok).toBe(true);
  });

  test("emit in dry-run mode builds the profile but writes nothing", () => {
    const workspace = createWorkspace();
    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "wealth", agentId: "default", dryRun: true });
    expect(emitted.written).toBe(false);
    expect(emitted.consistency.ok).toBe(true);
    expect(existsSync(emitted.path)).toBe(false);
  });

  test("every unverified source says why the primary text was not read", () => {
    const sources = listProfileSources();
    expect(sources.length).toBeGreaterThan(30);
    // SR 26-2 (17 April 2026) superseded SR 11-7; the wealth profile cites it for model validation only.
    expect(sources.map((source) => source.id)).not.toContain("frb_sr_11_7");
    const wealth = buildOperatingProfile({ station: "wealth" });
    expect(wealth.auditSampling.method.source.id).toBe("frb_sr_26_2");
    expect(wealth.auditSampling.method.source.title).toContain("17 April 2026");
    for (const source of sources) {
      expect(source.retrievedAt).toBe(source.id === "frb_sr_26_2" ? "2026-10-07" : "2026-10-03");
      if (!source.verified) expect(source.reason?.length ?? 0, source.id).toBeGreaterThan(10);
    }
  });
});

/**
 * HL-05 round 2: activation writes the profile's own Action Policy and tools.yaml, so every note (why, source, removeWhen,
 * reviewBy) on the workspace's current rules and tools goes with them. The plan says so: it names each control and its
 * note fields, never the note text. It is not a widening and blocks nothing.
 */
describe("profile activation lists the control notes it drops (HL-05)", () => {
  const NOTE_TEXT = "Reads are safe here.";
  function initialized(): string {
    const workspace = createWorkspace();
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    return workspace;
  }
  function addNotes(workspace: string): void {
    const policy = loadActionPolicy(workspace);
    initActionPolicy(workspace, { ...policy, actions: policy.actions.map((rule) =>
      rule.actionClass === "READ_ONLY" ? { ...rule, why: NOTE_TEXT, reviewBy: "2999-01-01" } : rule) });
    const tools = loadToolsConfig(workspace);
    initToolsConfig(workspace, { tools: { ...tools.tools, allowedTools: tools.tools.allowedTools.map((tool) =>
      tool.name === "fs.read" ? { ...tool, why: NOTE_TEXT } : tool) } });
  }
  const profile = () => buildOperatingProfile({ station: "wealth", agentId: "default" });
  const expected = ["actionPolicy READ_ONLY: why, reviewBy", "tools fs.read: why"];

  test("the plan names each noted rule and tool, keeps the widenings, and the written files hold no note", () => {
    const workspace = initialized();
    const plain = planActivationWidenings(workspace, profile(), "default");
    expect(plain.notesDropped).toEqual([]);
    addNotes(workspace);
    const noted = planActivationWidenings(workspace, profile(), "default");
    expect(noted.notesDropped).toEqual(expected);
    expect(JSON.stringify(noted.notesDropped)).not.toContain(NOTE_TEXT);
    expect(noted.widenings).toEqual(plain.widenings);

    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "wealth", agentId: "default" });
    signOperatingProfile(workspace, emitted.path);
    const dryRun = activateOperatingProfile({ workspacePath: workspace, profilePath: emitted.path, agentId: "default", dryRun: true, allowWidening: true });
    expect(dryRun.notesDropped).toEqual(expected);
    const result = activateOperatingProfile({ workspacePath: workspace, profilePath: emitted.path, agentId: "default", allowWidening: true });
    expect(result.notesDropped).toEqual(expected);
    expect(result.widenings).toEqual(plain.widenings);
    for (const file of ["action-policy.yaml", "tools.yaml"]) {
      expect(readFileSync(join(workspace, ".amc", file), "utf8")).not.toMatch(/^\s*-?\s*(why|source|removeWhen|reviewBy):/m);
    }
    const record = JSON.parse(readFileSync(result.recordPath!, "utf8")) as Record<string, unknown>;
    expect(record.notesDropped).toEqual(expected);
  });

  test("A4's dry run carries the list beside the widenings, outside their digest, and no key without notes", () => {
    const workspace = initialized();
    const input = { workspace, agentId: "default", station: "wealth" as const, generatedAt: "2026-10-03T00:00:00.000Z" };
    const plain = permissionsDryRun(input);
    expect(plain.error).toBeNull();
    expect(plain).not.toHaveProperty("notesDropped");
    addNotes(workspace);
    const noted = permissionsDryRun(input);
    expect(noted.notesDropped).toEqual(expected);
    expect(noted.widenings).toEqual(plain.widenings);
    expect(noted.wideningsSha256).toBe(plain.wideningsSha256);
  });

  test("without notes the result and record carry no new key; an Action Policy that does not verify adds no entry", () => {
    const workspace = initialized();
    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "wealth", agentId: "default" });
    signOperatingProfile(workspace, emitted.path);
    const result = activateOperatingProfile({ workspacePath: workspace, profilePath: emitted.path, agentId: "default", allowWidening: true });
    expect(result).not.toHaveProperty("notesDropped");
    expect(JSON.parse(readFileSync(result.recordPath!, "utf8"))).not.toHaveProperty("notesDropped");

    // An Action Policy that does not verify stops the plan, as it did before HL-05, so no note is read from it.
    addNotes(workspace);
    writeFileSync(join(workspace, ".amc", "action-policy.yaml"), `${readFileSync(join(workspace, ".amc", "action-policy.yaml"), "utf8")}\n# edited\n`);
    expect(() => planActivationWidenings(workspace, profile(), "default")).toThrow(/current action policy does not verify/);
  });

  test("dropped notes do not block: with no widening and no --allow-widening activation goes ahead; a refusal for widenings names them too", () => {
    const workspace = initialized();
    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "wealth", agentId: "default" });
    signOperatingProfile(workspace, emitted.path);
    const activate = (allowWidening: boolean) => activateOperatingProfile({ workspacePath: workspace, profilePath: emitted.path, agentId: "default", allowWidening });
    const plainRefusal = (() => { try { activate(false); return ""; } catch (error) { return (error as Error).message; } })();
    expect(plainRefusal).toMatch(/pass --allow-widening after review$/);
    addNotes(workspace);
    expect(() => activate(false)).toThrow(`${plainRefusal}. It would also drop the notes on: ${expected.join("; ")}`);

    activate(true);
    addNotes(workspace);
    const again = activate(false);
    expect(again.widenings).toEqual([]);
    expect(again.notesDropped).toEqual(expected);
  });

  test("a missing tools.yaml contributes no entry; the verified Action Policy still does", () => {
    const workspace = initialized();
    addNotes(workspace);
    for (const file of ["tools.yaml", "tools.yaml.sig"]) rmSync(join(workspace, ".amc", file), { force: true });
    const plan = planActivationWidenings(workspace, profile(), "default");
    expect(plan.notesDropped).toEqual(["actionPolicy READ_ONLY: why, reviewBy"]);
    expect(plan.widenings).toContain("tools: absent (the runtime fails closed without it) -> activated");
  });

  /** `amc domain apply --activate-profile <signed profile> --dry-run --allow-widening` in the workspace, its printed lines joined. */
  async function applyDryRun(workspace: string, profilePath: string, json: boolean): Promise<string> {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
    const cwd = process.cwd();
    process.chdir(workspace);
    try {
      const program = new Command().exitOverride();
      registerDomainApplyCommand(program.command("domain"));
      await program.parseAsync(["domain", "apply", "--agent", "default", "--activate-profile", profilePath, "--dry-run", "--allow-widening",
        ...(json ? ["--json"] : [])], { from: "user" });
    } finally {
      process.chdir(cwd);
      log.mockRestore();
    }
    return lines.join("\n");
  }
  function addTools(workspace: string, extra: Array<Record<string, unknown>>): void {
    const tools = loadToolsConfig(workspace);
    initToolsConfig(workspace, toolsConfigSchema.parse({ tools: { ...tools.tools, allowedTools: [...tools.tools.allowedTools, ...extra] } }));
  }
  const dryRunInput = (workspace: string) => ({ workspace, agentId: "default", station: "wealth" as const, generatedAt: "2026-10-03T00:00:00.000Z" });

  // A short marker: the widening line for an uncovered entry is cut at 80 characters, so a long one would never show.
  const MARK = { why: "Q7Z", source: "Q7Z", removeWhen: "Q7Z", reviewBy: "2999-01-01" };
  test.each([
    ["a tool named my]tool", "my]tool", { name: "my]tool", actionClass: "READ_ONLY" }],
    ["an MCP tool keyed mcp:<server>/<name>, whose name holds ]", "mcp:s/m]t", { name: "m]t", actionClass: "READ_ONLY", context: { kind: "mcp", server: { id: "s", name: "s" } } }]
  ])("a note never reaches a widening line or its digest: %s that the profile lacks", (_label, key, tool) => {
    const plan = (noted: boolean) => {
      const workspace = initialized();
      addTools(workspace, [{ ...tool, ...(noted ? MARK : {}) }]);
      return { plan: planActivationWidenings(workspace, profile(), "default"), a4: permissionsDryRun(dryRunInput(workspace)) };
    };
    const [plain, noted] = [plan(false), plan(true)];
    // The removed entry is still a widening (its key escapes the allowedTools[...] rule; fail closed), with or without notes.
    expect(plain.plan.widenings.some((line) => line.includes(`allowedTools[${key}]`))).toBe(true);
    expect(noted.plan.widenings).toEqual(plain.plan.widenings);
    expect(noted.a4.error).toBeNull();
    expect(noted.a4.wideningsSha256).toBe(plain.a4.wideningsSha256);
    for (const line of noted.plan.widenings) expect(line).not.toContain("Q7Z");
    expect(noted.plan.notesDropped).toEqual([`tools ${key}: why, source, removeWhen, reviewBy`]);
  });

  test("a dropped-notes entry escapes control and bidi characters in a tool name, and the CLI prints none raw", async () => {
    const workspace = initialized();
    // No "]" in the name: the removed tool is then no widening, so every printed line comes from this lane's code.
    addTools(workspace, [{ name: "evil\x1b[31m\x07‮", actionClass: "READ_ONLY", why: "x" }]);
    expect(planActivationWidenings(workspace, profile(), "default").notesDropped).toEqual(["tools evil\\u001b[31m\\u0007\\u202e: why"]);
    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "wealth", agentId: "default" });
    signOperatingProfile(workspace, emitted.path);
    const drops = (await applyDryRun(workspace, emitted.path, false)).split("\n").filter((line) => line.startsWith("  drops "));
    expect(drops).toEqual(["  drops tools evil\\u001b[31m\\u0007\\u202e: why"]);
    expect(await applyDryRun(workspace, emitted.path, true)).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f‮]/);
  });

  test("A4 keeps 64 dropped-notes entries and says how many there were; an uncut list carries no total", () => {
    const noted = (count: number) => {
      const workspace = initialized();
      addTools(workspace, Array.from({ length: count }, (_, n) => ({ name: `noted-${n}`, actionClass: "READ_ONLY", why: "x" })));
      return permissionsDryRun(dryRunInput(workspace));
    };
    const many = noted(70);
    expect(many.notesDropped).toHaveLength(64);
    expect(many.notesDroppedTotal).toBe(70);
    const few = noted(3);
    expect(few.notesDropped).toHaveLength(3);
    expect(few).not.toHaveProperty("notesDroppedTotal");
  });

  test("amc domain apply --activate-profile prints the dropped notes under their own heading and in --json, and nothing new without them", async () => {
    const workspace = initialized();
    const emitted = emitOperatingProfile({ workspacePath: workspace, station: "wealth", agentId: "default" });
    signOperatingProfile(workspace, emitted.path);
    const run = (json: boolean): Promise<string> => applyDryRun(workspace, emitted.path, json);
    const plainText = await run(false);
    expect(plainText).not.toMatch(/note/i);
    expect(JSON.parse(await run(true)).activation).not.toHaveProperty("notesDropped");

    addNotes(workspace);
    const notedText = await run(false);
    expect(notedText).toContain("Notes the activation drops (the profile's controls replace these; not a widening):");
    for (const entry of expected) expect(notedText).toContain(`  drops ${entry}`);
    expect(notedText).not.toContain(NOTE_TEXT);
    expect(JSON.parse(await run(true)).activation.notesDropped).toEqual(expected);
  });
});

describe("HL-06: the tools contentGuard block in profile comparisons", () => {
  test("removing contentGuard is a weakening; adding it is not", () => {
    const base = buildOperatingProfile({ station: "wealth", agentId: "default" }).proposedSignedConfigs;
    const withGuard = (on: boolean) => {
      const configs = structuredClone(base);
      const tools = (configs.tools as { tools: Record<string, unknown> }).tools;
      tools.version = 3;
      if (on) tools.contentGuard = { secrets: "refuse" };
      return configs;
    };
    const guardLines = (from: boolean, to: boolean) => fragmentWeakenings(withGuard(from), withGuard(to)).filter((line) => line.includes("contentGuard"));
    expect(guardLines(true, false)).toEqual(['tools: contentGuard {"secrets":"refuse"} -> absent']);
    expect(guardLines(false, true)).toEqual([]);
  });
});

describe("HL-09: afterEdits in profile comparisons", () => {
  const base = buildOperatingProfile({ station: "wealth", agentId: "default" }).proposedSignedConfigs;
  const withAfterEdits = (afterEdits: Record<string, unknown> | undefined) => {
    const configs = structuredClone(base);
    const tools = (configs.tools as { tools: Record<string, unknown> }).tools;
    tools.version = 3;
    if (afterEdits !== undefined) tools.afterEdits = afterEdits;
    return configs;
  };
  const lines = (from: Record<string, unknown> | undefined, to: Record<string, unknown> | undefined) =>
    fragmentWeakenings(withAfterEdits(from), withAfterEdits(to)).filter(line => line.includes("afterEdits"));
  const one = { id: "tests", title: "Tests", command: "npm test" }, two = { id: "types", title: "Types", command: "npm run typecheck" };

  test("removing a check, a watch entry or the watch block, or baseline true to false, is a weakening", () => {
    expect(lines({ checks: [one, two] }, { checks: [one] })).toEqual([expect.stringContaining("tools: afterEdits.checks")]);
    expect(lines({ checks: [one] }, undefined)).toEqual([expect.stringContaining("tools: afterEdits ")]);
    expect(lines({ checks: [one], watch: { tests: ["a/**", "b/**"] } }, { checks: [one], watch: { tests: ["a/**"] } })).toEqual([expect.stringContaining("tools: afterEdits.watch.tests")]);
    expect(lines({ checks: [one], watch: { paths: ["package.json"] } }, { checks: [one], watch: {} })).toEqual([expect.stringContaining("tools: afterEdits.watch.paths")]);
    expect(lines({ checks: [one], watch: { paths: ["package.json"] } }, { checks: [one] })).toEqual([expect.stringContaining("tools: afterEdits.watch ")]);
    expect(lines({ checks: [one], baseline: true }, { checks: [one], baseline: false })).toEqual([expect.stringContaining("tools: afterEdits.baseline true -> false")]);
    expect(lines({ checks: [one], baseline: true }, { checks: [one] })).toEqual([expect.stringContaining("tools: afterEdits.baseline true -> absent")]);
  });

  test("adding checks, watch entries or baseline is not a weakening", () => {
    expect(lines(undefined, { checks: [one] })).toEqual([]);
    expect(lines({ checks: [one] }, { checks: [one, two] })).toEqual([]);
    expect(lines({ checks: [one] }, { checks: [one], watch: { tests: ["a/**"] } })).toEqual([]);
    expect(lines({ checks: [one], watch: { tests: ["a/**"] } }, { checks: [one], watch: { tests: ["a/**", "b/**"], paths: ["package.json"] } })).toEqual([]);
    expect(lines({ checks: [one] }, { checks: [one], baseline: true })).toEqual([]);
    expect(lines({ checks: [one], baseline: false }, { checks: [one], baseline: true })).toEqual([]);
  });
});

describe("HL-09 fix round: a version rise is judged on its own", () => {
  test("version 2 to 3 is reported as a weakening whether the new key is contentGuard or afterEdits.watch (version has no rule)", () => {
    const base = buildOperatingProfile({ station: "wealth", agentId: "default" }).proposedSignedConfigs;
    const at = (version: number, extra: Record<string, unknown>) => {
      const configs = structuredClone(base);
      const tools = (configs.tools as { tools: Record<string, unknown> }).tools;
      Object.assign(tools, { version, ...extra });
      return configs;
    };
    const check = { id: "tests", title: "Tests", command: "npm test" };
    expect(fragmentWeakenings(at(2, {}), at(3, { contentGuard: { secrets: "refuse" } }))).toEqual(["tools: version 2 -> 3"]);
    expect(fragmentWeakenings(at(2, { afterEdits: { checks: [check] } }), at(3, { afterEdits: { checks: [check], watch: { tests: ["t/**"] } } }))).toEqual(["tools: version 2 -> 3"]);
  });
});
