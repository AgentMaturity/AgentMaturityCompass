import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test } from "vitest";
import { getLastCorrectionHash, initCorrectionTables, insertCorrection } from "../src/corrections/correctionStore.js";
import { buildOwnerCorrection } from "../src/corrections/correctionTracker.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function read(command: string, prepare?: (folder: string) => void) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-read-")));
  homes.push(home);
  const cwd = realpathSync(mkdtempSync(join(home, "folder-")));
  prepare?.(cwd);
  const before = readdirSync(cwd, { recursive: true });
  const result = spawnSync(process.execPath, [resolve("dist/amc.js"), ...command.split(" ")], {
    cwd, input: "", encoding: "utf8", timeout: 20_000,
    env: { ...process.env, AMC_GUARD_EVENTS_DB_PATH: undefined, HOME: home, AMC_HOME: join(home, "local"), AMC_VAULT_REMEMBER_FILE: join(home, "remember"), NO_COLOR: "1" }
  });
  expect(readdirSync(cwd, { recursive: true })).toEqual(before);
  return result;
}

test.each([
  ["enforce exec-guard sample", expect.objectContaining({ allowed: true })],
  ["enforce numeric-check 1 0 2", { valid: true, flags: [] }],
  ["enforce numeric-check 3 0 2", { valid: false, flags: ["Above maximum: 2"] }],
  ["shield conversation-integrity default", expect.objectContaining({ valid: null, verified: false })],
  ["shield reputation sample", expect.objectContaining({ trusted: false, score: 50 })],
  ["shield threat-intel sample", expect.objectContaining({ matched: false, threats: [] })],
  ["look", expect.arrayContaining([expect.objectContaining({ surface: "score" })])],
  ["explain", expect.arrayContaining(["fence"])],
  ["correction list", []],
  ["correction effectiveness", expect.objectContaining({ totalCorrections: 0 })],
  ["correction report", expect.objectContaining({ agentId: "default" })],
  ["dataset list", []],
  ["leaderboard show", []],
  ["glossary lookup missing", null]
] as const)("%s gives a program one JSON answer in an empty folder", (command, expected) => {
  const result = read(command + " --json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(expected);
});

test.each([
  "a4 list", "assurance runs", "assurance show --run sample", "compliance regulatory-gap",
  "firewall check --text sample", "firewall status", "fleet health", "fleet overview",
  "fleet slo status", "fleet status", "guardrails list", "memory-report", "watch profiler-anomalies --agent default",
  "monitor check --agent default --alert-threshold 1",
  "integrations source status", "passport policy print", "passport verify-policy",
  "watch profiler-status"
])("%s directs the person to a workspace and leaves this folder empty", command => {
  const result = read(command);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("run amc in this folder");
});

test.each([
  ["pack list", { packages: [] }],
  ["pack search", { results: [], total: 0 }],
  ["pack info sample", expect.objectContaining({ found: false, name: "sample" })],
  ["marketplace list", expect.any(Array)],
  ["marketplace featured", []],
  ["marketplace search", expect.objectContaining({ entries: expect.any(Array) })],
  ["lifecycle status", expect.objectContaining({ currentStage: "development", stageEnteredTs: expect.objectContaining({ development: null }) })]
] as const)("%s can show its defaults without setting up the folder", (command, expected) => {
  const result = read(command + " --json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(expected);
});

test("the terminal names an integrity check that has no earlier conversation to compare", () => {
  const result = read("shield conversation-integrity default");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("No earlier conversation to compare");
});

test("a workspace records the result of a terminal check", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-guard-read-")));
  homes.push(home);
  const cwd = join(home, "workspace");
  mkdirSync(join(cwd, ".amc"), { recursive: true });
  const result = spawnSync(process.execPath, [resolve("dist/amc.js"), "enforce", "numeric-check", "3", "0", "2", "--json"], {
    cwd, input: "", encoding: "utf8", timeout: 20_000,
    env: { ...process.env, HOME: home, AMC_HOME: join(home, "local"), AMC_GUARD_EVENTS_DB_PATH: undefined }
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).valid).toBe(false);
  const db = new Database(join(cwd, ".amc", "guard_events.sqlite"), { readonly: true });
  try {
    expect(db.prepare("SELECT decision FROM amc_guard_events WHERE module_code = 'E23'").all()).toEqual([{ decision: "deny" }]);
  } finally { db.close(); }
});

test("marketplace info names a missing pack and leaves the folder empty", () => {
  const result = read("marketplace info sample");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Pack "sample" not found');
});

test("host list asks for an existing host directory", () => {
  const result = read("host list --dir absent");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("amc host init");
});

test("pack info reads the recorded version and downloads from a local catalog", () => {
  const result = read("pack info sample --json", cwd => {
    const registry = join(cwd, ".amc", "registry");
    mkdirSync(join(registry, "packages"), { recursive: true });
    mkdirSync(join(registry, "stats"));
    writeFileSync(join(registry, "packages", "sample.json"), JSON.stringify({
      name: "sample", description: "Sample", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} },
      time: {}, maintainers: [], keywords: [], license: "MIT"
    }));
    writeFileSync(join(registry, "stats", "sample.json"), '{"1.0.0":7}');
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ found: true, latest: "1.0.0", downloads: 7 });
});

