import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { handleKeepingRoute } from "../src/api/keepingRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import * as copies from "../src/ops/backup/copyDesk.js";
import * as engine from "../src/ops/backup/backupEngine.js";
import * as worker from "../src/ops/backup/copyWorker.js";
import { BACKUP_BUSY, BackupReadError, BackupSizeError, COPY_NOT_READ } from "../src/ops/backup/backupLimits.js";
import { DeletionDenied } from "../src/residency/deletionGate.js";
import { endPlan, planState, setPlan, watchCopyPlan } from "../src/ops/backup/copyPlan.js";
import { sealRestore } from "../src/ops/backup/sealRestore.js";
import { locksOf, newWordsKey } from "../src/ops/locksDesk.js";
import * as transparency from "../src/transparency/logChain.js";
import { unlockVault } from "../src/vault/vault.js";
import { callRoute } from "./helpers/routeCall.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

ownWorkspace();
beforeEach(() => {
  vi.stubEnv("HOME", at.home);
  unlockVault(at.project);
});
const password = "fixture-copy-password";

test("a locked copy can be opened by name only for its workspace", async () => {
  expect(copies.listCopies(at.project)).toEqual([]);
  expect(() => copies.makeCopy(at.project, "short")).toThrow(/at least/);
  const answer = new Promise(resolve => setImmediate(() => resolve(copies.listCopies(at.project))));
  const working = copies.makeCopy(at.project, password);
  await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_RUNNING" });
  expect(await Promise.race([answer, working])).toEqual([]);
  const card = await working;
  expect(card.files).toBeGreaterThan(0);
  expect(card.summary).toBe("The copy is whole.");
  const planned = copies.newPlace(at.project, true);
  writeFileSync(planned, "not a backup");
  expect(copies.listCopies(at.project)).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: card.file, planned: false, bytes: card.bytes }), expect.objectContaining({ planned: true })
  ]));
  expect(() => copies.tryCopy(at.project, "../" + card.file, password)).toThrow(/not in the folder/);
  await expect(copies.tryCopy(at.project, card.file, "wrong password")).rejects.toMatchObject({ code: "COPY_PASSWORD_WRONG" });
  expect(await copies.tryCopy(at.project, card.file, password)).toMatchObject({ files: card.files, madeTs: card.madeTs, summary: card.summary });
  // That AMC may not read the file now says nothing about the copy in it.
  const place = join(copies.copyFolder(), card.file);
  chmodSync(place, 0);
  await expect(copies.tryCopy(at.project, card.file, password)).rejects.toMatchObject({ code: "COPY_FAILED", message: COPY_NOT_READ });
  chmodSync(place, 0o600);
});

