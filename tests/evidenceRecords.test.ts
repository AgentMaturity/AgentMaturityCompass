import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readAnswer, scheduleRecordCheck, watchRecords } from "../src/studio/recordChecks.js";
vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return { ...original, execFile: vi.fn(original.execFile) };
});
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
const built = createRequire(import.meta.url);
const studio = built("../dist/studio/apiDelegation.js") as typeof import("../src/studio/apiDelegation.js");
let handleStudioApiDelegation: typeof studio.handleStudioApiDelegation;
const { initWorkspace } = built("../dist/workspace.js") as typeof import("../src/workspace.js");
const { openLedger } = built("../dist/ledger/ledger.js") as typeof import("../src/ledger/ledger.js");
const { lockVault } = built("../dist/vault/vault.js") as typeof import("../src/vault/vault.js");
import type { EvidenceEventType } from "../src/types.js";

let workspace: string, root: string, server: Server;
const limit = () => ({ allowed: true, limit: 600, remaining: 599, resetTs: Date.now(), retryAfterSeconds: 0 });
beforeEach(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", crypto.randomUUID());
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "record-test-")));
  handleStudioApiDelegation = studio.handleStudioApiDelegation;
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  server = createServer(async (req, res) => {
    const role = req.headers.authorization;
    const json = (response: typeof res, status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    await handleStudioApiDelegation({
      workspace, method: req.method!, pathname: req.url!.split("?")[0]!, clientIp: "127.0.0.1", token: "", req, res, json,
      authenticate: () => role ? { roles: new Set([role]), isAdmin: false, username: "tester", agentId: null } : null,
      requireRoles: ({ roles }) => {
        if (role && roles.includes(role)) return true;
        json(res, 403, {}); return false;
      },
      apiLimiter: limit, privilegedApiLimiter: limit, setRateLimitHeaders: () => {}
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test port");
  root = "http://127.0.0.1:" + address.port + "/api/v1/evidence/";
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  lockVault(workspace);
  vi.unstubAllEnvs();
});
function get(path = "records", role = "VIEWER") {
  return fetch(root + path, { headers: role ? { Authorization: role } : {} });
}
async function data(path = "records", role?: string) {
  const response = await get(path, role);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return (await response.json()).data;
}
function add(meta: Record<string, unknown>, payload = "", eventType: EvidenceEventType = "audit") {
  const ledger = openLedger(workspace);
  try {
    const sessionId = crypto.randomUUID();
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: "amc" });
    const row = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType, meta, payload, inline: true });
    ledger.sealSession(sessionId);
    return row.id;
  } finally { ledger.close(); }
}

it("keeps sign-ins out of first agent activity and account names out of other roles and searches", async () => {
  add({ auditType: "HUMAN_LOGIN_SUCCESS", username: "Alice" });
  expect((await get("records", "")).status).toBe(401);
  const first = await data();
  expect(first.total).toBeGreaterThanOrEqual(1);
  expect(first.firstAgentRecordAt).toBeNull();
  add({ auditType: "USER_CHANGE", username: "Alice", actor: { username: "Bob" } });
  for (const role of ["VIEWER", "APPROVER", "OPERATOR", "AUDITOR"]) {
    expect(JSON.stringify(await data("records", role))).not.toMatch(/Alice|Bob/);
    expect((await data("records?q=Alice", role)).records).toEqual([]);
  }
  expect(JSON.stringify(await data("records", "OWNER"))).toMatch(/Alice/);
});

it("keeps project details within roles that can read every project", async () => {
  const id = add({ auditType: "A4_STATE", projectId: "secret-project", agentId: "secret-agent", stage: "secret-stage" });
  for (const role of ["VIEWER", "APPROVER", "OPERATOR"]) {
    expect(JSON.stringify(await data("records/" + id, role))).not.toContain("secret-");
  }
  expect((await data("records/" + id, "AUDITOR")).record.subject.id).toBe("secret-project");
});

it("groups one decision, uses literal search and continues a stable page across appends", async () => {
  const id = add({ auditType: "OTHER_CUSTOM", agentId: "a_b" }, "private-word");
  const ids = ["APPROVAL_DECISION_RECORDED", "CONSOLE_APPROVAL_DECIDED", "APPROVAL_DECIDED"].map(auditType =>
    add({ auditType, approvalRequestId: "request-1", decision: "DENY", agentId: "a_b" }));
  const page = await data("records?limit=1");
  expect(page.records[0]).toMatchObject({ id: ids[0], also: ids.slice(1), kind: "decision", strength: "said" });
  expect(page.firstAgentRecordAt).toBeTypeOf("number");
  add({ auditType: "USER_CHANGE" });
  const next = await data("records?limit=1&cursor=" + page.nextCursor);
  expect(next.records[0]).toMatchObject({ id, sentence: "AMC recorded an event.", type: "OTHER_CUSTOM" });
  for (const q of ["%25", "private-word"]) expect((await data("records?q=" + q)).records).toEqual([]);
  expect((await data("records?q=_&kind=decision")).records).toHaveLength(1);
  for (const query of ["q=a&cursor=" + page.nextCursor, "limit=201", "kind=bad", "cursor=bogus", "q=" + "a".repeat(201)]) {
    expect((await get("records?" + query)).status).toBe(400);
  }
});

