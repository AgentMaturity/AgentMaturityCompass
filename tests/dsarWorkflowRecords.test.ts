import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { listChats } from "../src/session/chatRows.js";
import { sha256Hex } from "../src/utils/hash.js";
import { appendDsarWorkflowStep, readDsarWorkflowSteps } from "../src/vault/dsarWorkflowRecords.js";

let workspace: string;
const opened = { action: "open", type: "rectification-note", identifiers: ["a".repeat(64)] } as const;
const searched = { action: "search", hits: [], complete: true, omissions: [] } as const;
const closed = { action: "close", outcome: "rectification-note", manualAction: [], outside: [] } as const;

beforeEach(() => {
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  workspace = mkdtempSync(join(tmpdir(), "amc-dsar-records-"));
  ensureSigningKeys(workspace);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function listSessions() {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.db.prepare("SELECT session_id, ended_ts, session_final_event_hash FROM sessions ORDER BY started_ts, rowid").all() as {
      session_id: string; ended_ts: number | null; session_final_event_hash: string | null;
    }[];
  } finally { ledger.close(); }
}

const openBody = () => ({ ...opened, identifiers: [...opened.identifiers] });
const searchBody = () => ({ ...searched, hits: [], omissions: [] });
const closeBody = () => ({ ...closed, manualAction: [], outside: [] });

test("seals every signed request step and leaves those sessions out of the default listing", () => {
  const id = randomUUID();
  appendDsarWorkflowStep(workspace, id, [], openBody());
  const first = readDsarWorkflowSteps(workspace, id);
  appendDsarWorkflowStep(workspace, id, first, searchBody());
  expect(listSessions().map(row => row.session_id)).toEqual([`dsar-${id}-1`, `dsar-${id}-2`]);
  clearAgentMarkersForTest();
  expect(listChats(workspace, "default").rows).toEqual([]);
  const prior = readDsarWorkflowSteps(workspace, id);
  appendDsarWorkflowStep(workspace, id, prior, closeBody());
  const all = readDsarWorkflowSteps(workspace, id);
  expect(all.map(step => step.body.action)).toEqual(["open", "search", "close"]);
  expect(listSessions()).toEqual(all.map((step, index) => ({
    session_id: `dsar-${id}-${index + 1}`, ended_ts: expect.any(Number), session_final_event_hash: step.eventHash
  })));
});

test("continues a request with an existing sealed step", () => {
  const id = randomUUID(), binaryPath = "amc-dsar-workflow";
  const ledger = openLedger(workspace);
  try {
    const sessionId = `dsar-${id}-1`;
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath, binarySha256: sha256Hex(binaryPath) });
    ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit",
      meta: { auditType: "DSAR_WORKFLOW", source: "ops", trustTier: "OBSERVED", subjectId: id, dsarVersion: 1,
        previous: null, dsarStep: openBody() } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const initial = readDsarWorkflowSteps(workspace, id);
  expect(initial.map(step => step.body)).toEqual([openBody()]);
  appendDsarWorkflowStep(workspace, id, initial, searchBody());
  const continued = readDsarWorkflowSteps(workspace, id);
  expect(continued[0]).toEqual(initial[0]);
  expect(continued[1]?.body).toEqual(searchBody());
  expect(listSessions()).toEqual([
    { session_id: `dsar-${id}-1`, ended_ts: expect.any(Number), session_final_event_hash: initial[0]!.eventHash },
    { session_id: `dsar-${id}-2`, ended_ts: expect.any(Number), session_final_event_hash: continued[1]!.eventHash }
  ]);
});

test("records both receipt IDs for every hit at the erasure search limit", () => {
  const id = randomUUID();
  appendDsarWorkflowStep(workspace, id, [], { ...openBody(), type: "erasure" });
  const prior = readDsarWorkflowSteps(workspace, id);
  const entries = Array.from({ length: 200 }, () => ({ eventId: randomUUID(), field: "spill" as const,
    status: "removed" as const, reason: "local-spill-removed" as const }));
  const auditEventIds = Array.from({ length: 400 }, () => randomUUID());
  const erasure = { action: "erasure" as const, entries, auditEventIds };
  appendDsarWorkflowStep(workspace, id, prior, erasure);
  expect(readDsarWorkflowSteps(workspace, id).at(-1)?.body).toEqual(erasure);
});

test("a pending DSAR remains verifiable after the ordinary legacy liveness window", () => {
  const id = randomUUID();
  appendDsarWorkflowStep(workspace, id, [], openBody());
  const verified = verifyLedgerIntegrity(workspace, { now: Date.now() + 60 * 60_000 });
  expect(verified.chain.errors.filter(error => error.includes(id))).toEqual([]);
});

test("request cards put open requests first and show only the next step and identifier count", async () => {
  const { listSubjectRequests } = await import("../src/vault/dsarRequestList.js");
  const id = randomUUID(), other = randomUUID();
  appendDsarWorkflowStep(workspace, id, [], { ...openBody(), type: "access", identifiers: ["a".repeat(64), "b".repeat(64)] });
  expect(listSubjectRequests(workspace)).toMatchObject([{ id, next: "amc vault dsar search " + id + " --identifiers 2" }]);
  appendDsarWorkflowStep(workspace, id, readDsarWorkflowSteps(workspace, id), searchBody());
  expect(listSubjectRequests(workspace)[0]?.next).toBe("amc vault dsar review " + id);
  appendDsarWorkflowStep(workspace, id, readDsarWorkflowSteps(workspace, id), { action: "review", reviewSha256: "c".repeat(64), exclusions: [] });
  appendDsarWorkflowStep(workspace, other, [], openBody());
  appendDsarWorkflowStep(workspace, other, readDsarWorkflowSteps(workspace, other), closeBody());
  const cards = listSubjectRequests(workspace);
  expect(cards).toMatchObject([{ id, done: false, next: "amc vault dsar export " + id + " --identifiers 2" }, { id: other, done: true, next: null }]);
  expect(JSON.stringify(cards)).not.toContain("a".repeat(64));
});
