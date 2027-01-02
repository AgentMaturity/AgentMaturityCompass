import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { cliBatchRefusal, cliExecRefusal } from "../src/studio/cliBridge.js";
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
  // Preserve the original paths without freezing their support decisions or preventing additions.
  const original = JSON.parse(readFileSync("tests/fixtures/supportModulePaths.json", "utf8")) as { scoring: string[]; other: string[] };
  expect(original.scoring).toHaveLength(32);
  expect(original.other).toHaveLength(131);
  expect(new Set([...original.scoring, ...original.other]).size).toBe(163);
  expect(scoring).toEqual(expect.arrayContaining(original.scoring));
  expect(new Set(scoring).size).toBe(scoring.length);
  for (const path of original.other) expect(modules[path], path).toBeDefined();
  for (const file of scoring) expect(modules[file]).toBeDefined();
  for (const mod of Object.values(modules)) {
    expect(["core","legacy","experimental"]).toContain(mod.tier);
    expect(["wire","library-only","archive"]).toContain(mod.decision);
  }
});

test("the Pi hook installer and the scoped search broker are wired beyond standalone imports", () => {
  const { modules } = inventory();
  // hookIntegration.installHookIntegration loads the extension (connectHookIntegration.test.ts).
  // credentials bind-search and governedFetch use the broker (toolSecretScope.test.ts).
  for (const file of ["src/adapters/pi/amcPiExtension.ts", "src/vault/secretsBroker.ts"]) {
    expect(modules[file]?.decision, file).toBe("wire");
  }
});

test("the public command list and long help omit unpopulated claim readers", () => {
  const readers = ["claim-confidence", "claim-confidence-gate", "claims-stale", "claims-sweep", "confidence-drift", "claims", "lineage-claim", "lineage-report"];
  const paths = JSON.parse(cli("commands", "--json")).commands.map((row: {path: string}) => row.path);
  const help = cli("--help", "--all");
  const hidden = Object.values(inventory().commands).flat().filter(path => !paths.includes(path));
  for (const command of hidden) {
    expect(cliExecRefusal({ command }, "restricted")?.status, command).toBe(403);
    expect(cliBatchRefusal({ commands: [{ command }] }, "restricted")?.status, command).toBe(403);
  }
  for (const reader of readers) {
    expect(paths.includes(reader), reader).toBe(false);
    expect(new RegExp("^\\s*(?:amc )?" + reader + "(?:\\s|$)", "m").test(help), reader).toBe(false);
  }
}, 125000);

test("hidden readers remain callable by name and missing evidence cannot yield a passing check", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-hidden-"));
  const cwd = join(root, "workspace");
  mkdirSync(cwd);
  const env = { HOME: root, PATH: process.env.PATH, AMC_HOME: join(root, "state"), AMC_CONTROL_CHECKPOINT_DIR: join(root, "checkpoints"),
    AMC_VAULT_PASSPHRASE: randomBytes(32).toString("hex") };
  const init = pathToFileURL(resolve("dist/workspace.js")).href;
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve("dist/amc.js"), ...args],
    { cwd, env, encoding: "utf8", timeout: 60000 });
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e",
      `import {initWorkspace} from ${JSON.stringify(init)}; initWorkspace({workspacePath:process.cwd(),trustBoundaryMode:"isolated"});`],
      { cwd, env, timeout: 60000 });
    const list = run("claims", "list", "sample", "--json");
    expect(list.status, list.stderr).toBe(1);
    expect(JSON.parse(list.stdout)).toMatchObject({ agentId: "sample", outcome: "not_evaluated" });
    const gate = run("claim-confidence-gate", "--questions", "AMC-1.1");
    expect(gate.status, gate.stderr).toBe(1);
    expect(gate.stdout).toContain("Claim: Self-reported · Result: not evaluated");
    expect(gate.stdout).toContain("Not evaluated");
    expect(gate.stdout).not.toContain("PASS");
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 185000);
