import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { CANONICAL_NAV } from "../src/console/assets/shell.js";
import { experimentalPages } from "../src/console/assets/pageTiers.js";

function inventory() {
  return JSON.parse(readFileSync("src/surface.json", "utf8")) as {
    commands: Record<string, string[]>;
    pages: Record<string, string[]>;
    modules: Record<string, { tier: string; decision: string }>;
    scoring: string[];
  };
}
const cli = (...args: string[]) => execFileSync(process.execPath, ["dist/amc.js", ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 60000 });

test("every registered CLI path including hidden commands has exactly one explicit tier", () => {
  const rows = JSON.parse(cli("commands", "--json", "--include-internal")).commands as {path: string; tier: string}[];
  const expected = inventory().commands;
  expect(Object.keys(expected).sort()).toEqual(["core", "experimental", "legacy"]);
  expect(rows.map(r => r.path).sort()).toEqual(Object.values(expected).flat().sort());
  const missing = rows.filter(r => !expected[r.tier]?.includes(r.path));
  expect(missing.map(r => r.path).slice(0, 10)).toEqual([]);
}, 65000);

test("the primary menu stays small and experimental links are grouped in More", () => {
  const { pages, modules, scoring } = inventory();
  expect([...experimentalPages].sort()).toEqual(pages.experimental);
  expect(Object.values(pages).flat().sort()).toEqual(readdirSync("src/console/pages").filter(p => p.endsWith(".html")).map(p => p.slice(0,-5)).sort());
  const primary = CANONICAL_NAV.filter(link => !link.group);
  expect(primary.length).toBeLessThanOrEqual(10);
  for (const link of primary) expect(pages.core).toContain(link.href.slice(2));
  for (const link of CANONICAL_NAV.filter(link => link.group)) {
    expect(link.section === "Experimental", link.href).toBe(pages.experimental.includes(link.href.slice(2)));
  }
  expect(scoring).toHaveLength(32);
  expect(Object.keys(modules).length).toBeGreaterThanOrEqual(131);
  for (const file of scoring) expect(modules[file]).toBeDefined();
  for (const mod of Object.values(modules)) {
    expect(["core","legacy","experimental"]).toContain(mod.tier);
    expect(["wire","library-only","archive"]).toContain(mod.decision);
  }
});

test("the public command list and long help omit unpopulated claim readers", () => {
  const readers = ["claim-confidence", "claim-confidence-gate", "claims-stale", "claims-sweep", "confidence-drift", "claims", "lineage-claim", "lineage-report"];
  const paths = JSON.parse(cli("commands", "--json")).commands.map((row: {path: string}) => row.path);
  const help = cli("--help", "--all");
  for (const reader of readers) {
    expect(paths.includes(reader), reader).toBe(false);
    expect(new RegExp("^\\s*(?:amc )?" + reader + "(?:\\s|$)", "m").test(help), reader).toBe(false);
  }
}, 125000);
