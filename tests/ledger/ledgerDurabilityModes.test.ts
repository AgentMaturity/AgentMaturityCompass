import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { openLedgerConnection, withReadOnlyLedgerSnapshot } from "../../src/ledger/ledgerConnection.js";
import { ledgerFullFsync, ledgerSynchronousMode } from "../../src/ledger/ledgerDurability.js";
import { buildAgentTimelineData, evidenceEventToSignalPoint } from "../../src/observability/timeline.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";

const LOADED_MS = 120_000;
afterEach(() => { vi.restoreAllMocks(); cleanupGovernanceFixtures(); vi.unstubAllEnvs(); });

test("SQLite accepts only known sync settings and falls back to FULL", () => {
  for (const [input, expected] of [["off", "OFF"], [" Normal ", "NORMAL"], ["full", "FULL"], ["EXTRA", "EXTRA"],
    ["unknown", "FULL"], [undefined, "FULL"]] as const) {
    vi.stubEnv("AMC_LEDGER_SQLITE_SYNCHRONOUS", input);
    expect(ledgerSynchronousMode()).toBe(expected);
  }
});

test("a signed writer uses the explicit fsync choice and the platform default respects power-loss settings", () => {
  const { workspace } = governanceFixture();
  const dir = join(workspace, "settings");
  mkdirSync(join(dir, ".amc"), { recursive: true });
  const config = join(dir, ".amc", "amc.config.yaml");
  vi.stubEnv("AMC_LEDGER_FULLFSYNC", undefined);
  expect(ledgerFullFsync(dir)).toBe(process.platform === "darwin");
  // Only the setting lookup sees a different host. SQLite always opens on the real host below.
  for (const platform of ["linux", "darwin"]) {
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    try {
      expect(ledgerFullFsync(dir)).toBe(platform === "darwin");
      for (const yaml of ["invalid: [", "", "security: {}", "security: {durability: normal}"]) {
        writeFileSync(config, yaml);
        expect(ledgerFullFsync(dir)).toBe(platform === "darwin");
      }
      writeFileSync(config, "security: {durability: power-loss}");
      expect(ledgerFullFsync(dir)).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  }
  vi.stubEnv("AMC_LEDGER_SQLITE_SYNCHRONOUS", "extra");
  for (const value of ["0", "false", "true", "1"]) {
    vi.stubEnv("AMC_LEDGER_FULLFSYNC", value);
    const enabled = value === "1" || value === "true";
    expect(ledgerFullFsync(dir)).toBe(enabled);
    const { db, lease } = openLedgerConnection(workspace, { existingOnly: true, unsignedSignatures: false });
    try {
      expect(lease).toBeNull();
      expect(db.pragma("fullfsync", { simple: true })).toBe(Number(enabled));
      expect(db.pragma("synchronous", { simple: true })).toBe(3);
    } finally { db.close(); }
  }
}, LOADED_MS);

test("a snapshot never falls back to live data or accepts writes, even from an existing-only caller", () => {
  const { workspace } = governanceFixture();
  const existing = { existingOnly: true, unsignedSignatures: false };
  const snapshot = join(workspace, "snapshot.sqlite");
  const db = openLedgerConnection(workspace, existing).db;
  try { db.prepare("VACUUM INTO ?").run(snapshot); } finally { db.close(); }
  const read = () => openLedgerConnection(workspace, { readonly: true, unsignedSignatures: false });
  withReadOnlyLedgerSnapshot(workspace, null, () => expect(read).toThrow("only reads"));
  withReadOnlyLedgerSnapshot(workspace, snapshot, () => {
    expect(() => openLedgerConnection(workspace, existing)).toThrow("only reads");
    expect(() => openLedgerConnection(workspace, { ...existing, readonly: true })).toThrow("existing signed ledger");
    const copy = read();
    try {
      expect(copy.db.name).toBe(snapshot);
      expect(copy.db.readonly).toBe(true);
    } finally { copy.db.close(); }
  });
  const live = read();
  try { expect(live.db.name).toBe(join(workspace, ".amc", "evidence.sqlite")); } finally { live.db.close(); }
  expect(() => openLedgerConnection(workspace, { ...existing, unsignedSignatures: true })).toThrow("existing signed ledger");
  expect(() => openLedgerConnection(join(workspace, "absent"), existing)).toThrow("This folder has no record");
  const damaged = join(workspace, "damaged");
  mkdirSync(join(damaged, ".amc"), { recursive: true });
  writeFileSync(join(damaged, ".amc", "evidence.sqlite"), "this is not a SQLite file");
  expect(() => openLedgerConnection(damaged, existing)).toThrow(/database/i);
}, LOADED_MS);

test("a protected ledger opens for signed evidence and refuses an unsigned writer", () => {
  const { workspace } = governanceFixture();
  const open = (unsignedSignatures: boolean) => openLedgerConnection(workspace, { unsignedSignatures });
  const config = loadOpsPolicy(workspace);
  config.opsPolicy.encryption.protectedLedger = true;
  writeFileSync(opsPolicyPath(workspace), YAML.stringify(config));
  signOpsPolicy(workspace);
  expect(() => open(true)).toThrow("protected ledger requires signed evidence");
  const { db, lease } = open(false);
  try { expect(db.readonly).toBe(false); } finally { lease!.release(); }
}, LOADED_MS);

test("the timeline sorts reports by time, skips damaged reports and links only visible evidence once", () => {
  const { workspace, ledger, sessionId } = governanceFixture();
  const agentId = "desk";
  const timeline = (limits = {}) => buildAgentTimelineData({ workspace, agentId, ...limits });
  // The evidence read stops after 100 ms. Hold its clock, so that a slow machine reads the same rows.
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  expect(timeline().summary).toMatchObject({ runCount: 0, startTs: null, endTs: null });
  const append = (eventType: "stderr" | "review" | "stdout", meta: Record<string, string>) =>
    ledger.appendEvidence({ sessionId, runtime: "unknown", eventType, inline: true, payload: "desk", payloadExt: "txt", meta });
  const first = append("stderr", { agent_id: "desk", question_id: "q1" });
  const hidden = append("stdout", { agentId: "other" });
  const last = append("review", { agentId, severity: " low ", dimension_id: "notes" });
  const row = ledger.getAllEvents().find(event => event.id === last)!;
  expect(evidenceEventToSignalPoint({ ...row, meta_json: "{" }).trustTier).toBe("SELF_REPORTED");
  for (const trustTier of ["OBSERVED", "ATTESTED", "OBSERVED_HARDENED", "SELF_REPORTED"]) {
    expect(evidenceEventToSignalPoint({ ...row, meta_json: JSON.stringify({ trustTier }) }).trustTier).toBe(trustTier);
  }
  const { runsDir } = getAgentPaths(workspace, agentId);
  mkdirSync(runsDir, { recursive: true });
  const save = (name: string, report: unknown) => writeFileSync(join(runsDir, name + ".json"), JSON.stringify(report));
  writeFileSync(join(runsDir, "truncated.json"), "{");
  save("invalid", null);
  save("missing", { runId: "no-time" });
  save("old", { ts: 1, questionScores: [{ finalLevel: 1 }] });
  save("z", { ts: 2, questionScores: [null, { finalLevel: 2 }] });
  save("a", { runId: "latest", ts: 3, integrityIndex: 0.87654, trustLabel: "observed",
    questionScores: [{ finalLevel: 3, evidenceEventIds: [first, last, first, hidden, "", 7] }] });
  expect(timeline().summary.runCount).toBe(3);
  const view = timeline({ maxRuns: 2 });
  expect(view.scoreSeries).toMatchObject([
    { runId: "z", trustLabel: "UNKNOWN", scorePercent: 40, deltaPercent: null },
    { runId: "latest", integrityIndex: 0.8765, scorePercent: 60, deltaPercent: 20, linkedEvidenceEventIds: [first, last] }
  ]);
  expect(view.evidenceSeries).toMatchObject([{ eventId: first, severity: "HIGH", questionId: "q1" },
    { eventId: last, severity: "LOW", dimension: "notes" }]);
  const limited = timeline({ maxEvidenceEvents: 1 });
  expect(limited.complete).toBe(false);
  expect(limited.scoreSeries.at(-1)?.linkedEvidenceEventIds).toEqual([last]);
  let elapsed = 0;
  clock.mockImplementation(() => elapsed += 100);
  const late = timeline();
  expect(late).toMatchObject({ complete: false, evidenceSeries: [], summary: { runCount: 3, evidenceCount: 0 } });
}, LOADED_MS);
