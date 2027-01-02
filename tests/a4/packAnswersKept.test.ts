/**
 * A4-10 (2026-11-15): the console's Industry Pack answers were scored and then lost on reload. A signed-in person's last
 * scored answers are now kept per pack and shown checked when the pack is opened again.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { packPanelHtml } from "../../src/console/assets/a4Pack.js";
import { industryPackDetailHtml } from "../../src/console/assets/industryPackView.js";
import { loadConsoleResponses, saveConsoleResponses } from "../../src/domains/packResponses.js";
import { listIndustryPacks } from "../../src/domains/industryPacks.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("kept Industry Pack answers", () => {
  test("are kept per person and pack, and named by a hash, not the person's id", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-pack-answers-"));
    dirs.push(workspace);
    saveConsoleResponses(workspace, "user-a", "digital-payments", { q1: 3, q2: 5 });
    expect(loadConsoleResponses(workspace, "user-a", "digital-payments")).toEqual({ q1: 3, q2: 5 });
    expect(loadConsoleResponses(workspace, "user-b", "digital-payments")).toBeNull();
    expect(loadConsoleResponses(workspace, "user-a", "k12")).toBeNull();
    expect(readdirSync(join(workspace, ".amc", "studio", "industry-pack-answers")).join(" ")).not.toContain("user-a");
  });

  test("every pack opens evidence for its station and leaves the framework choice to the reader", () => {
    const stations = new Set<string>();
    const agent = "reviewer & pilot";
    for (const pack of listIndustryPacks()) {
      const start = packPanelHtml(pack, 1, null, agent);
      const detail = new URL(start.match(/href="(\.\/industrypacks\?[^"]+)"/)![1]!.replaceAll("&amp;", "&"), "http://localhost/w/example/console/a4");
      expect(detail.searchParams.get("agent")).toBe(agent);
      expect(detail.searchParams.get("pack")).toBe(pack.id);
      const html = industryPackDetailHtml(pack, null, detail.searchParams.get("agent")!);
      const link = html.match(/href="(\.\/compliance\?[^"]+)"/)?.[1];
      expect(link, pack.id).toBeDefined();
      const selected = new URL(link!.replaceAll("&amp;", "&"), "http://localhost/w/example/console/industrypacks");
      expect(selected.pathname).toBe("/w/example/console/compliance");
      expect(selected.searchParams.get("station")).toBe(pack.stationId);
      expect(selected.searchParams.get("framework")).toBe("");
      expect(selected.searchParams.get("agent")).toBe(agent);
      stations.add(pack.stationId);
    }
    expect(stations.size).toBe(7);
  });

  test("are shown checked when the pack opens again", () => {
    const pack = listIndustryPacks()[0]!;
    const question = pack.questions[0]!;
    const html = industryPackDetailHtml(pack, { [question.id]: 4 } as never);
    expect(html).toMatch(new RegExp(`value="4" data-question="${question.id}" checked`));
    expect(industryPackDetailHtml(pack)).not.toMatch(/" checked \/>/);
  });
});