test("Studio answers while it checks the files and lists a copy only after a full read", async () => {
  const nativeTasks = { owner: { userId: "owner", username: "Ana", confirm: vi.fn() }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
  const send = (method: string, body?: object) => callRoute((path, verb, req, res, workspace) =>
    handleKeepingRoute(path, verb, req, res, { workspace, nativeTasks }), at.project, method, "/api/v1/keeping/copies", body);
  const check = worker.checkBundle;
  const order: string[] = [];
  vi.spyOn(worker, "checkBundle").mockImplementationOnce(async (...args) => {
    writeFileSync(join(args[0], "amc-backup", "manifest.sig"), "incomplete");
    const listing = new Promise<void>(resolve => setImmediate(resolve)).then(() => send("GET")).then(reply => {
      expect(reply.status).toBe(200);
      expect(reply.json?.data.copies).toEqual([]);
      order.push("answered");
    });
    try { return await check(...args); }
    finally { order.push("checked"); await listing; }
  });
  const failed = await send("POST", { password });
  expect(order).toEqual(["answered", "checked"]);
  expect(failed.status).toBe(409);
  expect(failed.json).toMatchObject({ code: "COPY_UNREADABLE" });
  expect(copies.listCopies(at.project)).toEqual([]);
});

test("the owner can tell a busy store, a hold and a size limit apart", async () => {
  const create = vi.spyOn(engine, "createBackupAsync");
  for (const failure of [new DeletionDenied({ verdict: "unknown", reason: "store_busy" }, false),
    new Error("while writing", { cause: Object.assign(new Error(), { code: "SQLITE_BUSY" }) }), new Error("backup inputs changed")]) {
    create.mockRejectedValueOnce(failure);
    await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_BUSY", message: BACKUP_BUSY });
  }
  create.mockRejectedValueOnce(new DeletionDenied({ verdict: "unknown", reason: "registry_unreadable" }, false));
  await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_HELD" });
  create.mockRejectedValueOnce(new BackupSizeError("The selection", 300, 200));
  await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_TOO_LARGE", message: expect.stringMatching(/300.*200.*amc backup preview/) });
  create.mockRejectedValueOnce(new BackupReadError());
  await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_UNREADABLE", message: expect.stringContaining("read the whole copy") });
  create.mockRejectedValueOnce(new Error("unlisted location"));
  await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_FAILED", message: expect.not.stringContaining("unlisted location") });
  expect(copies.listCopies(at.project)).toEqual([]);
});

test("a read-only restore records transparency warnings without publishing a new head", async () => {
  const card = await copies.makeCopy(at.project, password);
  const backupFile = join(copies.copyFolder(), card.file), trust = workspaceKeyTrust(at.project);
  const { verification } = engine.inspectBackup({ backupFile, trust, passphrase: password });
  vi.spyOn(transparency, "verifyTransparencyLog").mockReturnValueOnce({ ok: false, errors: ["incomplete"], entryCount: 0, lastHash: "" });
  const result = sealRestore(at.project, at.project, verification.report, verification.manifest!, backupFile, trust, true, true);
  expect(result.warnings).toContain("transparency: incomplete");
  expect(result.stagedEventHash).toBe("");
  expect(result.publishHead()).toBe(false);
});

test("the plan keeps its password private and backs off after a failed scheduled copy", async () => {
  expect(planState(at.project)).toBeNull();
  setPlan(at.project, { every: "day", keep: 2, password }, "owner");
  const saved = planState(at.project);
  expect(saved).toMatchObject({ every: "day", keep: 2, failed: null });
  expect(saved).not.toHaveProperty("password");
  const make = vi.spyOn(copies, "makeCopy").mockRejectedValue(new Error("fixture"));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = watchCopyPlan(at.project, () => true);
  try {
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(make).toHaveBeenCalledTimes(1);
    expect(make).toHaveBeenCalledWith(at.project, password, true);
    expect(planState(at.project)).toMatchObject({ failed: { why: expect.any(String) } });
  } finally { stop(); vi.useRealTimers(); }
  endPlan(at.project, "owner");
  expect(planState(at.project)).toBeNull();
});

test("the plan reports the last checked copy and replaces its message on the next run", async () => {
  const nativeTasks = { owner: { userId: "owner", username: "Ana", confirm: vi.fn() }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
  const get = () => callRoute((path, method, req, res) => handleKeepingRoute(path, method, req, res, { workspace: at.project, nativeTasks }),
    at.project, "GET", "/api/v1/keeping/copies");
  setPlan(at.project, { every: "day", keep: 2, password }, "owner");
  const make = vi.spyOn(copies, "makeCopy");
  const list = vi.spyOn(copies, "listCopies");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = watchCopyPlan(at.project, () => true);
  try {
    for (const summary of ["This folder was missing 1 file named in the records (see amc verify).", "The copy is whole."]) {
      const madeTs = Date.now();
      make.mockResolvedValueOnce({ file: "scheduled.amcbackup", madeTs, planned: true, files: 12, bytes: 100, summary });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect((await get()).json?.data.plan).toMatchObject({ failed: null, last: { ts: madeTs, summary } });
    }
    const summary = "The signed copy rules leave out 2 files named in the records.";
    make.mockResolvedValueOnce({ file: "scheduled.amcbackup", madeTs: Date.now(), planned: true, files: 10, bytes: 90, summary });
    list.mockReturnValueOnce([]).mockImplementationOnce(() => { throw new Error("older copies unavailable"); });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect((await get()).json?.data.plan).toMatchObject({ last: { summary }, failed: { why: "AMC could not tidy up the older copies." } });
  } finally { stop(); vi.useRealTimers(); }
  endPlan(at.project, "owner");
  setPlan(at.project, { every: "week", keep: 2, password }, "owner");
  expect(planState(at.project)).not.toHaveProperty("last");
});

test("the lock display reports the current signed key and unsigned mode refuses rotation", async () => {
  await newWordsKey(at.project);
  expect(locksOf(at.project)).toMatchObject({ key: { trusted: true, madeTs: expect.any(Number) }, place: "here", outsideTs: null });
  vi.stubEnv("AMC_NO_SIGN", "1");
  await expect(newWordsKey(at.project)).rejects.toMatchObject({ code: "VAULT_LOCKED" });
});

test("no copy goes into the folder that it is a copy of", () => {
  vi.stubEnv("HOME", at.project);
  for (const planned of [true, false]) expect(() => copies.newPlace(at.project, planned)).toThrow(expect.objectContaining({ code: "COPY_INSIDE" }));
  expect(existsSync(copies.copyFolder())).toBe(false);
});

test("a weekly plan counts only scheduled copies and keeps a same-second copy intact", async () => {
  setPlan(at.project, { every: "week", keep: 2, password }, "owner");
  const scheduled = copies.newPlace(at.project, true);
  writeFileSync(scheduled, "unreadable");
  const [card] = copies.listCopies(at.project);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(card!.madeTs + 1000);
    expect(planState(at.project)).toMatchObject({ nextTs: card!.madeTs + 7 * 86_400_000 });
    const path = copies.newPlace(at.project, true);
    writeFileSync(path, "reserved");
    await expect(copies.makeCopy(at.project, password, true)).rejects.toMatchObject({ code: "COPY_THERE" });
    await expect(copies.tryCopy(at.project, card!.file, password)).rejects.toMatchObject({ code: "COPY_BROKEN" });
  } finally { vi.useRealTimers(); }
});
