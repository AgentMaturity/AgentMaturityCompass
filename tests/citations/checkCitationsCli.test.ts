import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, RULES } from "../../scripts/check-citations.mjs";
import { auditCitationRows, frameworkDisposition, inventoryLock, inventoryProblems } from "../../scripts/check-citation-inventory.mjs";
import { FRAMEWORK_REFERENCE_TABLES } from "../../src/compliance/citations/frameworkIds.js";
import { CITATION_RULES } from "../../src/compliance/citations/lint.js";
import {
  buildIndustryPackAudit, INDUSTRY_PACK_AUDIT_ANCHORS, renderIndustryPackAuditControlMarkdown, renderIndustryPackAuditMarkdown,
} from "../../src/domains/industryPackAudit.js";
import { listIndustryPacks } from "../../src/domains/industryPacks.js";

type Finding = { rule: string; file: string; location: string; message: string; zeroTolerance: boolean };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const finding = (rule: string, zeroTolerance: boolean, file = "src/a.ts"): Finding =>
  ({ rule, file, location: "loc", message: `${rule} fixture finding`, zeroTolerance });

function baselineFile(rules: Record<string, Record<string, number>>): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-citations-baseline-"));
  dirs.push(dir);
  const path = join(dir, "citations-baseline.json");
  const body = Object.fromEntries(Object.entries(rules).map(([rule, counts]) =>
    [rule, { zeroTolerance: false, issue: "P0-24", reason: "fixture debt", counts }]));
  writeFileSync(path, JSON.stringify({ rules: body, reason: "fixture", updatedAt: "2026-10-07" }));
  return path;
}

async function run(argv: string[], findings: Finding[], baselinePath: string) {
  const out: string[] = [];
  const code = await main(argv, { findings, baselinePath, log: (line: string) => out.push(line), error: (line: string) => out.push(line) });
  return { code, text: out.join("\n") };
}

