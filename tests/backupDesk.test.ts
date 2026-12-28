import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import * as copies from "../src/ops/backup/copyDesk.js";
import { endPlan, planState, setPlan, watchCopyPlan } from "../src/ops/backup/copyPlan.js";
import { inspectBackup } from "../src/ops/backup/backupEngine.js";
import { sealRestore } from "../src/ops/backup/sealRestore.js";
import { locksOf, newWordsKey } from "../src/ops/locksDesk.js";
import * as transparency from "../src/transparency/logChain.js";
import { unlockVault } from "../src/vault/vault.js";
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
  const working = copies.makeCopy(at.project, password);
  await expect(copies.makeCopy(at.project, password)).rejects.toMatchObject({ code: "COPY_RUNNING" });
  const card = await working;
  expect(card.files).toBeGreaterThan(0);
  const planned = copies.newPlace(at.project, true);
  writeFileSync(planned, "not a backup");
  expect(copies.listCopies(at.project)).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: card.file, planned: false, bytes: card.bytes }), expect.objectContaining({ planned: true })
  ]));
  expect(() => copies.tryCopy(at.project, "../" + card.file, password)).toThrow(/not in the folder/);
  await expect(copies.tryCopy(at.project, card.file, "wrong password")).rejects.toMatchObject({ code: "COPY_PASSWORD_WRONG" });
  expect(await copies.tryCopy(at.project, card.file, password)).toMatchObject({ files: card.files, madeTs: card.madeTs });
});

test("a read-only restore records transparency warnings without publishing a new head", async () => {
  const card = await copies.makeCopy(at.project, password);
  const backupFile = join(copies.copyFolder(), card.file), trust = workspaceKeyTrust(at.project);
  const { verification } = inspectBackup({ backupFile, trust, passphrase: password });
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

test("the lock display reports the current signed key and unsigned mode refuses rotation", async () => {
  await newWordsKey(at.project);
  expect(locksOf(at.project)).toMatchObject({ key: { trusted: true, madeTs: expect.any(Number) }, place: "here", outsideTs: null });
  vi.stubEnv("AMC_NO_SIGN", "1");
  await expect(newWordsKey(at.project)).rejects.toMatchObject({ code: "VAULT_LOCKED" });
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
