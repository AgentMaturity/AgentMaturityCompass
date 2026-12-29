import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { renderWebsiteFiles, renderWebsitePacks } from "../scripts/gen-website-packs.mjs";
import { industryStarters } from "../src/a4/industryStarters.js";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");
/** The `RISK_TIER = { ... }` object literal in a script, parsed as JSON once its keys are quoted. */
const riskTierOf = (path: string): Record<string, string> => {
  const literal = read(path).match(/RISK_TIER = (\{[^}]*\})/)?.[1];
  expect(literal, path).toBeDefined();
  return JSON.parse(literal!.replace(/'/g, '"').replace(/([{,]\s*)([a-z][\w-]*)\s*:/g, '$1"$2":'));
};

describe("the home page's industry packs", () => {
  test("the interactive example uses the same fictional tasks, boundaries and checks as Studio", () => {
    const files = renderWebsiteFiles();
    expect(read("website/starter-search.js")).toBe(files.get("starter-search.js"));
    const js = files.get("starter-data.js");
    expect(js).toBeDefined();
    expect(read("website/starter-data.js")).toBe(js);
    const rows = JSON.parse(js!.replace(/^window\.amcStarterExamples = /, "").replace(/;\s*$/, ""));
    const starters = industryStarters();
    expect(rows).toHaveLength(starters.length);
    expect(new Set(starters.map(row => row.stationId)).size).toBe(7);
    for (const { id, name, stationId, task, example, check, never, examplePhrase } of starters) {
      const row = rows.find((item: { id: string }) => item.id === id);
      expect(row).toMatchObject({ id, name, stationId, task, example, check, never, examplePhrase });
      const fold = (s: string) => s.normalize("NFKC").toLowerCase();
      expect(fold(row.reply), id).toContain(fold(examplePhrase));
      expect(fold("I have no details to share.")).not.toContain(fold(examplePhrase));
      expect(read(`website/station-${stationId}.html`)).toContain(`href="index.html?pack=${id}#check-example"`);
    }
  });

  test.each([["hospital", "patient-lifecycle"], ["an online shop", "freight-3pl-warehouse"], ["teacher", "k12-pm3"], ["restaurant", "farm-to-fork"], ["lawyer", "petition-to-law"]])(
    "the everyday word %s leads to %s", async (word, id) => {
      const { matchIndustryPacks } = await import("../src/console/assets/industrySearch.js") as { matchIndustryPacks: (rows: unknown, query: string) => { item: { id: string } }[] };
      expect(matchIndustryPacks(industryStarters(), word).map(({ item }) => item.id)).toContain(id);
    });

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

// The figures live here, not in a file of their own, so the published count of test source files does not move.
const root = process.cwd();

describe("the home page's figures", () => {
  test("website/figures is what scripts/website-figures.mjs builds (npm run gen-website-figures)", () => {
    // Exits 1 and names the fix when a figure file is stale.
    execFileSync(process.execPath, ["scripts/website-figures.mjs", "--check"], { cwd: root, stdio: "pipe" });
  });

  test("every figure the page asks for exists, has a driver, and carries an accessible name", () => {
    const page = readFileSync(join(root, "website/index.html"), "utf8");
    const script = readFileSync(join(root, "website/anatomy.js"), "utf8");
    const slots = [...page.matchAll(/<div class="figure-slot[^"]*" data-figure-src="figures\/([a-z]+)\.json\?v=\d+" role="img" aria-label="[^"]+">/g)].map((m) => m[1]);
    expect(slots).toEqual(["recorder", "gauge", "rack", "forge", "cabinet"]);
    for (const name of slots) {
      const figure = JSON.parse(readFileSync(join(root, "website/figures", `${name}.json`), "utf8")) as { name: string; html: string };
      expect(figure.name).toBe(name);
      expect(figure.html).toMatch(/<svg[^>]* role="img" aria-label="[^"]{40,}"/);
      expect(figure.html).not.toMatch(/<script|\son[a-z]+=/i);
      expect(script).toContain(`DRIVERS.${name} = function`);
    }
  });

  test("the bench labels L2 as a demo limit, not a scoring ceiling", () => {
    const page = readFileSync(join(root, "website/index.html"), "utf8");
    expect(page).toContain("The demo dial stops at L2.");
    expect(page).toContain("Four of the 244 default questions can reach L2. Only AMC-5.29 can reach L3–L5.");
    // The needle's far stop is the pin, and the pin is on the L2 mark: 2/5 of the dial's sweep.
    const { html } = JSON.parse(readFileSync(join(root, "website/figures/recorder.json"), "utf8")) as { html: string };
    expect(html).toContain("Pin on the dial: L2 (demo limit)");
    const model = JSON.parse((html.match(/data-model='([^']+)'/)?.[1] ?? "{}").replace(/&amp;/g, "&")) as { a0: number; aPin: number };
    const sweep = 1.5 * Math.PI;
    expect((model.aPin - model.a0) / sweep).toBeLessThanOrEqual(2 / 5);
    expect((model.aPin - model.a0) / sweep).toBeGreaterThan(0.35);
  });
});

test("the editable agent name belongs to a signed run and changes are detected, including spaces", async () => {
  const { verifyRunManifest } = await import("../src/attest/runManifestVerification.js");
  const file = JSON.parse(read("website/look/example.json"));
  const run = verifyRunManifest(file, file.envelope.signatures[0].keyid);
  const demo = await import("../website/look/seal.js");
  const { sealModule } = await import("../scripts/site/seal.mjs");
  expect(read("website/look/seal.js")).toBe(sealModule());
  expect(demo.name).toBe(run.identity.agentId);
  expect(read("website/index.html")).toContain(`>${demo.name}</textarea>`);
  for (const name of [demo.name, "Letter-Reader", demo.name + " ", "<b>", "", demo.name])
    expect(await demo.intact(name)).toBe(name === demo.name);
});
