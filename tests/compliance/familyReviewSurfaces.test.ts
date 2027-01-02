import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { complianceEvidence } from "../../src/console/assets/complianceEvidence.js";
import { handleComplianceRoute } from "../../src/api/complianceRouter.js";
import { complianceFleetReportCli } from "../../src/compliance/complianceCli.js";
import { generateComplianceReport, initComplianceMaps } from "../../src/compliance/complianceEngine.js";
import { generateCoverageMatrix, renderCoverageMatrixMarkdown } from "../../src/compliance/complianceMatrix.js";
import { familyReview } from "../../src/compliance/frameworks.js";
import { initWorkspace } from "../../src/workspace.js";

/**
 * P1-45: the experimental, unreviewed status and the family flags (HTI-1 at risk, Colorado source-context review pending) travel with every
 * compliance surface as an additive `familyReview` field, not only in the single-report Markdown.
 */

const EXPERIMENTAL = { status: "experimental", expertSignOff: null };
let workspace: string;

beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-family-review-"));
  process.env.AMC_VAULT_PASSPHRASE = "family-review-surfaces-passphrase";
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initComplianceMaps(workspace);
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe("familyReview on every compliance surface", () => {
  test("each category shows the engine decision and the event breakdown does not guess who reported a record", () => {
    const report = {
      agentId: "clinic", categories: [
        { category: "training", status: "SATISFIED", dimensions: { result: "fail" }, claimKind: "observed" },
        { category: "guidance", dimensions: { result: "pass" }, claimKind: "independently_reviewed" },
        { category: "assurance", status: "SATISFIED", dimensions: { result: "not_evaluated" }, claimKind: "self_reported" }
      ],
      coverage: { satisfied: 1, missing: 1, evaluated: 2, notEvaluated: 1, score: 1 / 3 },
      trustTierCoverage: { observed: 0, attested: 0, selfReported: 1 }
    };
    const rendered = complianceEvidence({ family: { id: "HIPAA", name: "HIPAA" }, area: "Health", periodName: "Last 7 days" },
      { valid: true }, report, null, []);
    const rows = rendered.split("<details data-check").slice(1).map(row => row.split("</summary>")[0]!);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/claim-badge pill bad.*data-claim-kind="observed"/);
    expect(rows[1]).toMatch(/claim-badge pill ok.*data-claim-kind="independently_reviewed"/);
    expect(rows[2]).toMatch(/claim-badge pill".*data-claim-kind="self_reported"/);
    expect(rendered).toContain("all frameworks and stations");
    expect(rendered).toMatch(/100% self-reported/i);
    expect(rendered).toContain("chain");
    expect(rendered).not.toContain("The agent reported");
  });

  test("report JSON carries the family's review status and flags", () => {
    const report = generateComplianceReport({ workspace, framework: "HHS_HTI_1", window: "14d" });
    expect(report.familyReview).toEqual(familyReview("HHS_HTI_1"));
    expect(report.familyReview).toMatchObject(EXPERIMENTAL);
    expect(report.familyReview!.flags.join(" ")).toContain("At risk: an HTI-5 final rule may delete model-card requirements");
  });

  test("the fleet report carries it", () => {
    const fleet = complianceFleetReportCli({ workspace, framework: "CO_AI_ACT", window: "14d" });
    expect(fleet.familyReview).toEqual(familyReview("CO_AI_ACT"));
    expect(fleet.familyReview.flags.join(" ")).toContain("SB26-189");
  });

  test("the coverage matrix carries it per framework, in JSON and Markdown", () => {
    const matrix = generateCoverageMatrix({ workspace, window: "14d", frameworks: ["HHS_HTI_1", "SOC2"] });
    expect(matrix.frameworks.map((row) => row.familyReview)).toEqual([familyReview("HHS_HTI_1"), familyReview("SOC2")]);
    const markdown = renderCoverageMatrixMarkdown(matrix);
    expect(markdown).toContain("## Mapping status");
    expect(markdown).toContain("experimental: drafted and refuted by AI agents, not signed off by a named expert (D-08 pending)");
    expect(markdown).toContain("At risk: an HTI-5 final rule may delete model-card requirements");
  });

  test("the API report response carries it", async () => {
    const req = Readable.from([JSON.stringify({ framework: "HHS_HTI_1", window: "14d", outFile: "out/hti1.json" })]) as unknown as IncomingMessage;
    let status = 0;
    let body = "";
    const res = { headersSent: false, writeHead(code: number) { status = code; return this; }, end(chunk: string) { body = chunk; } } as unknown as ServerResponse;
    expect(await handleComplianceRoute("/api/v1/compliance/report", "POST", req, res, workspace)).toBe(true);
    expect(status).toBe(201);
    expect(JSON.parse(body).data.familyReview).toEqual(familyReview("HHS_HTI_1"));
  });

  test("applies only requested scopes and stores new reports inside the workspace", async () => {
    const submit = async (action: string, input: Record<string, unknown>, suffix = "") => {
      const req = Readable.from([JSON.stringify(input)]) as unknown as IncomingMessage;
      req.url = "/api/v1/compliance/" + action + suffix;
      let status = 0;
      let body = "";
      const res = { headersSent: false, writeHead(code: number) { status = code; return this; },
        end(chunk: string) { body = chunk; } } as unknown as ServerResponse;
      expect(await handleComplianceRoute("/api/v1/compliance/" + action, "POST", req, res, workspace)).toBe(true);
      return { status, response: JSON.parse(body) };
    };
    const input = { framework: "HIPAA", station: "education", window: "14d", outFile: "out/check-education.json" };
    const report = await submit("report", input);
    expect(report.status).toBe(201);
    for (const action of ["fleet", "report", "diff"]) {
      const wrong = await submit(action, action === "report" ? { ...input, outFile: "out/wrong-query.json" } :
        action === "diff" ? { reportA: input.outFile, reportB: input.outFile } : { framework: "HIPAA", window: "14d" }, "?station=wealth");
      expect(wrong.status).toBe(400);
      expect(wrong.response.error).toMatch(/body/i);
    }
    expect(readdirSync(join(workspace, "out"))).not.toContain("wrong-query.json");
    const saved = readFileSync(join(workspace, input.outFile), "utf8");
    expect(JSON.parse(saved)).toMatchObject({ framework: "HIPAA", station: "education", categories: [] });
    expect(report.response.data).toMatchObject({ framework: "HIPAA", station: "education", coverageScore: null });
    const fleetInput = { framework: "nist", station: "wealth", window: "7d" };
    const fleet = await submit("fleet", fleetInput);
    expect(fleet.status).toBe(200);
    expect(fleet.response.data).toMatchObject({ framework: "NIST_AI_RMF", station: "wealth" });
    for (const action of ["report", "fleet"]) {
      for (const invalid of [{ station: "science" }, { framework: "missing" }, { framework: "constructor" }, { window: "forever" }]) {
        expect((await submit(action, { ...(action === "fleet" ? fleetInput : input), ...invalid })).status).toBe(400);
      }
    }
    for (const invalid of [{ format: "csv" }, { outFile: ".amc/private-example.json" }, { outFile: "out/wrong.ts" }]) {
      expect((await submit("report", { ...input, ...invalid })).status).toBe(400);
    }
    expect((await submit("report", { ...input, station: "health" })).status).toBe(409);
    expect(readFileSync(join(workspace, input.outFile), "utf8")).toBe(saved);
    expect((await submit("diff", { reportA: input.outFile, reportB: input.outFile })).status).toBe(200);
    expect((await submit("diff", { reportA: ".amc/private-example.json", reportB: input.outFile })).status).toBe(400);
  });

  test("Studio's compliance page prints the status and flags from the report JSON", () => {
    const app = readFileSync(new URL("../../src/console/assets/app.js", import.meta.url), "utf8");
    const view = app.slice(app.indexOf("async function renderCompliance"), app.indexOf("\n}\n", app.indexOf("async function renderCompliance")));
    expect(view).toContain("report.familyReview");
    expect(view).toContain("htmlEscape(flag)");
  });

  test("every generated report in docs/compliance carries the experimental line", () => {
    const dir = new URL("../../docs/compliance/", import.meta.url);
    const reports = readdirSync(dir).filter((name) => /^compliance-.*\.md$/.test(name))
      .map((name) => ({ name, text: readFileSync(new URL(name, dir), "utf8") }))
      .filter(({ text }) => text.startsWith("# AMC Compliance Report"));
    expect(reports.length).toBeGreaterThan(5);
    for (const { name, text } of reports) {
      expect(text, name).toContain("- Mappings: experimental: drafted and refuted by AI agents, not signed off by a named expert (D-08 pending).");
    }
  });
});
