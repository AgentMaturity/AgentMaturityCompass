import { afterEach, expect, test, vi } from "vitest";
import { ico } from "../../../src/console/assets/look/icons.js";
import { callFacts } from "../../../src/console/assets/approvals/call.js";
import { decisionView } from "../../../src/console/assets/approvals/decision.js";

afterEach(() => vi.unstubAllGlobals());
const now = Date.now();
const me = { userId: "u", username: "Me", roles: ["OWNER"], nativeCsrfToken: "session" };
const id = "apprreq_one", agentId = "agent", valid = { valid: true };
const q = { id, agentId, kind: "call", you: "decide", askedBy: { you: false }, status: "PENDING",
  createdTs: now, expiresTs: now + 720000, rolesAllowed: ["OWNER"], required: 2, received: 0 };
const request = { ...q, approvalRequestId: id, initiator: "other", toolName: "fs.write", actionClass: "WRITE_HIGH", intentId: "apr_1" };
const call = { title: "Write", folder: "two  spaces", lines: ["<b>hello", ...Array(51).fill("x"), "last line"], digest: "c".repeat(64), complete: true, approveHere: true };
const record = { request, requestBindingDigestSha256: "b".repeat(64), requestDigestSha256: "a".repeat(64), call,
  status: "PENDING", quorum: { required: 2, received: 0 }, decisions: [], requestIntegrity: valid, chainIntegrity: valid, contextIntegrity: valid };