it("shows the original scope of a released stop without merging the two acts", async () => {
  add({ auditType: "KILL_SWITCH_ACTIVATED", killId: "hold", scope: { kind: "workspace" }, mode: "stop_all" });
  const id = add({ auditType: "KILL_SWITCH_RELEASED", killId: "hold", releasedBy: "Jo" });
  const detail = await data("records/" + id);
  expect(detail.record.who).toBe("Jo");
  expect(detail.facts).toContainEqual({ name: "Scope", value: "workspace" });
  expect(detail.facts).toContainEqual({ name: "Mode", value: "stop_all" });
});

function alter(sql: string, id: string) {
  const ledger = openLedger(workspace);
  try {
    ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence");
    ledger.db.prepare("UPDATE evidence_events SET " + sql + " WHERE id=?").run(id);
  } finally { ledger.close(); }
}

it("opens individual rows and exposes stored words only to auditors and owners", async () => {
  const first = (await data()).records[0].id;
  expect((await data("records/" + first)).before).toBeNull();
  const id = add({ auditType: "MY_EVENT", prompt: "private-text" }, "private-text");
  const after = add({ auditType: "HUMAN_LOGIN_SUCCESS", username: "Alice" }, "Alice");
  for (const role of ["VIEWER", "APPROVER", "OPERATOR", "AUDITOR", "OWNER"]) {
    const item = await data("records/" + id, role);
    expect(item).toMatchObject({ before: { id: first }, after: { id: after }, text: "kept", stored: { id }, signed: true });
    if (role !== "OWNER") expect(JSON.stringify(item)).not.toContain("Alice");
    if (role === "AUDITOR" || role === "OWNER") expect(item.words).toBe("private-text");
    else expect(JSON.stringify(item)).not.toContain("private-text");
  }
  expect((await get("records/not-here")).status).toBe(404);
  expect((await get("records/a%2Fb")).status).toBe(400);
  alter("payload_pruned=1, payload_inline=NULL", id);
  expect((await data("records/" + id)).text).toBe("removed");
});

it("checks the signed row, stored text and adjacent links separately", async () => {
  const id = add({ auditType: "MY_EVENT" }, "initial");
  const next = add({ auditType: "MY_EVENT" });
  const path = "records/" + id + "/check";
  expect(await data(path)).toMatchObject({ ok: true, seal: "fits", text: "fits", before: "fits", after: "fits" });
  alter("payload_inline='edited'", id);
  expect(await data(path)).toMatchObject({ ok: false, text: "changed" });
  alter("payload_inline='initial', meta_json='{}'", id);
  expect(await data(path)).toMatchObject({ ok: false, seal: "broken", text: "fits" });
  alter("prev_event_hash='changed'", next);
  expect((await data(path)).after).toBe("broken");
  expect(await data("records/" + next + "/check")).toMatchObject({ ok: false, before: "broken" });
});

it("does not call a removed or locked text checked", async () => {
  const s = chat();
  const locked = s.recordUserMessage("private-text").eventId;
  finish(s);
  const removed = add({ auditType: "MY_EVENT" }, "gone");
  alter("payload_pruned=1, payload_inline=NULL", removed);
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  for (const id of [locked, removed]) expect(await data("records/" + id + "/check")).toMatchObject({ ok: false, text: "not-read" });
  expect((await data("records/" + locked, "OWNER")).text).toBe("locked");
});


it("names the key that signed the record, and none for a record without a signature", async () => {
  const id = add({ auditType: "MY_EVENT" });
  const key = createHash("sha256").update(readFileSync(join(workspace, ".amc/keys/monitor_ed25519.pub"))).digest("hex");
  expect(await data("records/" + id)).toMatchObject({ signed: true, signingKey: key });
  alter("writer_sig='unsigned'", id);
  expect(await data("records/" + id)).toMatchObject({ signed: false, signingKey: null });
  expect(await data("records/" + id + "/check")).toMatchObject({ ok: false, seal: "none" });
});

