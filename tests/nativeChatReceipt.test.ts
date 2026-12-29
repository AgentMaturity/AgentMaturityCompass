/** The receipt of a terminal chat: what the AI did, who said yes, and what no check has seen. Real records, no AI. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import type { SessionService } from "../src/session/sessionService.js";
import { whereItStands } from "../src/setup/whereItStands.js";
import { receiptOf } from "../src/setup/nativeChatReceipt.js";
import { wrapLine } from "../src/utils/terminalMarkdown.js";
import { initWorkspace } from "../src/workspace.js";
import { seedChat } from "./helpers/recordedChat.js";

let root = "";
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-receipt-")));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });

/** A second answer with steps, as the tools leave them in the record. */
function work(steps: (session: SessionService, ran: (tool: string, how?: "ALLOWED" | "FAILED" | "DENIED", files?: readonly string[]) => void) => void, more: { readonly reason?: "complete" | "max_steps" } = {}): string | null {
  const session = seedChat(root, "work", "Change it", "Done.", { end: "active" });
  session.startTurn({ trigger: "user" }); session.startStep();
  steps(session, (tool, how = "ALLOWED", files = []) => { session.recordProjectedEvidence({ eventType: "audit", meta: { toolName: tool, auditType: `TOOL_CALL_${how}`, effectiveMode: "EXECUTE" },
    payload: JSON.stringify({ tool, fileChanges: files.map(path => ({ path, beforeSha256: null, afterSha256: "a".repeat(64) })) }) }); });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: more.reason ?? "complete" }); session.sealTurn(); session.releaseWithoutClosing();
  return receiptOf(root, "work");
}
const answer = (session: SessionService, approvalId: string, said: "allow" | "deny", answeredBy = "approvals-engine") => {
  session.recordApproval({ phase: "request", approvalId, toolCallId: approvalId, question: "Run it?" });
  session.recordApproval({ phase: "answer", approvalId, answer: said, answeredBy, approvalRequestId: null, reason: null });
};
const status = (session: SessionService, value: string) => session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: "native-turn-verification", turn: 2, status: value, changes: 2,
  lastChangeEventId: "change", checkEventId: value === "changed-unchecked" ? null : "check", reason: value === "changed-unchecked" ? "no-check" : value === "changed-and-checked-fail" ? "nonzero-exit" : null, verifyOnStop: "on", backgroundWork: false } });

test("it names the files once, counts commands, refusals and answers of a person, and says that no check ran", () => {
  const line = work((session, ran) => {
    ran("fs.write", "ALLOWED", ["src/app.ts"]); ran("apply_patch", "ALLOWED", ["src/app.ts", "READ\u001b[2JME.md"]); ran("fs.read");
    answer(session, "a", "allow"); ran("bash"); answer(session, "b", "allow"); ran("bash", "FAILED"); answer(session, "c", "deny");
    answer(session, "d", "allow", "answerer:standing-rule"); ran("fs.write", "DENIED"); ran("delegate"); status(session, "changed-unchecked");
  }, { reason: "max_steps" })!;
  expect(line).toBe("2 files changed: src/app.ts, READ\\u001b[2JME.md · 2 commands ran, and commands can change files too · a helper worked once, with a record of its own · 1 other step · a person said yes 2 times and no once"
    + " · AMC refused 1 step · 1 step failed · 1 answer broke off · no check ran after the last change · /export makes a page that anybody with AMC can check");
  expect(Math.max(...wrapLine(line, 60).map(part => part.length))).toBeLessThanOrEqual(60);
});

test.each([["changed-and-checked-pass", "the check after the last change passed"], ["changed-and-checked-fail", "the check after the last change failed"]])("%s", (value, words) => {
  const line = work((session, ran) => { ran("bash"); status(session, value); });
  expect(line).toContain(`no file changed · 1 command ran, and commands can change files too · nobody was asked for a yes · ${words}`);
});

test("no steps, no receipt; a damaged record gets a sentence and no receipt", () => {
  seedChat(root, "talk", "Hello", "Hello.");
  expect(receiptOf(root, "talk")).toBeNull();
  expect(work((_, ran) => { ran("bash"); })).toContain("1 command ran");
  const ledger = openLedger(root);
  try { for (const name of ["protect_evidence_immutable", "no_update_evidence"]) ledger.db.exec(`DROP TRIGGER IF EXISTS ${name}`); ledger.db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, '\"bash\"', '\"fs.read\"') WHERE session_id = 'work'").run(); }
  finally { ledger.close(); }
  expect(receiptOf(root, "work")).toBe("AMC could not check the record, so there is no receipt. To see why, type: amc session check");
});

test("recap, receipt and exit agree about a restored file", () => {
  const receipt = work((session, ran) => {
    ran("fs.write", "ALLOWED", ["kept.md", "back.md"]);
    session.recordProjectedEvidence({ eventType: "audit", meta: { toolName: "apply_patch", auditType: "TOOL_CALL_ALLOWED", effectiveMode: "EXECUTE" },
      payload: JSON.stringify({ tool: "apply_patch", fileChanges: [{ path: "back.md", beforeSha256: "a".repeat(64), afterSha256: null }] }) });
  });
  const files = "1 file changed: kept.md · 1 file is as it was before this chat: back.md";
  expect(receipt).toContain(files);
  expect(receiptOf(root, "work", true)).toContain(files);
  expect(whereItStands(root, "work")?.line).toContain("1 file changed, 1 file is as it was before this chat");
});

test.each([undefined, "garden"])("the receipt and closing words locate files for %s", async copy => {
  const { placeInCopy } = await import("../src/session/chatCopyRow.js");
  const receipt = work((session, ran) => {
    placeInCopy(session, copy);
    ran("fs.write", "ALLOWED", [copy ? ".agents/copies/garden/menu" : "menu"]);
  });
  for (const line of [receipt, receiptOf(root, "work", true)]) {
    expect(line).toContain("menu");
    expect(line).not.toContain(".agents/");
    expect(line?.includes("all of it in garden, a copy of the folder")).toBe(Boolean(copy));
  }
  expect(receiptOf(root, "work", true)).not.toContain("/export");
});

test.each([["allow", "yes"], ["deny", "no"]] as const)("the receipt names just the answer the person gave, %s", (said, word) => {
  const line = work(session => answer(session, "a", said));
  expect(line?.split(" · ")).toContain(`a person said ${word} once`);
});

test("the receipt says when an answer did not reach the AI", () => {
  const line = work(session => {
    session.recordApproval({ phase: "request", approvalId: "a", toolCallId: "a", question: "Run it?" });
    session.recordApproval({ phase: "answer", approvalId: "a", answer: "unavailable", answeredBy: "approvals-engine", approvalRequestId: "a", reason: null });
  });
  expect(line).toContain("the AI got no answer to 1 question");
  expect(line).not.toContain("a person said");
});