const waiting = { person: me, items: [q], sources: { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" } };
const state = { screen: "call", id, now, me, q, record, waiting, kill: { active: false, kills: [], unverifiable: 0 } };

test("the signed, complete call is visible to the last line before a yes, dry run or signature", () => {
  const shown = String(decisionView(state));
  for (const text of ["last line", "two  spaces", "&lt;b&gt;", "data-approve", "data-sim", 'data-sign-approve="1"', record.requestBindingDigestSha256])
    expect(shown).toContain(text);
  expect(shown.indexOf("last line")).toBeLessThan(shown.indexOf("data-approve"));
  expect(shown).not.toMatch(/<b>|undefined|NaN|null|\[object/);
  for (const broken of [undefined, { ...call, complete: false }, { ...call, approveHere: false }, { ...call, lines: [] },
    { ...call, unavailable: "changed" }, { ...call, withheld: ["secret"] }, { ...call, lines: ["abc\u202E"] }]) {
    const view = String(decisionView({ ...state, record: { ...record, call: broken } }));
    expect(view).not.toMatch(/data-approve|data-sim|data-sign-approve="1"/);
    expect(view).toContain("data-deny");
  }
});
test("a changed, stopped, closed, untrusted or unrelated request never gets a yes", () => {
  for (const patch of [{ requestIntegrity: {} }, { chainIntegrity: {} }, { contextIntegrity: {} },
    { status: "DENIED" }, { requestBindingDigestSha256: "" }, { request: { ...request, initiator: "LOCAL_USER:u" } },
    { request: { ...request, intentId: "a4-project" } }, { request: { ...request, expiresTs: now - 1 } }])
    expect(callFacts({ ...state, record: { ...record, ...patch } }).yes).toBeFalsy();
  for (const patch of [{ q: { ...q, stopped: true } }, { q: { ...q, askedBy: { you: true } } },
    { me: { ...me, userId: "bootstrap-admin" } }, { me: { ...me, roles: ["VIEWER"] } }, { q: undefined }])
    expect(callFacts({ ...state, ...patch }).yes).toBeFalsy();
});

const specDigest = "e".repeat(64);
const gate = { gateId: id, projectId: "project", stage: "adapt", gate: "direction", revisionNo: 4, bindingDigest: "d".repeat(64),
  intent: { specDigest, revisionNo: 4 }, status: "PENDING", excludedKeys: [], decisions: [], requestedByKey: "LOCAL_USER:someone", ts: now,
  expiresTs: q.expiresTs, quorum: { required: 2, approvals: 0 }, integrity: { bindingDigestValid: true, decisionsBound: true } };
const readiness = { gates: { direction: { ...gate, requestedSeq: 42, required: 2, approvals: 0 } }, integrity: valid,
  bindingDigest: "f".repeat(64), allowed: { decide: { allowed: true }, requestChanges: { allowed: true } } };
const plan = { ...state, screen: "gate", q: { ...q, kind: "gate", projectId: "project", revisionNo: 4 }, gate, readiness,
  head: { projectId: "project", revisionNo: 4, name: "<b>", hold: false }, revision: { revisionNo: 4, specDigest, projectId: "project",
    spec: { job: "Read every line" } }, trials: [] };
test("a gate requires its own sequence and both displayed fingerprints, with a mandatory reason", async () => {
  const { submission } = await import("../../../src/console/assets/approvals/actions.js");
  const shown = String(decisionView(plan));
  expect(shown).toContain("Read every line");
  expect(shown).toContain("Ask for a change");
  expect(String(decisionView({ ...plan, step: "yes" }))).toContain("required");
  expect(submission({ ...plan, step: "yes" }, "Read").body).toMatchObject({ reason: "Read", expectedGateSeq: 42,
    expectedRequestDigestSha256: gate.bindingDigest, expectedReadinessBindingDigest: readiness.bindingDigest });
  expect(submission({ ...plan, step: "change" }, "Edit").body).not.toHaveProperty("expectedRequestDigestSha256");
  for (const patch of [{ revision: null }, { revision: { ...plan.revision, specDigest: "a".repeat(64) } },
    { gate: { ...gate, excludedKeys: ["LOCAL_USER:u"] } }, { head: { ...plan.head, hold: true } },
    { readiness: { ...readiness, gates: {} } }]) expect(String(decisionView({ ...plan, ...patch }))).not.toContain("data-approve");
});

test("only a local owner may accept a pending visible note with the reviewed fingerprint", async () => {
  const { submission } = await import("../../../src/console/assets/approvals/actions.js");
  const item = { agentId, memoryId: "mem_1234567890abcdef", status: "pending", summary: "Do <b>this</b>.", allowedConsumers: ["native"],
    itemSha256: "a".repeat(64), createdAt: new Date(now).toISOString(), expiresAt: new Date(q.expiresTs).toISOString() };
  const s = { ...state, id: item.memoryId, agent: agentId, q: { ...q, id: item.memoryId, kind: "memory" }, item, screen: "memory", secure: true };
  expect(String(decisionView(s))).toContain("Do &lt;b&gt;this&lt;/b&gt;.");
  expect(submission({ ...s, step: "accept" }, "").body).toEqual({ memoryId: item.memoryId, agentId, itemSha256: item.itemSha256, decision: "accept" });
  expect(String(decisionView({ ...s, step: "reject" }))).toContain('type="password"');
  for (const patch of [{ secure: false }, { q: { ...s.q, you: "terminal" } }, { me: { ...me, roles: ["AUDITOR"] } },
    { item: { ...item, summary: "invisible\u200b" } }, { item: { ...item, status: "active" } }, { now: q.expiresTs }]) {
    expect(String(decisionView({ ...s, ...patch }))).not.toMatch(/data-val="accept"|--accept/);
  }
});

test("a receipt appears while AMC refreshes the list, without offering another decision", () => {
  for (const screen of [state, plan]) {
    const page = String(decisionView({ ...screen, result: { title: "You said yes.", step: "yes" }, waiting: null }));
    expect(page).toContain("You said yes.");
    expect(page).not.toContain("data-approve");
  }
});

test("the starter of a single-vote call needs both signed permission and a place among current reviewers", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  const { permission } = await import("../../../src/console/assets/chat/requests.js");
  const { submission } = await import("../../../src/console/assets/approvals/actions.js");
  const starter = { ...q, askedBy: { you: true }, required: 1, canDecide: [me.username] };
  const signed = { ...request, actionClass: "WRITE_LOW", initiator: "LOCAL_USER:u", requireDistinctUsers: false, requiredApprovals: 1 };
  const detail = { ...record, request: signed, quorum: { required: 1, received: 0 }, happened: "waiting", afterYes: "runs",
    sentence: "It runs when one person says yes." };
  const s = { ...state, q: starter, record: detail, waiting: { ...waiting, items: [starter] }, step: "yes" };
  const pointer = { ...signed, requestDigestSha256: record.requestDigestSha256, required: 1 };
  expect(permission(s, pointer, agentId).reason).toBe("");
  expect(submission(s, "").body).toMatchObject({ expectedRequestDigestSha256: record.requestBindingDigestSha256 });
  const page = String(decisionView({ ...s, step: "", rules: { agentId, canSwitchOn: true,
    outcomes: [{ actionClass: "WRITE_LOW", peopleHere: 5, peopleNeeded: 2 }] } }));
  for (const words of ["Small changes", "One yes is enough.", "You can decide.", detail.sentence, "data-approve", "./agent-rules?agent=agent"])
    expect(page).toContain(words);
  expect(page).not.toContain("Someone else must say yes");
  for (const patch of [{ q: { ...starter, canDecide: [] } }, { q: { ...starter, you: "only_no" } },
    { q: { ...starter, canDecide: ["Sam"] } }, { record: { ...detail, request: { ...signed, requireDistinctUsers: true } } },
    { record: { ...detail, quorum: record.quorum } }, { record: { ...detail, call: { ...call, complete: false } } }]) {
    expect(() => submission({ ...s, ...patch }, "")).toThrow();
    expect(permission({ ...s, ...patch }, pointer, agentId).reason).not.toBe("");
  }
});

test("a receipt distinguishes a vote from execution and preserves the server's sentence", () => {
  for (const [happened, sentence] of [["unclear", "AMC could not check its record."], ["allowed", "It can run now."],
    ["waiting", "It needs another yes."], ["simulated", "AMC only simulated it."], ["ended", "The file changed. Ask again."], ["ran", "It ran."]]) {
    const output = String(decisionView({ ...state, result: { step: "yes", title: "You said yes.", detail: sentence, happened } }));
    expect(output).toContain(sentence);
    expect(output.includes(String(ico("check", 28)))).toBe(happened === "ran");
  }
  // A yes to a new list of AIs is certain, so it carries no question mark.
  const list = { ...record, request: { ...record.request, toolName: "residency.allowed-ais" } };
  const voted = String(decisionView({ ...state, record: list, result: { step: "yes", title: "You said yes.", detail: "An owner can now use the new list." } }));
  expect(voted).toContain(String(ico("approvals", 28)));
  expect(voted).not.toContain(String(ico("unknown", 28)));
});

import { reviewedRecord } from "../../../src/console/assets/approvals/actions.js";

test("a closed answer retains only the paper for the matching request", () => {
  const closed = { ...record, status: "DENIED", call: { unavailable: "no longer pending" } };
  const page = String(decisionView({ ...state, record: reviewedRecord(record, closed) }));
  expect(page).toContain("<h1>agent wants to save a file</h1>");
  expect(page).toContain("last line");
  expect(page).toMatch(/The exact call[\s\S]*fs\.write/);
  expect(page).toContain("This request is closed. The record shows what happened.");
  expect(page).not.toMatch(/no longer pending|data-approve|data-deny/);
  for (const patch of [{ requestBindingDigestSha256: "f".repeat(64) }, { requestIntegrity: { valid: false } },
    { status: "PENDING" }, { call: { withheld: ["secret"] } }])
    expect(reviewedRecord(record, { ...closed, ...patch }).call).not.toEqual(call);
});

test("a command says in words what it does, with the AI's purpose and its time limit, and every word is text", () => {
  const plain = ["Runs the tests of this project.", "package.json says: <img src=x onerror=alert(1)>", "Careful: It deletes something.", "It cannot reach the internet."];
  const paper = { kind: "command", line: "npm test", folder: ".", said: "Run <b>all</b> tests", stopsAfterMs: 120000 };
  const shown = (more: object) => String(decisionView({ ...state, record: { ...record, request: { ...record.request, toolName: "bash" }, call: { ...call, plain, paper, ...more } } }));
  const page = shown({});
  expect(page).toContain("<strong>In this folder</strong></header>");
  expect(page).toContain("<li>Runs the tests of this project.</li>");
  expect(page).toContain("<li>package.json says: &lt;img src=x onerror=alert(1)&gt;</li>");
  expect(page).toContain("<li><strong>Careful: It deletes something.</strong></li>");
  expect(page).toContain("The AI wrote: Run &lt;b&gt;all&lt;/b&gt; tests");
  expect(page).toContain("AMC stops it after 2 minutes at the latest.");
  expect(shown({ paper: { ...paper, stopsAfterMs: 1000 } })).toContain("AMC stops it after 1 second at the latest.");
  expect(shown({ paper: { ...paper, stopsAfterMs: 90500 } })).toContain("AMC stops it after 91 seconds at the latest.");
  // A call without these sentences looks as before, and a call that AMC withholds shows none.
  expect(shown({ plain: undefined })).not.toContain("d-plain");
  expect(shown({ withheld: ["secret"] })).not.toContain("d-plain");
});

test("a web page has its whole address on the paper", () => {
  const address = "https://example.test/search?q=" + "words%20".repeat(30);
  const page = String(decisionView({ ...state, record: { ...record, call: { ...call, paper: { kind: "web", method: "GET", address, text: "", reads: "AMC reads this page." } } } }));
  expect(page).toContain(`<span>Web page</span>\n    <strong>${address}</strong></header>`);
  expect(page).toContain("<p>AMC reads this page.</p>");
});

test("Simple and Pro show the command and keep the explanation in Pro", () => {
  const why = "AMC could not read this command: sh x.sh";
  const page = String(decisionView({ ...state, record: { ...record, request: { ...request, toolName: "bash" },
    call: { ...call, lines: ["Command: sh x.sh", why], plain: ["This runs a script."] } } }));
  expect(page).toContain('Command: sh x.sh<span class="pro">\n' + why + "</span>");
});

test("the words of an argument remain visible even when they begin like a command explanation", () => {
  const line = "Command: echo AMC could not read this command";
  const page = String(decisionView({ ...state, record: { ...record, request: { ...request, toolName: "bash" },
    call: { ...call, lines: [line], plain: ["Prints text."] } } }));
  expect(page).toContain(line);
  expect(page).not.toContain('<span class="pro">' + line);
});

test.each([
  ["bash", true, 0, null, false, "sign"],
  ["web_search", true, 0, null, true, "ask"],
  ["web_fetch", true, 0, "Not here", false, undefined],
  ["bash", true, 1, null, false, undefined],
  ["bash", false, 0, null, false, undefined],
  ["fs.read", true, 0, null, false, undefined]
] as const)("a %s request shows the right step for owner %s, %i other deciders, refusal %s and permission %s", async (toolName, owner, count, refusal, on, expected) => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("document", { hidden: false, documentElement: { dataset: {} }, getElementById: () => null });
  const { readRequests } = await import("../../../src/console/assets/chat/requests.js");
  const page = await import("../../../src/console/assets/approvals/page.js");
  const earlier = await import("../../../src/console/assets/approvals/earlier.js");
  const kit = await import("../../../src/console/assets/hpKit.js");
  const person = { ...me, roles: [owner ? "OWNER" : "OPERATOR"] };
  const asking = { ...q, askedBy: { you: true }, canDecide: count ? ["Other"] : [] };
  const signed = { ...request, toolName, requiredApprovals: 2 };
  const screen = { ...state, me: person, q: asking, record: { ...record, request: signed } };
  const rule = { ownYes: { on, refusal } };
  vi.spyOn(page, "loadScreen").mockResolvedValue(screen);
  vi.spyOn(earlier, "readEarlier").mockResolvedValue("");
  const read = vi.spyOn(kit, "readApi").mockResolvedValue({ commands: rule, sites: rule });
  const pointer = { ...signed, requestDigestSha256: record.requestDigestSha256, required: 2 };
  const task = { taskId: "current", agentId, revision: 1, approvals: [pointer] };
  const decisions: Record<string, { screen?: { alone?: string } }> = {};
  const current = { decisions, open: task.taskId, chat: { task }, can: { scope: { ways: ["ask-all"] } } };
  const update = (patch: object) => Object.assign(current, patch);
  try {
    readRequests({ me: person, state: current, set: update, draw: update });
    await new Promise<void>(done => setImmediate(done));
    expect(current.decisions[id]?.screen).toBeDefined();
    expect(current.decisions[id]?.screen?.alone).toBe(expected);
    expect(read).toHaveBeenCalledTimes(owner && count === 0 && toolName !== "fs.read" ? 1 : 0);
  } finally { vi.restoreAllMocks(); }
});
