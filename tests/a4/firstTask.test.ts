import { afterEach, expect, test } from "vitest";
import { REGULATORY_REGISTER, isOfficialSourceUrl } from "../../src/compliance/regulatory/index.js";
import { packAnswers } from "../../src/console/assets/a4Pack.js";
import { listIndustryPacks } from "../../src/domains/industryPacks.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, a4Workspace } from "./a4Harness.js";

afterEach(() => cleanupGovernanceFixtures());

test("A4 offers an editable, fictional first task for each pack at every station", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const response = await a4(workspace, owner, "GET", "/api/v1/a4/starters");
  expect(response.status).toBe(200);
  const starters = response.body.data!.starters as Array<{ id: string; stationId: string; task: string; example: string;
    never: string; check: string; digest: string; contentStatus: string; governance: string; riskTier: string; references: unknown[] }>;
  expect(starters.map(s => s.id).sort()).toEqual(listIndustryPacks().map(p => p.id).sort());
  expect(new Set(starters.map(s => s.stationId)).size).toEqual(7);
  expect(new Set(starters.map(s => s.example)).size).toEqual(starters.length);
  for (const pack of listIndustryPacks()) {
    const starter = starters.find(s => s.id === pack.id)!;
    expect(starter).toMatchObject({ stationId: pack.stationId, contentStatus: pack.contentStatus, governance: "regulated",
      riskTier: pack.riskTier === "critical" ? "critical" : "high", references: pack.regulatoryReferences });
    expect(packAnswers(pack)).toMatchObject({ riskTier: starter.riskTier, governance: starter.governance, stations: starter.stationId });
    expect(starter.digest).toMatch(/^[a-f0-9]{64}$/);
    for (const field of [starter.task, starter.never, starter.check, starter.example]) expect(field.length).toBeGreaterThan(12);
  }
  const guidance = response.body.data!.guidance as Array<{
    id: string; packIds: string[]; verified: boolean; lastReviewed: string; status: string; bindingForce: string;
    sources: Array<{ url: string; host: string; fetched: boolean; retrievedAt: string; publisher: string }>;
  }>;
  expect(guidance).toHaveLength(REGULATORY_REGISTER.entries.length);
  for (const starter of starters) {
    const ids = guidance.filter(item => item.packIds.includes(starter.id)).map(item => item.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual(REGULATORY_REGISTER.entries.filter(row => row.affectedPacks?.includes(starter.id)).map(row => row.id));
  }
  for (const { id, verified, status, bindingForce, sources, lastReviewed, jurisdiction, instrument } of REGULATORY_REGISTER.entries) {
    const row = guidance.find(item => item.id === id)!;
    expect(row).toMatchObject({ id, verified, status, bindingForce, lastReviewed, jurisdiction, instrument });
    expect(row.sources.length).toBe(sources.length);
    row.sources.forEach((link, index) => {
      const { url, publisher, retrievedAt, fetched } = sources[index]!;
      expect(isOfficialSourceUrl(link.url)).toBe(true);
      expect(link).toMatchObject({ url: new URL(url).href, host: new URL(url).hostname, publisher, retrievedAt, fetched });
    });
  }
  expect(guidance.find(item => item.id === "in-dpdp")?.packIds).toEqual([]);
  expect((await a4(workspace, "demo", "GET", "/api/v1/a4/starters")).status).toBe(403);
});

test("A4 separates the current SPDX edition from an unchecked obligation and refuses the old training pack", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const { body } = await a4(workspace, owner, "GET", "/api/v1/a4/starters");
  const guidance = body.data!.guidance as Array<{ id: string }>;
  const starters = body.data!.starters as Array<{ id: string }>;
  expect(guidance.find(row => row.id === "intl-iso-29990")).toMatchObject({ status: "superseded", withdrawn: true });

  expect(guidance.find(row => row.id === "intl-iso-iec-5962")).toMatchObject({
    instrument: expect.stringContaining("SPDX 3.0"), verified: false, bindingForce: "voluntary",
    packIds: ["partnerships-prosperity"],
    sources: expect.arrayContaining([expect.objectContaining({ url: "https://www.iso.org/standard/93810.html", fetched: true })])
  });
  expect(starters.find(row => row.id === "skills-training")).toMatchObject({
    version: "2026.12", references: expect.arrayContaining([expect.objectContaining({
      instrumentId: "iso-21001", citation: expect.stringContaining("21001:2025"), status: "in-force", lastReviewed: "2026-12-17"
    })])
  });
  // Digest of the actual 2026.10 training pack in the preceding private desktop build.
  const stale = await a4(workspace, owner, "POST", "/api/v1/a4/projects", {
    clientRequestId: "trainingBeforeReview", name: "Course checklist", expertise: "novice", packId: "skills-training",
    packDigest: "fcd704474c9c19e07fa6cc28689fc16110f1271b35e39671bf9652e9af42127e"
  });
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe("A4_PACK_CHANGED");
});

test("the signed creation record keeps the pack across browsers and rejects old or unknown choices", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const path = "/api/v1/a4/projects";
  const starters = (await a4(workspace, owner, "GET", "/api/v1/a4/starters")).body.data!.starters as Array<{ id: string; digest: string }>;
  const pack = starters.find(s => s.id === "digital-payments")!;
  const body = { clientRequestId: "firstProject1", name: "Invoice check", expertise: "novice", packId: pack.id };
  expect((await a4(workspace, owner, "POST", path, { ...body, packId: "constructor" })).status).toBe(400);
  const stale = await a4(workspace, owner, "POST", path, { ...body, packDigest: "a".repeat(64) });
  expect(stale.body.code).toBe("A4_PACK_CHANGED");
  const made = await a4(workspace, owner, "POST", path, { ...body, packDigest: pack.digest });
  expect(made.status).toBe(201);
  const project = await a4(workspace, owner, "GET", path + "/" + made.body.data!.projectId);
  expect(project.body.data!.industryPack).toMatchObject({ id: pack.id, stationId: "wealth", digest: pack.digest });
  expect((await a4(workspace, owner, "GET", path + "/" + made.body.data!.projectId + "/verify")).status).toBe(200);
});

test("the source list filters off-site links and keeps old entries visibly overdue", async () => {
  const { packGuidance } = await import("../../src/a4/packGuidance.js");
  const entry = structuredClone(REGULATORY_REGISTER.entries[0]!);
  const original = entry.sources[0]!, good = new URL(original.url);
  entry.sources = [original, ...["https://invalid.example", "http://" + good.host,
    "https://user@" + good.host, "https://" + good.host + ":9999", "bad-url"].map(url => ({ ...original, url }))];
  const midnight = Date.parse(entry.lastReviewed + "T00:00:00Z");
  const row = (days: number) => packGuidance([], [entry], midnight + days * 86400000)[0]!;
  expect(row(90).stale).toBe(false);
  expect(row(91).stale).toBe(true);
  expect(row(-1).stale).toBe(true);
  expect(row(0).sources.map(link => link.url)).toEqual([good.href]);
  expect(row(0)).toMatchObject({ verified: false, sourceUnavailable: true });
});
