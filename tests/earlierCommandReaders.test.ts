import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  ["assurance runs", "No assurance runs"],
  ["blobs verify", "Blob verification PASSED"],
  ["corrections-verify-closure --agent default", "No corrections database."],
  ["diagnostic render --agent default --format md", "# AMC Contextualized Diagnostic (default)"],
  ["eval status", "overall mapped coverage:"],
  ["evolve trust list", "Nothing pinned:"],
  ["forecast latest --scope agent", "Forecast status:"],
  ["governor report", "ActionClass"],
  ["history", "No diagnostic runs yet"],
  ["incident list", "No incidents found for agent"],
  ["inventory list", "AI Asset Inventory"],
  ["inventory scan", "AI Asset Inventory"],
  ["lifecycle reassessments", '"agentId": "default"'],
  ["look", "How good is it?"],
  ["maintenance stats", '"dbSizeBytes"'],
  ["retention status", '"totalEvents": 2'],
  ["models address", "Every question goes to the usual address of its AI company."],
  ["models address anthropic", "go to the usual address"],
  ["rules folders", "Agents read no folder outside this one."],
  ["rules propose", "nothing is written"],
  ["rules show", "This folder keeps the rules of an earlier AMC. amc rules update"],
  ["rules try ls", "AMC started nothing."],
  ["rules update", "Nothing changed."],
  ["rules update --json", '"signed": false'],
  ["trace inspect", "stdout"],
  ["trace list", "sample"],
  ["trace stats --json", '"totalEvents": 2'],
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

test("hook history reports an unrecorded action without updating earlier records", () => {
  const { files, run } = earlier();
  const before = files(), result = run("connect hooks lifecycle --agent default --action sample --json");
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ actionId: "sample", status: "fail_closed", failClosed: true });
  expect(result.stderr).not.toContain(updateMessage);
  expect(files()).toEqual(before);
}, 30_000);

