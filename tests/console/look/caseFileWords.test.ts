import { describe, expect, test } from "vitest";
import { askedWords, linesOf, refusal, sealWords } from "../../../src/console/assets/caseFile/words.js";
import { ConsoleApiError } from "../../../src/console/assets/api.js";
import { binder, checkOf, smallBinder } from "./caseFileData.js";

const FILE = { binderId: "binder_0", generatedTs: 1_700_000_000_000 };
const text = (value: unknown): string => JSON.stringify(value);

describe("what is in a case file", () => {
  const lines = linesOf(binder());
  test("counts the controls and says what is not measured", () => {
    expect(lines[0]).toMatchObject({ title: "4 controls", text: "1 passed, 1 failed, 2 without enough evidence" });
    expect(lines[0]!.parts[0]!.notes[1]).toBe("AC-2: Failed. One key is too old.");
    expect(lines[1]).toMatchObject({ title: "The score", text: "Not measured" });
    expect(lines[1]!.parts[1]).toMatchObject({ text: "2.5 of 5" });
  });
  test("keeps the codes of the server apart from the words, and gives a control a name", () => {
    const file = binder();
    const [family] = file.sections.controls.families;
    family!.controls = [{ controlId: "ACCESS_CONTROL.SSO_SCIM", status: "FAIL", evidenceRefs: [], reasons: ["CHECK_FAIL:signed", "GATE_FAIL_X", "One key is too old."] },
      { controlId: "SUPPLY_CHAIN_INTEGRITY.PLUGINS", status: "PASS", evidenceRefs: [], reasons: ["CHECK_OK"] }];
    const [part] = linesOf(file)[0]!.parts as { notes: string[]; codes?: string[] }[];
    expect(part!.notes).toEqual(["SSO SCIM: Failed. One key is too old.", "Plugins: Passed."]);
    expect(part!.codes).toEqual(["ACCESS_CONTROL.SSO_SCIM CHECK_FAIL:signed GATE_FAIL_X", "SUPPLY_CHAIN_INTEGRITY.PLUGINS CHECK_OK"]);
    // A file for outside carries no reasons. Its ids stay readable with Pro.
    const outside = smallBinder();
    outside.sections.controls.families[0]!.controls = [{ controlId: "ACCESS_CONTROL.SSO_SCIM", status: "PASS" }];
    expect((linesOf(outside)[0]!.parts[0] as { codes?: string[] }).codes).toEqual(["ACCESS_CONTROL.SSO_SCIM"]);
  });

  test("does not call a failed check missing evidence, and gives AMC's own notes", () => {
    const people = lines.find(({ title }) => title.startsWith("People"))!;
    expect(people.text).toBe("1 of 3 in order");
    expect(people.parts[1]).toEqual({ name: "Approvals", text: "Not shown to be in order", notes: ["No approval decision in the last 30 days."] });
  });
  test("a time that nobody knows is not a date", () => {
    const rounds = lines.find(({ title }) => title === "How often AMC checks")!;
    expect(rounds.parts[0]).toEqual({ name: "Scores", text: "Every 24 hours", notes: ["Last time: Not known"] });
    expect(text(rounds)).not.toContain("1970");
  });
  test("no code of the server is left as it is", () => expect(text([lines, linesOf(smallBinder())])).not.toMatch(/\b[A-Z]{3,}_|INSUFFICIENT|\bnull\b|undefined|NaN/));
  test("a small file for one request says for which one, and that a person chose it", () => {
    expect(text(linesOf(smallBinder()))).toContain("req_7");
    expect(text(linesOf(smallBinder()))).toContain("Look at the approval before you share it.");
  });
});

