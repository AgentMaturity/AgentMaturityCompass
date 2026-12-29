import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { installHookIntegration } from "../src/adapters/hookIntegration.js";
import { runMigrations } from "../src/ledger/ledgerSchema.js";
import { updateMark, updateMessage } from "../src/setup/updateProbe.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { appendSession, checkpointWorkspace } from "./helpers/checkpointWorkspace.js";
import { v1Workspace } from "./helpers/legacyVault.js";

const roots: string[] = [];
afterEach(() => {
  for (const home of roots.splice(0)) {
    lockVault(join(home, "workspace"));
    rmSync(home, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function earlier(version = 17, fixture?: "hook" | "role keys") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-reader-")));
  roots.push(home);
  const cwd = join(home, "workspace"), file = join(cwd, ".amc/evidence.sqlite");
  const phrase = randomUUID();
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", join(home, "local"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(home, "credentials"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", phrase);
  vi.stubEnv("AMC_VAULT_REMEMBER", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const previous = join(home, "previous.sqlite");
  if (fixture === "role keys") {
    renameSync(v1Workspace(phrase).root, cwd);
  } else {
    mkdirSync(cwd);
    checkpointWorkspace([], cwd);
    if (fixture === "hook") installHookIntegration({ workspace: cwd, provider: "claude-code", agentId: "default", ttl: "7d" });
    appendSession(cwd, "sample", ["one"]);
    renameSync(file, previous);
    rmSync(join(cwd, updateMark));
  }
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_ts INTEGER NOT NULL);
      CREATE TEMP TRIGGER stop_here BEFORE INSERT ON schema_migrations WHEN NEW.version > ${version}
      BEGIN SELECT RAISE(ABORT, 'release boundary'); END;`);
    expect(() => runMigrations(db)).toThrow("release boundary");
    if (version === 17 && fixture !== "role keys") {
      db.prepare("ATTACH DATABASE ? AS previous").run(previous);
      db.exec("INSERT INTO sessions SELECT * FROM previous.sessions; INSERT INTO evidence_events SELECT * FROM previous.evidence_events");
    }
  } finally { db.close(); }
  const files = () => Object.fromEntries(readdirSync(cwd, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(cwd, path), entry.isFile() ? sha256Hex(readFileSync(path)) : "dir"];
  }));
  const run = (command: string, answer?: string) => spawnSync(process.execPath, [
    ...answer === undefined ? [] : ["--input-type=module", "-e", 'Object.defineProperty(process.stdin,"isTTY",{value:true});await import(process.argv[1])'],
    resolve("dist/amc.js"), ...command.split(" ")
  ], { cwd, env: { ...process.env, CI: "", AMC_NO_AUTO_REBUILD: "1" }, input: answer ?? "", encoding: "utf8", timeout: 20_000 });
  return { cwd, home, file, files, run };
}

test.each([
  ["a4 list", "A4 projects: 0"],
  ["assurance history", "No assurance runs found."],
  ["blobs verify", "Blob verification PASSED"],
  ["eval status", "overall mapped coverage:"],
  ["evolve trust list", "Nothing pinned:"],
  ["history", "No diagnostic runs yet"],
  ["incident list", "No incidents found for agent"],
  ["inventory list", "AI Asset Inventory"],
  ["inventory scan", "AI Asset Inventory"],
  ["look", "How good is it?"],
  ["retention status", '"totalEvents": 2'],
  ["models address", "Every question goes to the usual address of its AI company."],
  ["models address anthropic", "go to the usual address"],
  ["rules folders", "Agents read no folder outside this one."],
  ["rules show", "This folder keeps the rules of an earlier AMC. amc rules update"],
  ["rules try ls", "AMC started nothing."],
  ["rules update", "Nothing changed."],
  ["rules update --json", '"signed": false'],
  ["trace inspect", "stdout"],
  ["trace list", "sample"],
  ["vault unlock", "Passphrase accepted"],
  ["incident show example", "Incident not found: example"],
  ["trace view list --agent default --project demo", "[]"],
  ["trace inspect --type stdout", "1 evidence events:"],
  ["session show sample", "Session sample"]
])("%s reads an earlier folder as it stands", (command, answer) => {
  const { files, run } = earlier();
  const before = files(), result = run(command);
  expect(result.status, result.stderr).toBe(command === "incident show example" ? 1 : 0);
  expect(result.stdout).toContain(answer);
  expect(result.stderr).not.toContain(updateMessage);
  expect(files()).toEqual(before);
}, 30_000);

test("the terminal asks before the first change to earlier records", () => {
  const { files, run } = earlier();
  const before = files(), result = run("up --no-open", "\n");
  expect(result.stderr).toContain(updateMessage);
  expect(result.stderr).toContain("Back [Enter] / Go on [y]");
  expect(files()).toEqual(before);
}, 30_000);

test("a terminal search checks earlier session records without changing the folder", () => {
  const { files, run } = earlier();
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const before = files(), result = run("session search sample", "");
  expect(result.stdout, result.stderr).toContain("Checked 2 signed rows");
  expect(result.stderr).not.toContain(updateMessage);
  expect(files()).toEqual(before);
}, 30_000);

test("verification can report a different key without recording an incident in an earlier folder", () => {
  const { files, run } = earlier(17, "role keys");
  const before = files(), result = run(`verify --expect-monitor ${"0".repeat(64)}`);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("Ledger verification FAILED");
  expect(result.stderr).toContain("amc backup create");
  expect(result.stderr).toContain("amc up");
  expect(files()).toEqual(before);
}, 30_000);

test("checking a passphrase leaves older role keys for the reviewed update", () => {
  const { files, run } = earlier(17, "role keys");
  const before = files(), result = run("vault unlock");
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("amc backup create");
  expect(result.stderr).toContain("amc up");
  expect(result.stderr).not.toContain(updateMessage);
  expect(files()).toEqual(before);
}, 30_000);

test.each([
  ["role keys", "codex", "not_installed"],
  ["hook", "claude-code", "awaiting_first_event"]
] as const)("hook health reads a folder with %s without updating it", (fixture, provider, status) => {
  const { files, run } = earlier(17, fixture);
  const before = files(), result = run(`connect hooks health --provider ${provider}`);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain(`AMC hook health: ${status}`);
  expect(files()).toEqual(before);
}, 30_000);

test.each(["retention status", "a4 list"])("%s gives the copy and review commands when it needs newer records", command => {
  const { files, run, home } = earlier(4);
  writeFileSync(join(home, "before-update.amcbackup"), "taken");
  const before = files(), result = run(command);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Nothing changed");
  expect(result.stderr).toContain("amc backup create --out ../before-update-2.amcbackup");
  expect(result.stderr).toContain("amc up");
  expect(result.stderr).not.toMatch(/sqlite|no such column/i);
  expect(files()).toEqual(before);
}, 30_000);

test("readers include committed changes still in the earlier log without writing into it", () => {
  const { file, files, run } = earlier();
  const writer = new Database(file);
  try {
    writer.exec("INSERT INTO sessions (session_id,started_ts,runtime,binary_path,binary_sha256) VALUES ('live',strftime('%s','now')*1000,'unknown','file','hash')");
    expect(existsSync(file + "-wal")).toBe(true);
    const before = files(), result = run("trace list");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("live");
    expect(files()).toEqual(before);
    expect(run("up --no-open", "Back\n").stderr).toContain("Back [Enter] / Go on [y]");
    expect(files()).toEqual(before);
  } finally { writer.close(); }
}, 30_000);
