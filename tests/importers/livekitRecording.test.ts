/// <reference types="node" />
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { importLiveKit, readVoiceResult } from "../../src/importers/livekitImport.js";
import { containsLiveKitReport, readLiveKit } from "../../src/importers/livekitReport.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "../helpers/checkpointWorkspace.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const fixture = resolve("tests/fixtures/livekit/notice-desk.json");
const raw = readFileSync(fixture);
const source = JSON.parse(raw.toString());
const roots: string[] = [];
const folder = (prefix: string) => { const path = mkdtempSync(join(tmpdir(), prefix)); roots.push(path); return path; };
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("preview records nothing and only the reviewed agent can import the same report once", () => {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  try {
    pinWorkspaceMonitor(workspace);
    const trust = workspaceKeyTrust(workspace);
    const read = (id: string) => readVoiceResult(workspace, trust, id);
    expect(() => read("missing")).toThrow("Use the ID");
    const { reviewDigest } = importLiveKit(workspace, trust, fixture, { agentId: "default", preview: true });
    expect(() => read(reviewDigest)).toThrow("No sealed voice result");
    const apply = (agentId: string) => importLiveKit(workspace, trust, fixture, { agentId, preview: false, expectedDigest: reviewDigest });
    expect(() => apply("other")).toThrow("The voice report or agent changed.");
    expect(apply("default").applied).toBe(true);
    const saved = read(reviewDigest);
    expect(saved).toMatchObject({ runId: reviewDigest, tier: "SELF_REPORTED", score: null, deliverySignatureVerified: false,
      sourceDigest: sha256Hex(raw), retention: "hash-only", turns: 2, finalTranscripts: 1 });
    expect(saved.modelIds).toContainEqual({ kind: "llm", modelSha256: sha256Hex("desk-small"), providerSha256: sha256Hex("example") });
    expect(JSON.stringify(saved)).not.toMatch(/Oak desk|mock-room|desk-small|Tuesday/);
    expect(apply("default")).toMatchObject({ applied: false, eventId: saved.eventId });
  } finally { lockVault(workspace); }
}, LOADED_MS);

test("a final transcript can support only one identical turn and non-message items preserve source indexes", () => {
  const file = join(folder("voice-"), "session.json");
  const [user, assistant] = source.chat_history.items;
  writeFileSync(file, JSON.stringify({ ...source, usage: null,
    chat_history: { items: [user, { type: "function_call" }, user, assistant] } }));
  expect(readLiveKit(file, "default")).toMatchObject({ turns: 3, modelIds: [], origins: [
    { index: 0, recognizer: "text-match" }, { index: 2, recognizer: "no-exact-match" },
    { index: 3, recognizer: "not-input" }
  ] });
  expect(() => readLiveKit(file, "Bad ID")).toThrow("Choose an agent ID.");
  symlinkSync(file, file + ".link");
  for (const path of [file + ".missing", file + ".link", dirname(file)]) {
    expect(() => readLiveKit(path, "default")).toThrow("Choose a regular LiveKit JSON file");
  }
  for (const change of [{ events: [] }, { sdk_version: "2.0.0" }, { chat_history: { items: [assistant] } }]) {
    writeFileSync(file, JSON.stringify({ ...source, ...change }));
    expect(() => readLiveKit(file, "default")).toThrow("Use a LiveKit Agents 1.x session report");
  }
});

test("generic retention recognizes nested recordings and terminates on circular aliases", () => {
  const batch: unknown[] = [null, 1, { job_id: "batch" }];
  batch.push(batch);
  expect(containsLiveKitReport(batch)).toBe(false);
  batch.unshift({ job_id: "test", room_id: "room", audio_recording_path: null });
  expect(containsLiveKitReport(batch)).toBe(true);
  expect(containsLiveKitReport({ events: [source] })).toBe(true);
});
