import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { verifyDsse } from "../src/attest/dsse.js";
import { evidenceProducer, readerTrustFor } from "../src/claims/evidenceProvenance.js";
import { getSigningPublicKeyPem } from "../src/crypto/keys.js";
import { diagnosticEvidenceWindow } from "../src/diagnostic/evidenceWindow.js";
import { runNeutralImport } from "../src/importers/neutralImporter.js";
import { openLedger } from "../src/ledger/ledger.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const fixture = resolve("tests/fixtures/livekit/notice-desk.json");
const sample = JSON.parse(readFileSync(fixture, "utf8"));
const message = "FictionalSpeakerLimeInPrivateRoom";
const restricted = /FictionalSpeakerLimeInPrivateRoom|Oak desk|according to this draft|mock-job|desk-small|speech-1|reader-2/;

test("the standard importer cannot retain a voice report as an ordinary log or config", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-voice-source-"));
  const inputPath = join(root, "events.json");
  writeFileSync(inputPath, JSON.stringify(sample));
  const { plan } = runNeutralImport({ workspace: root, inputPath, mode: "dry-run" });
  expect(plan.candidateCount).toBe(0);
  expect(plan.unsupported[0]?.reason).toContain("--livekit");
});

test("a voice report stays private in batches and nested event files", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-voice-batch-"));
  for (const [name, value] of [
    ["events.json", JSON.stringify([sample])],
    ["events.jsonl", JSON.stringify({ type: "example" }) + "\n" + JSON.stringify(sample)],
    ["config.json", JSON.stringify({ events: [{ report: sample }] })]
  ] as const) {
    const inputPath = join(root, name);
    writeFileSync(inputPath, value);
    const { plan } = runNeutralImport({ workspace: root, inputPath, mode: "dry-run" });
    expect(plan.candidateCount, name).toBe(0);
    expect(plan.unsupported[0]?.reason).toContain("--livekit");
  }
});

test("LiveKit import signs only a voice summary and message origins, never transcripts, audio locations or original bytes", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-voice-test-"));
  const workspace = join(root, "workspace");
  const path = join(root, "report.json");
  const report = structuredClone(sample);
  report.events[0].speaker_id = message;
  report.audio_recording_path = "file:///" + message;
  report.chat_history.items[0].content = [message];
  report.events[1].transcript = message;
  report.usage.push({ type: "stt_usage", model: message, provider: "example" });
  report.deliverySignatureVerified = true;
  report.voiceScore = 100;
  const original = JSON.stringify(report);
  writeFileSync(path, original, { mode: 0o600 });
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "invented-local-voice-test-only");
  vi.stubEnv("AMC_NO_SIGN", "0");
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const monitor = pinWorkspaceMonitor(workspace);
    const cli = async (...args: string[]) => {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [resolve("dist/amc.js"), ...args,"--json"],
        { cwd: workspace, timeout: 120_000, env: { ...process.env, AMC_CLAIM_LABELS_STRICT: "1", NO_COLOR: "1" } });
      expect(stdout + stderr).not.toMatch(restricted);
      return JSON.parse(stdout);
    };
    const entries = () => {
      const ledger = openLedger(workspace, { readonly: true });
      try { return ledger.getAllEvents().filter(r => r.session_id.startsWith("voice-livekit-v1-")); }
      finally { ledger.close(); }
    };
    const args = ["import", path, "--livekit"];
    const review = await cli(...args, "--dry-run");
    expect(entries()).toHaveLength(0);
    expect(review).toMatchObject({ applied: false, channel: "voice", sourceDigest: sha256Hex(original), retention: "hash-only",
      deliverySignatureVerified: false, score: null, tier: "SELF_REPORTED", modelIds: expect.arrayContaining([
        { kind: "stt", modelSha256: sha256Hex("speech-1"), providerSha256: sha256Hex("example") },
        { kind: "llm", modelSha256: sha256Hex("desk-small"), providerSha256: sha256Hex("example") }
      ]) });
    await expect(cli(...args, "--keep-text")).rejects.toThrow(/hash-only/i);
    const run = () => cli(...args, "--expected-digest", review.reviewDigest);
    writeFileSync(path, original + "\n");
    await expect(run()).rejects.toThrow(/changed/i);
    expect(entries()).toHaveLength(0);
    writeFileSync(path, original);
    const barrier = (sql: string) => {
      const ledger = openLedger(workspace);
      try { ledger.db.exec(sql); } finally { ledger.close(); }
    };
    barrier(`CREATE TRIGGER fail_sealing BEFORE UPDATE OF session_seal_sig ON sessions
      WHEN NEW.session_id LIKE 'voice-livekit-v1-%'
      BEGIN SELECT RAISE(ABORT, 'unable to seal voice rows'); END`);
    try {
      await expect(run()).rejects.toThrow(/unable to seal voice rows/i);
      expect(entries()).toHaveLength(0);
    } finally { barrier("DROP TRIGGER fail_sealing"); }
    const result = await run();
    expect(result).toMatchObject({ applied: true, monitor, score: null, turns: 2, finalTranscripts: 1 });
    expect(entries()).toHaveLength(3);
    const view = await cli("eval", "channel", result.runId, "--channel", "voice");
    expect(view).toMatchObject({ channel: "voice", status: "unscored", score: null, turns: 2, deliverySignatureVerified: false });
    expect(await cli("eval", "channel", result.runId, "--channel", "text")).toMatchObject({ status: "wrong-channel", score: null });
    expect(await run()).toMatchObject({ applied: false, runId: result.runId });
    expect(entries()).toHaveLength(3);
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const key = getSigningPublicKeyPem(workspace, "artifact-seal");
      const proof = verifyDsse(result.proof.envelope, "application/vnd.amc.voice-livekit.v1+json", new Map([[sha256Hex(key),key]]));
      if (!proof.ok) throw new Error("Voice summary did not verify.");
      expect(proof.payload.toString("utf8")).not.toMatch(restricted);
      expect(JSON.parse(proof.payload.toString("utf8"))).toMatchObject({ sourceDigest: review.sourceDigest,
        origins: [{ role: "user", origin: "vendor-transcript", recognizer: "text-match" },
          { role: "assistant", origin: "vendor-transcript", recognizer: "not-input" }] });
      for (const row of entries()) {
        expect(JSON.parse(row.meta_json)).toMatchObject({ channel: "voice", trustTier: "SELF_REPORTED" });
        const payload = readEventPayload(workspace, row);
        if (payload.status !== "ok") throw new Error("Voice row unreadable.");
        expect(payload.bytes.toString("utf8") + row.meta_json).not.toMatch(restricted);
        expect(evidenceProducer(row)).toBe("import");
        expect(row.writer_sig).toBeTruthy();
      }
      const observed = diagnosticEvidenceWindow({ ledger, workspace, agentId: "default", reader: readerTrustFor(workspace),
        startTs: 0, endTs: Date.now(), signedEvidence: null, unsignedStore: false });
      expect(observed.events.some(r => r.meta.channel === "voice")).toBe(false);
    } finally { ledger.close(); }
    expect(readFileSync(path, "utf8")).toBe(original);
    const alias = join(root,"redirect.json");
    symlinkSync(path, alias);
    await expect(cli("import",alias,"--livekit")).rejects.toThrow(/regular/i);
  } finally { vi.unstubAllEnvs(); }
}, 360_000);
