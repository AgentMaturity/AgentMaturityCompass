import { expect, test } from "vitest";
import { openLedger } from "../../src/ledger/ledger.js";
import { sha256Hex } from "../../src/utils/hash.js";
import type { EvidenceEvent, EvidenceEventType } from "../../src/types.js";
import { lookAt } from "../../src/surfaces/read/look.js";
import { readWatch } from "../../src/surfaces/read/watch.js";
import { StillOpen } from "../../src/studio/chatHelperQuestions.js";
import { SessionHistoryRefused } from "../../src/session/sessionHistoryReader.js";
import { at } from "../settings/home.js";
import { ownWorkspace } from "../settings/workspace.js";

ownWorkspace();

test("the weekly view distinguishes successful steps, refusals and helper sessions", () => {
  const ledger = openLedger(at.project);
  const event = (eventType: EvidenceEventType, meta: Record<string, unknown>, sessionId = "main") =>
    ledger.appendEvidence({ sessionId, runtime: "unknown", eventType, payload: "{}", inline: true, meta: { ...meta, trustTier: "SELF_REPORTED" } });
  try {
    for (const sessionId of ["main", "child"]) {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: sha256Hex("amc") });
      event("session/open", { agentId: "default" }, sessionId);
    }
    event("agent_delegation_started", { childSessionId: "child" });
    event("turn/start", {});
    for (const toolName of ["fs.write", "bash", "web_fetch", "fs.edit"]) {
      event("tool/call", { toolName, toolCallId: toolName });
      event("tool/result", { toolCallId: toolName, outcome: "OK", denied: toolName === "fs.edit" });
    }
  } finally { ledger.close(); }
  const look = lookAt({ workspace: at.project, agentId: "default", sees: "all" });
  expect(look.week()?.get("default")).toMatchObject({ chats: 1, changes: 1, commands: 1, pages: 1, refused: 1, steps: 4, working: true });
  expect(readWatch(look).brief).toBe("Works now");
  expect(look.agents()).toContain("default");
  expect(look.stopped("default")).toBe(false);
  expect(look.projects()).toEqual([]);
});

test("a helper contributes only its unanswered questions, after its start", () => {
  const state = new StillOpen();
  const row = (event_type: EvidenceEventType, meta: object) => ({ event_type, ts: 10, meta_json: JSON.stringify(meta) }) as EvidenceEvent;
  const helper = { childSessionId: "child", childRunAs: "Reader" };
  state.add(row("agent_delegation_started", helper));
  const read = () => [row("approval/request", { turn: 1, step: 1, toolCallId: "t", toolName: null, actionClass: null, approvalId: "a", question: "Read?" })];
  state.addHelpers(9, read);
  state.addHelpers(11, () => { throw new SessionHistoryRefused("MISSING", "gone"); });
  expect(state.questions.size).toBe(0);
  state.addHelpers(11, read);
  expect(state.questions.get("a")).toMatchObject({ helper: "Reader", question: "Read?" });
  state.add(row("approval/answer", { turn: 1, step: 1, approvalId: "a", answer: "deny", answeredBy: "me", reason: null, approvalRequestId: null }));
  state.add(row("agent_delegation_completed", helper));
  expect(state.questions.size).toBe(0);
  expect(state.helpers.size).toBe(0);
  state.add(row("agent_delegation_started", helper));
  state.add(row("turn/start", {}));
  expect(state.helpers.size).toBe(0);
});
