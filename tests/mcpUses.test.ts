/** What a tool program did in a folder, counted from the signed record, and what AMC says when it cannot count. */
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { recordNativeMcpPinAudit } from "../src/mcp/nativeMcpAudit.js";
import { mcpUses } from "../src/mcp/mcpUses.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { mcpPage } from "./helpers/mcpPage.js";

let f: ReturnType<typeof mcpFolders>;
afterEach(() => { f.end(); });

type End = "used" | "no" | "nobody" | "rule" | "tried" | "fails" | "open";
/** One chat with these calls, each ended as named. */
function chat(folder: string, sessionId: string, calls: readonly (readonly [string, string, End])[]): void {
  const s = new SessionService(folder, openSessionEventStore(folder, "sqlite"));
  s.open({ sessionId, agentId: "default", harnessVersion: "uses-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
  const { turn } = s.startTurn({ trigger: "user" }), { step } = s.startStep();
  calls.forEach(([server, tool, end], at) => {
    const toolCallId = `call-${at}`, approvalId = `ask-${at}`, toolName = nativeMcpToolName(server, tool);
    s.recordToolCall({ toolCallId, toolName, args: "{}", dispatch: "native", parentToken: null });
    if (end === "open") return;
    if (end === "tried") s.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "TOOL_CALL_ALLOWED", toolName, actionClass: "READ_ONLY", callId: toolCallId, effectiveMode: "SIMULATE", parentToken: null, ownerStep: { sessionId, turn, step, callId: toolCallId } } });
    if (end === "no" || end === "nobody") {
      s.recordApproval({ phase: "request", approvalId, toolCallId, toolName, actionClass: "WRITE_HIGH", question: "?" });
      s.recordApproval({ phase: "answer", approvalId, answer: end === "no" ? "deny" : "unavailable", answeredBy: "approvals-engine", approvalRequestId: null, reason: "" });
    }
    const denied = end === "no" || end === "nobody" || end === "rule";
    s.recordToolResult({ toolCallId, outcome: denied ? "DENIED" : end === "fails" ? "ERROR" : "OK", exitCode: denied ? null : 0, timedOut: false, denied, content: "x" });
  });
  s.disposeWithoutClosing();
}
const raw = (folder: string, act: (db: Database.Database) => void) => { const db = new Database(join(folder, ".amc", "evidence.sqlite")); 
  try { for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER "${name}"`); act(db); } finally { db.close(); }
};
const none = { used: 0, failed: 0, saidNo: 0, noAnswer: 0, stopped: 0, tried: 0, brokenOff: 0 };

test("two programs, each with its own numbers, and nothing that could not be read is left out silently", async () => {
  f = mcpFolders(); const folder = f.folder("uses");
  await f.add(folder, "notes"); await f.add(folder, "db");
  expect((await f.amc(folder, "uses", "notes")).out).toContain("No AI used it here in the last 30 days.");
  chat(folder, "chat-one-0001", [["notes", "add_note", "used"], ["notes", "add_note", "used"], ["notes", "add_note", "no"], ["notes", "add_note", "nobody"], ["notes", "add_note", "tried"], ["notes", "add_note", "fails"], ["db", "add_note", "used"], ["notes", "add_note", "open"]]);
  chat(folder, "chat-two-0001", [["notes", "add_note", "rule"], ["notes", "lost_tool", "used"]]);
  recordNativeMcpPinAudit(folder, { serverId: "notes", status: "catalog-mismatch", added: [], changed: ["add_note"], removed: [] });
  // The chat's own row about the same change is no second change.
  recordNativeMcpPinAudit(folder, { serverId: "notes", status: "catalog-mismatch", reason: "Only unchanged granted tools were mounted." });
  recordNativeMcpPinAudit(folder, { serverId: "notes", status: "left-out", reason: "did not start" });
  recordNativeMcpPinAudit(folder, { serverId: "notes", status: "left-out", reason: "changed" });

  const { out, code } = await f.amc(folder, "uses", "user:notes", "--json");
  expect(code).toBe(0);
  expect(JSON.parse(out)).toMatchObject({ ok: true, id: "notes", days: 30, changed: 1, without: { changed: 1, signIn: 0, didNotStart: 1, refused: 0 }, unreadable: 0, two: false,
    tools: [{ name: "add_note", used: 2, failed: 1, saidNo: 1, noAnswer: 1, stopped: 1, tried: 1, brokenOff: 1 }, { ...none, name: null, amcName: nativeMcpToolName("notes", "lost_tool"), used: 1 }] });
  expect(mcpUses(folder, "db").tools).toEqual([{ ...none, name: "add_note", amcName: nativeMcpToolName("db", "add_note"), used: 1 }]);
  expect(mcpUses(folder, "notes", undefined, Date.now() + 31 * 86_400_000)).toMatchObject({ tools: [], changed: 0, without: { changed: 0, didNotStart: 0 } });
  const text = (await f.amc(folder, "uses", "notes")).out;
  expect(text).toContain("add_note: Used twice. Did not work once. Somebody said no once. Nobody answered once. A rule stopped it once. Only tried out once, the program was not called. Broken off once,");
  expect(text).toContain("AMC found once that it had changed since your yes.");
  expect(text).toContain("One chat went on without it, because it did not start.");
  expect(await f.amc(folder, "uses", "calendar")).toMatchObject({ code: 1, err: "AMC knows no tool program with the name calendar. See them: amc mcp list" });

  // The page says the same, and asking writes nothing.
  const before = f.rows(folder).text, page = await mcpPage(folder).get("/user%3Anotes/uses");
  expect(page).toMatchObject({ status: 200, data: { days: 30, tools: [{ name: "add_note", says: expect.stringContaining("Used twice.") }, {}], notes: expect.arrayContaining(["AMC found once that it had changed since your yes."]) } });
  expect((await mcpPage(folder, { from: "10.0.0.9" }).get("/user%3Anotes/uses")).status).toBe(403);
  expect(f.rows(folder).text).toBe(before);

  const ledger = openLedger(folder);
  try { ledger.appendEvidence({ sessionId: "orphan-run-0001", runtime: "unknown", eventType: "audit", payload: "{}", payloadExt: "json", inline: true, meta: { auditType: "ASSURANCE_EVIDENCE_MISSING" } }); } finally { ledger.close(); }
  expect((await f.amc(folder, "uses", "notes")).out).toContain("AMC could not read one part of the record. What stands there is not in these numbers.");

  raw(folder, db => { db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE event_type = 'tool/call'").run(); });
  expect(await f.amc(folder, "uses", "notes")).toMatchObject({ code: 1, out: "", err: "AMC could not check the record, so it shows no numbers." });
  expect(await mcpPage(folder).get("/user%3Anotes/uses")).toMatchObject({ status: 409, error: "AMC could not check the record, so it shows no numbers." });
}, 60_000);