test("pack list reads a lock file on its own", () => {
  const result = read("pack list --json", cwd => {
    mkdirSync(join(cwd, ".amc"));
    writeFileSync(join(cwd, ".amc", "pack-lock.json"), '{"packages":{"sample":{"version":"1.0.0"}}}');
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ packages: [{ name: "sample", version: "1.0.0" }] });
});

test.each(["sample 0 2", "1 0 2items", "1 Infinity 2"])("numeric-check requests three numbers for %s", values => {
  const result = read("enforce numeric-check " + values, cwd => mkdirSync(join(cwd, ".amc")));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Use three numbers");
});

test("numeric-check gives a program the reason for refusing an incomplete number", () => {
  const result = read("enforce numeric-check 2items 0 3 --json", cwd => mkdirSync(join(cwd, ".amc")));
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toEqual({ valid: false, flags: [expect.stringContaining("Use three numbers")] });
});

test("industry benchmark returns the industry choices to a program", () => {
  const result = read("score industry-benchmark --json --industry sample");
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, message: expect.stringContaining("healthcare") });
});

test.each([
  "trace research triage --agent default --project demo --max-receipts 1 --traffic real",
  "trace search-workspaces absent.json"
])("%s explains the time format", command => {
  const result = read(command + " --from sample --until 1");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("--from and --until as whole numbers of milliseconds");
});

test("config validate explains how to make an evaluation file beside workspace settings", () => {
  const result = read("config validate --json", cwd => {
    mkdirSync(join(cwd, ".amc"));
    writeFileSync(join(cwd, ".amc", "amc.config.yaml"), "workspaceName: sample\n");
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, message: expect.stringContaining("amc config init") });
  expect(result.stderr).not.toContain("Move it");
});

test("config validate keeps the contents of an unreadable evaluation file private", () => {
  const result = read("config validate --json", cwd => {
    writeFileSync(join(cwd, "amcconfig.yaml"), "agents: [sample-marker\n");
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, message: expect.any(String) });
  expect(result.stdout + result.stderr).not.toContain("sample-marker");
});

test.each([
  ["correction list --json", "updated guardrails"],
  ["correction effectiveness --json", '"totalCorrections": 1'],
  ["correction report --json", '"totalCorrections": 1'],
  ["corrections-verify-closure --agent default", "Total corrections: 1"]
])("%s reads the saved correction in place", (command, answer) => {
  let path = "", before = "";
  const result = read(command, cwd => {
    mkdirSync(join(cwd, ".amc"));
    path = join(cwd, ".amc", "corrections.sqlite");
    const db = new Database(path);
    try {
      initCorrectionTables(db);
      insertCorrection(db, buildOwnerCorrection({
        agentId: "default", questionIds: ["AMC-1.1"], description: "updated guardrails", appliedAction: "changed the rule",
        baselineRunId: "run-example", baselineLevels: { "AMC-1.1": 2 }, previousCorrectionHash: getLastCorrectionHash(db, "default"),
        correctionId: "11111111-1111-4111-8111-111111111111", triggerId: "22222222-2222-4222-8222-222222222222", now: 1_700_000_000_000
      }));
    } finally { db.close(); }
    before = readFileSync(path, "base64");
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(answer);
  expect(readFileSync(path, "base64")).toBe(before);
});

test("the next command after adding a correction shows that correction", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-correction-")));
  homes.push(home);
  const cwd = join(home, "workspace");
  mkdirSync(cwd);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, AMC_HOME: join(home, "local"), AMC_VAULT_REMEMBER: "0",
    AMC_VAULT_REMEMBER_FILE: join(home, "remember"), AMC_VAULT_PASSPHRASE: randomUUID(), NO_COLOR: "1"
  };
  const run = (command: string) => {
    const result = spawnSync(process.execPath, [resolve("dist/amc.js"), ...command.split(" ")], {
      cwd, env, input: "", encoding: "utf8", timeout: 20_000
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  run("init --trust-boundary isolated");
  env.AMC_EXPECTED_MONITOR_FINGERPRINT = createHash("sha256").update(readFileSync(join(cwd, ".amc/keys/monitor_ed25519.pub"))).digest("hex");
  run("business kpi --json");
  const added = run("correction add --questions AMC-1.1 --description example --action edited --agent default");
  const next = "correction report --agent default";
  expect(added).toContain("amc " + next);
  expect(run(next)).toContain("Total corrections: 1");
}, 60_000);