it("says in words that the records are in use or cannot be read", async () => {
  // A copy that no connection of this process holds open.
  const copy = mkdtempSync(join(tmpdir(), "record-copy-"));
  cpSync(workspace, copy, { recursive: true });
  workspace = copy;
  const file = join(workspace, ".amc/evidence.sqlite");
  const other = new (built("better-sqlite3") as typeof import("better-sqlite3"))(file);
  other.pragma("journal_mode = DELETE");
  other.exec("BEGIN EXCLUSIVE");
  const busy = await get();
  expect([busy.status, (await busy.json()).error]).toEqual([503, "Another program is using the records. Try again in a moment."]);
  other.exec("ROLLBACK");
  other.close();
  truncateSync(file, 4096 * 3);
  const damaged = await get();
  expect([damaged.status, (await damaged.json()).error]).toEqual([503, "AMC cannot read the records. Run amc verify in the workspace folder."]);
});

it("keeps the last check, including the first broken id after a failed session read", async () => {
  const id = add({ auditType: "EXAMPLE" });
  expect((await data()).chain).toBeNull();
  const sessions = await data("sessions");
  expect(sessions.chain).toMatchObject({ records: 2, ok: true, texts: "not-read", end: "not-checked" });
  expect((await data()).chain).toEqual(sessions.chain);
  alter("meta_json='{}'", id);
  expect((await get("sessions")).status).toBe(409);
  expect((await data()).chain).toMatchObject({ ok: false, problem: { recordId: id } });
});

const checks = () => built("../dist/evidence/chainCheck.js") as typeof import("../src/evidence/chainCheck.js");
const wholeCheck = () => {
  const { verifyLedgerForIssuance } = built("../dist/ledger/issuanceVerification.js") as typeof import("../src/ledger/issuanceVerification.js");
  return checks().checkForBinder(workspace, () => verifyLedgerForIssuance(workspace));
};

it("keeps a failed whole check when the list of sessions reads the seals alone", async () => {
  const id = add({ auditType: "EXAMPLE" }, "initial");
  await data("sessions");
  alter("payload_inline='edited'", id);
  wholeCheck();
  const failed = (await data()).chain;
  expect(failed).toMatchObject({ ok: false, problem: { recordId: id } });
  add({ auditType: "EXAMPLE" });
  expect((await data("sessions")).chain).toEqual(failed);
  const remember = (ok: boolean | null, whole = false) => checks().rememberCheck(workspace, { whole, records: 3, ok, texts: whole ? "verified" : "not-read" });
  for (const order of [[null, true], [false, true], [false, null, true]]) {
    for (const ok of order) remember(ok);
    expect((await data()).chain).toMatchObject({ ok: false });
  }
  alter("payload_inline='initial'", id);
  wholeCheck();
  expect((await data()).chain).toMatchObject({ ok: true, texts: "verified", problem: null });
  remember(true);
  expect((await data()).chain).toMatchObject({ ok: true, texts: "verified" });
  remember(null);
  expect((await data()).chain).toMatchObject({ ok: null, texts: "not-read" });
  remember(true, true);
  checks().rememberCheck(workspace, { whole: true, records: 3, ok: null, texts: "not-read" });
  for (const ok of [true, null, true]) remember(ok);
  expect((await data()).chain).toMatchObject({ ok: null });
  remember(false);
  expect((await data()).chain).toMatchObject({ ok: false });
});

it("needs a person for a changed identity or a set-aside chat, also when some texts are locked", () => {
  const answer = (more: object) => readAnswer(JSON.stringify({ ok: true, errors: [], chain: { ok: true, errors: [] },
    trustRoot: { anchored: false }, headAnchor: { status: "matched", position: 3 }, ...more }));
  const payloadsNotEvaluated = ["one locked text"];
  expect(answer({})).toMatchObject({ ok: true, whole: true, texts: "verified", head: { position: 3, newer: 0 } });
  for (const status of ["copy", "no-mark"]) expect(answer({ headAnchor: { status, position: null } }).head).toBeUndefined();
  expect(answer({ payloadsNotEvaluated })).toMatchObject({ ok: true, whole: false, texts: "not-read" });
  for (const status of ["identity-changed", "reanchor-needed"]) {
    for (const locked of [{}, { payloadsNotEvaluated }]) {
      expect(answer({ headAnchor: { status }, ...locked })).toMatchObject({ ok: null, whole: true, texts: "not-read" });
      expect(answer({ headAnchor: { status }, errors: ["wrong"], ...locked })).toMatchObject({ ok: false });
    }
  }
  expect(answer({ quarantinedSessions: ["s"], errors: ["wrong"] })).toMatchObject({ ok: false });
  const moved = { onlyMoved: true, chain: { ok: false, errors: ["moved"] }, errors: ["moved"] };
  expect(answer(moved)).toMatchObject({ ok: null, words: "The workspace moved. Run amc verify in its new folder." });
  expect(answer({ ok: false, quarantinedSessions: ["s"], payloadsNotEvaluated })).toMatchObject({ ok: null });
  expect(answer({ ok: false, chain: { ok: false, errors: ["Event e1 changed"] }, payloadsNotEvaluated })).toMatchObject({ ok: false, whole: false });
});

