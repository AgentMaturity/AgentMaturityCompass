/// <reference types="node" />
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { prepareRequest, deriveSessionRequests } from "../src/llm/index.js";
import { ON_DEVICE_MODEL } from "../src/llm/studioProviders.js";
import { readNativeTaskProjection } from "../src/studio/nativeTaskProjection.js";

test("the signed count includes omitted sources and verification detects both removal and a forged count", () => {
  const workspace = mkdtempSync(join(tmpdir(), "device-count-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "composition", policyDigest: "policy" });
  const sessionId = session.sessionId;
  const systemPromptEventId = session.recordSystemPrompt("Answer briefly.").eventId;
  const users = [];
  for (const text of ["a".repeat(9000), "b".repeat(6000)]) {
    session.startTurn({ trigger: "user" }); session.startStep();
    users.push(session.recordUserMessage(text).eventId);
    prepareRequest(session, { model: ON_DEVICE_MODEL, providerId: "ondevice", encoderId: "ondevice-chat",
      encoderVersion: 1, systemPromptEventId, params: { max_tokens: 1024 }, tools: null });
    session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "Yes" });
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
  }
  session.close({ reason: "completed" });
  expect(deriveSessionRequests({ workspace, sessionId }).map(row => row.status)).toEqual(["reconstructed", "reconstructed"]);
  expect(readNativeTaskProjection(workspace, sessionId, "default").leftOut).toBe(2);
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    const [first, second] = db.prepare("SELECT id, meta_json FROM evidence_events WHERE event_type = 'request/header' ORDER BY rowid").all() as { id: string; meta_json: string }[];
    expect(JSON.parse(first!.meta_json)).not.toHaveProperty("leftOutMessages");
    const meta = JSON.parse(second!.meta_json);
    expect(meta.sourceEventIds).toEqual(expect.arrayContaining(users));
    for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) db.exec("DROP TRIGGER IF EXISTS " + trigger);
    for (const leftOutMessages of [4, undefined]) {
      db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?").run(JSON.stringify({ ...meta, leftOutMessages }), second!.id);
      expect(deriveSessionRequests({ workspace, sessionId })[1]?.status).toBe("evidence-inconsistent");
    }
  } finally { db.close(); }
}, 60_000);
