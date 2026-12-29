import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { openLedger } from "../src/ledger/ledger.js";
import * as audit from "../src/ops/audit.js";
import { backupReplacementTrust, createBackup, createBackupAsync, inspectBackup, plannedCopyLacks } from "../src/ops/backup/backupEngine.js";
import { backupLimits } from "../src/ops/backup/backupLimits.js";
import * as copies from "../src/ops/backup/copyDesk.js";
import { endPlan, planState, setPlan, watchCopyPlan } from "../src/ops/backup/copyPlan.js";
import * as worker from "../src/ops/backup/copyWorker.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import * as tar from "../src/security/safeTarArchive.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import * as contained from "../src/utils/containedFs.js";
import { unlockVault } from "../src/vault/vault.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

ownWorkspace();
const password = randomUUID();
const path = (file: string) => join(copies.copyFolder(), file);
const names = () => copies.listCopies(at.project).filter(copy => copy.planned).map(copy => copy.file);
const day = 86_400_000;
let stop: () => void;
beforeEach(() => {
  vi.stubEnv("HOME", at.home);
  unlockVault(at.project);
});
afterEach(() => { stop?.(); vi.useRealTimers(); });

function records(count: number): string[] {
  const ledger = openLedger(at.project);
  try {
    ledger.startSession({ sessionId: "sample", runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    for (let i = 0; i < count; i++) ledger.appendEvidence({ sessionId: "sample", runtime: "unknown", eventType: "stdout", payload: randomUUID() });
    ledger.sealSession("sample");
  } finally { ledger.close(); }
  const folder = join(at.project, ".amc", "blobs");
  const files = readdirSync(folder).filter(file => file.endsWith(".blob")).map(file => join(folder, file));
  expect(files).toHaveLength(count);
  return files;
}

function daily(allowed = () => true) {
  setPlan(at.project, { every: "day", keep: 2, password }, "owner");
  const make = vi.spyOn(copies, "makeCopy");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  stop = watchCopyPlan(at.project, allowed);
  return async (failure?: string) => {
    // Move the file dates back a day. The signing clock and the worker stay on real time.
    for (const copy of copies.listCopies(at.project)) {
      const then = new Date(copy.madeTs - day);
      utimesSync(path(copy.file), then, then);
    }
    const count = make.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(make).toHaveBeenCalledTimes(count + 1);
    const made = await make.mock.results[count]!.value;
    await vi.waitFor(() => expect(planState(at.project)).toMatchObject({ failed: failure ? { why: failure } : null, last: { ts: made.madeTs, summary: made.summary } }),
      { interval: 100, timeout: 30_000 });
    const file = made.file.replace("-plan.", `-${count}-plan.`);
    renameSync(path(made.file), path(file));
    return { file, summary: made.summary };
  };
}

test("a daily plan keeps the last whole copy beside two recent copies until the file returns", async () => {
  const [file] = records(1);
  const tick = daily(), first = await tick();
  expect(first.summary).toBe("The copy is whole.");
  const held = join(at.home, "held");
  renameSync(file!, held);
  const recent: string[] = [];
  const log = vi.spyOn(audit, "appendOpsAuditEvent");
  for (let i = 0; i < 5; i++) {
    const made = await tick();
    expect(made.summary).toBe("This folder was missing 1 file named in the records (see amc verify).");
    recent.unshift(made.file);
  }
  expect(names()).toEqual([...recent.slice(0, 2), first.file]);
  await expect(copies.tryCopy(at.project, first.file, password)).resolves.toMatchObject({ summary: first.summary });
  renameSync(held, file!);
  const read = vi.spyOn(worker, "recoveryCopies");
  const whole = await tick();
  expect(whole.summary).toBe(first.summary);
  expect(read).not.toHaveBeenCalled();
  expect(names()).toEqual([whole.file, recent[0]]);
  expect(log.mock.calls.flatMap(([entry]) => entry.auditType === "COPY_PLAN_TIDIED" ? [entry.payload] : []))
    .toEqual([1, 1, 1, 2].map(removed => ({ removed, keep: 2 })));
}, 90_000);

const store = () => join(at.project, ".amc", "evidence.sqlite");
/** Changes the store behind the back of AMC, as another program or a person could. */
function behindAmc(change: (db: InstanceType<typeof Database>) => void): void {
  closeAllSqlitePools();
  const db = new Database(store());
  try { change(db); db.pragma("wal_checkpoint(TRUNCATE)"); } finally { db.close(); }
}
const list = () => join(at.project, ".amc", "blobs", "index.jsonl");
const DAMAGED = "1 file named in the records is damaged (see amc verify). The copy holds it as it is.";
const FAILED = "AMC copied what is here. The records do not check out (see amc verify).";

test.each<[string, string, (file: string, older: string) => void]>([
  ["a cut file", DAMAGED, file => writeFileSync(file, "")],
  ["one changed byte", DAMAGED, file => { const bytes = readFileSync(file); bytes[bytes.length - 1]! ^= 1; writeFileSync(file, bytes); }],
  ["a file that AMC may not read", "AMC may not read 1 file named in the records, so the copy leaves it out (see amc blobs verify).", file => chmodSync(file, 0)],
  ["a chat gone from the records", FAILED, () => behindAmc(db => {
    for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").pluck().all()) db.exec(`DROP TRIGGER "${String(name)}"`);
    expect(db.prepare("DELETE FROM evidence_events WHERE session_id='sample'").run().changes).toBeGreaterThan(0);
    db.prepare("DELETE FROM sessions WHERE session_id='sample'").run();
  })],
  ["older records put back", FAILED, (_file, older) => { behindAmc(() => undefined); copyFileSync(older, store()); }],
  ["a line gone from the signed list of the texts", "AMC copied what is here. The signed list of the saved texts does not check out (see amc blobs verify).",
    () => writeFileSync(list(), readFileSync(list(), "utf8").split("\n").slice(1).join("\n"))]
])("a daily plan keeps the last whole copy after %s", async (_kind, summary, damage) => {
  const [file] = records(2), older = join(at.home, "older");
  behindAmc(() => undefined);
  copyFileSync(store(), older);
  const tick = daily(), first = await tick();
  expect(first.summary).toBe("The copy is whole.");
  damage(file!, older);
  const second = await tick(), third = await tick();
  expect([second.summary, third.summary]).toEqual([summary, summary]);
  expect(names()).toEqual([third.file, second.file, first.file]);
  const { verification, files } = inspectBackup({ backupFile: path(third.file), passphrase: password, trust: backupReplacementTrust(at.project) }, "replacement");
  expect(verification.ok, verification.errors.join("\n")).toBe(true);
  const kept = files!.get(relative(at.project, file!));
  if (summary === DAMAGED) expect(kept?.bytes.equals(readFileSync(file!))).toBe(true);
  else expect(kept !== undefined).toBe(!summary.startsWith("AMC may not read"));
}, 60_000);

test("the plan tidies nothing while AMC may not read the last whole copy", async () => {
  const [file] = records(1);
  const tick = daily(), first = await tick();
  renameSync(file!, join(at.home, "held"));
  const second = await tick();
  chmodSync(path(first.file), 0);
  const third = await tick("AMC could not tidy up the older copies.");
  expect(names()).toEqual([third.file, second.file, first.file]);
  chmodSync(path(first.file), 0o600);
  expect((await copies.tryCopy(at.project, first.file, password)).summary).toBe(first.summary);
}, 60_000);

test("copies from before the check of the records all stay until a whole copy is there", async () => {
  const [file] = records(1), held = join(at.home, "held"), before: string[] = [];
  for (const age of [1, 2, 3]) {
    // This path of AMC still writes a copy without the result of a check.
    const name = basename(copies.newPlace(at.project, true)).replace("-plan.", `-${age}-plan.`);
    createBackup({ workspace: at.project, outFile: path(name), passphrase: password });
    const then = new Date(Date.now() - age * day);
    utimesSync(path(name), then, then);
    before.push(name);
  }
  expect((await copies.tryCopy(at.project, before[0]!, password)).summary).toBe("AMC did not check the records when it made this copy.");
  renameSync(file!, held);
  const tick = daily(), lost = await tick();
  expect(names()).toEqual([lost.file, ...before]);
  renameSync(held, file!);
  const whole = await tick();
  expect(names()).toEqual([whole.file, lost.file]);
}, 60_000);

test("the newest signed copy missing the fewest files wins even beside unreadable and wrongly signed copies", async () => {
  const [one, two, three] = records(3);
  const earlier = (age: number) => basename(copies.newPlace(at.project, true)).replace("-plan.", `-${age}-plan.`);
  const save = async (age: number) => {
    const file = earlier(age);
    await createBackupAsync({ workspace: at.project, outFile: path(file), passphrase: randomUUID() });
    return file;
  };
  const damaged = await save(2);
  const unpack = join(at.home, "unpack");
  mkdirSync(unpack);
  tar.extractValidatedTarGzipArchive({ file: path(damaged), destination: unpack, label: "fixture", limits: backupLimits });
  const signed = join(unpack, "manifest.sig");
  const signature = JSON.parse(readFileSync(signed, "utf8")) as { signature: string };
  writeFileSync(signed, JSON.stringify({ ...signature, signature: Buffer.alloc(64).toString("base64") }));
  tar.createTarGzipArchive(unpack, path(damaged));
  const unreadable = earlier(3);
  writeFileSync(path(unreadable), "incomplete");
  renameSync(one!, join(at.home, "one"));
  const best = await save(4), older = earlier(5);
  copyFileSync(path(best), path(older));
  renameSync(two!, join(at.home, "two"));
  const latest = await save(1), worse = earlier(6);
  copyFileSync(path(latest), path(worse));
  for (const [i, file] of [latest, damaged, unreadable, worse, best, older].entries()) {
    const then = new Date(Date.now() - (i + 1) * day);
    utimesSync(path(file), then, then);
  }
  renameSync(three!, join(at.home, "three"));
  vi.stubEnv("AMC_BACKUP_PASSPHRASE_FILE", join(at.home, "no-password-file"));
  const comparison = { workspace: at.project, folder: copies.copyFolder(), trust: backupReplacementTrust(at.project), files: names() };
  expect(await worker.recoveryCopies({ ...comparison, lacks: 3 })).toEqual([best]);
  expect(await worker.recoveryCopies({ ...comparison, lacks: 1 })).toEqual([]);
  const made = await daily()();
  expect(made.summary).toContain("missing 3 files");
  expect(names()).toEqual([made.file, latest, best]);
}, 60_000);

test("signed exclusions alone keep the usual count without opening an older copy", async () => {
  const [file] = records(1);
  const tick = daily();
  await tick();
  const previous = await tick();
  const { opsPolicy } = loadOpsPolicy(at.project);
  const backups = { ...opsPolicy.backups, excludePaths: [...opsPolicy.backups.excludePaths, "/.amc/blobs/"] };
  writeFileSync(opsPolicyPath(at.project), YAML.stringify({ opsPolicy: { ...opsPolicy, backups } }));
  signOpsPolicy(at.project);
  const read = vi.spyOn(worker, "recoveryCopies");
  const made = await tick();
  expect(made.summary).toContain("rules leave out 1 file");
  expect(names()).toEqual([made.file, previous.file]);
  expect(read).not.toHaveBeenCalled();
  // A copy with a file less is not the most complete one, whoever left the file out.
  writeFileSync(opsPolicyPath(at.project), YAML.stringify({ opsPolicy }));
  signOpsPolicy(at.project);
  renameSync(file!, join(at.home, "held"));
  const lost = await tick();
  expect(lost.summary).toContain("missing 1 file");
  expect(names()).toEqual([lost.file, made.file, previous.file]);
}, 60_000);

test("the copy just made counts toward the limit even after a clock correction", async () => {
  const tick = daily();
  for (const offset of [3, 4]) {
    const file = copies.newPlace(at.project, true).replace("-plan.", `-${offset}-plan.`);
    writeFileSync(file, "earlier");
    const later = new Date(Date.now() + offset * day);
    utimesSync(file, later, later);
  }
  const made = await tick();
  expect(names()).toHaveLength(2);
  expect(names()).toContain(made.file);
});

test("a system failure stops the comparison of older copies", () => {
  const file = basename(copies.newPlace(at.project, true));
  writeFileSync(path(file), "sample");
  const trust = backupReplacementTrust(at.project);
  const check = () => plannedCopyLacks(at.project, copies.copyFolder(), file, trust);
  expect(check()).toBeNull();
  linkSync(path(file), join(at.home, "second name"));
  expect(check()).toBe("unknown");
  rmSync(join(at.home, "second name"));
  for (const code of ["EACCES", "EPERM", "ELOOP"]) {
    vi.spyOn(contained, "readContained").mockImplementationOnce(() => { throw Object.assign(new Error("not now"), { code }); });
    expect.soft(check).toThrow("not now");
  }
  vi.spyOn(contained, "readContained").mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { code: "EMFILE" }); });
  expect.soft(check).toThrow("busy");
  const cause = Object.assign(new Error(), { code: "EAGAIN" });
  vi.spyOn(tar, "readSmallArchive").mockImplementationOnce(() => { throw new Error("could not start", { cause }); });
  expect(check).toThrow("could not start");
});