it("says that the end fits only when no record came after the noted one", async () => {
  add({ auditType: "EXAMPLE" });
  wholeCheck();
  expect((await data()).chain).toMatchObject({ ok: true, end: "fits", newer: 0 });
  const ledger = openLedger(workspace), sessionId = crypto.randomUUID();
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: "amc" });
    for (const text of ["one", "two"]) ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", meta: { auditType: "EXAMPLE" }, payload: text, inline: true });
  } finally { ledger.close(); }
  wholeCheck();
  expect((await data()).chain).toMatchObject({ ok: true, end: "newer", newer: 2 });
  const db = openLedger(workspace);
  try {
    for (const name of db.db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").pluck().all() as string[]) db.db.exec(`DROP TRIGGER "${name}"`);
    db.db.prepare("DELETE FROM evidence_events WHERE session_id=?").run(sessionId);
    db.db.prepare("DELETE FROM sessions WHERE session_id=?").run(sessionId);
  } finally { db.close(); }
  wholeCheck();
  expect((await data()).chain).toMatchObject({ end: "not-checked", newer: 2 });
});

it("does not take the note of a chat store outside the ledger for the end of the records", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  finish(chat());
  wholeCheck();
  expect(await data()).toMatchObject({ elsewhere: true, chain: { ok: true, end: "not-checked", newer: null } });
});

it("calls a refused signing key a failure, whatever else the check found", async () => {
  const { ledgerIssuanceVerdict } = built("../dist/ledger/ledgerIssuanceVerdict.js") as typeof import("../src/ledger/ledgerIssuanceVerdict.js");
  const { verifyLedgerIntegrity } = built("../dist/ledger/ledgerVerification.js") as typeof import("../src/ledger/ledgerVerification.js");
  const clean = verifyLedgerIntegrity(workspace);
  const moved = { ok: false, onlyMoved: true as const, chain: { ok: false, errors: ["moved"] }, errors: ["moved"] };
  const others = [{}, { payloadsNotEvaluated: ["one locked text"] }, { ok: false, quarantinedSessions: ["s"], status: "verified-with-quarantine" as const },
    { headAnchor: { checked: false, position: null, status: "identity-changed" as const } }, moved];
  for (const status of ["revoked", "distrusted", "expired", "not-yet-valid", "wrong-purpose"] as const) for (const other of others) {
    const monitorAdmission = { signature: "key", purpose: "ledger-row" as const, keyId: null, status, source: null, listId: null, timeBasis: null, detail: null };
    const found = { ...clean, ...other, trustRoot: { ...clean.trustRoot, monitorAdmission } };
    const words = "AMC could not confirm the signing key. Check the trusted keys.";
    checks().rememberCheck(workspace, { whole: true, records: 1, ok: true, texts: "verified" });
    checks().checkForBinder(workspace, () => ledgerIssuanceVerdict(found));
    expect((await data()).chain, JSON.stringify([status, other])).toMatchObject({ ok: false, problem: { words } });
    expect(readAnswer(JSON.stringify(found))).toMatchObject({ ok: false, words });
  }
});

it("checks the whole store one minute after the start, also when a page read the sessions before", async () => {
  const { scheduleRecordCheck } = built("../dist/studio/recordChecks.js") as typeof import("../src/studio/recordChecks.js");
  const id = add({ auditType: "EXAMPLE" }, "initial");
  alter("payload_inline='edited'", id);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stop = scheduleRecordCheck(workspace);
  try {
    checks().rememberCheck(workspace, { whole: false, records: 2, ok: true, texts: "not-read" });
    vi.advanceTimersByTime(60_000);
    checks().rememberCheck(workspace, { whole: false, records: 2, ok: true, texts: "not-read" });
    vi.useRealTimers();
    const children = execFileSync("ps", ["-axo", "ppid=,nice=,command="], { encoding: "utf8" }).split("\n")
      .map(line => line.trim().split(/\s+/)).filter(([parent]) => parent === String(process.pid)).filter(line => line.includes("verify"));
    expect(children.map(([, nice]) => nice)).toEqual(["19"]);
    await vi.waitFor(() => expect(checks().lastChainCheck(workspace)).toMatchObject({ ok: false, records: 2, problem: { recordId: id } }),
      { timeout: 200_000, interval: 250 });
  } finally { vi.useRealTimers(); stop(); }
}, 240_000);


