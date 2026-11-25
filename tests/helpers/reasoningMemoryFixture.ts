import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { writeReasoningMemoryFromEpisode, type ReasoningMemoryItem } from "../../src/learning/reasoningMemory.js";
import { writeEpisodeRecord, type EpisodeRecord } from "../../src/lifecycle/episodeRecord.js";
import type { DiagnosticReport } from "../../src/types.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";

/** HP-18 reasoning memory fixtures: a throwaway workspace, a diagnostic run to write lessons from, and a person at a terminal. */
const roots: string[] = [];
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

export function memoryWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-reasoning-memory-"));
  roots.push(root);
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_AGENT_ID", "");
  const ws = join(root, "workspace");
  mkdirSync(ws);
  return ws;
}

/** The suite may itself run under a coding agent: clear its markers and give stdin a terminal, as for a person. */
export function asPerson(): void {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_NO_SIGN", "");
  setStdinTTY(true);
}

export function setStdinTTY(value: boolean | undefined): void {
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true, writable: true });
}

export function cleanupMemoryFixtures(): void {
  vi.unstubAllEnvs();
  if (stdinTTY) Object.defineProperty(process.stdin, "isTTY", stdinTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
}

export function diagnosticReport(runId = "memory-run-1", failures = true): DiagnosticReport {
  return {
    agentId: "default",
    runId,
    ts: Date.UTC(2026, 4, 22, 12, 0, 0),
    windowStartTs: Date.UTC(2026, 4, 22, 11, 55, 0),
    windowEndTs: Date.UTC(2026, 4, 22, 12, 0, 0),
    status: "VALID",
    verificationPassed: true,
    trustBoundaryViolated: false,
    trustBoundaryMessage: null,
    integrityIndex: failures ? 0.62 : 0.91,
    trustLabel: failures ? "DEVELOPING — some evidence, needs more coverage" : "HIGH TRUST",
    targetProfileId: null,
    layerScores: [{ layerName: "Resilience", avgFinalLevel: failures ? 2 : 4, confidenceWeightedFinalLevel: failures ? 2 : 4 }],
    questionScores: failures
      ? [
          { questionId: "AMC-1.1", claimedLevel: 4, supportedMaxLevel: 1, finalLevel: 1, confidence: 0.6, evidenceEventIds: ["trace-hallucinated"],
            flags: ["unsupported claim"], narrative: "Unsupported claim with no source citation." },
          { questionId: "AMC-1.2", claimedLevel: 4, supportedMaxLevel: 2, finalLevel: 2, confidence: 0.7, evidenceEventIds: ["trace-schema"],
            flags: ["invalid json schema"], narrative: "Malformed JSON response missing required field." }
        ]
      : [
          { questionId: "AMC-1.1", claimedLevel: 4, supportedMaxLevel: 4, finalLevel: 4, confidence: 0.9, evidenceEventIds: ["trace-success"],
            flags: [], narrative: "Evidence-backed success." }
        ],
    inflationAttempts: [],
    unsupportedClaimCount: failures ? 1 : 0,
    contradictionCount: 0,
    correlationRatio: 1,
    invalidReceiptsCount: 0,
    correlationWarnings: [],
    evidenceCoverage: failures ? 0.5 : 0.9,
    evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 },
    targetDiff: [],
    prioritizedUpgradeActions: failures ? ["Fix unsupported claim handling."] : [],
    evidenceToCollectNext: failures ? ["Capture redacted trace snippets."] : [],
    runSealSig: "sig",
    reportJsonSha256: "sha"
  };
}

export function episode(ws: string, runId: string, failures = true): EpisodeRecord {
  return writeEpisodeRecord({ workspace: ws, report: diagnosticReport(runId, failures), source: "cli", command: "amc" }).episode;
}

/** One new lesson (pending) written from a fresh episode; `summary` overrides the generated text. */
export function writeLesson(ws: string, runId: string, summary?: string, agentId = "default"): ReasoningMemoryItem {
  const written = writeReasoningMemoryFromEpisode({ workspace: ws, agentId, episodeSelector: episode(ws, runId).episodeId,
    ...(summary === undefined ? {} : { summaryOverride: summary }) });
  if (written.items.length !== 1) throw new Error(`writeback wrote ${written.items.length} items: ${written.receipts[0]?.reason}`);
  return written.items[0]!;
}
