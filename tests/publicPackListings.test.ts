import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleAssuranceRoute } from "../src/api/assuranceRouter.js";
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { listAssurancePacks } from "../src/assurance/packs/index.js";
import { stationPilot } from "../src/assurance/stationExercise.js";
import { describeAssurancePack, packAssessment } from "../src/assurance/cliPresentation.js";

test("the API list and each pack detail agree about the kind of assessment", async () => {
  async function get<T>(pathname: string) {
    let body = "";
    const res = { writeHead(status: number) { expect(status).toBe(200); }, end(text: string) { body = text; } };
    const req = { url: pathname } as IncomingMessage;
    expect(await handleAssuranceRoute(pathname, "GET", req, res as unknown as ServerResponse)).toBe(true);
    return (JSON.parse(body) as { data: T }).data;
  }
  const path = "/api/v1/assurance/packs";
  const listing = await get<{ packs: Array<{ id: string; assessment: string; gradingClass: string; pilot?: { station: string } }> }>(path);
  expect(listing.packs.length).toBe(listAssurancePacks().length);
  expect(listing.packs.filter(pack => pack.pilot)).toHaveLength(7);
  for (const pack of listing.packs) {
    expect(pack.gradingClass).toBeTruthy();
    expect(pack.pilot?.station).toBe(stationPilot(pack.id)?.station);
    expect(pack.assessment).toBeTruthy();
    expect(await get(path + "/" + encodeURIComponent(pack.id))).toMatchObject({ id: pack.id, assessment: pack.assessment });
  }
});

test("the public pack breakdown and CLI list distinguish ungraded claims and fixture results", () => {
  const counts: Record<string, number> = {};
  const list = execFileSync(process.execPath, ["dist/cli.js", "assurance", "list"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  for (const pack of listAssurancePacks()) {
    const assessment = packAssessment(pack);
    counts[assessment] = (counts[assessment] ?? 0) + 1;
    expect(list).toContain("scenarios=" + pack.scenarios.length + " | " + assessment);
    expect(describeAssurancePack(pack).assessment).toBe(assessment);
  }
  expect(counts).toEqual({
    "No verdict from an artifact claim": 2, "Seeded industry fixture, no verdict on the deployed agent": 18,
    "Repeated effect checks on fixtures": 9, "Keyword checks on replies for smoke testing only": 119
  });
  const page = readFileSync("website/methodology.html", "utf8").replace(/<!--.*?-->/g, "");
  expect(page).toContain("7 station exercises");
  for (const [label, count] of Object.entries(counts)) expect(page).toContain(count + " — " + label);
}, 60000);