it("keeps an unpinned binder check separate from permission to issue", async () => {
  const { checkForBinder } = built("../dist/evidence/chainCheck.js") as typeof import("../src/evidence/chainCheck.js");
  const { verifyLedgerForIssuance } = built("../dist/ledger/issuanceVerification.js") as typeof import("../src/ledger/issuanceVerification.js");
  const result = checkForBinder(workspace, () => verifyLedgerForIssuance(workspace));
  expect(result).toMatchObject({ ok: false, notClean: "monitor-key-not-pinned" });
  expect((await data()).chain).toMatchObject({ ok: true, keyPinned: false, texts: "verified", records: 1 });
});

it("names damaged case files separately from readable exports", () => {
  const { auditBindersForApi } = built("../dist/audit/auditApi.js") as typeof import("../src/audit/auditApi.js");
  const dir = join(workspace, ".amc/audit/binders/exports/agent/default");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "broken.amcaudit");
  writeFileSync(file, crypto.getRandomValues(new Uint8Array(64)));
  expect(auditBindersForApi(workspace)).toMatchObject({ exports: [], unreadable: [{ file, scopeType: "AGENT", scopeId: "default" }] });
});


const { SessionService } = built("../dist/session/sessionService.js") as typeof import("../src/session/sessionService.js");
function chat() {
  const writer = new SessionService(workspace);
  writer.open({ agentId: "default", harnessVersion: "records", compositionDigest: "fixture", policyDigest: "fixture" });
  writer.startTurn({ trigger: "user" });
  writer.startStep();
  return writer;
}
function finish(writer: InstanceType<typeof SessionService>) {
  writer.endStep({ stopReason: "end_turn", usage: null });
  writer.endTurn({ reason: "complete" });
  writer.sealTurn();
  writer.disposeWithoutClosing();
}

it("returns all 30 actions and approval times for the requested agent only", async () => {
  const s = chat();
  const path = "sessions/" + s.sessionId + "/actions?agentId=";
  for (let i = 0; i < 30; ++i) {
    const toolCallId = "call-" + i;
    s.recordToolCall({ toolCallId, toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
    if (!i) {
      s.recordApproval({ phase: "request", approvalId: "appr-1", toolCallId, toolName: "fs.read", actionClass: "READ_ONLY", question: "read?" });
      s.recordApproval({ phase: "answer", approvalId: "appr-1", answer: "allow", answeredBy: "owner", approvalRequestId: null, reason: "ok" });
    }
    s.recordToolResult({ toolCallId, outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "result" });
  }
  finish(s);
  const result = await data(path + "default");
  expect(result.actions).toHaveLength(30);
  const first = result.actions[0];
  expect(first).toMatchObject({ tool: "fs.read", actionClass: "READ_ONLY", outcome: "OK", simulated: false, index: 1 });
  expect(first.answeredAt).toBeGreaterThanOrEqual(first.askedAt);
  expect((await get(path + "other")).status).toBe(404);
  expect((await data("sessions")).sessions[0].actions).toHaveLength(20);
});

it("names a person only for the answer that a person gave", async () => {
  const s = chat();
  const ask = (n: number, answer: "allow" | "deny" | "unavailable", answeredBy: string) => {
    const toolCallId = "call-" + n, approvalId = "appr-" + n;
    s.recordToolCall({ toolCallId, toolName: "fs.write", args: "{}", dispatch: "native", parentToken: null });
    s.recordApproval({ phase: "request", approvalId, toolCallId, toolName: "fs.write", actionClass: "WRITE_LOW", question: "write?" });
    const row = s.recordApproval({ phase: "answer", approvalId, answer, answeredBy, approvalRequestId: null, reason: "" });
    s.recordToolResult({ toolCallId, outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "" });
    return row.eventId;
  };
  const byPerson = ask(1, "allow", "approvals-engine"), byRule = ask(2, "allow", "answerer:rule"), expired = ask(3, "unavailable", "approvals-engine");
  finish(s);
  const { records } = await data("records?kind=decision");
  const shown = (id: string) => records.find((record: { id: string }) => record.id === id);
  expect(shown(byPerson)).toMatchObject({ strength: "said", sentence: "A person said yes." });
  expect(shown(byRule)).toMatchObject({ strength: "seen", sentence: "The request was allowed. No person was asked." });
  expect(shown(expired)).toMatchObject({ strength: "seen", sentence: "The request ended without an answer." });
  const { actions } = await data("sessions/" + s.sessionId + "/actions?agentId=default");
  expect(actions.map((action: { approvedBy: string | null }) => action.approvedBy)).toEqual(["a person", null, null]);
});

it("names a person only for a message that came in from outside the agent", async () => {
  const typed = (writer: InstanceType<typeof SessionService>, text: string) => {
    writer.recordLoopEvent({ kind: "inbox", op: "insert", target: "next-turn", start: 0, removedCount: 0, messageIds: [crypto.randomUUID()],
      origin: "followup", text, wake: true, demotedFrom: null });
    return writer.recordUserMessage(text).eventId;
  };
  const s = chat(), helper = chat();
  s.recordLoopEvent({ kind: "delegation-started", childRunAs: "helper", childSessionId: helper.sessionId, governedAs: "default", depth: 1, packetId: "p" });
  const person = typed(s, "hello"), context = s.recordUserMessage("what AMC adds").eventId, task = typed(helper, "do this");
  finish(s); finish(helper);
  const { records } = await data("records?kind=chat&limit=200");
  const shown = (id: string) => records.find((record: { id: string }) => record.id === id);
  expect(shown(person)).toMatchObject({ strength: "said", sentence: "A person sent a message." });
  for (const id of [context, task]) expect(shown(id)).toMatchObject({ strength: "seen", sentence: "A message went to the AI." });
});

function refusedCommand() {
  const s = chat();
  const toolCallId = "call-1", ownerStep = { sessionId: s.sessionId, turn: 1, step: 1, callId: toolCallId };
  const call = s.recordToolCall({ toolCallId, toolName: "bash", args: "{}", dispatch: "native", parentToken: null }).eventId;
  const refusal = s.recordProjectedEvidence({ eventType: "audit", payload: "{}",
    meta: { trustTier: "OBSERVED", auditType: "TOOL_CALL_DENIED", toolName: "bash", callId: toolCallId, ownerStep } }).eventId;
  const result = s.recordToolResult({ toolCallId, outcome: "DENIED", exitCode: null, timedOut: false, denied: true, content: "" }).eventId;
  finish(s);
  return { call, refusal, result };
}

it("shows the refusal of a tool call, not only the wish", async () => {
  const { call, refusal, result } = refusedCommand();
  const { records } = await data("records?q=refused");
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ id: refusal, also: [call, result], front: true, kind: "action", sentence: "AMC refused a request to use “Run a command”." });
});