describe("what the check of the seal allows AMC to say", () => {
  test.each([[null, "whole", "AMC knows the key."], ["not-pinned", "whole", "This computer does not have the key"], ["revoked", "broken", "Its key is not valid any more."],
    ["not-yet-valid", "whole", "not valid yet"]] as const)("the key is %s", (key, state, words) => {
    const said = sealWords(checkOf(FILE, "pass", key), "binder_0");
    expect(said).toMatchObject({ whole: true, state });
    expect(said.lines.join(" ")).toContain(words);
  });
  test("a changed file, another file and no answer hide what is in it", () => {
    expect(sealWords(checkOf(FILE, "fail"), "binder_0")).toMatchObject({ whole: false, state: "broken", title: "Do not rely on this file." });
    expect(sealWords(checkOf(FILE), "binder_9").whole).toBe(false);
    expect(sealWords({}, "binder_0")).toMatchObject({ whole: false, state: "grey" });
  });
});

describe("why AMC did not make a file", () => {
  const no = (status: number, message: string, code = "HTTP_ERROR") => refusal(new ConsoleApiError(message, status, code));
  test.each([[423, "vault locked; unlock required for signing", "HTTP_ERROR", "AMC is locked."], [429, "too many write requests", "HTTP_ERROR", "Wait a minute"],
    [503, "AUDIT_ENDPOINTS_UNAVAILABLE", "HTTP_ERROR", "its own rules for case files"], [403, "requires role: OWNER", "HTTP_ERROR", "Only an owner"],
    [403, "users signature invalid; write operations blocked", "HTTP_ERROR", "writes nothing now"], [409, "x", "KEY_REVOKED", "may not use its signing key"],
    [503, "x", "KEY_PROVIDER_UNAVAILABLE", "could not reach the place"], [409, "x", "BINDER_UNVERIFIED", "Make a new file."],
    [500, "internal server error", "HTTP_ERROR", "Check Evidence before trying again"]])("%d %s %s", (status, message, code, words) => {
    expect(no(status, message, code)).toContain(words);
    expect(no(status, message, code)).not.toContain("nothing was changed");
  });
});

test("only two people who agreed open the way outside", () => {
  expect(askedWords("QUORUM_MET").ready).toBe(true);
  for (const status of ["PENDING", "DENIED", "EXPIRED", "CONSUMED", "CANCELLED", "constructor", undefined]) expect(askedWords(status).ready, status).toBe(false);
});

test("the chooser keeps the reader, handles unknown agents and sends inclusive local days", async () => {
  const { selection, choose } = await import("../../../src/console/assets/caseFile/words.js");
  const form = choose(["default", "claims"], "unknown");
  expect(form.scope).toBe("");
  expect(selection(form)).toBeNull();
  const dates = { ...form, scope: "*", kind: "authority", name: "North", range: "custom", from: "2026-03-08", through: "2026-03-08" };
  expect(selection(dates, new Date(2026, 2, 9).getTime())).toEqual({
    scopeType: "WORKSPACE", scopeId: "workspace", reader: { kind: "authority", name: "North" }, omit: [], externalShare: false,
    fromTs: new Date(2026, 2, 8).getTime(), throughTs: new Date(2026, 2, 8, 23, 59, 59, 999).getTime()
  });
  const now = new Date(2026, 2, 8, 10).getTime();
  expect(selection(dates, now)).toMatchObject({ throughTs: now });
  expect(selection({ ...dates, through: "2026-03-07" })).toBeNull();
  expect(selection({ ...dates, name: "x".repeat(81) })).toBeNull();
  expect(selection(choose(["claims"], "claims"))).toEqual({ scopeType: "AGENT", scopeId: "claims",
    reader: { kind: "board", name: "The board" }, externalShare: false, omit: [] });
});

test("the first view offers one choice to proceed and never selects an unknown agent", async () => {
  const { newFile } = await import("../../../src/console/assets/caseFile/view.js");
  const { choose } = await import("../../../src/console/assets/caseFile/words.js");
  const agents = [{ id: "one", name: "<b>name" }];
  const view = String(newFile({ owner: true, agents, form: choose(["one"], "other") }));
  expect(view).toContain("AMC does not know an agent with this name.");
  expect(view).toContain("&lt;b&gt;name");
  expect(view).toContain("One file for one reader.");
  expect(view).toContain("Read the papers");
  expect(view.match(/class="btn go"/g)).toHaveLength(1);
  expect(view).toContain('maxlength="80"');
  expect(view).not.toContain('value="one" selected');
});