test.each(["failure", "changed listing"])("the plan reports the new copy and keeps every file after a %s during comparison", async problem => {
  const [file] = records(1);
  const tick = daily();
  const whole = await tick();
  renameSync(file!, join(at.home, "held"));
  const previous = await tick();
  vi.spyOn(worker, "recoveryCopies").mockImplementationOnce(async () => {
    if (problem === "failure") throw new Error("fixture");
    const then = new Date(Date.now() - 4 * day);
    utimesSync(path(whole.file), then, then);
    return [];
  });
  const latest = await tick("AMC could not tidy up the older copies.");
  expect(latest.summary).toContain("missing 1 file");
  expect(names()).toEqual([latest.file, previous.file, whole.file]);
}, 60_000);

describe("while AMC compares a new copy with the older ones", () => {
  test.each(["the owner ends the plan", "the owner keeps more", "AMC stops"])("%s, and every copy stays", async change => {
    let working = true;
    const [file] = records(1), tick = daily(() => working), whole = await tick();
    renameSync(file!, join(at.home, "held"));
    const previous = await tick();
    const compared = vi.spyOn(worker, "recoveryCopies").mockImplementationOnce(async () => {
      if (change === "AMC stops") working = false;
      else if (change === "the owner ends the plan") endPlan(at.project, "owner");
      else setPlan(at.project, { every: "day", keep: 9, password }, "owner");
      return [];
    });
    for (const [i, copy] of [previous, whole].entries()) utimesSync(path(copy.file), new Date(), new Date(Date.now() - (i + 1) * day));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await vi.waitFor(() => expect(compared).toHaveBeenCalledOnce(), { interval: 100, timeout: 30_000 });
    await new Promise(setImmediate); // what follows the comparison has run
    expect(names()).toEqual([expect.stringMatching(/-plan\.amcbackup$/), previous.file, whole.file]);
  }, 60_000);
});