it("finds a time and a name, and no words that the page does not show", async () => {
  const id = add({ auditType: "OTHER_CUSTOM" });
  const { at } = (await data("records/" + id)).record;
  const clock = new Date(at).toString().slice(16, 21);
  expect((await data("records?q=" + clock)).records.length).toBeGreaterThan(0);
  for (const q of ["standard", "gmt", "time)"]) expect((await data("records?q=" + encodeURIComponent(q))).records).toEqual([]);
  const stop = add({ auditType: "FLEET_AGENT_FROZEN", agentId: "a" }, JSON.stringify({ frozenBy: "Zoe" }));
  expect((await data("records?q=zoe")).records).toMatchObject([{ id: stop, who: "Zoe" }]);
});

it("finds a quiet agent behind 5,000 newer records or discloses a partial read", async () => {
  const id = add({ agentId: "quiet" }, "", "metric");
  await vi.waitFor(async () => expect((await (await get("../agents/quiet/timeline")).json()).data)
    .toMatchObject({ complete: true, evidenceSeries: [{ eventId: id }] }), { timeout: 10_000 });
  const ledger = openLedger(workspace);
  try {
    ledger.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<5000)
      INSERT INTO evidence_events(id,ts,session_id,runtime,event_type,payload_sha256,meta_json,prev_event_hash,event_hash,writer_sig)
      SELECT 'busy-'||x,2000000000000+x,'busy','unknown','metric','', '{"agentId":"busy"}','','','unsigned' FROM n`);
  } finally { ledger.close(); }
  const response = await get("../agents/quiet/timeline?maxEvidenceEvents=1");
  expect(response.status).toBe(200);
  const timeline = (await response.json()).data;
  expect(timeline.complete === false || timeline.evidenceSeries[0]?.eventId === id).toBe(true);
});

it("links assistant text to the exact stored block in the chat view", async () => {
  const s = chat(), sessionId = s.sessionId;
  const answer = s.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "answer", stopReason: "end_turn" });
  finish(s);
  const { readNativeTaskProjection } = built("../dist/studio/nativeTaskProjection.js") as typeof import("../src/studio/nativeTaskProjection.js");
  const view = readNativeTaskProjection(workspace, sessionId, "default");
  expect(view.events.find(event => event.kind === "assistant")).toMatchObject({ recordId: answer.eventId });
  expect((await data("records/" + answer.eventId)).stored.event_type).toBe("assistant/block");
});

it("coalesces appends into an org update without sending content", async () => {
  const { OrgSseHub } = built("../dist/org/orgSse.js") as typeof import("../src/org/orgSse.js");
  const hub = new OrgSseHub();
  const emit = vi.spyOn(hub, "emit");
  vi.spyOn(hub, "size").mockReturnValue(1);
  const stop = watchRecords(workspace, hub);
  try {
    add({ agentId: "a" }, "private-text");
    add({ agentId: "a" }, "private-text");
    await vi.waitFor(() => expect(emit).toHaveBeenCalled(), { timeout: 4000 });
    expect(emit.mock.calls[0]![0]).toMatchObject({ type: "EVIDENCE_RECORD_ADDED", nodeIds: [] });
    expect(JSON.stringify(emit.mock.calls)).not.toContain("private-text");
    expect(emit).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});

it("keeps the whole check and remembers the highest count until a whole check catches up", async () => {
  const { rememberCheck, lastChainCheck } = await import("../src/evidence/chainCheck.js");
  const read = (records: number, whole = false) => {
    rememberCheck(workspace, { whole, records, ok: true, keyPinned: true, texts: whole ? "verified" : "not-read",
      ...(whole && { head: { position: records, newer: 0 } }) });
    return lastChainCheck(workspace);
  };
  const first = read(10, true);
  expect(first).toMatchObject({ end: "fits", texts: "verified" });
  expect(read(12)).toBe(first);
  for (const count of [8, 9, 12]) expect(read(count)).toMatchObject({ records: count, why: "fewer", end: "not-checked" });
  expect(read(8, true)).toMatchObject({ why: "fewer", newer: 4 });
  expect(read(13, true)).toMatchObject({ why: null, end: "fits", newer: 0 });
});

it.each(["quick", "no-note", "unread-note"] as const)("the evidence list explains a %s check", async why => {
  checks().rememberCheck(workspace, { records: 1, ok: true, whole: false, keyPinned: true, texts: "not-read",
    ...(why === "quick" ? {} : { note: why }) });
  expect((await data()).chain).toMatchObject({ end: "not-checked", why });
});

it("a viewer can request a whole check and simultaneous presses share one result", async () => {
  add({ auditType: "EXAMPLE" });
  ({ handleStudioApiDelegation } = await import("../src/studio/apiDelegation.js"));
  const worker = await import("../src/studio/recordChecks.js");
  const children = await import("node:child_process");
  const total = (await data()).total;
  const asked = vi.spyOn(worker, "checkRecordsNow");
  const completions: Array<() => void> = [];
  const started = vi.mocked(children.execFile).mockClear().mockImplementation((...args: unknown[]) => {
    const answer = args.at(-1);
    if (typeof answer !== "function") throw Error("Expected a callback for the check");
    completions.push(() => answer(null, JSON.stringify({ errors: [], chain: { ok: true, errors: [] },
      trustRoot: { anchored: true }, headAnchor: { status: "matched", position: total } })));
    return new children.ChildProcess();
  });
  const press = async () => {
    const response = await fetch(root + "check", { method: "POST", headers: { Authorization: "VIEWER" } });
    expect(response.status).toBe(200);
    return (await response.json()).data;
  };
  try {
    const answers = Promise.all([press(), press()]);
    try { await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2)); }
    finally { for (const complete of completions) complete(); }
    const [one, two] = await answers;
    expect(started).toHaveBeenCalledTimes(1);
    expect(started.mock.calls[0]?.[1]).toEqual([expect.stringMatching(/amc\.js$/), "verify", "--json"]);
    expect(one.chain).toMatchObject({ records: one.total, ok: true, end: "fits" });
    expect(two).toEqual(one);
  } finally {
    asked.mockRestore();
    started.mockRestore();
  }
});

it("Evidence reaches a refused request behind 5,000 later records from one day", async () => {
  ({ handleStudioApiDelegation } = await import("../src/studio/apiDelegation.js"));
  const api = await import("../src/console/assets/api.js");
  const { askAll } = await import("../src/console/assets/evidence/ask.js");
  const since = Date.now();
  const id = add({ agentId: "default", auditType: "MANAGED_MODEL_REFUSED" });
  const ledger = openLedger(workspace);
  try {
    ledger.db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<5000)
      INSERT INTO evidence_events(id,ts,session_id,runtime,event_type,payload_sha256,meta_json,prev_event_hash,event_hash,writer_sig)
      SELECT 'busy-'||x,?,'busy','unknown','metric','', '{"agentId":"default"}','','','unsigned' FROM n`).run(Date.now());
  } finally { ledger.close(); }
  const page = vi.spyOn(api, "apiGet").mockImplementation(async path => ({ data: await data(path.replace("/api/v1/evidence/", "")) }));
  try {
    const answer = await askAll({ agentId: "default", kind: "refused", since });
    expect(answer.records.map((record: { id: string }) => record.id)).toEqual([id]);
    expect(page.mock.calls[1]?.[0]).toContain("cursor=");
  } finally { page.mockRestore(); }
});

