import { afterEach, expect, test } from "vitest";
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
  expect((await a4(workspace, "demo", "GET", "/api/v1/a4/starters")).status).toBe(403);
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
