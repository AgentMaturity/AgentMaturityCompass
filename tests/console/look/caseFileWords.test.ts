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
    [500, "internal server error", "HTTP_ERROR", "Perhaps it found a mail address"]])("%d %s %s", (status, message, code, words) => {
    expect(no(status, message, code)).toContain(words);
    expect(no(status, message, code)).not.toContain("nothing was changed");
  });
});

test("only two people who agreed open the way outside", () => {
  expect(askedWords("QUORUM_MET").ready).toBe(true);
  for (const status of ["PENDING", "DENIED", "EXPIRED", "CONSUMED", "CANCELLED", "constructor", undefined]) expect(askedWords(status).ready, status).toBe(false);
});