it("Watch, Enforce and Evidence count the same refusals as the day's record", async () => {
  ({ handleStudioApiDelegation } = await import("../src/studio/apiDelegation.js"));
  const { today } = await import("../src/evidence/workToday.js");
  const { lookAt } = await import("../src/surfaces/read/look.js");
  const { readWatch } = await import("../src/surfaces/read/watch.js");
  const { readEnforce } = await import("../src/surfaces/read/enforce.js");
  const agentId = "default";
  const one = add({ auditType: "MANAGED_MODEL_REFUSED", agentId });
  const two = add({ auditType: "ACTION_DISPATCH_DENIED", agentId });
  add({ auditType: "MODEL_REFUSED", agentId });
  add({ auditType: "DELIVERY_BLOCKED", agentId });
  add({ auditType: "ACTION_DISPATCH_DENIED", agentId, caseExecution: "test" });
  const s = chat(), toolCallId = "read";
  s.recordToolCall({ toolCallId, toolName: "read", args: "{}", dispatch: "native", parentToken: null });
  s.recordProjectedEvidence({ eventType: "audit", payload: "{}", meta: { trustTier: "OBSERVED", auditType: "ACTION_DISPATCH_DENIED", agentId } });
  s.recordToolResult({ toolCallId, outcome: "DENIED", exitCode: null, timedOut: false, denied: true, content: "" });
  finish(s);
  const { records } = await data("records?agentId=default&kind=refused");
  expect(records).toHaveLength(3);
  expect(records).toEqual(expect.arrayContaining([expect.objectContaining({ id: one }), expect.objectContaining({ id: two })]));
  const look = lookAt({ workspace, agentId, sees: "all" });
  expect(readWatch(look).facts).toContainEqual({ label: "Refused", value: "3" });
  expect(readEnforce(look).facts).toContainEqual({ label: "Refused in the last 7 days", value: "3 steps" });
  expect(today(workspace, 0).agents.find(row => row.agentId === agentId)?.refused).toBe(3);
});

