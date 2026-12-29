import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { openLedger } from "../src/ledger/ledger.js";
import * as audit from "../src/ops/audit.js";
import { backupReplacementTrust, createBackupAsync, plannedCopyMissing } from "../src/ops/backup/backupEngine.js";
import { backupLimits } from "../src/ops/backup/backupLimits.js";
import * as copies from "../src/ops/backup/copyDesk.js";
import { endPlan, planState, setPlan, watchCopyPlan } from "../src/ops/backup/copyPlan.js";
import * as worker from "../src/ops/backup/copyWorker.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import * as tar from "../src/security/safeTarArchive.js";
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
    expect(made.summary).toContain("missing 1 file");
    recent.unshift(made.file);
  }
  expect(names()).toEqual([...recent.slice(0, 2), first.file]);
  await expect(copies.tryCopy(at.project, first.file, password)).resolves.toMatchObject({ summary: first.summary });
  renameSync(held, file!);
  const read = vi.spyOn(worker, "recoveryCopy");
  const whole = await tick();
  expect(whole.summary).toBe(first.summary);
  expect(read).not.toHaveBeenCalled();
  expect(names()).toEqual([whole.file, recent[0]]);
  expect(log.mock.calls.flatMap(([entry]) => entry.auditType === "COPY_PLAN_TIDIED" ? [entry.payload] : []))
    .toEqual([1, 1, 1, 2].map(removed => ({ removed, keep: 2 })));
}, 90_000);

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
  expect(await worker.recoveryCopy({ ...comparison, missing: 3 })).toBe(best);
  expect(await worker.recoveryCopy({ ...comparison, missing: 1 })).toBeNull();
  const made = await daily()();
  expect(made.summary).toContain("missing 3 files");
  expect(names()).toEqual([made.file, latest, best]);
}, 60_000);

test("signed exclusions alone keep the usual count without opening an older copy", async () => {
  records(1);
  const tick = daily();
  await tick();
  const previous = await tick();
  const { opsPolicy } = loadOpsPolicy(at.project);
  const backups = { ...opsPolicy.backups, excludePaths: [...opsPolicy.backups.excludePaths, "/.amc/blobs/"] };
  writeFileSync(opsPolicyPath(at.project), YAML.stringify({ opsPolicy: { ...opsPolicy, backups } }));
  signOpsPolicy(at.project);
  const read = vi.spyOn(worker, "recoveryCopy");
  const made = await tick();
  expect(made.summary).toContain("rules leave out 1 file");
  expect(names()).toEqual([made.file, previous.file]);
  expect(read).not.toHaveBeenCalled();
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
  const check = () => plannedCopyMissing(at.project, copies.copyFolder(), file, trust);
  vi.spyOn(contained, "readContained").mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { code: "EMFILE" }); });
  expect.soft(check).toThrow("busy");
  const cause = Object.assign(new Error(), { code: "EAGAIN" });
  vi.spyOn(tar, "readTarGzipFiles").mockImplementationOnce(() => { throw new Error("could not start", { cause }); });
  expect(check).toThrow("could not start");
});

test.each(["timeout", "changed listing"])("the plan reports the new copy and keeps every file after a %s during comparison", async problem => {
  const [file] = records(1);
  const tick = daily();
  const whole = await tick();
  renameSync(file!, join(at.home, "held"));
  const previous = await tick();
  const timeout = new tar.ArchiveTimeout(73);
  vi.spyOn(worker, "recoveryCopy").mockImplementationOnce(async () => {
    if (problem === "timeout") throw timeout;
    const then = new Date(Date.now() - 4 * day);
    utimesSync(path(whole.file), then, then);
    return null;
  });
  const latest = await tick(problem === "timeout" ? timeout.advice : "AMC could not tidy up the older copies.");
  expect(latest.summary).toContain("missing 1 file");
  expect(names()).toEqual([latest.file, previous.file, whole.file]);
}, 60_000);

describe("while AMC compares a new copy with the older ones", () => {
  test.each(["the owner ends the plan", "the owner keeps more", "AMC stops"])("%s, and every copy stays", async change => {
    let working = true;
    const [file] = records(1), tick = daily(() => working), whole = await tick();
    renameSync(file!, join(at.home, "held"));
    const previous = await tick();
    const compared = vi.spyOn(worker, "recoveryCopy").mockImplementationOnce(async () => {
      if (change === "AMC stops") working = false;
      else if (change === "the owner ends the plan") endPlan(at.project, "owner");
      else setPlan(at.project, { every: "day", keep: 9, password }, "owner");
      return null;
    });
    for (const [i, copy] of [previous, whole].entries()) utimesSync(path(copy.file), new Date(), new Date(Date.now() - (i + 1) * day));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await vi.waitFor(() => expect(compared).toHaveBeenCalledOnce(), { interval: 100, timeout: 30_000 });
    await new Promise(setImmediate); // what follows the comparison has run
    expect(names()).toEqual([expect.stringMatching(/-plan\.amcbackup$/), previous.file, whole.file]);
  }, 60_000);
});