test("a new preview shows the actual papers, omitted and withheld facts and exact file text", async () => {
  const { reading, sheet, fileSheet } = await import("../../../src/console/assets/caseFile/view.js");
  const { choose, timeLeft } = await import("../../../src/console/assets/caseFile/words.js");
  const form = choose(["one"], null);
  const actor = { id: "4", name: "<b>Lena" };
  const row = { at: 1000, facts: { kind: "agent", field: "agent name", reason: "withheld" }, refs: [] };
  const preview = { binder: binder(), selection: { reader: { name: "<b>Board", kind: "board" } },
    papers: [{ kind: "job", state: "omitted", omittedBy: actor, rows: [] },
      { kind: "missing", state: "included", rows: [row] }],
    files: [{ path: "papers/missing.json", bytes: 4, sha256: "ab", contentBase64: "PGI+IQ==" }] };
  const state = { form, preview, agents: [], opened: [], read: false };
  const view = String(reading(state));
  expect(view).toContain("1 paper from the last 30 days.");
  expect(view).toContain("&lt;b&gt;Lena");
  expect(view).toContain("What is missing");
  expect(view).toContain("The list of fingerprints");
  expect(view).toContain("Show the file");
  expect(view).toMatch(/id="f-read"[^>]*disabled/);
  expect(String(sheet(preview, "missing"))).toContain("withheld");
  expect(String(fileSheet(preview.files[0]))).toContain("&lt;b&gt;!");
  expect(timeLeft(121000, 0)).toBe("");
  expect(timeLeft(120000, 0)).toBe("This look ends in 2 minutes.");
  expect(timeLeft(60000, 0)).toBe("This look ends in 1 minute.");
  expect(timeLeft(1, 2)).toBe("This look has ended.");
});

test("the check code stands apart, and only a sound seal gets a trusted name", async () => {
  const { savedFile } = await import("../../../src/console/assets/caseFile/view.js");
  const checkCode = "AMC2-" + Array(13).fill("AAAA").join("-");
  const file = { ...FILE, scopeId: "one", checkCode };
  const verify = { ...checkOf(FILE), ownKey: true, keyNotice: "Workspace key <b>" };
  const view = String(savedFile({ file, verify, owner: true }));
  expect(view.match(/<wbr>/g)).toHaveLength(13);
  expect(view).toContain("Workspace key &lt;b&gt;");
  expect(view).not.toContain("cannot say who sealed it");
  expect(view).toContain("Save the file");
  expect(view).toContain("./assets/check-evidence.html");
  expect(String(savedFile({ file, verify: { ...verify, ...checkOf(FILE, "fail") } }))).not.toContain("Workspace key");
});

test("a pending approval names a yes and never offers the requester a decision", async () => {
  const { askedFile } = await import("../../../src/console/assets/caseFile/view.js");
  const view = String(askedFile({ asked: { id: "a", status: "PENDING", quorum: { received: 1 },
    decisions: [{ username: "<b>Lena", decision: "APPROVE_EXECUTE" }] }, owner: true }));
  expect(view).toContain("Two people must say yes.");
  expect(view).toContain("&lt;b&gt;Lena said yes");
  expect(view).not.toContain("Say yes");
  expect(view).not.toContain("Make the file");
});

test("refusals identify the next step without echoing private text", () => {
  const data = { parts: ["job", "core"], types: ["EMAIL", "URL", "FILE_PATH", "PRIVATE_KEY", "TOKEN", "FREE_TEXT"] };
  const words = refusal({ status: 409, code: "BINDER_PRIVATE_TEXT", message: "private match", data });
  for (const name of ["Its job", "required results", "email", "web address", "file path", "private key", "access code", "free text"]) expect(words).toContain(name);
  expect(words).not.toContain("private match");
  for (const [code, status, next] of [
    ["SHARE_PENDING", 409, "Wait"], ["SHARE_DENIED", 409, "Start"], ["SHARE_EXPIRED", 409, "Time ran out"],
    ["SHARE_USED", 409, "Open"], ["SHARE_REQUIRED", 403, "Ask"], ["BINDER_CHANGED", 409, "Read it again."],
    ["BINDER_MISSING", 404, "Evidence"], ["BINDER_DUPLICATE", 409, "copies"], ["AUDIT_SELECTION", 400, "reader"],
    ["AUDIT_SELECTION", 409, "Wait"], ["VAULT_LOCKED", 423, "amc vault unlock"]
  ] as const) expect(refusal(new ConsoleApiError("private match", status, code))).toContain(next);
});

