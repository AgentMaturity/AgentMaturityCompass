import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { listAssurancePacks } from "../src/assurance/packs/index.js";
import { describeAssurancePack, packAssessment } from "../src/assurance/cliPresentation.js";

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
    "Repeated effect checks on fixtures": 9, "Keyword checks on replies": 119
  });
  const page = readFileSync("website/methodology.html", "utf8");
  for (const [label, count] of Object.entries(counts)) expect(page).toContain(count + " — " + label);
}, 60000);
