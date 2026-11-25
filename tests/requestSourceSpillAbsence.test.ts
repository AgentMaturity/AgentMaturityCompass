import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { readNominatedRequestSpills, resolveRequestSources } from "../src/llm/request/requestSources.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { sessionPayloadCap } from "../src/session/sessionPayloadCap.js";
import { SessionService } from "../src/session/sessionService.js";
import * as spillEncryption from "../src/session/spill/spillEncryption.js";
import * as spillStore from "../src/session/spill/spillStore.js";
import { resolveSpillPath } from "../src/session/spill/spillStore.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

let workspace: string;
let writer: SessionService | undefined;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-request-absence-"));
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  writer?.disposeWithoutClosing();
  writer = undefined;
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function fixture(backend: "sqlite" | "jsonl") {
  writer = new SessionService(workspace, openSessionEventStore(workspace, backend));
  writer.open({ agentId: "default", harnessVersion: "absence-fixture", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  const systemPrompt = writer.recordSystemPrompt("Fixture prompt.");
  writer.startTurn({ trigger: "user" }); writer.startStep();
  const text = Buffer.alloc(sessionPayloadCap(workspace) + 1, "a");
  const carrierRef = writer.recordUserAttachment({ filename: "retained.txt", content: text, mimeType: "text/plain", kind: "text" });
  const following = writer.recordUserMessage("A separate message after the attachment.");
  const events = writer.readEvents();
  const carrier = events.find(row => row.id === carrierRef.eventId)!;
  const commitment = events.find(row => row.event_type === "tool/spill-commitment")!;
  const ref = extractSpillRef(carrier.meta_json)!;
  const path = resolveSpillPath(workspace, ref.locator!)!;
  const ordinaryPath = join(workspace, events.find(row => row.id === following.eventId)!.payload_path!);
  const input = { workspace, events, model: "fixture", params: {}, systemPromptEventId: systemPrompt.eventId,
    toolSchemaEventId: null, toolSchemaSha256: null, projectionCutoffEventId: following.eventId, inspectMissingSpills: true };
  const absent = { objectAbsent: true, sessionId: carrier.session_id, carrierEventId: carrier.id, carrierEventHash: carrier.event_hash,
    commitmentEventId: commitment.id, commitmentEventHash: commitment.event_hash, referenceSha256: sha256Hex(canonicalize(ref)) };
  return { input, absent, path, ordinaryPath, text };
}

test.each(["sqlite", "jsonl"] as const)("reports only actual absence with the exact authenticated %s spill binding", backend => {
  const { input, absent, path, text } = fixture(backend);
  const present = resolveRequestSources(input);
  expect(present.failure).toBeNull();
  expect(present.request?.messages[0]?.parts[0]).toEqual({ kind: "text", text: text.toString("utf8") });
  const ciphertext = readFileSync(path);
  const tampered = Buffer.from(ciphertext);
  tampered[tampered.length - 1] ^= 1;
  writeFileSync(path, tampered);
  const invalid = resolveRequestSources(input);
  expect(invalid.failure?.kind).toBe("evidence-inconsistent");
  expect(invalid.failure?.missingSpills).toBeUndefined();
  rmSync(path);
  const missing = resolveRequestSources(input);
  expect(missing).toMatchObject({ request: null, failure: { kind: "payload-missing", missingSpills: [absent] } });
  expect(missing.sourceEventIds).toEqual(present.sourceEventIds);
  expect(missing.projectionDigest).toBe(present.projectionDigest);
  expect(resolveRequestSources({ ...input, inspectMissingSpills: false }).failure)
    .toEqual({ kind: "payload-missing", detail: missing.failure?.detail });
});

test("does not add absence evidence if another source fails after the absent spill", () => {
  const { input, path, ordinaryPath } = fixture("sqlite");
  rmSync(path);
  const first = resolveRequestSources(input).failure?.detail;
  rmSync(ordinaryPath);
  expect(resolveRequestSources(input).failure).toEqual({ kind: "payload-missing", detail: first });
});

test("does not attribute absence to an unauthenticated spill commitment", () => {
  const { input, path, absent } = fixture("sqlite");
  rmSync(path);
  const events = input.events.map(row => row.id === absent.commitmentEventId ? { ...row, writer_sig: "invalid" } : row);
  const resolution = resolveRequestSources({ ...input, events });
  expect(resolution.failure?.kind).toBe("payload-missing");
  expect(resolution.failure?.missingSpills).toBeUndefined();
});

test("keeps a present spill whose key is unavailable in the ordinary missing category", () => {
  const { input } = fixture("sqlite");
  const decrypt = vi.spyOn(spillEncryption, "decryptSpillBytes").mockImplementationOnce(() => {
    throw new spillEncryption.SpillKeyUnavailableError("fixture spill key unavailable");
  });
  try {
    const resolution = resolveRequestSources(input);
    expect(decrypt).toHaveBeenCalledOnce();
    expect(resolution.failure?.kind).toBe("payload-missing");
    expect(resolution.failure?.missingSpills).toBeUndefined();
  } finally {
    decrypt.mockRestore();
  }
});

test("reads only nominated signed spill bindings without opening the object", () => {
  const { input, absent } = fixture("sqlite");
  const { objectAbsent: _objectAbsent, ...binding } = absent;
  const fingerprint = sha256Hex(getPublicKeyPem(input.workspace, "monitor"));
  const read = vi.spyOn(spillStore, "readSpilled");
  const inspect = vi.spyOn(spillStore, "inspectSpillObject");
  try {
    expect(readNominatedRequestSpills(input.workspace, input.events, new Set())).toEqual([]);
    expect(readNominatedRequestSpills(input.workspace, input.events, new Set([binding.commitmentEventId]))).toEqual([]);
    expect(readNominatedRequestSpills(input.workspace, input.events, new Set([binding.carrierEventId]), fingerprint)).toEqual([binding]);
    expect(read).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    inspect.mockRestore();
  }
});

test("rejects an unauthenticated or later commitment when reading a nominated spill", () => {
  const { input, absent } = fixture("jsonl");
  const nominated = new Set([absent.carrierEventId]);
  const commitment = input.events.find(row => row.id === absent.commitmentEventId)!;
  const withoutCommitment = input.events.filter(row => row.id !== commitment.id);
  expect(readNominatedRequestSpills(input.workspace, [...withoutCommitment, commitment], nominated)).toEqual([]);
  for (const id of [absent.carrierEventId, absent.commitmentEventId]) {
    const forged = input.events.map(row => row.id === id ? { ...row, writer_sig: "invalid" } : row);
    expect(readNominatedRequestSpills(input.workspace, forged, nominated)).toEqual([]);
  }
  expect(readNominatedRequestSpills(input.workspace, input.events, nominated, "f".repeat(64))).toEqual([]);
});

test("checks a supplied monitor pin before attaching missing-object evidence", () => {
  const { input, path } = fixture("sqlite");
  rmSync(path);
  const fingerprint = sha256Hex(getPublicKeyPem(input.workspace, "monitor"));
  expect(resolveRequestSources({ ...input, expectedMonitorFingerprint: fingerprint }).failure?.missingSpills).toHaveLength(1);
  expect(resolveRequestSources({ ...input, expectedMonitorFingerprint: "f".repeat(64) }).failure?.missingSpills).toBeUndefined();
});