test.each(["lineage-policy-intents", "memory-advisories", "memory-report"])("%s explains how to add its tables to earlier records", command => {
  const { files, run } = earlier();
  const before = files(), result = run(command);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("amc backup create");
  expect(result.stderr).toContain("amc up");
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

test.each([
  ["missing", "does not exist."], ["closed", "does not let AMC write."], ["workspace/inside", "lies inside this workspace."]
])("a %s temporary folder is named as the reason why AMC cannot read an earlier folder", (name, fault) => {
  const { home, file, files, run } = earlier(), place = join(home, name), writer = new Database(file);
  if (name !== "missing") mkdirSync(place, { mode: name === "closed" ? 0o500 : 0o700 });
  vi.stubEnv("TMPDIR", place);
  try {
    writer.exec("CREATE TABLE still_in_the_log(n INTEGER)");
    const before = files();
    for (const command of ["status", "session list", "up --no-open"]) {
      const result = run(command, "Back\n");
      expect(result.status, command).toBe(1);
      expect(result.stderr, command).toContain(`The temporary folder ${place} ${fault} Choose another one with TMPDIR, then try again.`);
      expect(files()).toEqual(before);
    }
    if (name !== "missing") expect(readdirSync(place)).toEqual([]);
  } finally {
    writer.close();
    if (name === "closed") chmodSync(place, 0o700);
  }
}, 40_000);

const TERMINAL = 'Object.defineProperty(process.stdin,"isTTY",{value:true});';
// A command that reads, or one that asks first. "copying": the signal comes while AMC still copies the records.
// "copying after a read": the same, called back by the end of a file read, where Node runs its immediates before it hands over a signal.
// "after another listener": that one, like the library of the questions, ends the command only when nobody else listens.
const COMMAND = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; ${TERMINAL}
const [module, path, moment, signal] = process.argv.slice(1), make = fs.mkdtempSync;
if (moment.startsWith("copying")) { fs.mkdtempSync = (...at) => { const folder = make(...at); process.kill(process.pid, signal); return folder; }; syncBuiltinESMExports(); }
if (moment === "after another listener") process.on(signal, function other() { if (process.listenerCount(signal) === 1) { process.off(signal, other); process.kill(process.pid, signal); } });
const { beforeCommandUpdate, readsEarlierWorkspace, withCommandUpdates } = await import(module);
if (moment === "copying after a read") await new Promise(resolve => fs.readFile(process.execPath + ".none", resolve));
await withCommandUpdates(async () => {
  await beforeCommandUpdate(path, { args: [], optsWithGlobals: () => ({}) });
  process.stderr.write(readsEarlierWorkspace(process.cwd()) ? "It reads now." : "It goes on.");
  await new Promise(resolve => setTimeout(resolve, 15_000));
});`;
test.each([
  ["SIGINT", "at the question", "chat", "Go on [y]", 0], ["SIGHUP", "at the question", "chat", "Go on [y]", 0],
  ["SIGINT", "inside a new folder", "chat", "It goes on.", 0], ["SIGHUP", "inside a new folder", "chat", "It goes on.", 0],
  ["SIGINT", "while it reads", "history", "It reads now.", 1], ["SIGTERM", "while it reads", "history", "It reads now.", 1], ["SIGHUP", "while it reads", "history", "It reads now.", 1],
  ["SIGTERM", "after another listener", "history", "It reads now.", 1], ["SIGTERM", "copying", "history", null, 0], ["SIGTERM", "copying", "chat", null, 0],
  ["SIGINT", "copying after a read", "chat", null, 0]
] as const)("%s %s of amc %s leaves no copy of the records", async (signal, moment, path, words, copies) => {
  const { cwd, home, file, files } = earlier(), tmp = join(home, "tmp"), writer = new Database(file);
  mkdirSync(tmp);
  try {
    writer.exec("CREATE TABLE still_in_the_log(n INTEGER)");
    if (moment === "inside a new folder") {
      writer.pragma("wal_autocheckpoint = 0");
      runMigrations(writer);
      writeFileSync(join(cwd, updateMark), "done\n");
    }
    const before = files();
    const child = spawn(process.execPath, ["--input-type=module", "-e", COMMAND, resolve("dist/setup/updateNotice.js"), path, moment, signal],
      { cwd, env: { ...process.env, CI: "", TMPDIR: tmp }, stdio: ["pipe", "ignore", "pipe"], timeout: 20_000, killSignal: "SIGKILL" });
    const ended = once(child, "exit");
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { said += text; });
    if (words !== null) {
      await expect.poll(() => said, { timeout: 15_000 }).toContain(words);
      expect(readdirSync(tmp), "the copies while the command waits").toHaveLength(copies);
      child.kill(signal);
    }
    expect(await ended, said).toEqual([null, signal]);
    expect(readdirSync(tmp)).toEqual([]);
    expect(files()).toEqual(before);
  } finally { writer.close(); }
}, 40_000);

test("the first question about an earlier folder stands in amc itself without a copy of the records", async () => {
  const { cwd, home, file } = earlier(), tmp = join(home, "tmp"), writer = new Database(file);
  mkdirSync(tmp);
  try {
    writer.exec("CREATE TABLE still_in_the_log(n INTEGER)");
    const child = spawn(process.execPath, ["--input-type=module", "-e", `${TERMINAL}await import(process.argv[1])`, resolve("dist/amc.js"), "up", "--no-open"],
      { cwd, env: { ...process.env, CI: "", AMC_NO_AUTO_REBUILD: "1", TMPDIR: tmp }, stdio: ["pipe", "ignore", "pipe"], timeout: 20_000, killSignal: "SIGKILL" });
    const ended = once(child, "exit");
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { said += text; });
    await expect.poll(() => said, { timeout: 15_000 }).toContain("Go on [y]");
    expect(readdirSync(tmp)).toEqual([]);
    child.kill("SIGINT");
    expect(await ended).toEqual([null, "SIGINT"]);
    expect(readdirSync(tmp)).toEqual([]);
  } finally { writer.close(); }
}, 40_000);