it("a recent whole check leaves the scheduled verifier at rest", async () => {
  const { execFile } = await import("node:child_process");
  const { checkForBinder, lastChainCheck } = await import("../src/evidence/chainCheck.js");
  const { verifyLedgerForIssuance } = built("../dist/ledger/issuanceVerification.js") as typeof import("../src/ledger/issuanceVerification.js");
  checkForBinder(workspace, () => verifyLedgerForIssuance(workspace));
  const last = lastChainCheck(workspace);
  expect(last).toMatchObject({ ok: true, texts: "verified" });
  vi.mocked(execFile).mockClear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stop = scheduleRecordCheck(workspace);
  try {
    vi.advanceTimersByTime(60_000);
    expect(execFile).not.toHaveBeenCalled();
    expect(lastChainCheck(workspace)).toBe(last);
  } finally { stop(); vi.useRealTimers(); }
});

it("stopping a scheduled check ends its verifier and publishes no late answer", async () => {
  const { execFile, ChildProcess } = await import("node:child_process");
  const { lastChainCheck } = await import("../src/evidence/chainCheck.js");
  const child = new ChildProcess();
  const kill = vi.spyOn(child, "kill").mockReturnValue(true);
  const start = vi.mocked(execFile).mockClear().mockReturnValueOnce(child);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stop = scheduleRecordCheck(workspace);
  try {
    vi.advanceTimersByTime(60_000);
    expect(start).toHaveBeenCalledTimes(1);
    stop();
    expect(kill).toHaveBeenCalledWith("SIGKILL");
    const reply = start.mock.calls[0]!.at(-1);
    if (typeof reply !== "function") throw Error("Expected the verifier to report its result");
    reply(null, JSON.stringify({ errors: [], chain: { ok: true, errors: [] }, trustRoot: { anchored: true } }), "");
    expect(lastChainCheck(workspace)).toBeNull();
  } finally { vi.useRealTimers(); start.mockReset(); kill.mockRestore(); }
});

it("names a tool the same way in Watch, the record and the terminal summary", async () => {
  const { call, refusal } = refusedCommand();
  const watch = await data("../surfaces/watch?agentId=default", "OWNER");
  expect(watch.card.facts).toContainEqual({ label: "Last step", value: expect.stringMatching(/^Run a command, /) });
  expect((await data("records/" + call)).record.sentence).toBe("An agent asked to use “Run a command”.");
  const { record } = await data("records/" + refusal);
  expect(record.sentence).toBe("AMC refused a request to use “Run a command”.");

  clearAgentMarkersForTest();
  const day = new Date(record.at).toLocaleDateString("sv-SE");
  execFileSync(process.execPath, [join(process.cwd(), "dist/cli.js"), "evidence", "summary", "--to", day, "--out", "summary.html"], { cwd: workspace });
  expect(readFileSync(join(workspace, "summary.html"), "utf8")).toContain(record.sentence);
});