test("the frame has one heading and at most one main action in each case file state", async () => {
  const { newFile, reading, askedFile, savedFile, missingFile } = await import("../../../src/console/assets/caseFile/view.js");
  const { choose, sequence } = await import("../../../src/console/assets/caseFile/words.js");
  const { preview, checkCode } = await import("./caseFileData.js");
  const agents = Array.from({ length: 100 }, (_, i) => ({ id: String(i), name: "<b>" + "x".repeat(1000) }));
  const form = choose(agents.map(agent => agent.id), "1");
  const first = { agents, form, owner: true };
  const copy = preview();
  const open = { ...first, preview: copy, opened: sequence(copy), read: true };
  const file = { ...FILE, scopeId: "1", checkCode, binder: binder() };
  const pages = [
    newFile(first), newFile({ ...first, locked: true }), newFile({ ...first, owner: false }),
    newFile({ ...first, readOnly: true }), newFile({ ...first, held: true }),
    reading(open), reading({ ...open, expired: true, warning: "This look has ended." }),
    reading({ ...open, asked: { id: "a" }, blocked: true }),
    savedFile({ file, owner: true }), savedFile({ file, verify: checkOf(FILE, "fail") }),
    savedFile({ file, verify: checkOf(FILE), auditor: true }), missingFile(1), missingFile(),
    ...["PENDING", "QUORUM_MET", "DENIED", "CONSUMED", "EXPIRED", "CANCELLED"].map(status => askedFile({ asked: { id: "a", status }, owner: true }))
  ];
  for (const page of pages.map(String)) {
    expect(page.match(/<h1\b/g)).toHaveLength(1);
    expect((page.match(/class="btn go"/g) ?? []).length).toBeLessThanOrEqual(1);
    expect(page.replace(/<pre>.*?<\/pre>/gs, "")).not.toMatch(/<b>|undefined|\[object|NaN|\bnull\b|<h2><\/h2>/);
    for (const control of page.match(/<(input|select)\b[^>]*>/g) ?? []) {
      expect(control).toContain('id="');
      expect(control).toContain('name="');
    }
  }
  expect(String(pages[7])).not.toContain("Say yes");
});

test("each paper names the facts and the strength of each source", async () => {
  const { paperFacts, strengths } = await import("../../../src/console/assets/caseFile/words.js");
  const who = { id: "17", name: "Name withheld" };
  for (const [kind, facts, expected] of [
    ["agent", { name: "Agent A", agentId: "one", version: "v1" }, "Agent A"],
    ["job", { job: "Read letters", projectId: "p" }, "Read letters"],
    ["rules", { ruleId: "r", actionClass: "write", effect: "Conditional", limit: "Ask first" }, "Ask first"],
    ["decisions", { by: who, requestId: "r", decision: "APPROVE_EXECUTE", reason: "Reviewed" }, "Person 17 (name withheld)"],
    ["tests", { caseId: "test", result: "Passed" }, "Passed"],
    ["actions", { tool: "read", outcome: "ok", simulated: true }, "A simulation"],
    ["missing", { kind: "actions", reason: "outside-period" }, "outside these days"]
  ] as const) expect(text(paperFacts(kind, facts))).toContain(expected);
  expect(strengths({ rows: [] })).toEqual(["none"]);
  expect(strengths({ rows: [{ refs: [{ strength: "told" }, { strength: "seen" }] }] })).toEqual(["told", "seen"]);
});
