import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { renderWebsitePacks } from "../scripts/gen-website-packs.mjs";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");
/** The `RISK_TIER = { ... }` object literal in a script, parsed as JSON once its keys are quoted. */
const riskTierOf = (path: string): Record<string, string> => {
  const literal = read(path).match(/RISK_TIER = (\{[^}]*\})/)?.[1];
  expect(literal, path).toBeDefined();
  return JSON.parse(literal!.replace(/'/g, '"').replace(/([{,]\s*)([a-z][\w-]*)\s*:/g, '$1"$2":'));
};

describe("the home page's industry packs", () => {
  test("website/industry-packs.json is exactly what the pack registry renders (npm run gen-website-packs)", () => {
    expect(read("website/industry-packs.json")).toBe(renderWebsitePacks());
  });

  test("the home page's station cards link every industry page once, with the registry's pack and question counts", () => {
    const data = JSON.parse(read("website/industry-packs.json")) as { stations: Array<{ id: string; packs: Array<{ questionCount?: number; questions?: number }> }> };
    const cards = [...read("website/index.html").matchAll(/<a href="station-([a-z]+)\.html" class="station-card">[\s\S]*?<p class="station-card-meta">(\d+) packs · (\d+) questions<\/p>/g)]
      .map((m) => ({ id: m[1], packs: Number(m[2]), questions: Number(m[3]) }));
    const expected = data.stations.map((s) => ({ id: s.id, packs: s.packs.length, questions: s.packs.reduce((sum, p) => sum + (p.questionCount ?? p.questions ?? 0), 0) }));
    expect([...cards].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...expected].sort((a, b) => a.id.localeCompare(b.id)));
  });

  test("the picker maps a pack's risk tier the same way the console does when a project starts from that pack", () => {
    const site = riskTierOf("website/home.js");
    expect(site).toEqual(riskTierOf("src/console/assets/a4Pack.js"));
    const data = JSON.parse(read("website/industry-packs.json")) as { stations: Array<{ packs: Array<{ riskTier: string }> }> };
    for (const pack of data.stations.flatMap((station) => station.packs)) expect(site, pack.riskTier).toHaveProperty([pack.riskTier]);
  });
});
