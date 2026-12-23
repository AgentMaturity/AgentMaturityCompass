import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionService } from "../../src/session/sessionService.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import { runtimeNow } from "../../src/api/runtimeNowRouter.js";
import { today } from "../../src/evidence/workToday.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

let ws: string;
beforeEach(() => { ws = stubWorkspace("now-"); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); removeWorkspace(ws); });

function turn(agentId: string) {
  const s = new SessionService(ws, openSessionEventStore(ws, "sqlite"));
  s.open({ sessionId: "work-session-" + agentId, agentId, harnessVersion: "test", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  s.startTurn({ trigger: "user" });
  s.startStep();
  return s;
}

it("rechecks life after sleep or a reversed clock and exposes no chat content", () => {
  const s = turn("one");
  try {
    vi.spyOn(NativeTaskDescriptors.prototype, "list").mockReturnValue([{
      agentId: "one", principalId: "other", sessionId: s.sessionId, pendingTurn: true, createdAt: Date.now(), title: "private"
    } as unknown as ReturnType<NativeTaskDescriptors["list"]>[number]]);
    const now = Date.now();
    expect(runtimeNow(ws, "me", now).tasks).toMatchObject([{ agentId: "one", mine: false, alive: true }]);
    expect(JSON.stringify(runtimeNow(ws, "me", now))).not.toContain("private");
    for (const ts of [now + 60_001, now - 60_001]) expect(runtimeNow(ws, "other", ts).tasks).toMatchObject([{ mine: true, alive: "unknown" }]);
  } finally { s.disposeWithoutClosing(); }
});

it("includes an unsettled action only until its end", () => {
  const ledger = openLedger(ws);
  try {
    ledger.db.prepare("INSERT INTO action_executions(execution_id,workspace_id,agent_id,tool_name,action_class,state,created_ts,updated_ts,last_receipt_digest) VALUES ('one','work','one','fs.write','WRITE_LOW','started',1,2,'digest')").run();
    expect(runtimeNow(ws).actions).toMatchObject([{ toolName: "fs.write", startedTs: 1 }]);
    ledger.db.prepare("UPDATE action_executions SET state='outcome_unknown' WHERE execution_id='one'").run();
    expect(runtimeNow(ws)).toMatchObject({ actions: [], unknownEnds: 1 });
  } finally { ledger.close(); }
});

it("counts both agents, clips spans, names a broken record and hides the work", () => {
  for (const agent of ["one", "two"]) {
    const s = turn(agent);
    s.recordToolCall({ toolCallId: "c", toolName: "fs.write", args: "private", dispatch: "native", parentToken: null });
    s.recordApproval({ phase: "request", approvalId: "a", toolCallId: "c", toolName: "fs.write", actionClass: "WRITE_LOW", question: "private" });
    s.recordApproval({ phase: "answer", approvalId: "a", answer: "allow", answeredBy: "owner", approvalRequestId: null, reason: "ok" });
    s.recordToolResult({ toolCallId: "c", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "private" });
    s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn();
    s.disposeWithoutClosing();
  }
  const ledger = openLedger(ws);
  try {
    ledger.appendEvidence({ sessionId: "broken-0001", runtime: "unknown", eventType: "audit", payload: "{}", inline: true, meta: {} });
  } finally { ledger.close(); }
  const result = today(ws, 0);
  expect(result).toMatchObject({ complete: false, problems: [{ sessionId: "broken-0001" }] });
  expect(result.agents).toHaveLength(2);
  for (const row of result.agents) expect(row).toMatchObject({ changes: 1, asked: 1, refused: 0 });
  expect(JSON.stringify(result)).not.toContain("private");
  const cutoff = result.agents[0]!.lastSeenTs;
  expect(today(ws, cutoff).agents[0]!.spans[0]!.from).toBe(cutoff);
});

it("counts a watched registration and its later tool record as one run of unknown liveness", () => {
  const ledger = openLedger(ws);
  try {
    for (const [i, meta] of [{ registration: { piSessionSha256: "same" } },
      { sessionSha256: "same", actionId: "call", postExecutionSchemaVersion: 1 }].entries()) {
      const sessionId = "watched-" + i;
      ledger.startSession({ sessionId, runtime: "pi", binaryPath: "watch", binarySha256: "0".repeat(64) });
      ledger.appendEvidence({ sessionId, runtime: "pi", eventType: "audit", payload: "{}", inline: true,
        meta: { agentId: "watched", provider: "pi", ...meta } });
      ledger.sealSession(sessionId);
    }
  } finally { ledger.close(); }
  expect(runtimeNow(ws).tasks).toMatchObject([{ agentId: "watched", state: "watched", alive: "unknown" }]);
  expect(today(ws, 0).agents[0]?.spans).toHaveLength(1);
});
