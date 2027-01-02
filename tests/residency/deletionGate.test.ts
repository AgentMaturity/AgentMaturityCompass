import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { openLedger } from "../../src/ledger/ledger.js";
import { ControlFileLockError } from "../../src/lifecycle/controlFileLock.js";
import * as audit from "../../src/ops/audit.js";
import { assertDeletionAllowed, DeletionDenied, resolveDeletionWorkspace, withDeletionGate } from "../../src/residency/deletionGate.js";
import * as holds from "../../src/residency/legalHoldRegistry.js";
import { closeAllSqlitePools } from "../../src/storage/sqlitePool.js";
import { at } from "../settings/home.js";
import { ownWorkspace } from "../settings/workspace.js";

ownWorkspace();
afterEach(closeAllSqlitePools);

const request = () => ({ workspace: at.project, executor: "backup.create-async-scratch", target: { kind: "blobs" as const } });
const busy = { verdict: { verdict: "unknown", reason: "store_busy" } };
const unreadable = { verdict: { verdict: "unknown", reason: "registry_unreadable" } };

test("a busy record store keeps the gate shut until AMC can record the decision", () => {
  const action = vi.fn(() => "done");
  const ledger = openLedger(at.project);
  ledger.db.pragma("busy_timeout = 25");
  ledger.close();
  const other = new Database(join(at.project, ".amc/evidence.sqlite"));
  try {
    other.exec("BEGIN IMMEDIATE");
    expect(() => withDeletionGate(request(), action)).toThrowError(expect.objectContaining({ ...busy, auditPersisted: false }));
    expect(action).not.toHaveBeenCalled();
  } finally { other.close(); }
  expect(assertDeletionAllowed(request()).verdict).toBe("clear");
  expect(withDeletionGate(request(), action)).toBe("done");
  expect(action).toHaveBeenCalledTimes(1);
});

test("a busy hold writer refuses both the check and the action", () => {
  vi.spyOn(holds, "withLegalHoldLock").mockImplementation(() => { throw new ControlFileLockError("busy"); });
  const action = vi.fn(() => "done");
  expect(() => assertDeletionAllowed(request())).toThrowError(expect.objectContaining(busy));
  expect(() => withDeletionGate(request(), action)).toThrowError(expect.objectContaining(busy));
  expect(action).not.toHaveBeenCalled();
});

test("a busy audit still attempts the denial and keeps a separate reason from a missing acknowledgement", () => {
  const record = vi.spyOn(audit, "appendOpsAuditEvent");
  record.mockImplementationOnce(() => { throw new Error("audit", { cause: Object.assign(new Error(), { code: "SQLITE_BUSY_SNAPSHOT" }) }); });
  expect(() => assertDeletionAllowed(request())).toThrowError(expect.objectContaining({ ...busy, auditPersisted: true }));
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    auditType: "DELETION_DENIED_HOLD_UNKNOWN", payload: expect.objectContaining({ holdVerdict: busy.verdict })
  }));
  record.mockReturnValueOnce({ eventId: "", eventHash: "" });
  expect(() => assertDeletionAllowed(request())).toThrowError(expect.objectContaining(unreadable));
});

test("a hold or a malformed request denies the action, and an action's own error passes through", () => {
  const action = vi.fn(() => "done");
  vi.spyOn(holds, "holdVerdict").mockReturnValueOnce({ verdict: "held", holdIds: ["kept"] });
  expect(() => withDeletionGate(request(), action)).toThrowError("held (kept)");
  expect(() => withDeletionGate({ ...request(), executor: "" }, action)).toThrowError(expect.objectContaining(unreadable));
  expect(action).not.toHaveBeenCalled();
  const failure = new ControlFileLockError("action");
  expect(() => withDeletionGate(request(), () => { throw failure; })).toThrow(failure);
  expect(resolveDeletionWorkspace(at.project)).toBe(at.project);
  expect(() => resolveDeletionWorkspace(" ")).toThrow(DeletionDenied);
});
