import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { buildSync } from "esbuild";
import { desktopFile } from "../scripts/desktop/files.mjs";
import { probeUpdate, updateMark } from "../src/setup/updateProbe.js";
import { expect, test } from "vitest";
import { runMigrations } from "../src/ledger/ledgerSchema.js";

const message = "AMC will update how this folder keeps its records. The earlier AMC cannot open the updated folder. Make a copy first. Save the public key .amc/keys/auditor_ed25519.pub outside this folder so you can check who signed the copy.";
const cli = resolve("dist/amc.js");
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "notice-"));
  const cwd = join(home, "workspace"), root = join(cwd, ".amc"), file = join(root, "evidence.sqlite");
  mkdirSync(root, {recursive: true});
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  runMigrations(db);
  db.exec("DROP INDEX idx_events_session_rowid; DELETE FROM schema_migrations WHERE version=21");
  db.close();
  const env = { ...process.env, HOME:home, AMC_HOME:join(home,"home"), AMC_CREDENTIALS_FILE:join(home,"credentials"),
    AMC_NO_SIGN:"1", AMC_VAULT_REMEMBER:"0", CI:"", AMC_NO_AUTO_REBUILD:"1" };
  const snapshot = () => readdirSync(cwd, {recursive:true,withFileTypes:true}).map(e => [
    join(e.parentPath,e.name), e.isFile() ? createHash("sha256").update(readFileSync(join(e.parentPath,e.name))).digest("hex") : null
  ]).sort();
  const run = (args: string[], answer?: string) => spawnSync(process.execPath,
    answer === undefined ? [cli,...args] : ["--input-type=module","-e",
      'Object.defineProperty(process.stdin,"isTTY",{value:true});await import(process.argv[1])', cli,...args],
    {cwd,env,input:answer,encoding:"utf8",timeout:15000});
  const writer = () => promisify(execFile)(process.execPath, ["--input-type=module","-e",
    'import { openLedger } from ' + JSON.stringify(pathToFileURL(resolve("dist/ledger/ledger.js"))) +
    '; const db = openLedger(process.cwd()); db.close();'], {cwd,env,timeout:15000});
  return { home,cwd,root,file,snapshot,run,env,writer };
}

test("Back at the terminal leaves a stopped WAL store byte-for-byte alone", () => {
  const {run,home,snapshot} = fixture();
  writeFileSync(join(home,"before-update.amcbackup"),"taken");
  const before = snapshot(), result = run(["up","--no-open"], "Back\n");
  expect(result.stderr).toContain(message);
  expect(result.stderr).toContain('amc backup create --workspace "$PWD" --out ../before-update-2.amcbackup');
  expect(result.stderr).toMatch(/Back.*Go on/);
  expect(result.stdout).not.toContain(message);
  expect(snapshot()).toEqual(before);
}, 20000);

test("status leaves the old format intact and the writer owns the newer-schema refusal", async () => {
  const { file, cwd, run, writer } = fixture();
  expect(run(["status"], "y\n").stderr).not.toContain(message);
  const db = new Database(file);
  expect(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({v:20});
  db.exec("INSERT INTO schema_migrations VALUES(999,0)");
  db.close();
  expect(probeUpdate(cwd,true).notice).toBeNull();
  await expect(writer()).rejects.toMatchObject({stderr:expect.stringContaining("ledger schema version 999 is newer than this AMC")});
  expect(existsSync(join(cwd,updateMark))).toBe(false);
}, 45000);

test("a failed migration leaves the notice waiting and concurrent writers update only once", async () => {
  const { file, cwd, writer } = fixture();
  const db = new Database(file);
  db.exec("CREATE INDEX idx_events_session_rowid ON evidence_events(session_id)");
  db.close();
  await expect(writer()).rejects.toMatchObject({ stderr: expect.stringContaining("schema migration 21 failed") });
  expect(existsSync(join(cwd,updateMark))).toBe(false);
  expect(probeUpdate(cwd,true).notice).not.toBeNull();
  const retry = new Database(file);
  retry.exec("DROP INDEX idx_events_session_rowid");
  retry.close();
  const both = await Promise.all([writer(),writer()]);
  expect(both.map(r => r.stderr).join("").split(message)).toHaveLength(2);
  expect(both.map(r => r.stderr).join("")).toContain('amc backup create --workspace "$PWD" --out');
  expect(both.every(r => !r.stdout)).toBe(true);
  expect(probeUpdate(cwd,true)).toMatchObject({ store:"current", marked:true, notice:null });
  for (let i = 0; i < 2; i++) expect((await writer()).stderr).not.toContain(message);
}, 60000);

test("a current store with an earlier chat waits for chat or Studio", () => {
  const { cwd, root, file, run, snapshot } = fixture();
  const db = new Database(file);
  runMigrations(db);
  db.close();
  expect(probeUpdate(cwd,true).notice).toBeNull();
  const chats = join(root,"studio-native-tasks");
  mkdirSync(chats);
  writeFileSync(join(chats,"a".repeat(64)+".json"),"earlier");
  expect(probeUpdate(cwd,false).notice).toBeNull();
  const before = snapshot();
  expect(run(["chat"],"Back\n").stderr).toContain(message);
  expect(run(["studio","start"],"Back\n").stderr).toContain(message);
  expect(snapshot()).toEqual(before);
}, 30000);

test.each(["--yes","CI","pipe"])("%s reports to stderr once, leaving stdout to the command", mode => {
  const {run,env} = fixture();
  if (mode === "CI") env.CI = "1";
  const result = run([...(mode === "--yes" ? ["--yes"] : []), "vault", "history", "migrate",
    "--role","monitor","--expected-sha256","0".repeat(64)],mode === "pipe" ? undefined : "Back\n");
  expect(result.stderr.split(message)).toHaveLength(2);
  expect(result.stderr).not.toContain("Go on");
  expect(result.stderr).toContain("amc backup create");
  expect(result.stdout).not.toContain(message);
  expect(result.status).not.toBe(0); // the missing key history is still refused
}, 20000);

test.skipIf(process.platform === "win32")("the Mac launcher's Back exits before install or workspace setup", () => {
  const { home,snapshot,env } = fixture();
  const launcher = join(home,"launch-studio.sh");
  mkdirSync(join(home,"runtime"));
  symlinkSync(resolve("node_modules"),join(home,"runtime/node_modules"),"dir");
  writeFileSync(launcher,desktopFile("launch-studio.sh",{STUDIO_OS:"mac",PACKAGE_NAME:"missing.tgz",PACKAGE_SHA256:"0",NODE_MIN_MAJOR:20}));
  buildSync({entryPoints:["scripts/desktop/update.mjs"],outfile:join(home,"update.mjs"),platform:"node",format:"esm",target:"node20",bundle:true});
  const before = snapshot();
  const result = spawnSync("/bin/sh",[launcher,"workspace"],{env:{...env,AMC_STUDIO_SUPPORT_DIR:home},input:"Back\n",encoding:"utf8"});
  expect(result.stdout).toContain("AMC_UPDATE="+message+"|amc backup create");
  expect(result.status).toBe(42);
  expect(snapshot()).toEqual(before);
  expect(existsSync(join(home,"Logs"))).toBe(false);
});
