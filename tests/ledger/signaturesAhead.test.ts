import { describe, expect, test, vi } from "vitest";
import * as monitor from "../../src/crypto/keys.js";
import * as policy from "../../src/keys/algorithmPolicy.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../../src/ledger/ledgerVerification.js";
import * as ahead from "../../src/ledger/signaturesAhead.js";
import { verifySessionSealSignature } from "../../src/persistence/sessionRecordVerification.js";
import { decodeSessionSeal, sessionSealDigest } from "../../src/trust/sessionSealFormat.js";
import { workspaceSelfTrust } from "../../src/trust/trustContext.js";
import * as kept from "../../src/vault/keptFolder.js";
import { askFolder } from "../helpers/askFolder.js";
import { at } from "../settings/home.js";
import { ownWorkspace } from "../settings/workspace.js";

describe("checks before a command reads its records", () => {
  ownWorkspace();

  test("the same answers are ready for a row, its seal and a session with no rows", async () => {
    const ledger = openLedger(at.project);
    try {
      for (const sessionId of ["one", "empty"]) {
        ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
        if (sessionId === "one") ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: "one", inline: true });
        ledger.sealSession(sessionId);
      }
      const keys = monitor.getPublicKeyHistory(at.project, "monitor"), started = vi.spyOn(policy, "verifyAhead");
      await ahead.signaturesFor("agent-loop run", at.project);
      expect(started).not.toHaveBeenCalled();
      await ahead.signaturesFor("verify", at.project);
      const row = ledger.getAllEvents().find(event => event.session_id === "one")!;
      expect(started).toHaveBeenCalledWith(Buffer.from(row.event_hash, "hex"), keys[0], Buffer.from(row.writer_sig, "base64"));
      for (const id of ["one", "empty"]) {
        const seal = ledger.getSessionById(id)!, signature = seal.session_seal_sig!, hash = seal.session_final_event_hash!;
        const digest = Buffer.from(sessionSealDigest(id, id === "empty" ? null : hash), "hex");
        const bytes = Buffer.from(decodeSessionSeal(signature)!.signature, "base64");
        expect(started).toHaveBeenCalledWith(digest, keys[0], bytes);
        expect(policy.verifyAhead(digest, keys[0]!, bytes)).toBeNull();
        expect(verifySessionSealSignature(id, hash, signature, keys, id === "empty")).toBe(true);
        expect(verifySessionSealSignature("another", hash, signature, keys, id === "empty")).toBe(false);
      }
    } finally { ledger.close(); }
  });

  test.each([
    ["a row", "evidence_events", "writer_sig", "protect_evidence_immutable", /^Event \S+ writer signature invalid$/],
    ["a seal", "sessions", "session_seal_sig", "protect_sessions_sealed_immutable", /^Session one seal signature invalid$/]
  ] as const)("one changed letter in the signature of %s is refused, also after the checks ahead", async (_, table, column, guard, reason) => {
    const ledger = openLedger(at.project);
    try {
      ledger.startSession({ sessionId: "one", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
      ledger.appendEvidence({ sessionId: "one", runtime: "unknown", eventType: "stdout", payload: "one", inline: true });
      ledger.sealSession("one");
      const { sig } = ledger.db.prepare(`SELECT ${column} AS sig FROM ${table} WHERE session_id = 'one' ORDER BY rowid DESC LIMIT 1`).get() as { sig: string };
      const from = sig.lastIndexOf(":") + 1; // a seal names its form first
      ledger.db.exec(`DROP TRIGGER ${guard}`);
      ledger.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(sig.slice(0, from) + (sig[from] === "A" ? "B" : "A") + sig.slice(from + 1), sig);
    } finally { ledger.close(); }
    const started = vi.spyOn(policy, "verifyAhead");
    await ahead.signaturesFor("verify", at.project);
    expect(started.mock.results.some(({ value }) => value !== null)).toBe(true);
    const { errors } = await verifyLedgerIntegrity(at.project, { trust: workspaceSelfTrust(at.project) });
    expect(errors).toEqual([expect.stringMatching(reason)]);
  });

  test("other question commands try the current monitor first, even after rotation", async () => {
    const ledger = openLedger(at.project);
    try {
      ledger.startSession({ sessionId: "many", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
      ledger.appendEvidenceBatch(Array.from({ length: 300 }, () => ({
        sessionId: "many", runtime: "unknown" as const, eventType: "stdout" as const, payload: "one", inline: true
      })), { autoLink: false });
      ledger.sealSession("many");
    } finally { ledger.close(); }
    const current = monitor.getPublicKeyPem(at.project, "monitor");
    vi.spyOn(monitor, "getPublicKeyHistory").mockReturnValue(["earlier", current]);
    const started = vi.spyOn(policy, "verifyAhead").mockReturnValue(null);
    for (const command of ["review", "eval suite run", "eval suite calibrate", "native-schedule run-due", "assurance run", "assurance pilot"]) {
      started.mockClear();
      await ahead.signaturesFor(command, at.project);
      expect(started.mock.calls[0]?.[1]).toBe(current);
      expect(started.mock.calls.at(-1)?.[1]).toBe("earlier");
    }
  });

  test("the first turn of chat and a direct run cover sixty thousand rows", async () => {
    const ledger = openLedger(at.project);
    try {
      // Only count work submitted. These repeated inputs are never admitted as real evidence.
      ledger.db.exec(`WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < 60000)
        INSERT INTO evidence_events (id, ts, session_id, runtime, event_type, payload_sha256, meta_json, prev_event_hash, event_hash, writer_sig)
        SELECT 'r' || n, n, 'test', 'unknown', 'stdout', '', '{}', '', printf('%064x', n), 'fixture' FROM rows`);
    } finally { ledger.close(); }
    const started = vi.spyOn(policy, "verifyAhead").mockReturnValue(null);
    await ahead.signaturesFor("help", at.project);
    expect(started).not.toHaveBeenCalled();
    await ahead.signaturesFor("agent-loop run", at.project);
    expect(started.mock.calls.length).toBeGreaterThanOrEqual(60_000);
    expect(started.mock.calls.some(([message]) => Buffer.from(message).equals(Buffer.from("1".padStart(64, "0"), "hex")))).toBe(true);
  });
});

describe("amc ask", () => {
  const here = askFolder();

  test("signature work starts while the folder opens", async () => {
    const started = vi.spyOn(ahead, "beginSignatureChecks"), opening = vi.spyOn(kept, "openKeptFolder");
    const answer = await here.ask("Hello");
    expect(answer.code, answer.errors).toBe(0);
    expect(started).toHaveBeenCalledBefore(opening);
  });
});
