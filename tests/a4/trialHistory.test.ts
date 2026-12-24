import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import * as reader from "../../src/session/sessionEventHistory.js";
import { SessionHistoryRefused } from "../../src/session/sessionHistoryReader.js";
import { SessionService } from "../../src/session/sessionService.js";
import { settledTrialHistory, trialHistory } from "../../src/studio/nativePractice.js";
import { SETTLE_MS } from "../../src/studio/nativeTaskReads.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { workspaceKeyTrust } from "../helpers/trustContext.js";
import { stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

test("a reply check allows verified appends without accepting a different session or missing checkpoint", async () => {
  const ws = stubWorkspace("amc-trial-append-", { defaultActionPolicy: true });
  const task = { sessionId: "first", agentId: "default" };
  const write = (sessionId: string) => {
    const recorder = new SessionService(ws);
    recorder.open({ agentId: task.agentId, sessionId, harnessVersion: "test",
      compositionDigest: sha256Hex("test"), policyDigest: sha256Hex("test") });
    recorder.recordUserMessage("An example");
    recorder.close({ reason: "done" });
  };
  try {
    write(task.sessionId);
    const trust = workspaceKeyTrust(ws);
    const first = trialHistory(ws, task, trust);
    write("second");
    const next = trialHistory(ws, task, trust, first);
    expect(next.storeHeadEventHash).not.toBe(first.storeHeadEventHash);
    expect(next.historySha256).toBe(first.historySha256);
    const readerBeforeSpy = reader.loadSessionEventHistoryWithTrust;
    const racing = vi.spyOn(reader, "loadSessionEventHistoryWithTrust");
    const changed = () => { throw new SessionHistoryRefused("CHANGED", "A sibling wrote during this read."); };
    try {
      racing.mockImplementationOnce(changed);
      expect(trialHistory(ws, task, trust, first).historySha256).toBe(first.historySha256);
      expect(racing).toHaveBeenCalledTimes(2);
      racing.mockClear().mockImplementationOnce(changed);
      expect(() => trialHistory(ws, task, trust, { ...first, historySha256: sha256Hex("unrelated") })).toThrow(/history changed/);
      expect(racing).toHaveBeenCalledTimes(2);
      racing.mockClear().mockImplementationOnce(() => { throw new SessionHistoryRefused("UNREADABLE", "Untrusted."); });
      expect(() => trialHistory(ws, task, trust, first)).toThrow(/Untrusted/);
      expect(racing).toHaveBeenCalledOnce();
      // The first sealed read can also collide with the other draft's close.
      racing.mockClear().mockImplementationOnce(changed);
      expect(trialHistory(ws, task, trust).historySha256).toBe(first.historySha256);
      expect(racing).toHaveBeenCalledTimes(2);
      racing.mockClear().mockImplementationOnce(() => { throw new SessionHistoryRefused("TAMPERED", "Signature mismatch."); });
      expect(() => trialHistory(ws, task, trust)).toThrow(/Signature mismatch/);
      expect(racing).toHaveBeenCalledOnce();
      racing.mockClear().mockImplementation(changed);
      expect(() => trialHistory(ws, task, trust, first)).toThrow(/sibling/);
      expect(racing).toHaveBeenCalledTimes(3);
      // During a two-draft run all three back-to-back reads collided with the other writer.
      let writerFinished = false;
      const sibling = new Promise<void>(resolve => setImmediate(() => { writerFinished = true; resolve(); }));
      let conflicts = 0;
      racing.mockClear().mockImplementation((...args) => {
        if (!writerFinished || conflicts < 3) {
          conflicts++;
          return changed();
        }
        return readerBeforeSpy(...args);
      });
      const checked = await settledTrialHistory(ws, task, trust, first);
      await sibling;
      expect(checked.historySha256).toBe(first.historySha256);
      expect(racing).toHaveBeenCalledTimes(4);
      racing.mockClear().mockImplementationOnce(changed).mockImplementationOnce(() => {
        throw new SessionHistoryRefused("TAMPERED", "Signature mismatch.");
      });
      await expect(settledTrialHistory(ws, task, trust, first)).rejects.toThrow(/Signature mismatch/);
      expect(racing).toHaveBeenCalledTimes(2);
      racing.mockClear().mockImplementationOnce(changed);
      await expect(settledTrialHistory(ws, task, trust, { ...first, storeHeadEventHash: next.storeHeadEventHash }))
        .rejects.toThrow(/history changed/);
      expect(racing).toHaveBeenCalledTimes(2);
      // It gives up when SETTLE_MS is over, however many tries that took.
      let later = 0;
      const start = Date.now(), clock = vi.spyOn(Date, "now").mockImplementation(() => start + later);
      racing.mockClear().mockImplementation(() => { later += SETTLE_MS / 3; return changed(); });
      try { await expect(settledTrialHistory(ws, task, trust, first)).rejects.toThrow(/sibling/); }
      finally { clock.mockRestore(); }
      expect(racing).toHaveBeenCalledTimes(3);
    } finally { racing.mockRestore(); }
    const moved = { ...first, verification: { ...first.verification, checkedStoreEventCount: next.verification.checkedStoreEventCount } };
    const differentRoot = { ...first.verification.trustRoot, monitorFingerprint: sha256Hex("changed") };
    for (const prior of [moved, { ...first, storeHeadEventHash: next.storeHeadEventHash },
      { ...first, backend: "jsonl" as const },
      { ...first, verification: { ...first.verification, trustRoot: differentRoot } },
      { ...first, historySha256: sha256Hex("other") }, trialHistory(ws, { ...task, sessionId: "second" }, trust)]) {
      expect(() => trialHistory(ws, task, trust, prior)).toThrow(/history changed/);
    }
    expect(() => trialHistory(ws, { ...task, agentId: "other" }, trust, first)).toThrow();
    expect(() => trialHistory(ws, { ...task, sessionId: null }, trust)).toThrow();
    const alias = join(ws, "stable-alias");
    symlinkSync(ws, alias, "junction");
    const opened = trialHistory(alias, task, trust);
    expect(opened.workspace).toBe(first.workspace);
    expect(trialHistory(alias, task, trust, opened).historySha256).toBe(first.historySha256);
    expect(() => trialHistory(alias, task, trust, { ...opened, workspace: alias })).toThrow(/history changed/);
    const read = reader.loadSessionEventHistoryWithTrust;
    const redirect = vi.spyOn(reader, "loadSessionEventHistoryWithTrust").mockImplementationOnce((...args) => {
      const checked = read(...args);
      renameSync(alias, join(ws, "original-alias"));
      symlinkSync(join(ws, ".amc"), alias, "junction");
      return checked;
    });
    try {
      expect(() => trialHistory(alias, task, trust, opened)).toThrow(/history changed/);
      expect(redirect).toHaveBeenCalledOnce();
    } finally { redirect.mockRestore(); }
  } finally { lockVault(ws); }
}, 60_000);