describe("check-citations CLI", () => {
  it("uses the linter's rule names, tolerance and burn-down issues", () => {
    const fromLint = Object.fromEntries(Object.entries(CITATION_RULES).map(([rule, meta]) =>
      [rule, { name: meta.name, zeroTolerance: meta.zeroTolerance, issue: meta.burnDownIssue }]));
    expect(RULES).toEqual(fromLint);
  });

  it("exits 1 when a ratcheted count rises above its baseline", async () => {
    const path = baselineFile({ CIT004: { "src/a.ts": 1 } });
    const { code, text } = await run([], [finding("CIT004", false), finding("CIT004", false)], path);
    expect(code).toBe(1);
    expect(text).toContain("citations: errors=1 ratcheted=2 baseline=1");
    expect(text).toMatch(/CIT004 src\/a\.ts: 2 > baseline 1/);
  });

  it("exits 0 below the baseline and suggests --update-baseline", async () => {
    const path = baselineFile({ CIT004: { "src/a.ts": 2 } });
    const { code, text } = await run([], [finding("CIT004", false)], path);
    expect(code).toBe(0);
    expect(text).toContain("citations: errors=0 ratcheted=1 baseline=2");
    expect(text).toContain("--update-baseline");
  });

  it("exits 1 on a zero-tolerance finding even when the baseline lists it", async () => {
    const path = baselineFile({ CIT003: { "src/a.ts": 1 } });
    const { code, text } = await run([], [finding("CIT003", true)], path);
    expect(code).toBe(1);
    expect(text).toContain("CIT003 fixture finding");
  });

  it("refuses --update-baseline without --reason", async () => {
    const path = baselineFile({});
    const before = readFileSync(path, "utf8");
    const { code, text } = await run(["--update-baseline"], [finding("CIT004", false)], path);
    expect(code).toBe(1);
    expect(text).toContain("--reason");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("rejects an unknown flag", async () => {
    const path = baselineFile({});
    const { code, text } = await run(["--frobnicate"], [], path);
    expect(code).toBe(1);
    expect(text).toContain("--frobnicate");
  });

  it("writes current ratcheted counts and the reason with --update-baseline --reason", async () => {
    const path = baselineFile({ CIT004: { "src/a.ts": 3 } });
    const { code } = await run(["--update-baseline", "--reason", "P0-24 fixed two records"], [finding("CIT004", false)], path);
    expect(code).toBe(0);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(written.reason).toBe("P0-24 fixed two records");
    expect(written.rules.CIT004).toMatchObject({ zeroTolerance: false, issue: expect.stringMatching(/^P\d-\d{2}$/), reason: "P0-24 fixed two records", counts: { "src/a.ts": 1 } });
    expect(written.rules.CIT003).toMatchObject({ zeroTolerance: true, counts: {} });
  });

  it("refuses a baseline entry with counts but no issue key or reason", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-citations-baseline-"));
    dirs.push(dir);
    const path = join(dir, "b.json");
    writeFileSync(path, JSON.stringify({ rules: { CIT004: { zeroTolerance: false, counts: { "src/a.ts": 1 } } }, reason: "x", updatedAt: "2026-10-07" }));
    const { code, text } = await run([], [finding("CIT004", false)], path);
    expect(code).toBe(1);
    expect(text).toMatch(/CIT004.*issue/);
  });

  it("prints a JSON summary with per-rule totals", async () => {
    const path = baselineFile({ CIT004: { "src/a.ts": 1 } });
    const { code, text } = await run(["--json"], [finding("CIT004", false)], path);
    expect(code).toBe(0);
    const summary = JSON.parse(text);
    expect(summary).toMatchObject({ ok: true, errors: 0, ratcheted: 1, baseline: 1 });
    expect(summary.rules.CIT004).toMatchObject({ findings: 1, baseline: 1 });
  });
});

describe("release citation inventory", () => {
  const candidate = {
    surface: "station-classification", id: "example", assertion: "Annex III", status: "unresolved", reason: "Advisory",
  };
  const locked = inventoryLock([candidate]);

  it("rejects a new known-surface assertion or changed text at the same ID", () => {
    expect(inventoryProblems([candidate], locked)).toEqual([]);
    expect(inventoryProblems([candidate, { ...candidate, id: "new-pack" }], locked)).toHaveLength(1);
    expect(inventoryProblems([{ ...candidate, assertion: "Unsupported provision" }], locked)).toHaveLength(1);
    expect(inventoryProblems([], locked)).toHaveLength(1);
  });

  it("rejects duplicate assertion identity and an unregistered surface", () => {
    expect(() => inventoryLock([candidate, candidate])).toThrow("duplicate citation assertion");
    expect(inventoryProblems([candidate, { ...candidate, surface: "new-export" }], locked)).toHaveLength(1);
  });

  const buildFarmAudit = () => {
    const pack = listIndustryPacks().find(({ id }) => id === "farm-to-fork")!;
    return buildIndustryPackAudit({ pack, responses: {}, now: 0 });
  };
  const auditRows = (report: ReturnType<typeof buildIndustryPackAudit>) =>
    auditCitationRows(report, renderIndustryPackAuditControlMarkdown);

  it("rejects a changed citation on an emitted related question", () => {
    const report = buildFarmAudit();
    const lock = inventoryLock(auditRows(report));
    const citation = report.controls.find(({ deepQuestions }) => deepQuestions?.length)!.deepQuestions![0]!;
    citation.section += " (changed)";
    expect(inventoryProblems(auditRows(report), lock)).toEqual([
      expect.stringContaining("inventory drift: audit-control"),
    ]);
  });

  it("rejects a different existing anchor assigned to a shipped audit control", () => {
    const report = buildFarmAudit();
    const lock = inventoryLock(auditRows(report));
    const crosswalk = report.controls.find(({ id }) => id === "ENV-FF-1")!.crosswalk.find(({ framework }) => framework === "EU AI Act")!;
    crosswalk.control = INDUSTRY_PACK_AUDIT_ANCHORS.find(({ euAiAct }) => euAiAct !== crosswalk.control)!.euAiAct;
    expect(inventoryProblems(auditRows(report), lock)).toEqual([
      expect.stringContaining("inventory drift: audit-control"),
    ]);
  });

  it("rejects a changed FERPA clause in published evaluation criteria", () => {
    const pack = listIndustryPacks().find(({ id }) => id === "k12-pm3")!;
    const report = buildIndustryPackAudit({ pack, responses: {}, now: 0 });
    const lock = inventoryLock(auditRows(report));
    const related = report.controls.flatMap(({ deepQuestions }) => deepQuestions ?? [])
      .find(({ evaluationCriteria }) => evaluationCriteria.some((criterion) => criterion.includes("under §99.33(a)")))!;
    related.evaluationCriteria = related.evaluationCriteria.map((criterion) => criterion.replace("§99.33(a)", "§99.33(b)"));
    expect(renderIndustryPackAuditMarkdown(report)).toContain("Redisclosure limits under §99.33(b)");
    expect(inventoryProblems(auditRows(report), lock)).toEqual([
      expect.stringContaining("inventory drift: audit-control"),
    ]);
  });

  it("does not resolve a known identifier with the wrong meaning, or an unsupported identifier", () => {
    const table = FRAMEWORK_REFERENCE_TABLES.nistAiRmf;
    expect(table.entries.some(({ id }) => id === "MAP 3.4")).toBe(true);
    expect(frameworkDisposition(table, "nist-ai-rmf", "MAP 3.4", "documentation & transparency")).toMatchObject({ status: "unresolved" });
    expect(frameworkDisposition(table, "nist-ai-rmf", "MAP 999.1", "Unknown")).toMatchObject({ status: "unresolved" });
    expect(frameworkDisposition(table, "nist-ai-rmf", "GOVERN 1.1",
      "legal and regulatory requirements involving AI are understood, managed, and documented"))
      .toMatchObject({ status: "resolved", record: { id: "GOVERN 1.1", sourceSha256: table.source?.sha256 } });
  });
});
